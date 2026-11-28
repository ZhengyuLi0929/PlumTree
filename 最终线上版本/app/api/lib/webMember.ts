// 网页版会员互动：传话小纸条（周三至周五每天一条）、月老网页对话、周一周二回访。
// 与短信/企微通道并存，互不影响。消息存 web_messages（kind: note/user/bot）。
import { and, desc, eq, or } from "drizzle-orm";
import { matches, profiles, webMessages } from "../../db/schema";
import { ensureTable, getDb } from "../queries/connection";
import { isoWeekKey } from "./enroll";
import { cstDayKey, noteDayOpen } from "./smsMatch";
import { screenText } from "./safety";
import { chat } from "./llm";
import { MATCHMAKER_SYSTEM } from "./matchmaker";
import { setPoolState, chatFactsForMatching, participatesThisWeek } from "./botStore";
import { phaseOf } from "./weekly";
import { retentionStatus } from "./retention";
import { meetingNoteWindowOpen, noteAccess, selectVisibleMatch, slotDow, slotHours } from "../domain/matching/rules";
import type { NoteMatch } from "../domain/matching/rules";

// 保留原模块导出，既有渠道代码可逐步迁移到 domain，而不改变调用行为。
export { meetingNoteWindowOpen, noteAccess, slotDow, slotHours };

export const NOTE_TEXT = {
  quotaUsed: "今天的小纸条额度用完啦，明天再来",
  closed: "小纸条一般在周三到周五开放；约好见面后，会在约定见面时间的前后半小时额外开放。",
  blocked: "这句话我不好递出去，换一句礼貌点的吧。",
  contactBlocked: "联系方式先别急着换哦～见了面有的是机会加！",
  noMatch: "本周还没有匹配对象。",
} as const;

type ProfileRow = typeof profiles.$inferSelect;

export function maskedCard(p: ProfileRow) {
  return {
    birthYear: p.birthYear,
    city: p.city,
    job: p.job,
    height: p.height,
    mbti: p.mbti,
    intro: p.intro,
    expectation: p.expectation,
    value: p.value,
  };
}

/** 我本周的进行中的配对（已发送及以后的状态）。
 *  普通配对周三晚上才空投：周一、周二（含模拟周二）仍当作「本周还没配对」。
 *  唯一例外是双方明确选择保留上周同桌：双向确认后直接可见，不再等周三或管理员确认。
 *  普通配对仍须由管理员「确认发送」、状态离开 pending_send 后才可见。 */
export async function myActiveMatch(profile: { id: number; simDate: string | null }) {
  await ensureTable();
  const db = getDb();
  const rows = await db
    .select()
    .from(matches)
    .where(
      and(
        eq(matches.weekKey, isoWeekKey()),
        or(eq(matches.manProfileId, profile.id), eq(matches.womanProfileId, profile.id)),
      ),
    )
    .orderBy(desc(matches.id));
  const match = selectVisibleMatch(rows, effectiveNow(profile));
  // 周五没见结果就进入周末：还没表态的人自动视为不见面。
  // 异地配对不走见面确认，看的是交换微信表态（wechat_man/woman_reply），两者任一完整都算已表态。
  if (match && ["sent", "chatting"].includes(match.state)) {
    const dow = simDow(profile) ?? new Date(Date.now() + 8 * 3600 * 1000).getUTCDay();
    const noReplyYet = (!match.manReply || !match.womanReply) && (!match.wechatManReply || !match.wechatWomanReply);
    if ([6, 0].includes(dow) && noReplyYet) {
      await db.update(matches).set({ state: "declined" }).where(eq(matches.id, match.id));
      match.state = "declined";
    }
  }
  return match;
}

/** 异地配对判定（纯函数）：双方城市都填了且不同，且双方对异地都持开放态度（「接受」或「看情况」）。
 *  异地配对周五不走选时间地点流程，改为「是否交换微信」。 */
export function isLongDistancePair(
  a: { city: string | null; acceptDistance: string | null },
  b: { city: string | null; acceptDistance: string | null },
): boolean {
  const LD_OK = new Set(["接受", "看情况"]);
  const cityA = (a.city ?? "").trim();
  const cityB = (b.city ?? "").trim();
  return Boolean(cityA && cityB && cityA !== cityB && LD_OK.has(a.acceptDistance ?? "") && LD_OK.has(b.acceptDistance ?? ""));
}

/** 异地配对专用：周五「是否交换微信」表态。
 *  双方都愿意 → 丘比特把微信号（缺失时回退手机号）发进对方信箱，配对进入 confirmed（周一二正常回访）；
 *  任一方不愿意 → declined（本周结束）。双方同意之前绝不泄露任何联系方式。 */
export async function exchangeWechat(profile: ProfileRow, accept: boolean) {
  const match = await myActiveMatch(profile);
  if (!match) return { ok: false as const, error: "本周还没有匹配对象" };
  if (!["sent", "chatting", "confirmed"].includes(match.state)) return { ok: false as const, error: "当前状态不能操作" };
  await ensureTable();
  const db = getDb();
  const partnerId = match.manProfileId === profile.id ? match.womanProfileId : match.manProfileId;
  const [partner] = await db.select().from(profiles).where(eq(profiles.id, partnerId));
  if (!partner || !isLongDistancePair(profile, partner)) return { ok: false as const, error: "你们在同一城市，直接约见面吧" };
  const isMan = match.manProfileId === profile.id;
  const reply = accept ? "yes" : "no";
  const wechatManReply = isMan ? reply : match.wechatManReply;
  const wechatWomanReply = isMan ? match.wechatWomanReply : reply;
  const patch: Record<string, unknown> = { wechatManReply, wechatWomanReply };
  let exchanged = false;
  if (wechatManReply === "no" || wechatWomanReply === "no") {
    patch.state = "declined";
  } else if (wechatManReply === "yes" && wechatWomanReply === "yes" && !match.wechatExchangedAt) {
    patch.state = "confirmed";
    patch.wechatExchangedAt = new Date();
    exchanged = true;
  }
  await db.update(matches).set(patch).where(eq(matches.id, match.id));
  if (exchanged) {
    // 双方微信号互发（缺微信号回退手机号）；sim 标记跟随接收方各自的模拟态
    const { notifyUser, NOTIFY_TEXT } = await import("./notify");
    const manP = isMan ? profile : partner;
    const womanP = isMan ? partner : profile;
    const contactOf = (p: ProfileRow) => p.wechat?.trim() || p.phone?.trim() || "（TA 还没留联系方式，请联系管理员）";
    await notifyUser(manP.id, NOTIFY_TEXT.wechatReady(contactOf(womanP)), undefined, cstDayKey(effectiveNow(manP)), Boolean(manP.simDate));
    await notifyUser(womanP.id, NOTIFY_TEXT.wechatReady(contactOf(manP)), undefined, cstDayKey(effectiveNow(womanP)), Boolean(womanP.simDate));
  }
  return { ok: true as const, exchanged, state: (patch.state as string | undefined) ?? match.state };
}

export function buildMatchTimeline(now: Date, match: NoteMatch | null, unmatchedNotice: boolean) {
  const cst = new Date(now.getTime() + 8 * 3600 * 1000);
  const dow = cst.getUTCDay();
  const currentStage = dow === 1 || dow === 2 ? 0 : dow === 3 || dow === 4 ? 1 : dow === 5 ? 2 : 3;
  const titles = ["回访与确认本周安排", "认识本周同桌", "确认见面与地点", "周末见面"];
  const ranges = ["周一 · 周二", "周三 · 周四", "周五", "周六 · 周日"];
  let currentText = "回访上周约会，并确认是否参加本周匹配；有上周同桌时，也可以选择保留。";
  let action: "date" | "chat" | "review" | null = "review";
  if (currentStage === 1) {
    currentText = match ? "同桌已经送达，可以递小纸条、慢慢认识彼此。" : unmatchedNotice ? "本周没有合适的约会对象，欢迎下周继续参与。" : "配对结果还没送达，请稍后再来看看。";
    action = match ? "chat" : null;
  } else if (currentStage === 2) {
    if (!match) {
      currentText = unmatchedNotice ? "本周没有合适的约会对象，欢迎下周继续参与。" : "本周没有已送达的配对。";
      action = null;
    } else if (match.state === "dating" && match.dateMerchantId != null) {
      currentText = "见面时间和地点都已确定，可以不限量递小纸条沟通细节。";
      action = "chat";
    } else if (match.state === "confirmed") {
      currentText = "双方都愿意见面，现在去信箱确定时间和地点。";
      action = "chat";
    } else if (match.state === "declined") {
      currentText = "本周不安排见面，按自己的节奏来就好。";
      action = null;
    } else {
      currentText = "今天可以告诉丘比特：这周想不想和 TA 见面。";
      action = "chat";
    }
  } else if (currentStage === 3) {
    currentText = match?.state === "dating" ? "按约定见面吧；需要确认细节时，可以继续递小纸条。" : "本周已进入周末；约会回访将在周一、周二开放。";
    action = match?.state === "dating" ? "chat" : null;
  }
  return {
    serverDate: `${cst.getUTCFullYear()}-${String(cst.getUTCMonth() + 1).padStart(2, "0")}-${String(cst.getUTCDate()).padStart(2, "0")}`,
    currentStage,
    currentText,
    action,
    secondaryAction: currentStage === 0 ? "date" as const : null,
    steps: titles.map((title, index) => ({ title, range: ranges[index], status: index < currentStage ? "done" as const : index === currentStage ? "current" as const : "upcoming" as const })),
  };
}

export async function noteQuotaLeft(profile: { id: number; simDate: string | null }): Promise<number> {
  await ensureTable();
  const db = getDb();
  const rows = await db
    .select()
    .from(webMessages)
    .where(and(eq(webMessages.fromProfileId, profile.id), eq(webMessages.kind, "note"), eq(webMessages.dayKey, cstDayKey(effectiveNow(profile)))));
  return Math.max(0, 1 - rows.length);
}

export async function sendNote(profile: { id: number; simDate: string | null }, text: string) {
  const now = effectiveNow(profile);
  const match = await myActiveMatch(profile);
  if (!match) return { ok: false as const, error: NOTE_TEXT.noMatch };
  const access = noteAccess(match, now);
  if (!access.noteOpen) return { ok: false as const, error: NOTE_TEXT.closed };
  if (!access.unlimitedNotes && (await noteQuotaLeft(profile)) <= 0) return { ok: false as const, error: NOTE_TEXT.quotaUsed };
  const screened = await screenText(text);
  if (!screened.ok) return { ok: false as const, error: screened.reason === "包含联系方式" ? NOTE_TEXT.contactBlocked : NOTE_TEXT.blocked };
  const partnerId = match.manProfileId === profile.id ? match.womanProfileId : match.manProfileId;
  await ensureTable();
  const db = getDb();
  await db.insert(webMessages).values({ fromProfileId: profile.id, toProfileId: partnerId, kind: "note", content: text.trim(), dayKey: cstDayKey(now), sim: profile.simDate ? 1 : 0 });
  // 给对方推一条信箱通知（丘比特聊天框可见 + 未读徽标）
  const { notifyUser, NOTIFY_TEXT } = await import("./notify");
  await notifyUser(partnerId, NOTIFY_TEXT.note, undefined, cstDayKey(now), Boolean(profile.simDate));
  return { ok: true as const };
}

export async function noteHistory(profile: ProfileRow) {
  const match = await myActiveMatch(profile);
  const sim = profile.simDate ? { date: profile.simDate, label: simLabel(profile), dow: simDow(profile) } : null;
  const now = effectiveNow(profile);
  const access = match ? noteAccess(match, now) : { noteOpen: noteDayOpen(now), meetingOpen: false, unlimitedNotes: false, unlimitedReason: null };
  const { noteOpen, meetingOpen, unlimitedNotes, unlimitedReason } = access;
  const retainLast = await retentionStatus(profile, now);
  if (!match) {
    // 轮空通知：参加了本周匹配、本周配对已经发放（至少一对达到 sent）、但自己没有进入任何可见配对
    // → 前端在「本周同桌的TA」页展示「本周没有合适的约会对象」的说明。
    // 周一/周二（回访相位）本周配对还没空投，不判定轮空。
    let unmatchedNotice = false;
    if (phaseOf(now) !== "feedback" && participatesThisWeek(profile.datePrefs)) {
      await ensureTable();
      const db = getDb();
      const weekRows = await db
        .select({ id: matches.id, state: matches.state, manProfileId: matches.manProfileId, womanProfileId: matches.womanProfileId })
        .from(matches)
        .where(eq(matches.weekKey, isoWeekKey()));
      const VISIBLE = ["sent", "chatting", "confirmed", "dating", "declined", "done"];
      const distributed = weekRows.some((r) => VISIBLE.includes(r.state));
      // 「我有没有被配上」看全部非 cancelled 行（含 pending_send）：
      // 管理员还没点「确认发送」的配对只是没发放，不是轮空——不能误报
      const mine = weekRows.some((r) => r.state !== "cancelled" && (r.manProfileId === profile.id || r.womanProfileId === profile.id));
      unmatchedNotice = distributed && !mine;
    }
    return {
      match: null, partner: null, notes: [], blessingForMe: null, quotaLeft: await noteQuotaLeft(profile), sim,
      noteOpen, meetingOpen: false, unlimitedNotes, unlimitedReason, unmatchedNotice, retainLast,
      timeline: buildMatchTimeline(now, null, unmatchedNotice),
    };
  }
  await ensureTable();
  const db = getDb();
  const partnerId = match.manProfileId === profile.id ? match.womanProfileId : match.manProfileId;
  const [partner] = await db.select().from(profiles).where(eq(profiles.id, partnerId));

  // 推荐语缺失时后台异步补生成：生产与模拟同样兜底（确认发送时也会补一次，这里再兜一层；
  // 生成结果落库后只生成一次，blessing.ts 内有并发去重）。绝不阻塞本接口——DeepSeek 慢时会把页面拖超时。
  const isMan = match.manProfileId === profile.id;
  let blessingForMe = isMan ? match.blessingMan : match.blessingWoman;
  if (!blessingForMe) {
    void import("./blessing")
      .then((m) => m.generateBlessing(match.id))
      .catch((err) => console.error("[sim] blessing:", err));
  }

  const rows = await db
    .select()
    .from(webMessages)
    .where(
      and(
        eq(webMessages.kind, "note"),
        // 正式链接看不到灰度模拟期间产生的纸条；模拟态下照常全量可见
        ...(profile.simDate ? [] : [eq(webMessages.sim, 0)]),
        or(
          and(eq(webMessages.fromProfileId, profile.id), eq(webMessages.toProfileId, partnerId)),
          and(eq(webMessages.fromProfileId, partnerId), eq(webMessages.toProfileId, profile.id)),
        ),
      ),
    )
    .orderBy(webMessages.id);
  const { listPhotos } = await import("./photos");
  const partnerPhotos = partner ? await listPhotos(partner.id) : [];
  // 对方的爱情人格四字母：取该 session 最新一次测验结果
  let partnerTypeCode: string | null = null;
  if (partner) {
    const { responsesV3 } = await import("../../db/schema");
    const quizRows = await db.select().from(responsesV3).where(eq(responsesV3.sessionId, partner.sessionId));
    partnerTypeCode = quizRows.sort((a, b) => b.id - a.id)[0]?.typeCode ?? null;
  }
  // 异地配对判定：异地配对周五不走选时间地点流程，改为「是否交换微信」卡片
  const longDistance = partner ? isLongDistancePair(profile, partner) : false;
  return {
    match: {
      id: match.id,
      weekKey: match.weekKey,
      state: match.state,
      reason: match.reason,
      myReply: isMan ? match.manReply : match.womanReply,
      partnerReply: isMan ? match.womanReply : match.manReply,
      longDistance,
      // 交换微信表态（异地配对专用）：my=我是否愿意，partner=TA 是否愿意，exchanged=双方微信号是否已互发
      wechatMyReply: isMan ? match.wechatManReply : match.wechatWomanReply,
      wechatPartnerReply: isMan ? match.wechatWomanReply : match.wechatManReply,
      wechatExchanged: Boolean(match.wechatExchangedAt),
    },
    partner: partner ? { ...maskedCard(partner), gender: partner.gender, typeCode: partnerTypeCode, photos: partnerPhotos } : null,
    notes: rows.map((r) => ({ id: r.id, fromMe: r.fromProfileId === profile.id, content: r.content, createdAt: r.createdAt })),
    blessingForMe,
    quotaLeft: await noteQuotaLeft(profile),
    sim,
    noteOpen,
    meetingOpen,
    unlimitedNotes,
    unlimitedReason,
    unmatchedNotice: false,
    retainLast,
    timeline: buildMatchTimeline(now, match, false),
  };
}

// ===== 模拟器（灰度内测）：每人一个 sim_date，全流程按模拟日期推进 =====
export function effectiveNow(profile: { simDate: string | null }): Date {
  return profile.simDate ? new Date(`${profile.simDate}T12:00:00+08:00`) : new Date();
}

export function simDow(profile: { simDate: string | null }): number | null {
  return profile.simDate ? effectiveNow(profile).getUTCDay() : null;
}

const DOW_NAME = ["周日", "周一", "周二", "周三", "周四", "周五", "周六"];
export function simLabel(profile: { simDate: string | null }): string | null {
  const d = simDow(profile);
  return d === null ? null : DOW_NAME[d];
}

// ===== 月老网页对话 =====
export async function botHistoryWeb(profile: { id: number; simDate?: string | null }) {
  await ensureTable();
  const rows = await getDb()
    .select()
    .from(webMessages)
    .where(
      and(
        eq(webMessages.fromProfileId, profile.id),
        or(eq(webMessages.kind, "user"), eq(webMessages.kind, "bot")),
        // 正式链接不展示灰度模拟期间产生的对话/通知；模拟态下照常全量可见
        ...(profile.simDate ? [] : [eq(webMessages.sim, 0)]),
      ),
    )
    .orderBy(desc(webMessages.id))
    .limit(40);
  return rows.reverse().map((r) => ({ id: r.id, fromMe: r.kind === "user", content: r.content ?? "", createdAt: r.createdAt }));
}

async function logWeb(profileId: number, kind: "user" | "bot", content: string, sim = false) {
  await getDb().insert(webMessages).values({ fromProfileId: profileId, toProfileId: null, kind, content, sim: sim ? 1 : 0 });
}

export async function botChatWeb(profile: ProfileRow, text: string) {
  await ensureTable();
  const profileId = profile.id;
  const sim = Boolean(profile.simDate);
  await logWeb(profileId, "user", text, sim);
  const facts = profile.chatFacts ? chatFactsForMatching(profile.chatFacts) : null;
  const history = (await botHistoryWeb(profile)).slice(-12);
  const messages = [
    {
      role: "system" as const,
      content:
        MATCHMAKER_SYSTEM +
        (facts?.text ? `\n已知TA的择偶需求与反馈：${facts.text}` : "") +
        "\n这是网页版对话，不是微信。",
    },
    ...history.map((m) => ({ role: (m.fromMe ? "user" : "assistant") as "user" | "assistant", content: m.content })),
    { role: "user" as const, content: text },
  ];
  let reply: string | null = null;
  try {
    reply = await chat(messages);
  } catch (err) {
    console.error("[webchat] llm failed:", err);
    reply = "（月老这会儿有点忙，等下再聊～）";
  }
  await logWeb(profileId, "bot", reply, sim);

  // 异步抽取择偶需求，沉淀到 profiles.chat_facts（与企微通道共用一处）
  void (async () => {
    const { extractRequirements } = await import("./requirements");
    const reqs = await extractRequirements(history.map((m) => ({ role: m.fromMe ? "user" : "assistant", content: m.content })));
    if (reqs && Object.keys(reqs).length > 0) {
      const existing = profile.chatFacts ? (JSON.parse(profile.chatFacts) as Record<string, unknown>) : {};
      existing.preferences = { ...((existing.preferences as Record<string, unknown>) ?? {}), ...reqs };
      existing.updatedAt = new Date().toISOString();
      await getDb().update(profiles).set({ chatFacts: JSON.stringify(existing) }).where(eq(profiles.id, profileId));
    }
  })().catch((err) => console.error("[webchat] extract:", err));

  return { reply };
}

// ===== 周一周二回访（网页版：星级 + 改进意见） =====
export async function webFeedback(profile: { id: number; simDate: string | null }, fb: { score: number; suggestion?: string }) {
  if (phaseOf(effectiveNow(profile)) !== "feedback") return { ok: false as const, error: "回访只在周一、周二开放。" };
  await ensureTable();
  const db = getDb();
  // 回访对象 = 上周末刚结束的那一轮配对。只要配对真的发到了用户手上（非 pending_send）
  // 就允许回访——很多对是线下自行敲定见面的，没走网页上的周五确认/邀请流程，
  // 周六调度器会把他们轮空（cancelled），但他们同样见了面、需要填回访。
  // 取最近一条已发出的配对（周一二时本周配对尚未生成，天然就是上一轮）。
  const rows = await db
    .select()
    .from(matches)
    .where(or(eq(matches.manProfileId, profile.id), eq(matches.womanProfileId, profile.id)))
    .orderBy(desc(matches.weekKey), desc(matches.id));
  const match = rows.find((r) => r.state !== "pending_send");
  if (!match) return { ok: false as const, error: "上周没有你的配对记录，没什么可回访的。" };
  // cancelled 保持 cancelled：它影响「配对过不再重复匹配」的口径，不能翻成 done；
  // confirmed/dating/done 回访后归一到 done
  const closeable = match.state === "confirmed" || match.state === "dating" || match.state === "done";
  await db
    .update(matches)
    .set({
      score: fb.score,
      feedbackNote: fb.suggestion?.trim() || null,
      feedbackBy: profile.id,
      ...(closeable ? { state: "done" as const } : {}),
    })
    .where(eq(matches.id, match.id));
  // 回访内容沉淀进双方画像（与企微通道同一处）
  const line = `回访（网页）：评分 ${fb.score}${fb.suggestion?.trim() ? `，改进意见：${fb.suggestion.trim()}` : ""}`;
  const { appendChatFeedback } = await import("./botStore");
  await appendChatFeedback(match.manProfileId, line);
  await appendChatFeedback(match.womanProfileId, line);
  if (fb.score <= 2) await setPoolState(profile.id, "review");
  return { ok: true as const };
}

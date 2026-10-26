// 空投发送：管理员确认后，用短信把本周对象发给双方。不走微信客服。
import { eq } from "drizzle-orm";
import { matches, profiles } from "../../db/schema";
import { ensureTable, getDb } from "../queries/connection";
import { logCron } from "./botStore";
import { sendNotifySms } from "./sms";
import { wednesdayAirdropSms } from "./smsMatch";

export async function sendAirdrop(matchId: number): Promise<{ sent: number; total: number; details: string[] }> {
  await ensureTable();
  const db = getDb();
  const [match] = await db.select().from(matches).where(eq(matches.id, matchId));
  if (!match) throw new Error("配对不存在");
  // sent 状态允许重发：上次短信可能有失败明细，管理员再次确认即补发
  if (match.state !== "pending_send" && match.state !== "sent") throw new Error(`当前状态（${match.state}）不可发送`);

  const [man] = await db.select().from(profiles).where(eq(profiles.id, match.manProfileId));
  const [woman] = await db.select().from(profiles).where(eq(profiles.id, match.womanProfileId));
  if (!man || !woman) throw new Error("报名资料缺失");

  const texts = buildAirdropTexts(match, man, woman);
  let sent = 0;
  const details: string[] = [];
  for (const t of texts) {
    if (!t.to) {
      details.push(`${t.name}：没有手机号，发不了`);
      continue;
    }
    const ok = await sendNotifySms(t.to, t.text);
    if (ok) {
      sent++;
      details.push(`${t.name}：已发送`);
    } else {
      details.push(`${t.name}：未发送（短信服务未配置或发送失败）`);
    }
  }

  // 「确认发送」即对用户可见：① 配对状态转 sent（/me「本周同桌的TA」出现对方资料）；
  // ② 双方信箱收到丘比特消息。这两条是主通道，不依赖短信；
  // 短信只是额外提醒，未配置或失败不阻断，已发送的对可再次点击补发
  if (match.state === "pending_send") {
    await db.update(matches).set({ state: "sent" }).where(eq(matches.id, matchId));
    const { notifyUser, NOTIFY_TEXT } = await import("./notify");
    await notifyUser(man.id, NOTIFY_TEXT.matchReady(airdropCard(woman)));
    await notifyUser(woman.id, NOTIFY_TEXT.matchReady(airdropCard(man)));
    // 推荐语还没生成的后台异步补上（LLM 较慢，绝不阻塞确认发送；/me 周三周四要展示它）
    if (!match.blessingMan || !match.blessingWoman) {
      void import("./blessing")
        .then((m) => m.generateBlessing(matchId))
        .catch((err) => console.error("[airdrop] blessing:", err));
    }
  }
  await logCron("airdrop.sms", { matchId, sent, details });
  return { sent, total: 2, details };
}

/** 预览将要发送的短信内容（不真正发送），并告知短信服务是否已配置 */
export async function previewAirdrop(matchId: number): Promise<{ smsConfigured: boolean; texts: { name: string; phone: string; text: string }[] }> {
  await ensureTable();
  const db = getDb();
  const [match] = await db.select().from(matches).where(eq(matches.id, matchId));
  if (!match) throw new Error("配对不存在");
  const [man] = await db.select().from(profiles).where(eq(profiles.id, match.manProfileId));
  const [woman] = await db.select().from(profiles).where(eq(profiles.id, match.womanProfileId));
  if (!man || !woman) throw new Error("报名资料缺失");
  const { smsConfigured } = await import("./env");
  const texts = buildAirdropTexts(match, man, woman).map((t) => ({ name: t.name, phone: t.to || "（没有手机号）", text: t.text }));
  return { smsConfigured: smsConfigured(), texts };
}

/** 对方资料的一句话卡片（出生年/城市/职业/身高/MBTI，不含姓名），短信与网页通知共用 */
function airdropCard(p: typeof profiles.$inferSelect) {
  return [
    p.birthYear != null ? `${p.birthYear} 年生` : null,
    p.city,
    p.job || null,
    p.height ? `身高 ${p.height}cm` : null,
    p.mbti ? `MBTI ${p.mbti}` : null,
  ]
    .filter(Boolean)
    .join("，");
}

function buildAirdropTexts(match: typeof matches.$inferSelect, man: typeof profiles.$inferSelect, woman: typeof profiles.$inferSelect) {
  const reason = match.reason ?? "组织者人工精选";
  return [
    { name: man.name, to: man.phone, text: wednesdayAirdropSms(`${airdropCard(woman)}。推荐理由：${reason}`) },
    { name: woman.name, to: woman.phone, text: wednesdayAirdropSms(`${airdropCard(man)}。推荐理由：${reason}`) },
  ];
}

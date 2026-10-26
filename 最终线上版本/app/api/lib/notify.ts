// 「我的信箱」通知系统：系统事件 → 丘比特聊天框推送一条通知（notify=1），
// 未读数以红色徽标显示在「我的信箱」tab 上。
// 触发分两类：即时事件（小纸条/约会邀请/邀请被拒）写库即发；
// 节点提醒（周二参加提示、三四五递纸条、周五见面确认、周一二回访）在 memberNotifications 读取时懒生成，按 tag+dayKey 去重。
import { and, eq } from "drizzle-orm";
import { profiles, webMessages } from "../../db/schema";
import { ensureTable, getDb } from "../queries/connection";
import { cstDayKey } from "./smsMatch";
import { participatesThisWeek } from "./botStore";

/** 文案统一尾巴：提示到对应区域操作 */
const TAIL = "请及时在网页相应区域进行操作哦～";

export const NOTIFY_TEXT = {
  note: `💌 叮咚～TA 刚给你递了一张小纸条！说了什么甜话呢？快去「小纸条」看看吧。${TAIL}`,
  noteOpen: `☀️ 早上好呀！今天可以给本周的同桌递小纸条啦，每天一张，说点有趣的事吧～${TAIL}`,
  invite: `💘 哇哦！TA 向你发出了一个约会邀请！快去看看时间和地点合不合心意～${TAIL}`,
  inviteAccepted: `🎉 好耶！TA 接受了你的约会邀请！这周的约会就这么定啦，记得准时到哦～${TAIL}`,
  inviteRejected: `TA 婉拒了这一版约会邀请。别气馁，换个时间或地方再发一版吧～${TAIL}`,
  tuePrompt: `新的一周开始啦！🎈 本周三的约会匹配马上开始，先去打开「参加本周约会」的开关，填好想去的地点、活动和有空的时间哦～${TAIL}`,
  matchReady: (card: string) => `💘 本周的同桌出炉啦！TA 是：${card}。快去「本周同桌的TA」看看 TA 的资料，今天就可以递出第一张纸条咯～${TAIL}`,
  // 异地配对：双方都愿意交换微信后，丘比特把对方的微信号送到信箱
  wechatReady: (contact: string) => `🎉 好消息！TA 也想认识你～TA 的微信号是：${contact}。加好友时备注「同桌的TA」，聊起第一段同城之外的故事吧！${TAIL}`,
  // 异地配对：双方都想交换微信的周五提醒（替代普通配对的见面确认提醒）
  friConfirmLd: `今天周五啦！🖐️ 你和 TA 不在同一个城市，这周就不约线下见面啦——要不要交换微信，线上继续聊？快去「本周同桌的TA」做个决定吧！${TAIL}`,
  friConfirm: `今天周五啦！🖐️ 聊了几天，快去做个决定：本周想和 TA 见面吗？${TAIL}`,
  feedback: `上周的约会怎么样呀？⭐ 来「约会回访」评个星、聊聊感受吧，你的意见对我们超重要！${TAIL}`,
} as const;

/** 发一条系统通知（进丘比特聊天框，notify=1 计入未读徽标）。sim=灰度模拟期间产生，正式链接不展示、不计未读 */
export async function notifyUser(profileId: number, text: string, tag?: string, dayKey?: string, sim = false) {
  await ensureTable();
  await getDb().insert(webMessages).values({
    fromProfileId: profileId,
    toProfileId: profileId,
    kind: "bot",
    content: text,
    notify: 1,
    tag: tag ?? null,
    dayKey: dayKey ?? cstDayKey(),
    sim: sim ? 1 : 0,
  });
}

/** 未读通知数：notify=1 且晚于 notify_read_at。
 *  隔离保证：① 灰度模拟产生的消息（sim=1）在正式链接一律不计入；
 *  ② day_key 在「今天」之后的通知一律不计——那是早期模拟残留的「未来」消息
 *  （模拟态下 todayKey = 模拟当天，照常可见）。 */
export async function unreadNotificationCount(profile: { id: number; notifyReadAt: Date | null; simDate?: string | null }): Promise<number> {
  await ensureTable();
  const rows = await getDb()
    .select()
    .from(webMessages)
    .where(and(eq(webMessages.fromProfileId, profile.id), eq(webMessages.notify, 1)));
  const { effectiveNow } = await import("./webMember");
  const todayKey = cstDayKey(effectiveNow({ simDate: profile.simDate ?? null }));
  return rows.filter((r) =>
    (profile.simDate || !r.sim) &&
    (!r.dayKey || r.dayKey <= todayKey) &&
    (!profile.notifyReadAt || r.createdAt > profile.notifyReadAt),
  ).length;
}

export async function markNotificationsRead(profileId: number) {
  await ensureTable();
  await getDb().update(profiles).set({ notifyReadAt: new Date() }).where(eq(profiles.id, profileId));
}

/** 节点提醒（懒生成、幂等）：周二参加提示 / 周三四五递纸条 / 周五见面确认 / 周一二回访 */
export async function runDailyTriggers(profile: {
  id: number;
  simDate: string | null;
  datePrefs: string | null;
  notifyReadAt: Date | null;
}) {
  const { effectiveNow, myActiveMatch, simDow } = await import("./webMember");
  const now = effectiveNow(profile);
  const dow = simDow(profile) ?? new Date(Date.now() + 8 * 3600 * 1000).getUTCDay();
  const dayKey = cstDayKey(now);
  await ensureTable();
  const db = getDb();
  const sentToday = new Set(
    (
      await db
        .select({ tag: webMessages.tag })
        .from(webMessages)
        .where(and(eq(webMessages.fromProfileId, profile.id), eq(webMessages.notify, 1), eq(webMessages.dayKey, dayKey)))
    )
      .map((r) => r.tag)
      .filter((t): t is string => Boolean(t)),
  );
  const match = await myActiveMatch(profile);
  const sim = Boolean(profile.simDate);

  if (dow === 2 && !sentToday.has("tue-prompt") && !participatesThisWeek(profile.datePrefs)) {
    await notifyUser(profile.id, NOTIFY_TEXT.tuePrompt, "tue-prompt", dayKey, sim);
  }
  if ([3, 4, 5].includes(dow) && match && !sentToday.has("note-open")) {
    await notifyUser(profile.id, NOTIFY_TEXT.noteOpen, "note-open", dayKey, sim);
  }
  if (dow === 5 && match && ["sent", "chatting"].includes(match.state) && !sentToday.has("fri-confirm")) {
    // 异地配对的周五提醒是「要不要交换微信」而不是「要不要见面」：
    // 需要查双方档案的城市与异地意愿来判定（一天一次，两次查询可以接受）
    const { isLongDistancePair } = await import("./webMember");
    const [manP] = await db.select().from(profiles).where(eq(profiles.id, match.manProfileId));
    const [womanP] = await db.select().from(profiles).where(eq(profiles.id, match.womanProfileId));
    const ld = Boolean(manP && womanP && isLongDistancePair(manP, womanP));
    const isMan = match.manProfileId === profile.id;
    const myReply = ld ? (isMan ? match.wechatManReply : match.wechatWomanReply) : (isMan ? match.manReply : match.womanReply);
    if (!myReply) await notifyUser(profile.id, ld ? NOTIFY_TEXT.friConfirmLd : NOTIFY_TEXT.friConfirm, "fri-confirm", dayKey, sim);
  }
  if ([1, 2].includes(dow) && match && ["dating", "confirmed"].includes(match.state) && !sentToday.has("feedback")) {
    await notifyUser(profile.id, NOTIFY_TEXT.feedback, "feedback", dayKey, sim);
  }
}

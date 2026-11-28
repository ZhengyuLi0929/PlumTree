// 配对领域的确定性规则。这里只放纯判断，不读写数据库、不调用消息或 AI。
// 网页、企业微信与调度任务应共用这些规则，避免各渠道出现不同的时间或可见性语义。
import { noteDayOpen } from "../../lib/smsMatch";
import { RETAINED_MATCH_REASON } from "../../lib/retention";
import { phaseOf } from "../../lib/weekly";

export type MatchVisibilityRow = {
  state: string;
  reason: string | null;
};

/** 从按 id 倒序排列的本周配对中选出当前对用户可见的一条。
 *  普通配对在回访阶段仍隐藏；双方明确保留上周同桌是唯一例外。 */
export function selectVisibleMatch<T extends MatchVisibilityRow>(rows: T[], now: Date): T | undefined {
  const visible = rows.find((row) => ["sent", "chatting", "confirmed", "dating", "declined"].includes(row.state));
  return phaseOf(now) === "feedback" && visible?.reason !== RETAINED_MATCH_REASON ? undefined : visible;
}

/** 约会时间段 → [开始小时, 结束小时]（24 = 到半夜）。解析不出返回 null。 */
export function slotHours(slot: string | null | undefined): [number, number] | null {
  if (!slot) return null;
  const range = slot.match(/(\d{1,2})\s*-\s*(\d{1,2})/);
  if (range) return [Number(range[1]), Number(range[2])];
  const open = slot.match(/(\d{1,2})\s*点?\s*以后/);
  if (open) return [Number(open[1]), 24];
  return null;
}

/** 时间段里指定的星期几：「周六…」→ 6，「周日…」→ 0；没写（旧标签）→ null（周末两天都算）。 */
export function slotDow(slot: string | null | undefined): number | null {
  if (!slot) return null;
  if (slot.includes("周六")) return 6;
  if (slot.includes("周日")) return 0;
  return null;
}

/** 双方敲定见面后：约定时间前后 30 分钟（共 1 小时）小纸条不限量开放。
 *  有具体时间（如 18:30）就以它为中心：18:00–19:00；没有则退回旧逻辑（时段起止 ±30 分钟）。
 *  时段带「周六/周日」的只在对应当天开放；旧标签（没写哪天）周末两天都开放。 */
export function meetingNoteWindowOpen(
  match: { state: string; dateTimeSlot: string | null; dateTimeSpecific?: string | null },
  now: Date,
): boolean {
  if (match.state !== "dating" || !match.dateTimeSlot) return false;
  const cst = new Date(now.getTime() + 8 * 3600 * 1000);
  const dow = cst.getUTCDay();
  const want = slotDow(match.dateTimeSlot);
  if (want !== null) {
    if (dow !== want) return false;
  } else if (dow !== 6 && dow !== 0) {
    return false; // 约会只可能发生在周末
  }
  const t = cst.getUTCHours() + cst.getUTCMinutes() / 60;
  // 优先用双方敲定的具体时间：前后各 30 分钟（如 18:30 → 18:00–19:00）
  const specific = match.dateTimeSpecific?.match(/^(\d{1,2}):(\d{2})$/);
  if (specific) {
    const t0 = Number(specific[1]) + Number(specific[2]) / 60;
    return t >= t0 - 0.5 && t <= t0 + 0.5;
  }
  const hours = slotHours(match.dateTimeSlot);
  if (!hours) return false;
  return t >= hours[0] - 0.5 && t <= Math.min(hours[1] + 0.5, 24);
}

export type NoteMatch = {
  state: string;
  reason: string | null;
  manReply: string | null;
  womanReply: string | null;
  dateMerchantId: number | null;
  dateTimeSlot: string | null;
  dateTimeSpecific?: string | null;
};

/** 小纸条开放与限量统一由服务端判定：保留同桌、地点定案、见面窗口都可不限量。 */
export function noteAccess(match: NoteMatch, now: Date) {
  const meetingOpen = meetingNoteWindowOpen(match, now);
  const replies = [match.manReply, match.womanReply];
  const locationAgreed = match.state === "dating" && match.dateMerchantId != null && replies.every((r) => r === "yes" || r === "maybe");
  const retained = match.reason === RETAINED_MATCH_REASON;
  const unlimitedNotes = meetingOpen || locationAgreed || retained;
  return {
    noteOpen: noteDayOpen(now) || unlimitedNotes,
    meetingOpen,
    unlimitedNotes,
    unlimitedReason: retained ? "retained" as const : locationAgreed ? "location" as const : meetingOpen ? "meeting" as const : null,
  };
}

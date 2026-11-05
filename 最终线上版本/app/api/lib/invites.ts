// 约会邀请：周五确认后，双方基于偏好推荐商家 + 时间交集，可互发邀请/反邀请，
// 首个被接受的邀请锁定（其余 pending 自动作废）。
import { and, desc, eq } from "drizzle-orm";
import { dateInvites, matches, merchants, profiles } from "../../db/schema";
import { ensureTable, getDb } from "../queries/connection";
import { myActiveMatch, simDow, slotHours, isLongDistancePair } from "./webMember";

type ProfileRow = typeof profiles.$inferSelect;

export type Prefs = {
  participate?: boolean;
  locations?: string[];
  activities?: string[];
  times?: string[];
  customLocation?: string;
  customActivity?: string;
};

export function parsePrefs(raw: string | null): Prefs {
  if (!raw) return {};
  try {
    return JSON.parse(raw) as Prefs;
  } catch {
    return {};
  }
}

// 时间段：周六、周日各四档，共八个选项；具体几点钟由匹配成功的两人自行商定
export const ALL_TIMES = [
  "周六上午（9-11）", "周六午饭时间（11-15）", "周六下午（15-17）", "周六晚饭时间（17以后）",
  "周日上午（9-11）", "周日午饭时间（11-15）", "周日下午（15-17）", "周日晚饭时间（17以后）",
];

/** 双方都没填时间 → 全开；交集为空 → 全开并提示 */
export function timeSlotsFor(mine: Prefs, theirs: Prefs) {
  const m = mine.times ?? [];
  const t = theirs.times ?? [];
  if (m.length === 0 || t.length === 0) return { slots: ALL_TIMES, noOverlap: false };
  const inter = m.filter((x) => t.includes(x));
  return inter.length ? { slots: inter, noOverlap: false } : { slots: ALL_TIMES, noOverlap: true };
}

/** 商家推荐：双方都选的商圈/类别排前，单方选中次之 */
export function recommendMerchants(mine: Prefs, theirs: Prefs, rows: (typeof merchants.$inferSelect)[]) {
  const myLoc = new Set(mine.locations ?? []);
  const myAct = new Set(mine.activities ?? []);
  const thLoc = new Set(theirs.locations ?? []);
  const thAct = new Set(theirs.activities ?? []);
  return rows
    .filter((r) => r.status === "active" && r.area && r.category)
    .map((r) => {
      let score = 0;
      if (myLoc.has(r.area!) && thLoc.has(r.area!)) score += 3;
      else if (myLoc.has(r.area!) || thLoc.has(r.area!)) score += 1;
      if (myAct.has(r.category!) && thAct.has(r.category!)) score += 3;
      else if (myAct.has(r.category!) || thAct.has(r.category!)) score += 1;
      return { ...r, fit: score };
    })
    .sort((a, b) => b.fit - a.fit);
}

export async function dateOptions(profile: ProfileRow) {
  // 模拟器里周五及以后（dow 5/6/0）才开放约会安排
  if (profile.simDate && ![5, 6, 0].includes(simDow(profile)!)) {
    return { ok: false as const, error: "周五确认见面之后，就可以来约时间地点啦" };
  }
  const match = await myActiveMatch(profile);
  if (!match || !["confirmed", "dating"].includes(match.state)) {
    return { ok: false as const, error: "双方都确认见面之后，就可以来约时间地点啦" };
  }
  await ensureTable();
  const db = getDb();
  const partnerId = match.manProfileId === profile.id ? match.womanProfileId : match.manProfileId;
  const [me] = await db.select().from(profiles).where(eq(profiles.id, profile.id));
  const [them] = await db.select().from(profiles).where(eq(profiles.id, partnerId));
  // 异地配对不走选时间地点流程（周五改为「是否交换微信」卡片），服务端兜底拦截
  if (me && them && isLongDistancePair(me, them)) {
    return { ok: false as const, error: "你们不在同一个城市，这周改为线上交换微信，不用选时间地点啦" };
  }
  const mine = parsePrefs(me?.datePrefs ?? null);
  const theirs = parsePrefs(them?.datePrefs ?? null);
  const allMerchants = await db.select().from(merchants);
  // 定案商户直接查库（自定义地点不在推荐列表里，靠名字兜底会丢）
  let lockedMerchantName: string | null = null;
  let lockedMerchantAddress: string | null = null;
  if (match.dateMerchantId != null) {
    const [lm] = await db.select().from(merchants).where(eq(merchants.id, match.dateMerchantId));
    lockedMerchantName = lm?.name ?? null;
    lockedMerchantAddress = lm?.address ?? null;
  }
  return {
    ok: true as const,
    matchId: match.id,
    locked: match.dateMerchantId != null
      ? {
          merchantId: match.dateMerchantId,
          timeSlot: match.dateTimeSlot,
          specificTime: match.dateTimeSpecific ?? null,
          signal: match.dateSignal ?? null,
          merchantName: lockedMerchantName,
          merchantAddress: lockedMerchantAddress,
        }
      : null,
    merchants: recommendMerchants(mine, theirs, allMerchants),
    time: timeSlotsFor(mine, theirs),
  };
}

/** 校验具体时间：HH:MM（整点或半点），且落在所选时段的小时范围内 */
export function specificTimeValid(timeSlot: string, specificTime: string): boolean {
  const m = specificTime.match(/^([01]\d|2[0-3]):(00|30)$/);
  if (!m) return false;
  const t = Number(m[1]) + Number(m[2]) / 60;
  const hours = slotHours(timeSlot);
  if (!hours) return true; // 时段解析不出（旧标签）就不强限
  return t >= hours[0] && t < hours[1];
}

export async function sendInvite(
  profile: ProfileRow,
  merchantId: number | null,
  timeSlot: string,
  customPlace?: string,
  specificTime?: string,
  signal?: string,
) {
  if (profile.simDate && ![5, 6, 0].includes(simDow(profile)!)) {
    return { ok: false as const, error: "周五确认见面之后才能发邀请" };
  }
  const match = await myActiveMatch(profile);
  if (!match || !["confirmed", "dating"].includes(match.state)) {
    return { ok: false as const, error: "双方都确认见面之后才能发邀请" };
  }
  if (match.dateMerchantId != null) return { ok: false as const, error: "这周的约会已经定下来了" };
  await ensureTable();
  const db = getDb();
  // 异地配对不走选时间地点流程（周五改为交换微信），服务端兜底拦截
  const partnerIdForLd = match.manProfileId === profile.id ? match.womanProfileId : match.manProfileId;
  const [meLd] = await db.select().from(profiles).where(eq(profiles.id, profile.id));
  const [themLd] = await db.select().from(profiles).where(eq(profiles.id, partnerIdForLd));
  if (meLd && themLd && isLongDistancePair(meLd, themLd)) {
    return { ok: false as const, error: "你们不在同一个城市，这周改为线上交换微信，不用约线下见面啦" };
  }
  if (!specificTime || !specificTimeValid(timeSlot, specificTime)) {
    return { ok: false as const, error: "再选一个具体的见面时间（所选时段内的整点或半点）" };
  }
  // 自定义地点：「以上都不合适，让我自己确定一个地点」→ 落一条无商圈无类别的商户记录（不进推荐列表，admin 可见）
  let mid = merchantId;
  if (!mid && customPlace?.trim()) {
    const inserted = await db.insert(merchants).values({ name: customPlace.trim(), address: null, rebateCents: 0, status: "active" });
    mid = Number(inserted[0].insertId);
  }
  if (!mid) return { ok: false as const, error: "先选一个商家，或自己填一个地点" };
  const [merch] = await db.select().from(merchants).where(eq(merchants.id, mid));
  if (!merch) return { ok: false as const, error: "商家不存在" };
  await db.insert(dateInvites).values({
    matchId: match.id,
    fromProfileId: profile.id,
    merchantId: mid,
    timeSlot,
    specificTime,
    signal: signal?.trim() || null,
  });
  // 给对方推信箱通知
  const partnerId = match.manProfileId === profile.id ? match.womanProfileId : match.manProfileId;
  const { notifyUser, NOTIFY_TEXT } = await import("./notify");
  await notifyUser(partnerId, NOTIFY_TEXT.invite, undefined, undefined, Boolean(profile.simDate));
  return { ok: true as const };
}

export async function listInvites(profile: ProfileRow) {
  const match = await myActiveMatch(profile);
  if (!match) return { matchId: null, invites: [] };
  await ensureTable();
  const db = getDb();
  const rows = await db.select().from(dateInvites).where(eq(dateInvites.matchId, match.id)).orderBy(desc(dateInvites.id));
  const merchRows = await db.select().from(merchants);
  const merchantOf = new Map(merchRows.map((m) => [m.id, m]));
  return {
    matchId: match.id,
    invites: rows.map((r) => ({
      id: r.id,
      fromMe: r.fromProfileId === profile.id,
      merchant: merchantOf.get(r.merchantId)?.name ?? `#${r.merchantId}`,
      merchantAddress: merchantOf.get(r.merchantId)?.address ?? null,
      timeSlot: r.timeSlot,
      specificTime: r.specificTime ?? null,
      signal: r.signal ?? null,
      status: r.status,
    })),
  };
}

/** 应答邀请：接受→锁定（其余 pending 作废）；拒绝→对方可重提 */
export async function answerInvite(profile: ProfileRow, inviteId: number, accept: boolean) {
  await ensureTable();
  const db = getDb();
  const [invite] = await db.select().from(dateInvites).where(eq(dateInvites.id, inviteId));
  if (!invite) return { ok: false as const, error: "邀请不存在" };
  if (invite.fromProfileId === profile.id) return { ok: false as const, error: "不能应答自己发的邀请" };
  if (invite.status !== "pending") return { ok: false as const, error: "这个邀请已经处理过了" };
  const [match] = await db.select().from(matches).where(eq(matches.id, invite.matchId));
  if (!match || (match.manProfileId !== profile.id && match.womanProfileId !== profile.id)) {
    return { ok: false as const, error: "这个邀请不是你的" };
  }
  if (!accept) {
    await db.update(dateInvites).set({ status: "rejected" }).where(eq(dateInvites.id, inviteId));
    const { notifyUser, NOTIFY_TEXT } = await import("./notify");
    await notifyUser(invite.fromProfileId, NOTIFY_TEXT.inviteRejected, undefined, undefined, Boolean(profile.simDate));
    return { ok: true as const, accepted: false };
  }
  await db.update(dateInvites).set({ status: "accepted" }).where(eq(dateInvites.id, inviteId));
  await db
    .update(matches)
    .set({
      dateMerchantId: invite.merchantId,
      dateTimeSlot: invite.timeSlot,
      dateTimeSpecific: invite.specificTime ?? null,
      dateSignal: invite.signal ?? null,
      state: "dating",
    })
    .where(eq(matches.id, invite.matchId));
  await db.update(dateInvites).set({ status: "superseded" }).where(and(eq(dateInvites.matchId, invite.matchId), eq(dateInvites.status, "pending")));
  const { notifyUser, NOTIFY_TEXT } = await import("./notify");
  await notifyUser(invite.fromProfileId, NOTIFY_TEXT.inviteAccepted, undefined, undefined, Boolean(profile.simDate));
  return { ok: true as const, accepted: true };
}

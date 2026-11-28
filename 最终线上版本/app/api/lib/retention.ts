// 周一周二「保留上周同桌」：双方明确选择后，本周立即生成原组合并直接可见。
// 这是双方已经明确完成的双向确认，不再进入管理员待发送队列。
import { and, desc, eq, ne, or } from "drizzle-orm";
import { matches, profiles } from "../../db/schema";
import { ensureTable, getDb } from "../queries/connection";
import { isoWeekKey } from "./enroll";
import { phaseOf } from "./weekly";
import { manualLocks } from "./reconcile";

export const RETAINED_MATCH_REASON = "双方选择保留上周同桌";

type KeepChoice = { weekKey?: string; partnerId?: number; keep?: boolean };
type ProfileRow = typeof profiles.$inferSelect;

function choiceFor(raw: string | null, weekKey: string, partnerId: number): KeepChoice | null {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as { keepLastMatch?: KeepChoice };
    const choice = parsed.keepLastMatch;
    return choice?.weekKey === weekKey && choice.partnerId === partnerId && typeof choice.keep === "boolean" ? choice : null;
  } catch {
    return null;
  }
}

export function keepChoiceFor(raw: string | null, weekKey: string, partnerId: number): boolean {
  return choiceFor(raw, weekKey, partnerId)?.keep === true;
}

export async function previousVisibleMatch(profileId: number, now: Date) {
  const previousWeek = isoWeekKey(new Date(now.getTime() - 7 * 86400_000));
  const rows = await getDb()
    .select()
    .from(matches)
    .where(and(eq(matches.weekKey, previousWeek), or(eq(matches.manProfileId, profileId), eq(matches.womanProfileId, profileId))))
    .orderBy(desc(matches.id));
  return rows.find((row) => row.state !== "pending_send");
}

export async function retentionStatus(profile: ProfileRow, now: Date) {
  await ensureTable();
  const previous = await previousVisibleMatch(profile.id, now);
  if (!previous) {
    return { available: false, open: phaseOf(now) === "feedback", hasChosen: false, myChoice: false, partnerChoice: false, mutual: false };
  }
  const weekKey = isoWeekKey(now);
  const partnerId = previous.manProfileId === profile.id ? previous.womanProfileId : previous.manProfileId;
  const [partner] = await getDb().select().from(profiles).where(eq(profiles.id, partnerId));
  const mySelection = choiceFor(profile.datePrefs, weekKey, partnerId);
  const myChoice = mySelection?.keep === true;
  const partnerChoice = partner ? keepChoiceFor(partner.datePrefs, weekKey, profile.id) : false;
  return { available: true, open: phaseOf(now) === "feedback", hasChosen: mySelection !== null, myChoice, partnerChoice, mutual: myChoice && partnerChoice };
}

export async function setRetentionChoice(profile: ProfileRow, keep: boolean, now: Date) {
  if (phaseOf(now) !== "feedback") return { ok: false as const, error: "保留上周同桌只在周一、周二开放" };
  await ensureTable();
  const previous = await previousVisibleMatch(profile.id, now);
  if (!previous) return { ok: false as const, error: "上周没有可保留的同桌" };
  const partnerId = previous.manProfileId === profile.id ? previous.womanProfileId : previous.manProfileId;
  let prefs: Record<string, unknown> = {};
  try {
    prefs = profile.datePrefs ? (JSON.parse(profile.datePrefs) as Record<string, unknown>) : {};
  } catch {
    prefs = {};
  }
  const weekKey = isoWeekKey(now);
  if (choiceFor(profile.datePrefs, weekKey, partnerId)) {
    return { ok: false as const, error: "本周选择已提交，不能更改" };
  }
  prefs.keepLastMatch = { weekKey, partnerId, keep };
  // 选择保留本身就是本周参与意愿；不保留不会擅自改动参与开关。
  if (keep) prefs.participate = true;
  await getDb().update(profiles).set({ datePrefs: JSON.stringify(prefs) }).where(eq(profiles.id, profile.id));
  if (keep) {
    // 第二个明确选择保留的人提交后立即促成；调度器稍后再做幂等兜底。
    try {
      await ensureMutualRetainedMatches(weekKey, now);
    } catch (err) {
      console.error("[retention] immediate publish:", err);
    }
  }
  return { ok: true as const };
}

/** 双方确认即发布：先发配对可见状态，再写信箱；不依赖管理员或短信。 */
async function publishRetainedMatch(
  match: Pick<typeof matches.$inferSelect, "id" | "state">,
  man: ProfileRow,
  woman: ProfileRow,
) {
  if (match.state !== "pending_send") return;
  await getDb().update(matches).set({ state: "sent", reason: RETAINED_MATCH_REASON }).where(eq(matches.id, match.id));
  const { notifyUser } = await import("./notify");
  const text = "💘 你们都选择保留上周同桌，本周已经直接配成一对啦！周三开始就可以继续递小纸条～";
  await notifyUser(man.id, text);
  await notifyUser(woman.id, text);
  void import("./blessing")
    .then((m) => m.generateBlessing(match.id))
    .catch((err) => console.error("[retention] blessing:", err));
}

/** 幂等生成双方都想保留的组合；手动配对优先，已有本周配对者不重复生成。 */
export async function ensureMutualRetainedMatches(weekKey: string, now = new Date()) {
  await ensureTable();
  const db = getDb();
  const previousWeekKey = isoWeekKey(new Date(now.getTime() - 7 * 86400_000));
  const manual = await manualLocks(weekKey);
  const previousRows = await db.select().from(matches).where(eq(matches.weekKey, previousWeekKey));
  for (const previous of previousRows) {
    if (previous.state === "pending_send") continue;
    const [man] = await db.select().from(profiles).where(eq(profiles.id, previous.manProfileId));
    const [woman] = await db.select().from(profiles).where(eq(profiles.id, previous.womanProfileId));
    if (!man || !woman) continue;
    if (!keepChoiceFor(man.datePrefs, weekKey, woman.id) || !keepChoiceFor(woman.datePrefs, weekKey, man.id)) continue;
    const existing = await db.select().from(matches).where(and(
      eq(matches.weekKey, weekKey),
      or(
        or(eq(matches.manProfileId, man.id), eq(matches.womanProfileId, man.id)),
        or(eq(matches.manProfileId, woman.id), eq(matches.womanProfileId, woman.id)),
      ),
    ));
    const pairKey = `${man.id}:${woman.id}`;
    const samePairPending = existing.find((row) =>
      row.state === "pending_send"
      && row.manProfileId === man.id
      && row.womanProfileId === woman.id
      && (row.reason === RETAINED_MATCH_REASON || manual.keys.has(pairKey)),
    );
    // 同组合的手动待发送配对与双方保留意愿一致，直接发布；其他手动组合仍然优先。
    const hasDifferentManualPair = (manual.ids.has(man.id) || manual.ids.has(woman.id)) && !samePairPending;
    if (hasDifferentManualPair) continue;
    if (existing.some((row) => row.state !== "cancelled")) {
      if (samePairPending) await publishRetainedMatch(samePairPending, man, woman);
      continue;
    }
    const inserted = await db.insert(matches).values({
      weekKey,
      manProfileId: previous.manProfileId,
      womanProfileId: previous.womanProfileId,
      reason: RETAINED_MATCH_REASON,
      state: "pending_send",
    });
    await publishRetainedMatch({ id: Number(inserted[0].insertId), state: "pending_send" }, man, woman);
  }
  const currentRows = await db.select().from(matches).where(and(eq(matches.weekKey, weekKey), eq(matches.reason, RETAINED_MATCH_REASON)));
  const active = currentRows.filter((row) => row.state !== "cancelled");
  return {
    ids: new Set(active.flatMap((row) => [row.manProfileId, row.womanProfileId])),
    keys: new Set(active.map((row) => `${row.manProfileId}:${row.womanProfileId}`)),
  };
}

/** 后台匹配结果使用的本周已生效保留配对；历史 AI 归档读取时也可动态补充。 */
export async function listRetainedMatches(weekKey: string) {
  await ensureTable();
  const db = getDb();
  const rows = await db.select().from(matches).where(and(
    eq(matches.weekKey, weekKey),
    eq(matches.reason, RETAINED_MATCH_REASON),
    ne(matches.state, "pending_send"),
    ne(matches.state, "cancelled"),
  ));
  const people = await db.select({ id: profiles.id, name: profiles.name }).from(profiles);
  const names = new Map(people.map((person) => [person.id, person.name]));
  return rows.map((row) => ({
    matchId: row.id,
    man: names.get(row.manProfileId) ?? `#${row.manProfileId}`,
    woman: names.get(row.womanProfileId) ?? `#${row.womanProfileId}`,
  }));
}

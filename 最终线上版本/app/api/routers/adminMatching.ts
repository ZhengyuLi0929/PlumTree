import { and, desc, eq, isNull, or } from "drizzle-orm";
import { z } from "zod";
import {
  botUsers,
  matches,
  matchPairs,
  matchPool,
  profiles,
  responsesV3,
} from "../../db/schema";
import { logAudit } from "../lib/audit";
import { participatesThisWeek, setPoolState } from "../lib/botStore";
import { isoWeekKey } from "../lib/enroll";
import { createRouter, publicQuery } from "../middleware";
import { ensureTable, getDb } from "../queries/connection";

import { fail, requireAdmin } from "./shared";

async function adminNow(req: Request): Promise<Date> {
  if (__STAGING_BUILD__) {
    const { stagingAdminNow } = await import("../lib/stagingAdminTime");
    return stagingAdminNow(req);
  }
  return new Date();
}

export const adminMatchingRouter = createRouter({
  roster: publicQuery.query(async ({ ctx }) => {
    await requireAdmin(ctx.req);
    await ensureTable();
    const db = getDb();
    const weekKey = isoWeekKey(await adminNow(ctx.req));
    const profRows = await db.select().from(profiles).where(isNull(profiles.mergedIntoProfileId));
    const resp3Rows = await db.select().from(responsesV3);
    const pairRows = await db
      .select()
      .from(matchPairs)
      .where(eq(matchPairs.weekKey, weekKey));

    const latestProfile = new Map<string, (typeof profRows)[number]>();
    for (const p of profRows) {
      const prev = latestProfile.get(p.sessionId);
      if (!prev || p.id > prev.id) latestProfile.set(p.sessionId, p);
    }
    const latestQuiz = new Map<string, (typeof resp3Rows)[number]>();
    const latestLinkedQuiz = new Map<number, (typeof resp3Rows)[number]>();
    for (const r of resp3Rows) {
      const prev = latestQuiz.get(r.sessionId);
      if (!prev || r.id > prev.id) latestQuiz.set(r.sessionId, r);
      if (r.profileId != null) {
        const linked = latestLinkedQuiz.get(r.profileId);
        if (!linked || r.id > linked.id) latestLinkedQuiz.set(r.profileId, r);
      }
    }

    const users = [...latestProfile.values()].map((p) => {
      const quiz = latestLinkedQuiz.get(p.id) ?? latestQuiz.get(p.sessionId);
      return {
        sessionId: p.sessionId,
        name: p.name,
        wechat: p.wechat,
        phone: p.phone,
        gender: quiz?.gender ?? p.gender,
        birthYear: p.birthYear,
        city: p.city,
        gradClass: p.gradClass,
        mbti: p.mbti,
        height: p.height,
        job: p.job,
        prefMinHeight: p.prefMinHeight,
        prefBirthFrom: p.prefBirthFrom,
        prefBirthTo: p.prefBirthTo,
        acceptDistance: p.acceptDistance,
        intro: p.intro,
        expectation: p.expectation,
        value: p.value,
        typeCode: quiz?.typeCode ?? null,
        participate: participatesThisWeek(p.datePrefs),
        answers: quiz
          ? (JSON.parse(quiz.answers) as Record<string, number>)
          : {},
        rankings: quiz
          ? (JSON.parse(quiz.rankings) as Record<string, string[]>)
          : {},
        timings: quiz
          ? (JSON.parse(quiz.timings) as Record<string, number>)
          : {},
        createdAt: p.createdAt,
      };
    });

    return {
      weekKey,
      users,
      pairs: pairRows.map((row) => ({
        id: row.id,
        weekKey: row.weekKey,
        leftSession: row.leftSession,
        rightSession: row.rightSession,
        note: row.note,
      })),
    };
  }),

  savePair: publicQuery
    .input(
      z.object({
        leftSession: z.string().min(8).max(64),
        rightSession: z.string().min(8).max(64),
        note: z.string().trim().max(200).optional(),
      }),
    )
    .mutation(async ({ input, ctx }) => {
      await requireAdmin(ctx.req);
      if (input.leftSession === input.rightSession)
        fail("BAD_REQUEST", "不能把同一个人配成一对");
      await ensureTable();
      const db = getDb();
      const weekKey = isoWeekKey(await adminNow(ctx.req));
      await db
        .delete(matchPairs)
        .where(
          and(
            eq(matchPairs.weekKey, weekKey),
            or(
              eq(matchPairs.leftSession, input.leftSession),
              eq(matchPairs.rightSession, input.leftSession),
              eq(matchPairs.leftSession, input.rightSession),
              eq(matchPairs.rightSession, input.rightSession),
            ),
          ),
        );
      await db.insert(matchPairs).values({
        weekKey,
        leftSession: input.leftSession,
        rightSession: input.rightSession,
        note: input.note || null,
      });
      // 同步进 matches 表（/me 本周同桌的TA tab、传话、约会邀请、匹配结果页都读 matches）
      const { reconcileManualPairs } = await import("../lib/reconcile");
      await reconcileManualPairs(weekKey);
      return { ok: true, weekKey };
    }),

  removePair: publicQuery
    .input(z.object({ id: z.coerce.number().int().positive() }))
    .mutation(async ({ input, ctx }) => {
      await requireAdmin(ctx.req);
      await ensureTable();
      const db = getDb();
      const now = await adminNow(ctx.req);
      const weekKey = isoWeekKey(now);
      const [pair] = await db
        .select()
        .from(matchPairs)
        .where(eq(matchPairs.id, input.id));
      await db.delete(matchPairs).where(eq(matchPairs.id, input.id));
      // 同步清掉 matches 里尚未发送的对应配对行：手动配对解除后两人回到本周匹配池
      if (pair) {
        const profRows = await db.select().from(profiles).where(isNull(profiles.mergedIntoProfileId));
        const latest = new Map<string, (typeof profRows)[number]>();
        for (const p of profRows) {
          const prev = latest.get(p.sessionId);
          if (!prev || p.id > prev.id) latest.set(p.sessionId, p);
        }
        const left = latest.get(pair.leftSession);
        const right = latest.get(pair.rightSession);
        const man =
          left && right
            ? left.gender === "男"
              ? left
              : right.gender === "男"
                ? right
                : null
            : null;
        const woman =
          left && right
            ? left.gender === "女"
              ? left
              : right.gender === "女"
                ? right
                : null
            : null;
        if (man && woman) {
          await db
            .delete(matches)
            .where(
              and(
                eq(matches.weekKey, weekKey),
                eq(matches.state, "pending_send"),
                eq(matches.manProfileId, man.id),
                eq(matches.womanProfileId, woman.id),
              ),
            );
        }
      }
      // 取消手动配对后立即重新检查双方保留意愿，不等周三晚调度器。
      const { ensureMutualRetainedMatches } = await import("../lib/retention");
      await ensureMutualRetainedMatches(weekKey, now);
      return { ok: true };
    }),

  // ===== T4：空投队列 / 匹配池 / 商户 / 核销 =====

  airdropQueue: publicQuery.query(async ({ ctx }) => {
    await requireAdmin(ctx.req);
    await ensureTable();
    const db = getDb();
    const weekKey = isoWeekKey(await adminNow(ctx.req));
    // 自愈：手动配对里漏进 matches 的对先补上（历史遗留：同步逻辑上线前配的对）
    const { reconcileManualPairs } = await import("../lib/reconcile");
    await reconcileManualPairs(weekKey);
    const rows = await db
      .select()
      .from(matches)
      .where(eq(matches.weekKey, weekKey));
    const profRows = await db.select().from(profiles).where(isNull(profiles.mergedIntoProfileId));
    const botRows = await db.select().from(botUsers);
    const nameOf = new Map(profRows.map((p) => [p.id, p.name]));
    const bound = new Set(botRows.map((b) => b.profileId));
    return {
      weekKey,
      items: rows.map((m) => ({
        id: m.id,
        state: m.state,
        reason: m.reason,
        man: nameOf.get(m.manProfileId) ?? `#${m.manProfileId}`,
        woman: nameOf.get(m.womanProfileId) ?? `#${m.womanProfileId}`,
        manBound: bound.has(m.manProfileId),
        womanBound: bound.has(m.womanProfileId),
        createdAt: m.createdAt,
      })),
    };
  }),

  confirmAirdrop: publicQuery
    .input(z.object({ id: z.coerce.number().int().positive() }))
    .mutation(async ({ input, ctx }) => {
      await requireAdmin(ctx.req);
      const { sendAirdrop } = await import("../lib/airdrop");
      const r = await sendAirdrop(input.id);
      await logAudit("admin", "airdrop.confirm", `match:${input.id}`, r);
      return { ok: true, ...r };
    }),

  /** 预览将要发送的短信内容（不发送），并告知短信服务是否已配置 */

  airdropPreview: publicQuery
    .input(z.object({ id: z.coerce.number().int().positive() }))
    .query(async ({ input, ctx }) => {
      await requireAdmin(ctx.req);
      const { previewAirdrop } = await import("../lib/airdrop");
      return previewAirdrop(input.id);
    }),

  /** 单个用户全量资料（手动匹配弹窗用：档案 + 测验 + 照片 + 约会倾向） */

  confirmAllAirdrops: publicQuery.mutation(async ({ ctx }) => {
    await requireAdmin(ctx.req);
    await ensureTable();
    const db = getDb();
    const weekKey = isoWeekKey(await adminNow(ctx.req));
    const pending = await db
      .select()
      .from(matches)
      .where(
        and(eq(matches.weekKey, weekKey), eq(matches.state, "pending_send")),
      );
    const { sendAirdrop } = await import("../lib/airdrop");
    let done = 0;
    const errors: string[] = [];
    for (const m of pending) {
      try {
        await sendAirdrop(m.id);
        done++;
      } catch (err) {
        errors.push(
          `#${m.id}: ${err instanceof Error ? err.message : String(err)}`,
        );
      }
    }
    await logAudit("admin", "airdrop.confirmAll", weekKey, {
      total: pending.length,
      done,
      errors,
    });
    return { ok: true, total: pending.length, done, errors };
  }),

  poolList: publicQuery.query(async ({ ctx }) => {
    await requireAdmin(ctx.req);
    await ensureTable();
    const db = getDb();
    const poolRows = await db.select().from(matchPool);
    const profRows = await db.select().from(profiles).where(isNull(profiles.mergedIntoProfileId));
    const profOf = new Map(profRows.map((p) => [p.id, p]));
    return poolRows.map((p) => ({
      profileId: p.profileId,
      name: profOf.get(p.profileId)?.name ?? `#${p.profileId}`,
      city: profOf.get(p.profileId)?.city ?? "",
      gender: p.gender,
      orgTag: p.orgTag,
      state: p.state,
      priority: p.priority,
      participate: participatesThisWeek(
        profOf.get(p.profileId)?.datePrefs ?? null,
      ),
    }));
  }),

  poolSetState: publicQuery
    .input(
      z.object({
        profileId: z.number().int().positive(),
        state: z.enum(["in", "out", "review"]),
      }),
    )
    .mutation(async ({ input, ctx }) => {
      await requireAdmin(ctx.req);
      await setPoolState(input.profileId, input.state);
      await logAudit(
        "admin",
        "pool.setState",
        `profile:${input.profileId}`,
        input.state,
      );
      return { ok: true };
    }),

  poolSetOrgTag: publicQuery
    .input(
      z.object({
        profileId: z.number().int().positive(),
        orgTag: z.string().trim().min(1).max(64),
      }),
    )
    .mutation(async ({ input, ctx }) => {
      await requireAdmin(ctx.req);
      await ensureTable();
      await getDb()
        .update(matchPool)
        .set({ orgTag: input.orgTag })
        .where(eq(matchPool.profileId, input.profileId));
      await logAudit(
        "admin",
        "pool.setOrgTag",
        `profile:${input.profileId}`,
        input.orgTag,
      );
      return { ok: true };
    }),

  dsGetPrompt: publicQuery.query(async ({ ctx }) => {
    await requireAdmin(ctx.req);
    const { getSetting, DEFAULT_DS_PROMPT, DS_PROMPT_KEY } =
      await import("../lib/dsMatch");
    const saved = await getSetting(DS_PROMPT_KEY);
    return { prompt: saved ?? DEFAULT_DS_PROMPT, isDefault: !saved };
  }),

  dsSetPrompt: publicQuery
    .input(z.object({ prompt: z.string().min(100).max(8000) }))
    .mutation(async ({ input, ctx }) => {
      await requireAdmin(ctx.req);
      const { setSetting, DS_PROMPT_KEY } = await import("../lib/dsMatch");
      await setSetting(DS_PROMPT_KEY, input.prompt);
      await logAudit(
        "admin",
        "dsMatch.setPrompt",
        undefined,
        `长度 ${input.prompt.length}`,
      );
      return { ok: true };
    }),

  dsGetTunables: publicQuery.query(async ({ ctx }) => {
    await requireAdmin(ctx.req);
    const { getTunables } = await import("../lib/dsMatch");
    return getTunables();
  }),

  dsSetTunables: publicQuery
    .input(
      z.object({
        topK: z.number().int().min(1).max(30),
        concurrency: z.number().int().min(1).max(10),
      }),
    )
    .mutation(async ({ input, ctx }) => {
      await requireAdmin(ctx.req);
      const { setSetting, DS_TUNABLES_KEY } = await import("../lib/dsMatch");
      await setSetting(DS_TUNABLES_KEY, JSON.stringify(input));
      await logAudit("admin", "dsMatch.setTunables", undefined, input);
      return { ok: true };
    }),

  dsRunMatch: publicQuery.mutation(async ({ ctx }) => {
    await requireAdmin(ctx.req);
    const { runDeepseekMatch, matchJobStatus } = await import("../lib/dsMatch");
    if (matchJobStatus().state === "running")
      fail("CONFLICT", "匹配任务正在运行中");
    void runDeepseekMatch(await adminNow(ctx.req)); // 后台跑，状态走 dsMatchStatus 轮询
    await logAudit("admin", "dsMatch.run");
    return { ok: true };
  }),

  dsMatchStatus: publicQuery.query(async ({ ctx }) => {
    await requireAdmin(ctx.req);
    const { matchJobStatus } = await import("../lib/dsMatch");
    return matchJobStatus();
  }),

  /** 有归档的周列表（新周在后），供「匹配结果」页切换历史周 */

  dsMatchWeeks: publicQuery.query(async ({ ctx }) => {
    await requireAdmin(ctx.req);
    const { dsResultWeeks, listActualMatchWeeks } = await import("../lib/dsMatch");
    const weeks = new Set([...(await dsResultWeeks()), ...(await listActualMatchWeeks())]);
    return { weeks: [...weeks].sort() };
  }),

  /** 匹配结果：实际配对始终读 matches；AI 归档只提供评分分析，且没有 AI 归档也能展示保留配对。 */

  dsMatchResult: publicQuery
    .input(
      z.object({ weekKey: z.string().trim().max(16).optional() }).optional(),
    )
    .query(async ({ input, ctx }) => {
      await requireAdmin(ctx.req);
      const {
        getSetting,
        DS_RESULT_KEY,
        dsResultForWeek,
        listActualMatchPairs,
      } = await import("../lib/dsMatch");
      const { RETAINED_MATCH_REASON } = await import("../lib/retention");
      const weekKey = input?.weekKey ?? isoWeekKey(await adminNow(ctx.req));
      let resolved = await dsResultForWeek(weekKey);
      // 兼容只有 latest、尚未按周归档的旧结果，但不能把别周快照当成本周结果。
      if (!resolved && !input?.weekKey) {
        const raw = await getSetting(DS_RESULT_KEY);
        if (raw) {
          const latest = JSON.parse(raw);
          if (latest.weekKey === weekKey) resolved = latest;
        }
      }
      const actualPairs = await listActualMatchPairs(weekKey);
      if (!resolved && actualPairs.length === 0) return null;
      const base = resolved ?? {
        weekKey,
        ranAt: "",
        eligibleCount: 0,
        globalSum: 0,
        droppedDuplicates: [],
        skippedCount: { 配对过: 0, 异地: 0, 同班: 0, 时间无交集: 0, 地点无交集: 0 },
        scoringFailures: [],
        globalPairs: [],
        localMen: [],
        localWomen: [],
        unmatchedMen: [],
        unmatchedWomen: [],
      };
      return {
        ...base,
        hasAiResult: resolved !== null,
        actualPairs,
        retainedPairs: actualPairs
          .filter((pair) => pair.reason === RETAINED_MATCH_REASON && pair.state !== "pending_send" && pair.state !== "cancelled")
          .map(({ matchId, man, woman }) => ({ matchId, man, woman })),
      };
    }),

  /** AI 配对拖拽调整：交换两条配对记录中指定侧的人（仅待发送状态可调） */

  swapPairMembers: publicQuery
    .input(
      z.object({
        idA: z.number().int().positive(),
        sideA: z.enum(["man", "woman"]),
        idB: z.number().int().positive(),
        sideB: z.enum(["man", "woman"]),
      }),
    )
    .mutation(async ({ input, ctx }) => {
      await requireAdmin(ctx.req);
      if (input.idA === input.idB) fail("BAD_REQUEST", "同一对不用换");
      await ensureTable();
      const db = getDb();
      const [a] = await db
        .select()
        .from(matches)
        .where(eq(matches.id, input.idA));
      const [b] = await db
        .select()
        .from(matches)
        .where(eq(matches.id, input.idB));
      if (!a || !b) fail("NOT_FOUND", "配对不存在");
      if (a.state !== "pending_send" || b.state !== "pending_send")
        fail("PRECONDITION_FAILED", "只有待发送的配对可以调整");
      const sideAKey =
        input.sideA === "man" ? "manProfileId" : "womanProfileId";
      const sideBKey =
        input.sideB === "man" ? "manProfileId" : "womanProfileId";
      const tmp = a[sideAKey];
      await db
        .update(matches)
        .set({ [sideAKey]: b[sideBKey] })
        .where(eq(matches.id, a.id));
      await db
        .update(matches)
        .set({ [sideBKey]: tmp })
        .where(eq(matches.id, b.id));

      // 同步 AI匹配页展示用的存储结果（按 matchId 换名字；latest 和按周归档都同步）
      const { getSetting, setSetting, DS_RESULT_KEY, DS_RESULT_WEEK_PREFIX } =
        await import("../lib/dsMatch");
      const syncResult = (raw: string | null) => {
        if (!raw) return null;
        try {
          const result = JSON.parse(raw) as {
            globalPairs?: { man: string; woman: string; matchId?: number }[];
          };
          const pa = result.globalPairs?.find((p) => p.matchId === a.id);
          const pb = result.globalPairs?.find((p) => p.matchId === b.id);
          if (!pa || !pb) return null;
          const nameA = input.sideA === "man" ? pa.man : pa.woman;
          const nameB = input.sideB === "man" ? pb.man : pb.woman;
          if (input.sideA === "man") pa.man = nameB;
          else pa.woman = nameB;
          if (input.sideB === "man") pb.man = nameA;
          else pb.woman = nameA;
          return JSON.stringify(result);
        } catch {
          return null; // 结果同步失败不影响 matches 表已完成的交换
        }
      };
      const synced = syncResult(await getSetting(DS_RESULT_KEY));
      if (synced) {
        await setSetting(DS_RESULT_KEY, synced);
        await setSetting(`${DS_RESULT_WEEK_PREFIX}${a.weekKey}`, synced);
      } else {
        const archived = syncResult(
          await getSetting(`${DS_RESULT_WEEK_PREFIX}${a.weekKey}`),
        );
        if (archived)
          await setSetting(`${DS_RESULT_WEEK_PREFIX}${a.weekKey}`, archived);
      }
      await logAudit(
        "admin",
        "match.swap",
        `${input.idA}.${input.sideA} <-> ${input.idB}.${input.sideB}`,
      );
      return { ok: true };
    }),

  /** 生成/查看丘比特推荐语（AI 生成，落库缓存；regenerate=true 重新生成） */

  pairBlessing: publicQuery
    .input(
      z.object({
        matchId: z.number().int().positive(),
        regenerate: z.boolean().optional(),
      }),
    )
    .mutation(async ({ input, ctx }) => {
      await requireAdmin(ctx.req);
      const { generateBlessing } = await import("../lib/blessing");
      try {
        const r = await generateBlessing(
          input.matchId,
          input.regenerate === true,
        );
        await logAudit("admin", "match.blessing", `match:${input.matchId}`);
        return { ok: true as const, ...r };
      } catch (err) {
        fail(
          "INTERNAL_SERVER_ERROR",
          err instanceof Error ? err.message : "生成失败",
        );
      }
    }),

  /** 改进意见列表（回访的自由文本 + 拒绝见面原因，admin 新 tab 展示） */

  feedbackNotes: publicQuery.query(async ({ ctx }) => {
    await requireAdmin(ctx.req);
    await ensureTable();
    const db = getDb();
    const rows = await db
      .select()
      .from(matches)
      .orderBy(desc(matches.updatedAt));
    const withNotes = rows.filter(
      (r) => r.feedbackNote && r.feedbackNote.trim(),
    );
    const profRows = await db.select().from(profiles).where(isNull(profiles.mergedIntoProfileId));
    const nameOf = new Map(profRows.map((p) => [p.id, p.name]));
    const manWoman = (m: (typeof rows)[number]) =>
      `${nameOf.get(m.manProfileId) ?? "?"}×${nameOf.get(m.womanProfileId) ?? "?"}`;
    return withNotes.slice(0, 100).map((r) => ({
      id: r.id,
      weekKey: r.weekKey,
      from: r.feedbackBy
        ? (nameOf.get(r.feedbackBy) ?? `#${r.feedbackBy}`)
        : "未署名",
      pair: manWoman(r),
      note: r.feedbackNote,
      score: r.score,
      updatedAt: r.updatedAt,
    }));
  }),

  // ===== 会员网页互动（/me 本周同桌的TA tab） =====

  /** 后台消息查看：合并网页与企业微信的全部对话、用户间传话和系统通知。 */
});

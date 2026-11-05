import { eq, isNull } from "drizzle-orm";
import { z } from "zod";
import {
  matches,
  matchPool,
  profiles,
  redemptions,
  responses,
  responsesV2,
  responsesV3,
  visits,
} from "../../db/schema";
import { isoWeekKey } from "../lib/enroll";
import { classifyVisitSource, cstDayKey, shiftDayKey } from "../lib/visit";
import { createRouter, publicQuery } from "../middleware";
import { ensureTable, getDb, hasDatabase } from "../queries/connection";

import { dbUnavailable, requireAdmin } from "./shared";

export const operationsRouter = createRouter({
  adminMe: publicQuery.query(async ({ ctx }) => {
    await requireAdmin(ctx.req);
    return { ok: true };
  }),

  trackVisit: publicQuery
    .input(
      z.object({
        path: z.string().max(255).optional(),
        referrer: z.string().max(512).optional(),
        landing: z.string().max(1024).optional(),
      }),
    )
    .mutation(async ({ input }) => {
      const path = (input.path || "/").slice(0, 255);
      if (path.startsWith("/admin") || path.startsWith("/stats"))
        return { ok: true, stored: false };
      if (!hasDatabase()) return { ok: true, stored: false };
      try {
        await ensureTable();
      } catch (err) {
        dbUnavailable(err);
      }
      const referrer = (input.referrer || "").slice(0, 512);
      await getDb()
        .insert(visits)
        .values({
          dayKey: cstDayKey(),
          source: classifyVisitSource(referrer, input.landing || path),
          referrer,
          path,
        });
      return { ok: true, stored: true };
    }),

  /** 访问统计：range = 7 / 30 / 90 / all（默认 all，从有数据的第一天起到今天） */

  visitStats: publicQuery
    .input(
      z
        .object({ range: z.enum(["7", "30", "90", "all"]).optional() })
        .optional(),
    )
    .query(async ({ input, ctx }) => {
      await requireAdmin(ctx.req);
      await ensureTable();
      const rows = await getDb().select().from(visits);
      const today = cstDayKey();
      const range = input?.range ?? "all";

      const byDayAll = new Map<string, number>();
      const bySource = new Map<string, number>();
      let total = 0;
      let todayCount = 0;
      let firstDay: string | null = null;
      for (const row of rows) {
        const dayKey = String(row.dayKey).slice(0, 10);
        total += 1;
        if (dayKey === today) todayCount += 1;
        if (!firstDay || dayKey < firstDay) firstDay = dayKey;
        byDayAll.set(dayKey, (byDayAll.get(dayKey) ?? 0) + 1);
        bySource.set(row.source, (bySource.get(row.source) ?? 0) + 1);
      }

      // 起点：all = 有数据的第一天；否则往前推 N-1 天。终点永远是今天。
      const startDay =
        range === "all"
          ? (firstDay ?? today)
          : shiftDayKey(today, -(Number(range) - 1));
      const days: { day: string; count: number }[] = [];
      for (let d = startDay; d <= today; d = shiftDayKey(d, 1)) {
        days.push({ day: d, count: byDayAll.get(d) ?? 0 });
      }

      return {
        today: todayCount,
        total,
        firstDay,
        days,
        sources: [...bySource.entries()]
          .map(([source, count]) => ({ source, count }))
          .sort((a, b) => b.count - a.count),
      };
    }),

  // 运营指标看板（T3）：每周配对数、确认率、成行率、回访均分、池内性别比

  opsStats: publicQuery.query(async ({ ctx }) => {
    await requireAdmin(ctx.req);
    await ensureTable();
    const db = getDb();
    const weekKey = isoWeekKey();
    const weekMatches = await db
      .select()
      .from(matches)
      .where(eq(matches.weekKey, weekKey));
    const poolRows = await db
      .select()
      .from(matchPool)
      .where(eq(matchPool.state, "in"));

    const sentOrLater = weekMatches.filter(
      (m) => m.state !== "pending_send" && m.state !== "cancelled",
    );
    const confirmed = weekMatches.filter((m) =>
      ["confirmed", "dating", "done"].includes(m.state),
    );
    const feedbackGiven = weekMatches.filter(
      (m) => m.met !== null || m.score !== null,
    );
    const metYes = weekMatches.filter((m) => m.met === 1);
    const scores = weekMatches
      .map((m) => m.score)
      .filter((s): s is number => s !== null);

    return {
      weekKey,
      weeklyPairs: weekMatches.length,
      pendingSend: weekMatches.filter((m) => m.state === "pending_send").length,
      cancelled: weekMatches.filter((m) => m.state === "cancelled").length,
      confirmRate: sentOrLater.length
        ? Math.round((confirmed.length / sentOrLater.length) * 100)
        : null,
      meetRate: feedbackGiven.length
        ? Math.round((metYes.length / feedbackGiven.length) * 100)
        : null,
      avgScore: scores.length
        ? Math.round((scores.reduce((a, b) => a + b, 0) / scores.length) * 10) /
          10
        : null,
      poolMen: poolRows.filter((p) => p.gender === "男").length,
      poolWomen: poolRows.filter((p) => p.gender === "女").length,
      poolReview: (
        await db.select().from(matchPool).where(eq(matchPool.state, "review"))
      ).length,
    };
  }),

  exportOps: publicQuery.query(async ({ ctx }) => {
    await requireAdmin(ctx.req);
    await ensureTable();
    const db = getDb();
    const matchRows = await db.select().from(matches);
    const redemptionRows = await db.select().from(redemptions);
    return { matches: matchRows, redemptions: redemptionRows };
  }),

  // 导出全部明细（供数据分析/题库迭代/人工匹配）

  export: publicQuery.query(async ({ ctx }) => {
    await requireAdmin(ctx.req);
    await ensureTable();
    const db = getDb();
    const respRows = await db.select().from(responses);
    const resp2Rows = await db.select().from(responsesV2);
    const resp3Rows = await db.select().from(responsesV3);
    const profRows = await db.select().from(profiles).where(isNull(profiles.mergedIntoProfileId));

    // 每个 sessionId 只保留最新一条报名（防止重复提交）
    const latestProfile = new Map<string, (typeof profRows)[number]>();
    for (const p of profRows) {
      const prev = latestProfile.get(p.sessionId);
      if (!prev || p.id > prev.id) latestProfile.set(p.sessionId, p);
    }

    // 以报名表为主表，关联测试作答（v1/v2/v3，同一 sessionId 优先取最新版）
    const latestResp = new Map<
      string,
      {
        row:
          | (typeof respRows)[number]
          | (typeof resp2Rows)[number]
          | (typeof resp3Rows)[number];
        version: "v1" | "v2" | "v3";
        gender: string | null;
        timings: Record<string, number> | null;
      }
    >();
    const latestRespV3ByProfile = new Map<number, (typeof resp3Rows)[number]>();
    for (const r of resp3Rows) {
      if (r.profileId == null) continue;
      const prev = latestRespV3ByProfile.get(r.profileId);
      if (!prev || r.id > prev.id) latestRespV3ByProfile.set(r.profileId, r);
    }
    for (const r of respRows) {
      const prev = latestResp.get(r.sessionId);
      if (!prev || prev.version === "v1")
        latestResp.set(r.sessionId, {
          row: r,
          version: "v1",
          gender: null,
          timings: null,
        });
    }
    for (const r of resp2Rows) {
      latestResp.set(r.sessionId, {
        row: r,
        version: "v2",
        gender: r.gender,
        timings: null,
      });
    }
    for (const r of resp3Rows) {
      latestResp.set(r.sessionId, {
        row: r,
        version: "v3",
        gender: r.gender,
        timings: JSON.parse(r.timings) as Record<string, number>,
      });
    }

    return [...latestProfile.values()].map((p) => {
      const linked = latestRespV3ByProfile.get(p.id);
      const r = linked
        ? { row: linked, version: "v3" as const, gender: linked.gender, timings: JSON.parse(linked.timings) as Record<string, number> }
        : latestResp.get(p.sessionId);
      return {
        id: p.id,
        sessionId: p.sessionId,
        name: p.name,
        wechat: p.wechat,
        phone: p.phone,
        gender: r?.gender ?? p.gender,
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
        quizVersion: r?.version ?? null,
        typeCode: r?.row.typeCode ?? null,
        answers: r ? (JSON.parse(r.row.answers) as Record<string, number>) : {},
        rankings: r
          ? (JSON.parse(r.row.rankings) as Record<string, string[]>)
          : {},
        timings: r?.timings ?? {},
        createdAt: p.createdAt,
      };
    });
  }),

  stats: publicQuery.query(async () => {
    await ensureTable();
    const db = getDb();
    const rows = await db.select().from(responses);
    const profRows = await db.select().from(profiles).where(isNull(profiles.mergedIntoProfileId));

    // 每道选择题：count / mean / stdDev / 分布
    const perQuestion: Record<
      string,
      { count: number; mean: number; stdDev: number; dist: number[] }
    > = {};
    for (const row of rows) {
      const answers = JSON.parse(row.answers) as Record<string, number>;
      for (const [qid, v] of Object.entries(answers)) {
        if (typeof v !== "number" || v < 1 || v > 7) continue;
        perQuestion[qid] ??= {
          count: 0,
          mean: 0,
          stdDev: 0,
          dist: [0, 0, 0, 0, 0, 0, 0],
        };
        const s = perQuestion[qid];
        s.count += 1;
        s.mean += v;
        s.stdDev += v * v;
        s.dist[v - 1] += 1;
      }
    }
    for (const s of Object.values(perQuestion)) {
      const mean = s.mean / s.count;
      s.stdDev = Math.sqrt(Math.max(0, s.stdDev / s.count - mean * mean));
      s.mean = Math.round(mean * 100) / 100;
      s.stdDev = Math.round(s.stdDev * 100) / 100;
    }

    // 类型分布
    const typeDist: Record<string, number> = {};
    for (const row of rows) {
      typeDist[row.typeCode] = (typeDist[row.typeCode] ?? 0) + 1;
    }

    return {
      total: rows.length,
      registered: profRows.length,
      perQuestion,
      typeDist,
    };
  }),

  // 题库 v2 统计（/stats-v2）

  statsV2: publicQuery.query(async () => {
    await ensureTable();
    const db = getDb();
    const rows = await db.select().from(responsesV2);
    const profRows = await db.select().from(profiles).where(isNull(profiles.mergedIntoProfileId));

    const perQuestion: Record<
      string,
      { count: number; mean: number; stdDev: number; dist: number[] }
    > = {};
    for (const row of rows) {
      const answers = JSON.parse(row.answers) as Record<string, number>;
      for (const [qid, v] of Object.entries(answers)) {
        if (typeof v !== "number" || v < 1 || v > 7) continue;
        perQuestion[qid] ??= {
          count: 0,
          mean: 0,
          stdDev: 0,
          dist: [0, 0, 0, 0, 0, 0, 0],
        };
        const s = perQuestion[qid];
        s.count += 1;
        s.mean += v;
        s.stdDev += v * v;
        s.dist[v - 1] += 1;
      }
    }
    for (const s of Object.values(perQuestion)) {
      const mean = s.mean / s.count;
      s.stdDev = Math.sqrt(Math.max(0, s.stdDev / s.count - mean * mean));
      s.mean = Math.round(mean * 100) / 100;
      s.stdDev = Math.round(s.stdDev * 100) / 100;
    }

    const typeDist: Record<string, number> = {};
    const genderDist: Record<string, number> = {};
    // 彩蛋题（排序题）：每个 rankId 下每个选项在 1–5 位的计数
    const rankingStats: Record<string, Record<string, number[]>> = {};
    for (const row of rows) {
      typeDist[row.typeCode] = (typeDist[row.typeCode] ?? 0) + 1;
      genderDist[row.gender] = (genderDist[row.gender] ?? 0) + 1;
      const rankings = JSON.parse(row.rankings) as Record<string, string[]>;
      for (const [rid, order] of Object.entries(rankings)) {
        if (!Array.isArray(order)) continue;
        rankingStats[rid] ??= {};
        order.slice(0, 5).forEach((key, pos) => {
          rankingStats[rid][key] ??= [0, 0, 0, 0, 0];
          rankingStats[rid][key][pos] += 1;
        });
      }
    }

    return {
      total: rows.length,
      registered: profRows.length,
      perQuestion,
      typeDist,
      genderDist,
      rankingStats,
    };
  }),

  // 最终版题库统计（/stats-v3），含每题平均作答毫秒数

  statsV3: publicQuery.query(async () => {
    await ensureTable();
    const db = getDb();
    const rows = await db.select().from(responsesV3);
    const profRows = await db.select().from(profiles).where(isNull(profiles.mergedIntoProfileId));

    const perQuestion: Record<
      string,
      {
        count: number;
        mean: number;
        stdDev: number;
        dist: number[];
        meanTime: number;
      }
    > = {};
    for (const row of rows) {
      const answers = JSON.parse(row.answers) as Record<string, number>;
      const timings = JSON.parse(row.timings) as Record<string, number>;
      for (const [qid, v] of Object.entries(answers)) {
        if (typeof v !== "number" || v < 1 || v > 7) continue;
        perQuestion[qid] ??= {
          count: 0,
          mean: 0,
          stdDev: 0,
          dist: [0, 0, 0, 0, 0, 0, 0],
          meanTime: 0,
        };
        const s = perQuestion[qid];
        s.count += 1;
        s.mean += v;
        s.stdDev += v * v;
        s.dist[v - 1] += 1;
        const t = timings[qid];
        if (typeof t === "number" && t > 0 && t < 600_000) s.meanTime += t;
      }
    }
    for (const s of Object.values(perQuestion)) {
      const mean = s.mean / s.count;
      s.stdDev = Math.sqrt(Math.max(0, s.stdDev / s.count - mean * mean));
      s.mean = Math.round(mean * 100) / 100;
      s.stdDev = Math.round(s.stdDev * 100) / 100;
      s.meanTime = Math.round(s.meanTime / s.count);
    }

    const typeDist: Record<string, number> = {};
    const genderDist: Record<string, number> = {};
    const rankingStats: Record<string, Record<string, number[]>> = {};
    for (const row of rows) {
      typeDist[row.typeCode] = (typeDist[row.typeCode] ?? 0) + 1;
      genderDist[row.gender] = (genderDist[row.gender] ?? 0) + 1;
      const rankings = JSON.parse(row.rankings) as Record<string, string[]>;
      for (const [rid, order] of Object.entries(rankings)) {
        if (!Array.isArray(order)) continue;
        rankingStats[rid] ??= {};
        order.slice(0, 5).forEach((key, pos) => {
          rankingStats[rid][key] ??= [0, 0, 0, 0, 0];
          rankingStats[rid][key][pos] += 1;
        });
      }
    }

    return {
      total: rows.length,
      registered: profRows.length,
      perQuestion,
      typeDist,
      genderDist,
      rankingStats,
    };
  }),
});

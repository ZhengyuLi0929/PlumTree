// 把运营手工记录的历史周配对导入线上 settings，让 admin「匹配结果」页的周切换能查到：
// 1) 读 pairs.json（Excel 已由本地 python 转成 JSON）：[{ man, woman, note1, note2, meetSms, confirm, booked, remark? }]
// 2) 按姓名查 profiles（每人取最新一条报名，与 dsMatch 去重口径一致）
// 3) 评分复用优先：lastResult 与各周归档里已有这一对的评分 → 直接沿用（不重跑、不花 token，分数与当时一致）；
//    只有旧数据里没有的新配对，才用与正式匹配完全相同的 MaskedCard + 提示词调 DeepSeek 现跑
// 4) 组装 MatchResult（outcome 带线下推进情况）写入 dsMatch:result:<weekKey>，并把 weekKey 追加进 dsMatch:weeks
// 用法（服务器上，env 来自 /etc/tongzhuo/env）：
//   npm run import:week -- /tmp/w42.json 2026-W42
import { readFileSync } from "node:fs";
import { profiles } from "../db/schema";
import { ensureTable, getDb } from "../api/queries/connection";
import {
  DEFAULT_DS_PROMPT,
  DS_PROMPT_KEY,
  DS_RESULT_KEY,
  DS_RESULT_WEEK_PREFIX,
  DS_WEEKS_KEY,
  dsResultWeeks,
  getSetting,
  preparePoolData,
  scorePairs,
  setSetting,
  type MatchResult,
  type PairOutcome,
} from "../api/lib/dsMatch";

type Entry = {
  man: string;
  woman: string;
  note1: string;
  note2: string;
  meetSms: string;
  confirm: string;
  booked: string;
  remark?: string;
};

function mean(xs: number[]) {
  return xs.length ? Math.round((xs.reduce((a, b) => a + b, 0) / xs.length) * 100) / 100 : 0;
}

async function main() {
  const [jsonPath, weekKey] = process.argv.slice(2);
  if (!jsonPath || !weekKey) {
    console.error("用法: npm run import:week -- <pairs.json> <weekKey，如 2026-W42>");
    process.exit(1);
  }
  const entries = JSON.parse(readFileSync(jsonPath, "utf8")) as Entry[];
  console.log(`读入 ${entries.length} 对，目标周 ${weekKey}`);

  await ensureTable();
  const db = getDb();
  const all = await db.select().from(profiles);
  const needNames = new Set(entries.flatMap((e) => [e.man.trim(), e.woman.trim()]));
  const rows = all.filter((r) => needNames.has(r.name.trim()));
  const foundNames = new Set(rows.map((r) => r.name.trim()));
  const notFound = [...needNames].filter((n) => !foundNames.has(n));
  if (notFound.length) console.error(`⚠️ 数据库里查不到报名：${notFound.join("、")}`);

  // 爱情人格四字母（与正式匹配同一来源）
  const { responsesV3 } = await import("../db/schema");
  const quiz = await db.select().from(responsesV3);
  const bySession = new Map<string, string>();
  for (const r of quiz) bySession.set(r.sessionId, r.typeCode);

  // 用同一套 preparePoolData 造卡片（这批人内部去重、脱敏口径一致）；不做任何硬过滤——这些对是历史事实
  const pool = preparePoolData(rows, (sid) => bySession.get(sid) ?? null, new Set());
  const codeByName = new Map(Object.entries(pool.idMap).map(([code, x]) => [x.name, code]));
  /** 按卡片前缀（M/W）判定男女，不假设 Excel 里一定是男×女顺序 */
  const codesOf = (e: Entry): { man: string; woman: string } | null => {
    const a = codeByName.get(e.man.trim());
    const b = codeByName.get(e.woman.trim());
    if (!a || !b) return null;
    if (a.startsWith("M") && b.startsWith("W")) return { man: a, woman: b };
    if (a.startsWith("W") && b.startsWith("M")) return { man: b, woman: a };
    return null;
  };
  // 先收集旧评分：lastResult（最近一次实跑）+ 各周归档。同一对人直接沿用，保证分数和当时跑出来的完全一致
  type OldScore = { manSat: number; womanSat: number; harmony: number; manReasons: string[]; womanReasons: string[] };
  const oldScores = new Map<string, OldScore>();
  const absorb = (raw: string | null) => {
    if (!raw) return;
    try {
      const r = JSON.parse(raw) as MatchResult;
      for (const p of r.globalPairs ?? []) {
        const key = `${p.man.trim()}|${p.woman.trim()}`;
        if (!oldScores.has(key) && p.harmony > 0) {
          oldScores.set(key, { manSat: p.manSat, womanSat: p.womanSat, harmony: p.harmony, manReasons: p.manReasons, womanReasons: p.womanReasons });
        }
      }
    } catch { /* 单条归档坏了不影响其他来源 */ }
  };
  absorb(await getSetting(DS_RESULT_KEY));
  for (const w of await dsResultWeeks()) {
    if (w !== weekKey) absorb(await getSetting(`${DS_RESULT_WEEK_PREFIX}${w}`));
  }

  // 只对「旧数据里没有的新配对」打分；已有评分的对沿用，不重复花 token
  const needScoring = entries.filter((e) => !oldScores.has(`${e.man.trim()}|${e.woman.trim()}`));
  const eligible: { man: string; woman: string }[] = [];
  const skippedEntries: Entry[] = [];
  for (const e of needScoring) {
    const pair = codesOf(e);
    if (!pair) {
      skippedEntries.push(e);
      continue;
    }
    eligible.push(pair);
  }
  if (skippedEntries.length) {
    console.error(`⚠️ ${skippedEntries.length} 对因查不到人跳过打分：${skippedEntries.map((e) => `${e.man}×${e.woman}`).join("、")}`);
  }
  console.log(`沿用旧评分 ${entries.length - needScoring.length} 对 · 需新打分 ${needScoring.length} 对`);

  // 逐对 AI 打分（仅新配对）
  const prompt = (await getSetting(DS_PROMPT_KEY)) ?? DEFAULT_DS_PROMPT;
  const failures: string[] = [];
  const scores = eligible.length
    ? await scorePairs(
        pool,
        eligible,
        prompt,
        5,
        (done, total) => console.log(`打分进度 ${done}/${total}`),
        (label, err) => failures.push(`${label}：${err instanceof Error ? err.message : String(err)}`),
      )
    : new Map();

  let globalSum = 0;
  const globalPairs: MatchResult["globalPairs"] = [];
  for (const e of entries) {
    const outcome: PairOutcome = { note1: e.note1, note2: e.note2, meetSms: e.meetSms, confirm: e.confirm, booked: e.booked, ...(e.remark ? { remark: e.remark } : {}) };
    const old = oldScores.get(`${e.man.trim()}|${e.woman.trim()}`);
    if (old) {
      globalSum += old.harmony;
      globalPairs.push({ man: e.man.trim(), woman: e.woman.trim(), ...old, outcome });
      continue;
    }
    const pair = codesOf(e);
    const ps = pair ? scores.get(`${pair.man}|${pair.woman}`) : undefined;
    if (ps) {
      const manSat = mean(ps.man.rounds);
      const womanSat = mean(ps.woman.rounds);
      const harmony = Math.round(((manSat + womanSat) / 2) * 100) / 100;
      globalSum += harmony;
      globalPairs.push({ man: e.man.trim(), woman: e.woman.trim(), manSat, womanSat, harmony, manReasons: ps.man.reasons, womanReasons: ps.woman.reasons, outcome });
    } else {
      // 打分失败/查不到人也保留这一对（运营记录是真事），分数留 0、理由注明
      globalPairs.push({ man: e.man.trim(), woman: e.woman.trim(), manSat: 0, womanSat: 0, harmony: 0, manReasons: ["（该对补打分失败或未找到报名）"], womanReasons: ["（该对补打分失败或未找到报名）"], outcome });
    }
  }
  globalPairs.sort((a, b) => b.harmony - a.harmony);
  globalSum = Math.round(globalSum * 100) / 100;

  const result: MatchResult = {
    weekKey,
    ranAt: new Date().toISOString(),
    eligibleCount: eligible.length,
    globalSum,
    droppedDuplicates: [],
    skippedCount: { 配对过: 0, 异地: 0, 同班: 0, 时间无交集: 0, 地点无交集: 0 },
    scoringFailures: failures,
    globalPairs,
    // 历史周没有「各自最想配」的候选池概念：各自最想配 = 实际配对对象
    localMen: globalPairs.map((p) => ({ person: p.man, best: p.woman, harmony: p.harmony, manSat: p.manSat, womanSat: p.womanSat, manReasons: p.manReasons, womanReasons: p.womanReasons })),
    localWomen: globalPairs.map((p) => ({ person: p.woman, best: p.man, harmony: p.harmony, manSat: p.manSat, womanSat: p.womanSat, manReasons: p.manReasons, womanReasons: p.womanReasons })),
    unmatchedMen: [],
    unmatchedWomen: [],
  };

  await setSetting(`${DS_RESULT_WEEK_PREFIX}${weekKey}`, JSON.stringify(result));
  const weeks = await dsResultWeeks();
  if (!weeks.includes(weekKey)) await setSetting(DS_WEEKS_KEY, JSON.stringify([...weeks, weekKey]));
  console.log(`IMPORT_OK ${weekKey} · ${globalPairs.length} 对 · 和谐分和 ${globalSum} · 打分失败 ${failures.length} 对`);
  process.exit(0);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});

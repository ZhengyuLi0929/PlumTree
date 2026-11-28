import { TRPCError } from "@trpc/server";
import { and, eq, isNull } from "drizzle-orm";
import { timingSafeEqual } from "node:crypto";
import { z } from "zod";
import { profiles } from "../../db/schema";
import { FINAL_QUESTIONS } from "../../src/data/questions-final";
import { readAdminToken, tokenFromRequest } from "../lib/admin";
import { participatesThisWeek } from "../lib/botStore";
import { hashOtp } from "../lib/enroll";
import { env } from "../lib/env";
import { memberTokenFromRequest, readMemberToken } from "../lib/member";
import { clearOtp, getOtp } from "../lib/otp";
import { ensureTable, getDb, hasDatabase } from "../queries/connection";

export function fail(code: TRPCError["code"], message: string): never {
  throw new TRPCError({ code, message });
}

export const PREVIEW_SESSION = "preview-session";

/** 预览用户：假资料打底；本地库里 preview-session 行的修改会覆盖进来（预览也能真保存） */
export async function previewMember() {
  const answers: Record<string, number> = {};
  const timings: Record<string, number> = {};
  for (const question of FINAL_QUESTIONS) {
    answers[String(question.id)] =
      question.pole === "F" ||
      question.pole === "S" ||
      question.pole === "R" ||
      question.pole === "H"
        ? 6
        : 2;
    timings[String(question.id)] = 1200;
  }
  const order = ["words", "time", "gifts", "acts", "touch"];
  const base = {
    profile: {
      name: "预览用户",
      wechat: "preview_wx",
      phone: "13800000000",
      gender: "女",
      birthYear: 1998,
      city: "北京",
      gradClass: "2016届7班",
      mbti: "INFJ",
      height: 165,
      job: "产品经理",
      prefMinHeight: 175,
      prefBirthFrom: 1994,
      prefBirthTo: 2000,
      acceptDistance: "不接受",
      intro: "这是本地预览用的假资料，用来看登录后的页面，不会写入数据库。",
      expectation: "温和、有自己的事做、愿意沟通。",
      value: "互相尊重，不冷暴力。",
      datePrefs: null as string | null,
      participate: false as boolean,
    },
    quiz: {
      typeCode: "FSRH",
      gender: "女",
      answers,
      rankings: { rank1: order, rank2: order, rank3: order },
      timings,
    },
    chatFacts: {
      preferences: {
        regions: ["北京"],
        heightMin: 175,
        personality: ["温和", "爱聊天"],
        dealbreakers: ["抽烟"],
        notes: "对话里补充过：希望对方在北京。",
      },
      feedback: [
        "见面确认：男方见面，女方不见，这次不成",
        "回访：成了，评分 4，继续 想",
      ],
    },
    photos: [],
    matches: [
      {
        weekKey: "2026-W41",
        state: "declined",
        mine: "见面",
        theirs: "不见",
        met: null,
        score: null,
        willing: null,
      },
      {
        weekKey: "2026-W40",
        state: "done",
        mine: "见面",
        theirs: "见面",
        met: 1,
        score: 4,
        willing: "想",
      },
    ],
  };
  // 本地预览档案（preview-session）里改过的字段覆盖假数据
  try {
    if (hasDatabase()) {
      await ensureTable();
      const [saved] = await getDb()
        .select()
        .from(profiles)
        .where(eq(profiles.sessionId, PREVIEW_SESSION));
      if (saved) {
        base.profile = {
          ...base.profile,
          name: saved.name,
          wechat: saved.wechat,
          gender: saved.gender,
          birthYear: saved.birthYear,
          city: saved.city,
          gradClass: saved.gradClass,
          mbti: saved.mbti,
          height: saved.height,
          job: saved.job,
          prefMinHeight: saved.prefMinHeight,
          prefBirthFrom: saved.prefBirthFrom,
          prefBirthTo: saved.prefBirthTo,
          acceptDistance: saved.acceptDistance,
          intro: saved.intro,
          expectation: saved.expectation,
          value: saved.value,
          datePrefs: saved.datePrefs,
        } as typeof base.profile; // 可空列落到预览档案，前端已判空
        (base.profile as { participate?: boolean }).participate =
          participatesThisWeek(saved.datePrefs);
        if (saved.chatFacts) {
          try {
            base.chatFacts = JSON.parse(
              saved.chatFacts,
            ) as typeof base.chatFacts;
          } catch {
            /* 预览档案的 chat_facts 坏了就用假数据 */
          }
        }
      }
    }
  } catch {
    /* 预览覆盖失败就用假数据 */
  }
  return base;
}

export function dbUnavailable(err: unknown): never {
  console.error("[db]", err);
  fail(
    "INTERNAL_SERVER_ERROR",
    "数据库连不上。请检查 DATABASE_URL，以及 MySQL 是否已启动。",
  );
}

/** 时间模拟只允许 staging 或本地开发；TZ_ENV 明确为 prod 时即使其他配置错误也硬拒绝。 */
export function timeSimulationAllowed(req: Request) {
  const runtime = process.env.TZ_ENV?.trim().toLowerCase();
  const explicitlyProduction = runtime === "prod" || runtime === "production";
  const environmentAllowed =
    !explicitlyProduction && (runtime === "staging" || !env.isProduction);
  return environmentAllowed && req.headers.get("x-tz-sim") === "1";
}

/** 会员鉴权：从 cookie 里的 member token 拿手机号，取最新一条报名档案 */
export async function requireMemberProfile(req: Request) {
  const token = memberTokenFromRequest(req);
  if (!token) fail("UNAUTHORIZED", "请先用手机号登录");
  let phone = "";
  try {
    phone = await readMemberToken(token);
  } catch {
    fail("UNAUTHORIZED", "登录已过期，请重新获取验证码");
  }
  await ensureTable();
  const db = getDb();
  const people = await db
    .select()
    .from(profiles)
    .where(and(eq(profiles.phone, phone), isNull(profiles.mergedIntoProfileId)));
  const profile = people.sort((a, b) => b.id - a.id)[0];
  if (!profile) fail("NOT_FOUND", "没有找到这个手机号的报名资料");
  // 时间模拟是测试环境（staging / 本地开发）专属能力，生产环境一律禁用：
  // 即使账号残留 sim_date、即使带着 beta=1 灰度链接和 x-tz-sim 头，正式环境也按真实时间走。
  if (!__STAGING_BUILD__ || !timeSimulationAllowed(req)) profile.simDate = null;
  return profile;
}

export async function requireAdmin(req: Request) {
  const token = tokenFromRequest(req);
  if (!token) fail("UNAUTHORIZED", "请先输入管理员密码");
  try {
    await readAdminToken(token);
  } catch {
    fail("UNAUTHORIZED", "登录已过期，请重新输入管理员密码");
  }
}

/** 校验短信验证码：过期/错码 fail，成功则作废 */
export async function verifyOtpCode(phone: string, code: string) {
  const row = await getOtp(phone);
  const now = Date.now();
  if (!row || row.expiresAt < now)
    fail("BAD_REQUEST", "验证码已过期，请重新获取");
  const actual = Buffer.from(hashOtp(phone, code));
  const expected = Buffer.from(row.codeHash);
  if (actual.length !== expected.length || !timingSafeEqual(actual, expected)) {
    fail("UNAUTHORIZED", "验证码不对");
  }
  await clearOtp(phone);
}

export const likertAnswers = z.record(
  z.string(),
  z.number().int().min(1).max(7),
);
export const rankingAnswers = z.record(
  z.string(),
  z.array(z.string()).length(5),
);

export const currentYear = new Date().getFullYear();

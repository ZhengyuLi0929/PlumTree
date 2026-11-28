import { z } from "zod";
import { profiles, responses, responsesV2, responsesV3 } from "../../db/schema";
import { insertPoolEntry } from "../lib/botStore";
import {
  isValidInvite,
  normalizeWechat,
  readEnroll,
  signEnroll,
} from "../lib/enroll";
import { linkQuizToProfile, optionalMemberProfile } from "../lib/accountIdentity";
import { createRouter, publicQuery } from "../middleware";
import { ensureTable, getDb, hasDatabase } from "../queries/connection";

import {
  currentYear,
  dbUnavailable,
  fail,
  likertAnswers,
  rankingAnswers,
} from "./shared";

export const enrollmentRouter = createRouter({
  submit: publicQuery
    .input(
      z.object({
        sessionId: z.string().min(8).max(64),
        typeCode: z.string().length(4),
        answers: likertAnswers,
        rankings: rankingAnswers,
      }),
    )
    .mutation(async ({ input }) => {
      await ensureTable();
      const db = getDb();
      await db.insert(responses).values({
        sessionId: input.sessionId,
        typeCode: input.typeCode,
        answers: JSON.stringify(input.answers),
        rankings: JSON.stringify(input.rankings),
      });
      return { ok: true };
    }),

  // 题库 v2 作答提交（首题已收集性别）

  submitV2: publicQuery
    .input(
      z.object({
        sessionId: z.string().min(8).max(64),
        typeCode: z.string().length(4),
        gender: z.enum(["男", "女"]),
        answers: likertAnswers,
        rankings: rankingAnswers,
      }),
    )
    .mutation(async ({ input }) => {
      await ensureTable();
      const db = getDb();
      await db.insert(responsesV2).values({
        sessionId: input.sessionId,
        typeCode: input.typeCode,
        gender: input.gender,
        answers: JSON.stringify(input.answers),
        rankings: JSON.stringify(input.rankings),
      });
      return { ok: true };
    }),

  // 最终版题库（51 题）提交，含每题作答毫秒数

  submitV3: publicQuery
    .input(
      z.object({
        sessionId: z.string().min(8).max(64),
        typeCode: z.string().length(4),
        gender: z.enum(["男", "女"]),
        answers: likertAnswers,
        rankings: rankingAnswers,
        timings: z.record(z.string(), z.number().int().min(0).max(600_000)),
      }),
    )
    .mutation(async ({ input, ctx }) => {
      if (!hasDatabase()) {
        return { ok: true, stored: false };
      }
      try {
        await ensureTable();
      } catch (err) {
        dbUnavailable(err);
      }
      const db = getDb();
      const member = await optionalMemberProfile(ctx.req);
      await db.insert(responsesV3).values({
        sessionId: input.sessionId,
        typeCode: input.typeCode,
        gender: input.gender,
        answers: JSON.stringify(input.answers),
        rankings: JSON.stringify(input.rankings),
        timings: JSON.stringify(input.timings),
        profileId: member?.id ?? null,
      });
      return { ok: true, stored: true };
    }),

  startEnroll: publicQuery
    .input(
      z.object({
        sessionId: z.string().min(8).max(64),
        wechat: z.string(),
        inviteCode: z.string(),
      }),
    )
    .mutation(async ({ input }) => {
      if (!isValidInvite(input.inviteCode))
        fail("BAD_REQUEST", "邀请码不正确，暂时不能参加匹配");
      const wechat = normalizeWechat(input.wechat);
      if (wechat.length < 2 || wechat.length > 64)
        fail("BAD_REQUEST", "请填写微信号");
      const token = await signEnroll({
        phone: "",
        wechat,
        sessionId: input.sessionId,
      });
      return { ok: true, token, wechat };
    }),

  // 校友约会计划报名（须先完成邀请码 + 微信号）

  register: publicQuery
    .input(
      z
        .object({
          token: z.string().min(16),
          sessionId: z.string().min(8).max(64),
          name: z.string().trim().min(1).max(64),
          gender: z.enum(["男", "女"]),
          birthYear: z
            .number()
            .int()
            .min(currentYear - 80)
            .max(currentYear - 16),
          city: z.string().trim().min(1).max(64),
          gradClass: z.string().trim().min(1).max(64),
          mbti: z.string().trim().max(8).optional(),
          height: z.number().int().min(130).max(230).optional(),
          job: z.string().trim().max(64).optional(),
          prefMinHeight: z.number().int().min(140).max(210).optional(),
          prefBirthFrom: z
            .number()
            .int()
            .min(currentYear - 80)
            .max(currentYear - 16)
            .optional(),
          prefBirthTo: z
            .number()
            .int()
            .min(currentYear - 80)
            .max(currentYear - 16)
            .optional(),
          acceptDistance: z.enum(["接受", "不接受", "看情况"]).optional(),
          intro: z
            .string()
            .trim()
            .min(30, "自我介绍至少写 30 字，匹配要靠它了解你")
            .max(300),
          expectation: z.string().trim().max(300).optional(),
          value: z.string().trim().max(300).optional(),
          consent: z.literal(true, { error: "请先阅读并勾选《隐私政策》" }),
        })
        .refine(
          (v) =>
            v.prefBirthFrom === undefined ||
            v.prefBirthTo === undefined ||
            v.prefBirthFrom <= v.prefBirthTo,
          { message: "期望出生年范围下限不能大于上限" },
        )
        .refine(
          // 法定婚龄校验（按当年计算）：男 22 / 女 20
          (v) =>
            v.gender === "男"
              ? v.birthYear <= currentYear - 22
              : v.birthYear <= currentYear - 20,
          {
            message:
              "还没到法定婚龄（男 22 / 女 20），先好好长大，过两年再来～",
          },
        ),
    )
    .mutation(async ({ input }) => {
      let claims;
      try {
        claims = await readEnroll(input.token);
      } catch {
        fail("UNAUTHORIZED", "请先填写邀请码和微信号");
      }
      if (claims.sessionId !== input.sessionId)
        fail("UNAUTHORIZED", "报名凭证与本次测试不匹配，请重新验证");
      if (!hasDatabase())
        fail(
          "PRECONDITION_FAILED",
          "本机尚未配置数据库，资料无法写入。请先按 .env.example 启动 MySQL。",
        );

      try {
        await ensureTable();
      } catch (err) {
        dbUnavailable(err);
      }
      const db = getDb();
      const inserted = await db.insert(profiles).values({
        sessionId: input.sessionId,
        name: input.name,
        wechat: claims.wechat,
        phone: "",
        gender: input.gender,
        birthYear: input.birthYear,
        city: input.city,
        gradClass: input.gradClass,
        mbti: input.mbti || null,
        height: input.height ?? null,
        job: input.job || null,
        prefMinHeight: input.prefMinHeight ?? null,
        prefBirthFrom: input.prefBirthFrom ?? null,
        prefBirthTo: input.prefBirthTo ?? null,
        acceptDistance: input.acceptDistance || null,
        intro: input.intro || null,
        expectation: input.expectation || null,
        value: input.value || null,
        consentAt: new Date(),
      });
      const profileId = Number(inserted[0].insertId);
      await linkQuizToProfile(input.sessionId, profileId);
      // 报名即入匹配池（org_tag 默认 default，后台可调整）
      await insertPoolEntry(profileId, input.gender);
      return { ok: true };
    }),
});

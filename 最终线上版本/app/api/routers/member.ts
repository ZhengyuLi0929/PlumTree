import { and, eq, isNull, or } from "drizzle-orm";
import { z } from "zod";
import { matches, memberCredentials, profiles, responsesV3 } from "../../db/schema";
import { participatesThisWeek } from "../lib/botStore";
import { isoWeekKey, normalizePhone, PHONE_RE } from "../lib/enroll";
import { env } from "../lib/env";
import {
  memberCookieHeader,
  memberTokenFromRequest,
  readMemberToken,
  signMember,
} from "../lib/member";
import { addPhoto, listPhotos, removePhoto } from "../lib/photos";
import { createRouter, publicQuery } from "../middleware";
import { ensureTable, getDb } from "../queries/connection";

import {
  currentYear,
  fail,
  PREVIEW_SESSION,
  previewMember,
  requireMemberProfile,
} from "./shared";

export const memberRouter = createRouter({
  memberMe: publicQuery
    .input(z.object({ preview: z.boolean().optional() }).optional())
    .query(async ({ input, ctx }) => {
      if (input?.preview) {
        // 预览对所有人开放（纯假数据 + 本地 preview 档案），但 previewUpdate 写库仍只在开发环境
        return await previewMember();
      }
      const token = memberTokenFromRequest(ctx.req);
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
      const quizzes = await db
        .select()
        .from(responsesV3)
        .where(
          or(
            eq(responsesV3.profileId, profile.id),
            and(
              isNull(responsesV3.profileId),
              eq(responsesV3.sessionId, profile.sessionId),
            ),
          ),
        );
      const quiz = quizzes.sort((a, b) => b.id - a.id)[0];
      const pairRows = await db
        .select()
        .from(matches)
        .where(
          or(
            eq(matches.manProfileId, profile.id),
            eq(matches.womanProfileId, profile.id),
          ),
        );
      const recent = pairRows.sort((a, b) => b.id - a.id).slice(0, 5);
      let chatFacts: {
        preferences?: Record<string, unknown>;
        feedback?: string[];
      } = {};
      if (profile.chatFacts) {
        try {
          chatFacts = JSON.parse(profile.chatFacts) as typeof chatFacts;
        } catch {
          chatFacts = {};
        }
      }
      const word = (value: string | null) =>
        value === "yes" ? "见面" : value === "no" ? "不见" : "未回复";
      return {
        profile: {
          name: profile.name,
          wechat: profile.wechat,
          phone: profile.phone,
          gender: profile.gender,
          birthYear: profile.birthYear,
          city: profile.city,
          gradClass: profile.gradClass,
          mbti: profile.mbti,
          height: profile.height,
          job: profile.job,
          prefMinHeight: profile.prefMinHeight,
          prefBirthFrom: profile.prefBirthFrom,
          prefBirthTo: profile.prefBirthTo,
          acceptDistance: profile.acceptDistance,
          intro: profile.intro,
          expectation: profile.expectation,
          value: profile.value,
          datePrefs: profile.datePrefs,
          participate: participatesThisWeek(profile.datePrefs),
        },
        photos: await listPhotos(profile.id),
        quiz: quiz
          ? {
              typeCode: quiz.typeCode,
              gender: quiz.gender,
              answers: JSON.parse(quiz.answers) as Record<string, number>,
              rankings: JSON.parse(quiz.rankings) as Record<string, string[]>,
              timings: JSON.parse(quiz.timings) as Record<string, number>,
            }
          : null,
        chatFacts,
        matches: recent.map((row) => {
          const mine =
            row.manProfileId === profile.id ? row.manReply : row.womanReply;
          const theirs =
            row.manProfileId === profile.id ? row.womanReply : row.manReply;
          return {
            weekKey: row.weekKey,
            state: row.state,
            mine: word(mine),
            theirs: word(theirs),
            met: row.met,
            score: row.score,
            willing: row.willing,
          };
        }),
      };
    }),

  /** 会员修改自己的资料（白名单字段；改手机号会同时换登录态） */

  memberUpdate: publicQuery
    .input(
      z.object({
        name: z.string().trim().min(1).max(64).optional(),
        gender: z.enum(["男", "女"]).optional(),
        birthYear: z.number().int().min(1946).max(2010).nullable().optional(),
        phone: z.string().min(11).max(20).nullable().optional(),
        wechat: z.string().trim().min(2).max(64).optional(),
        city: z.string().trim().min(1).max(64).optional(),
        gradClass: z.string().trim().min(1).max(64).optional(),
        mbti: z.string().trim().max(8).optional(),
        height: z.number().int().min(130).max(230).nullable().optional(),
        job: z.string().trim().max(64).optional(),
        prefMinHeight: z.number().int().min(140).max(210).nullable().optional(),
        prefBirthFrom: z
          .number()
          .int()
          .min(currentYear - 80)
          .max(currentYear - 16)
          .nullable()
          .optional(),
        prefBirthTo: z
          .number()
          .int()
          .min(currentYear - 80)
          .max(currentYear - 16)
          .nullable()
          .optional(),
        acceptDistance: z
          .enum(["接受", "不接受", "看情况"])
          .nullable()
          .optional(),
        intro: z.string().trim().min(30).max(300).optional(),
        expectation: z.string().trim().max(300).optional(),
        value: z.string().trim().max(300).optional(),
      }),
    )
    .mutation(async ({ input, ctx }) => {
      const profile = await requireMemberProfile(ctx.req);
      const patch: Record<string, unknown> = {};
      const { phone: rawPhone, ...rest } = input;
      for (const [k, v] of Object.entries(rest)) {
        if (v !== undefined) patch[k] = v === "" ? null : v;
      }
      if (rawPhone !== undefined) {
        if (rawPhone === null) {
          patch.phone = null;
        } else {
          const phone = normalizePhone(rawPhone);
          if (!PHONE_RE.test(phone))
            fail("BAD_REQUEST", "请填写有效的大陆手机号");
          patch.phone = phone;
        }
      }
      if (Object.keys(patch).length === 0)
        fail("BAD_REQUEST", "没有要修改的字段");
      if (
        patch.prefBirthFrom != null &&
        patch.prefBirthTo != null &&
        (patch.prefBirthFrom as number) > (patch.prefBirthTo as number)
      ) {
        fail("BAD_REQUEST", "期望出生年范围下限不能大于上限");
      }
      const db = getDb();
      const nextPhone = typeof patch.phone === "string" && patch.phone ? patch.phone : null;
      const changingPhone = nextPhone !== null && profile.phone !== nextPhone;
      if (changingPhone) {
        // 先拒绝冲突，再用事务保证资料与凭证要么一起迁移、要么都不变。
        const [existingProfile] = await db.select({ id: profiles.id }).from(profiles).where(eq(profiles.phone, nextPhone)).limit(1);
        const [existingCredential] = await db.select({ phone: memberCredentials.phone }).from(memberCredentials).where(eq(memberCredentials.phone, nextPhone)).limit(1);
        if (existingProfile || existingCredential) fail("CONFLICT", "这个手机号已有账号，不能换绑");
      }
      await db.transaction(async (tx) => {
        await tx.update(profiles).set(patch).where(eq(profiles.id, profile.id));
        if (changingPhone && profile.phone) {
          const [credential] = await tx.select().from(memberCredentials).where(eq(memberCredentials.phone, profile.phone));
          if (credential) {
            await tx.delete(memberCredentials).where(eq(memberCredentials.phone, profile.phone));
            await tx.insert(memberCredentials).values({ phone: nextPhone, passwordHash: credential.passwordHash });
          }
        }
      });
      // 手机号换了：登录态跟着新手机号走
      if (typeof patch.phone === "string" && patch.phone) {
        ctx.resHeaders.append(
          "Set-Cookie",
          memberCookieHeader(await signMember(patch.phone)),
        );
      }
      return { ok: true };
    }),

  /** 保存本周约会倾向（地点/活动/时间多选 + 自定义文本 + 是否参加本周） */

  memberSaveDatePrefs: publicQuery
    .input(
      z.object({
        participate: z.boolean(),
        locations: z.array(z.string().max(32)).max(17),
        activities: z.array(z.string().max(32)).max(5),
        times: z.array(z.string().max(20)).max(8),
        customLocation: z.string().trim().max(100).optional(),
        customActivity: z.string().trim().max(100).optional(),
      }),
    )
    .mutation(async ({ input, ctx }) => {
      const profile = await requireMemberProfile(ctx.req);
      // 打开参加开关就必须填齐地点/活动/时间
      if (input.participate) {
        if (
          !input.locations.length ||
          !input.activities.length ||
          !input.times.length
        ) {
          fail(
            "BAD_REQUEST",
            "参加本周匹配需要填齐：倾向地点、倾向活动、可约会时间",
          );
        }
      }
      // 参与意愿会延续到后续周；保存偏好时保留本周的「保留同桌」选择。
      let existing: { keepLastMatch?: unknown } = {};
      try {
        existing = profile.datePrefs ? JSON.parse(profile.datePrefs) : {};
      } catch {
        existing = {};
      }
      const keepLastMatch =
        existing.keepLastMatch &&
        typeof existing.keepLastMatch === "object" &&
        (existing.keepLastMatch as { weekKey?: string }).weekKey ===
          isoWeekKey()
          ? existing.keepLastMatch
          : undefined;
      await getDb()
        .update(profiles)
        .set({
          datePrefs: JSON.stringify({
            ...input,
            ...(keepLastMatch ? { keepLastMatch } : {}),
            weekKey: isoWeekKey(),
          }),
        })
        .where(eq(profiles.id, profile.id));
      return { ok: true };
    }),

  memberSetKeepLastMatch: publicQuery
    .input(z.object({ keep: z.boolean() }))
    .mutation(async ({ input, ctx }) => {
      const profile = await requireMemberProfile(ctx.req);
      const { effectiveNow } = await import("../lib/webMember");
      const { setRetentionChoice } = await import("../lib/retention");
      return setRetentionChoice(profile, input.keep, effectiveNow(profile));
    }),

  /** 保存「我的择偶需求」：本人确认/修改后的文本存进 chat_facts.preferences.summary，
      丘比特继续聊天时沉淀的结构化字段保留；匹配时 summary 优先（见 chatFactsForMatching）。 */

  memberSavePreferences: publicQuery
    .input(z.object({ text: z.string().trim().max(500) }))
    .mutation(async ({ input, ctx }) => {
      const profile = await requireMemberProfile(ctx.req);
      let facts: Record<string, unknown> = {};
      try {
        facts = profile.chatFacts
          ? (JSON.parse(profile.chatFacts) as Record<string, unknown>)
          : {};
      } catch {
        facts = {};
      }
      const prefs = (
        facts.preferences &&
        typeof facts.preferences === "object" &&
        !Array.isArray(facts.preferences)
          ? { ...(facts.preferences as Record<string, unknown>) }
          : {}
      ) as Record<string, unknown>;
      if (input.text) prefs.summary = input.text;
      else delete prefs.summary;
      facts.preferences = prefs;
      facts.updatedAt = new Date().toISOString();
      await getDb()
        .update(profiles)
        .set({ chatFacts: JSON.stringify(facts) })
        .where(eq(profiles.id, profile.id));
      return { ok: true };
    }),

  /** 预览模式专用：把修改写进 preview-session 档案（仅本地开发可用） */

  previewUpdate: publicQuery
    .input(
      z.object({
        profile: z
          .object({
            name: z.string().trim().min(1).max(64).optional(),
            gender: z.enum(["男", "女"]).optional(),
            birthYear: z
              .number()
              .int()
              .min(1946)
              .max(2010)
              .nullable()
              .optional(),
            wechat: z.string().trim().max(64).optional(),
            city: z.string().trim().max(64).nullable().optional(),
            gradClass: z.string().trim().max(64).nullable().optional(),
            mbti: z.string().trim().max(8).nullable().optional(),
            height: z.number().int().min(130).max(230).nullable().optional(),
            job: z.string().trim().max(64).nullable().optional(),
            prefMinHeight: z
              .number()
              .int()
              .min(140)
              .max(210)
              .nullable()
              .optional(),
            prefBirthFrom: z.number().int().nullable().optional(),
            prefBirthTo: z.number().int().nullable().optional(),
            acceptDistance: z
              .enum(["接受", "不接受", "看情况"])
              .nullable()
              .optional(),
            intro: z.string().trim().max(300).optional(),
            expectation: z.string().trim().max(300).optional(),
            value: z.string().trim().max(300).optional(),
          })
          .optional(),
        datePrefs: z
          .object({
            participate: z.boolean().optional(),
            locations: z.array(z.string().max(32)).max(17),
            activities: z.array(z.string().max(32)).max(5),
            times: z.array(z.string().max(20)).max(8),
            customLocation: z.string().trim().max(100).optional(),
            customActivity: z.string().trim().max(100).optional(),
          })
          .optional(),
      }),
    )
    .mutation(async ({ input }) => {
      if (env.isProduction) fail("FORBIDDEN", "预览只在本地开发打开");
      await ensureTable();
      const db = getDb();
      const [existing] = await db
        .select()
        .from(profiles)
        .where(eq(profiles.sessionId, PREVIEW_SESSION));
      const patch: Record<string, unknown> = { ...(input.profile ?? {}) };
      if (input.datePrefs)
        patch.datePrefs = JSON.stringify({
          ...input.datePrefs,
          weekKey: isoWeekKey(),
        });
      if (existing) {
        if (Object.keys(patch).length)
          await db
            .update(profiles)
            .set(patch)
            .where(eq(profiles.id, existing.id));
      } else {
        await db.insert(profiles).values({
          sessionId: PREVIEW_SESSION,
          name: "预览用户",
          wechat: "preview_wx",
          phone: "13800000000",
          gender: "女",
          birthYear: 1998,
          city: "北京",
          gradClass: "2016届7班",
          ...patch,
        });
      }
      return { ok: true };
    }),

  /** 上传照片（base64，最多 9 张） */

  memberUploadPhoto: publicQuery
    .input(
      z.object({
        mime: z.string().max(32),
        dataBase64: z
          .string()
          .max(
            12_000_000,
            "图片太大，请换一张小一点的（手机照片直接传一般都没问题）",
          ),
      }),
    )
    .mutation(async ({ input, ctx }) => {
      const profile = await requireMemberProfile(ctx.req);
      try {
        const photo = await addPhoto(profile.id, input.mime, input.dataBase64);
        return { ok: true as const, photo };
      } catch (err) {
        fail("BAD_REQUEST", err instanceof Error ? err.message : "上传失败");
      }
    }),

  memberDeletePhoto: publicQuery
    .input(z.object({ id: z.number().int().positive() }))
    .mutation(async ({ input, ctx }) => {
      const profile = await requireMemberProfile(ctx.req);
      const ok = await removePhoto(profile.id, input.id);
      if (!ok) fail("NOT_FOUND", "照片不存在");
      return { ok: true };
    }),
});

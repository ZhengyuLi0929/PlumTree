import { TRPCError } from "@trpc/server";
import { and, eq, isNull } from "drizzle-orm";
import { randomUUID } from "node:crypto";
import { z } from "zod";
import { memberCredentials, profiles, responsesV3 } from "../../db/schema";
import {
  adminCookieHeader,
  adminPasswordConfigured,
  adminPasswordMatches,
  clearAdminCookieHeader,
  signAdmin,
} from "../lib/admin";
import { linkQuizToProfile } from "../lib/accountIdentity";
import { hashPassword, setPassword, verifyPassword } from "../lib/credentials";
import { hashOtp, normalizePhone, PHONE_RE, randomOtp } from "../lib/enroll";
import { env, smsConfigured } from "../lib/env";
import {
  clearMemberCookieHeader,
  memberCookieHeader,
  signMember,
} from "../lib/member";
import { getOtp, putOtp } from "../lib/otp";
import { sendOtpSms } from "../lib/sms";
import { createRouter, publicQuery } from "../middleware";
import { ensureTable, getDb } from "../queries/connection";

import { fail, requireMemberProfile, verifyOtpCode } from "./shared";

export const authRouter = createRouter({
  adminLogin: publicQuery
    .input(z.object({ password: z.string().min(1).max(128) }))
    .mutation(async ({ input, ctx }) => {
      if (!adminPasswordConfigured())
        fail("PRECONDITION_FAILED", "服务器尚未配置 ADMIN_PASSWORD");
      if (!adminPasswordMatches(input.password))
        fail("UNAUTHORIZED", "管理员密码不正确");
      const token = await signAdmin();
      ctx.resHeaders.append("Set-Cookie", adminCookieHeader(token));
      return { ok: true, token };
    }),

  adminLogout: publicQuery.mutation(async ({ ctx }) => {
    ctx.resHeaders.append("Set-Cookie", clearAdminCookieHeader());
    return { ok: true };
  }),

  sendLoginCode: publicQuery
    .input(
      z.object({
        name: z.string().trim().min(1).max(64),
        phone: z.string().min(11).max(20),
      }),
    )
    .mutation(async ({ input }) => {
      const phone = normalizePhone(input.phone);
      if (!PHONE_RE.test(phone)) fail("BAD_REQUEST", "请填写有效的大陆手机号");
      if (!smsConfigured() && env.isProduction)
        fail("PRECONDITION_FAILED", "短信服务还没配好，暂时不能发验证码");
      await ensureTable();
      const db = getDb();
      const people = await db
        .select()
        .from(profiles)
        .where(and(eq(profiles.phone, phone), isNull(profiles.mergedIntoProfileId)));
      if (people.length > 0) {
        // 手机号有档案：姓名必须对得上其中一条
        if (!people.some((p) => p.name.trim() === input.name)) {
          fail(
            "NOT_FOUND",
            "这个手机号和姓名对不上。请使用校友活动登记的手机号",
          );
        }
      } else {
        // 手机号没档案：只放行"姓名有报名记录、且还没绑定手机号"的情况
        const sameName = await db
          .select()
          .from(profiles)
          .where(
            and(
              eq(profiles.name, input.name),
              eq(profiles.phone, ""),
              isNull(profiles.mergedIntoProfileId),
            ),
          );
        if (sameName.length === 0) {
          fail(
            "NOT_FOUND",
            "没有找到这个名字的报名记录，请确认和测试时填的一致",
          );
        }
        if (sameName.length > 1)
          fail("CONFLICT", "检测到多份同名待绑定档案，请联系组织者确认");
      }
      const now = Date.now();
      const existing = await getOtp(phone);
      if (existing && now - existing.sentAt < 60_000)
        fail("TOO_MANY_REQUESTS", "验证码刚发过，请 60 秒后再试");
      let hourStarted = existing?.hourStarted ?? now;
      let hourCount = existing?.hourCount ?? 0;
      if (now - hourStarted > 3_600_000) {
        hourStarted = now;
        hourCount = 0;
      }
      if (hourCount >= 5)
        fail("TOO_MANY_REQUESTS", "这个小时的验证码次数用完了");
      const code = randomOtp();
      // 本地开发没配短信时不发信，直接把验证码带回给前端（仅开发用）
      const devOnly = !smsConfigured();
      if (!devOnly) await sendOtpSms(phone, code);
      await putOtp({
        phone,
        codeHash: hashOtp(phone, code),
        expiresAt: now + 10 * 60_000,
        sentAt: now,
        hourStarted,
        hourCount: hourCount + 1,
      });
      return devOnly ? { ok: true, devCode: code } : { ok: true };
    }),

  verifyLoginCode: publicQuery
    .input(
      z.object({
        phone: z.string().min(11).max(20),
        code: z.string().regex(/^\d{6}$/),
        name: z.string().trim().min(1).max(64).optional(),
      }),
    )
    .mutation(async ({ input, ctx }) => {
      const phone = normalizePhone(input.phone);
      if (!PHONE_RE.test(phone)) fail("BAD_REQUEST", "请填写有效的大陆手机号");
      await verifyOtpCode(phone, input.code);
      // 报名留了姓名但还没绑定手机号的唯一档案，这次登录顺手补上手机号并接管测试。
      if (input.name) {
        await ensureTable();
        const db = getDb();
        const claimable = await db
          .select()
          .from(profiles)
          .where(
            and(
              eq(profiles.name, input.name),
              eq(profiles.phone, ""),
              isNull(profiles.mergedIntoProfileId),
            ),
          );
        if (claimable.length > 1)
          fail("CONFLICT", "检测到多份同名待绑定档案，请联系组织者确认");
        const claimed = claimable[0];
        if (claimed) {
          await db.update(profiles).set({ phone }).where(eq(profiles.id, claimed.id));
          await linkQuizToProfile(claimed.sessionId, claimed.id);
        }
      }
      ctx.resHeaders.append(
        "Set-Cookie",
        memberCookieHeader(await signMember(phone)),
      );
      return { ok: true };
    }),

  // 姓名+手机号登录（不发短信验证码，直接对报名记录）

  memberLoginByName: publicQuery
    .input(
      z.object({
        name: z.string().trim().min(1).max(64),
        phone: z.string().min(11).max(20),
      }),
    )
    .mutation(async ({ input, ctx }) => {
      const phone = normalizePhone(input.phone);
      if (!PHONE_RE.test(phone)) fail("BAD_REQUEST", "请填写有效的大陆手机号");
      await ensureTable();
      const db = getDb();
      const people = await db
        .select()
        .from(profiles)
        .where(and(eq(profiles.phone, phone), isNull(profiles.mergedIntoProfileId)));
      const named = people.filter((p) => p.name.trim() === input.name);
      const profile = named.sort((a, b) => b.id - a.id)[0];
      if (!profile) fail("NOT_FOUND", "姓名和手机号对不上报名记录");
      ctx.resHeaders.append(
        "Set-Cookie",
        memberCookieHeader(await signMember(phone)),
      );
      return { ok: true, name: profile.name };
    }),

  // 测试完成后的快速注册：验证码 + 姓名 + 手机号 + 同意隐私政策

  memberRegister: publicQuery
    .input(
      z.object({
        sessionId: z.string().min(8).max(64),
        name: z.string().trim().min(1).max(64),
        phone: z.string().min(11).max(20),
        code: z.string().regex(/^\d{6}$/),
        consent: z.literal(true, { error: "请先阅读并勾选《隐私政策》" }),
      }),
    )
    .mutation(async ({ input, ctx }) => {
      const phone = normalizePhone(input.phone);
      if (!PHONE_RE.test(phone)) fail("BAD_REQUEST", "请填写有效的大陆手机号");
      await verifyOtpCode(phone, input.code);
      await ensureTable();
      const db = getDb();
      // 手机号已有档案：视为老会员登录，直接签 cookie
      const people = await db
        .select()
        .from(profiles)
        .where(and(eq(profiles.phone, phone), isNull(profiles.mergedIntoProfileId)));
      if (people.length > 0) {
        const profile = people.sort((a, b) => b.id - a.id)[0];
        await linkQuizToProfile(input.sessionId, profile.id);
        ctx.resHeaders.append(
          "Set-Cookie",
          memberCookieHeader(await signMember(phone)),
        );
        return { ok: true, created: false };
      }
      // 性别取该 sessionId 最新一次测试作答；没做过测试不让注册
      const quizzes = await db
        .select()
        .from(responsesV3)
        .where(eq(responsesV3.sessionId, input.sessionId));
      const quiz = quizzes.sort((a, b) => b.id - a.id)[0];
      if (!quiz) fail("BAD_REQUEST", "请先完成恋爱人格测试");
      const claimable = await db
        .select()
        .from(profiles)
        .where(
          and(
            eq(profiles.name, input.name),
            eq(profiles.phone, ""),
            isNull(profiles.mergedIntoProfileId),
          ),
        );
      if (claimable.length > 1)
        fail("CONFLICT", "检测到多份同名待绑定档案，请联系组织者确认");
      const claimed = claimable[0];
      if (claimed) {
        await db.update(profiles).set({ phone }).where(eq(profiles.id, claimed.id));
        await linkQuizToProfile(claimed.sessionId, claimed.id);
        await linkQuizToProfile(input.sessionId, claimed.id);
        ctx.resHeaders.append(
          "Set-Cookie",
          memberCookieHeader(await signMember(phone)),
        );
        return { ok: true, created: false, claimed: true };
      }
      const inserted = await db.insert(profiles).values({
        sessionId: input.sessionId,
        name: input.name,
        wechat: "",
        phone,
        gender: quiz.gender,
        birthYear: null,
        city: null,
        gradClass: null,
        consentAt: new Date(),
      });
      await linkQuizToProfile(input.sessionId, Number(inserted[0].insertId));
      ctx.resHeaders.append(
        "Set-Cookie",
        memberCookieHeader(await signMember(phone)),
      );
      return { ok: true, created: true };
    }),

  memberLogout: publicQuery.mutation(async ({ ctx }) => {
    ctx.resHeaders.append("Set-Cookie", clearMemberCookieHeader());
    return { ok: true };
  }),

  /** 临时登录方式：姓名 + 手机号 + 初始密码（密码由组织者手动发放） */

  memberLoginPassword: publicQuery
    .input(
      z.object({
        name: z.string().trim().min(1).max(64),
        phone: z.string().min(11).max(20),
        password: z.string().min(6).max(64),
      }),
    )
    .mutation(async ({ input, ctx }) => {
      const phone = normalizePhone(input.phone);
      if (!PHONE_RE.test(phone)) fail("BAD_REQUEST", "请填写有效的大陆手机号");
      await ensureTable();
      const db = getDb();
      const people = await db
        .select()
        .from(profiles)
        .where(and(eq(profiles.phone, phone), isNull(profiles.mergedIntoProfileId)));
      const named = people.filter((p) => p.name.trim() === input.name.trim());
      const profile = named.sort((a, b) => b.id - a.id)[0]; // 重复报名以最新一条为准
      if (!profile) {
        // 名单外的人（报了名但没手机号记录）：第一次登录，填什么手机号就用什么，
        // 输入的密码直接成为 TA 的密码（冷启动，熟人场不验证）
        const byName = await db
          .select()
          .from(profiles)
          .where(
            and(
              eq(profiles.name, input.name.trim()),
              eq(profiles.phone, ""),
              isNull(profiles.mergedIntoProfileId),
            ),
          );
        if (byName.length > 1)
          fail("CONFLICT", "检测到多份同名待绑定档案，请联系组织者确认");
        const first = byName[0];
        if (!first) fail("NOT_FOUND", "姓名和手机号对不上报名记录");
        if (input.password.length < 8)
          fail(
            "BAD_REQUEST",
            "第一次登录请设置至少 8 位密码（以后就用它登录）",
          );
        await db
          .update(profiles)
          .set({ phone })
          .where(eq(profiles.id, first.id));
        await linkQuizToProfile(first.sessionId, first.id);
        await setPassword(phone, input.password);
        ctx.resHeaders.append(
          "Set-Cookie",
          memberCookieHeader(await signMember(phone)),
        );
        return { ok: true, name: first.name, created: true };
      }
      const ok = await verifyPassword(phone, input.password);
      if (ok === null)
        fail("PRECONDITION_FAILED", "还没有给你发初始密码，请联系组织者获取");
      if (!ok) fail("UNAUTHORIZED", "密码不对，再试一次");
      ctx.resHeaders.append(
        "Set-Cookie",
        memberCookieHeader(await signMember(phone)),
      );
      return { ok: true, name: profile.name };
    }),

  /** 新用户自助注册：优先认领唯一待绑定档案；没有可认领档案时才创建新账号。 */

  memberRegisterPassword: publicQuery
    .input(
      z
        .object({
          name: z.string().trim().min(1, "请填写姓名").max(64),
          phone: z.string().min(11).max(20),
          password: z
            .string()
            .min(8, "密码至少 8 位")
            .max(32, "密码最多 32 位")
            .regex(
              /^(?=.*[a-zA-Z])(?=.*\d)[\x21-\x7e]+$/,
              "密码要同时包含字母和数字",
            ),
          passwordAgain: z.string().min(1).max(32),
        })
        .refine((v) => v.password === v.passwordAgain, {
          message: "两次输入的密码不一致",
          path: ["passwordAgain"],
        }),
    )
    .mutation(async ({ input, ctx }) => {
      const phone = normalizePhone(input.phone);
      if (!PHONE_RE.test(phone)) fail("BAD_REQUEST", "请填写有效的大陆手机号");
      await ensureTable();
      const db = getDb();
      const [existingProfile] = await db
        .select({ id: profiles.id })
        .from(profiles)
        .where(and(eq(profiles.phone, phone), isNull(profiles.mergedIntoProfileId)))
        .limit(1);
      const [existingCredential] = await db
        .select({ phone: memberCredentials.phone })
        .from(memberCredentials)
        .where(eq(memberCredentials.phone, phone))
        .limit(1);
      if (existingProfile || existingCredential)
        fail("CONFLICT", "这个手机号已有账号，请直接登录");
      const claimable = await db
        .select()
        .from(profiles)
        .where(
          and(
            eq(profiles.name, input.name),
            eq(profiles.phone, ""),
            isNull(profiles.mergedIntoProfileId),
          ),
        );
      if (claimable.length > 1)
        fail("CONFLICT", "检测到多份同名待绑定档案，请联系组织者确认");
      const claimed = claimable[0];
      try {
        await db.transaction(async (tx) => {
          await tx
            .insert(memberCredentials)
            .values({ phone, passwordHash: hashPassword(input.password) });
          if (claimed) {
            const updated = await tx
              .update(profiles)
              .set({ phone })
              .where(
                and(
                  eq(profiles.id, claimed.id),
                  eq(profiles.phone, ""),
                  isNull(profiles.mergedIntoProfileId),
                ),
              );
            if (Number(updated[0].affectedRows) !== 1)
              fail("CONFLICT", "这份档案刚刚被绑定，请刷新后直接登录");
            await tx
              .update(responsesV3)
              .set({ profileId: claimed.id })
              .where(eq(responsesV3.sessionId, claimed.sessionId));
          } else {
            await tx.insert(profiles).values({
              sessionId: `member-${randomUUID()}`,
              name: input.name,
              wechat: "",
              phone,
              gender: "",
              birthYear: null,
              city: null,
              gradClass: null,
            });
          }
        });
      } catch (error) {
        if (error instanceof TRPCError) throw error;
        fail("CONFLICT", "这个手机号已有账号，请直接登录");
      }
      ctx.resHeaders.append(
        "Set-Cookie",
        memberCookieHeader(await signMember(phone)),
      );
      return {
        ok: true,
        name: input.name,
        created: !claimed,
        claimed: Boolean(claimed),
      };
    }),

  /** 登录后改密码：校验旧密码，新密码 8-32 位且字母+数字 */

  memberChangePassword: publicQuery
    .input(
      z.object({
        oldPassword: z.string().min(1).max(64),
        newPassword: z
          .string()
          .min(8, "新密码至少 8 位")
          .max(32, "新密码最多 32 位")
          .regex(
            /^(?=.*[a-zA-Z])(?=.*\d)[\x21-\x7e]+$/,
            "新密码要同时包含字母和数字",
          ),
      }),
    )
    .mutation(async ({ input, ctx }) => {
      const profile = await requireMemberProfile(ctx.req);
      const phone = profile.phone;
      if (!phone) fail("PRECONDITION_FAILED", "你的档案还没有手机号，请先补全");
      const ok = await verifyPassword(phone, input.oldPassword);
      if (ok === null)
        fail("PRECONDITION_FAILED", "还没有初始密码记录，请联系组织者");
      if (!ok) fail("UNAUTHORIZED", "原密码不对");
      await setPassword(phone, input.newPassword);
      return { ok: true };
    }),
});

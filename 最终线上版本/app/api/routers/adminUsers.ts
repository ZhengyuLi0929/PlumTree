import { and, desc, eq, inArray, isNull, or } from "drizzle-orm";
import { z } from "zod";
import {
  botUsers,
  dateInvites,
  kfMessages,
  matchPairs,
  matchPool,
  matches,
  memberCredentials,
  merchants,
  payments,
  profiles,
  redemptions,
  responses,
  responsesV2,
  responsesV3,
  webMessages,
} from "../../db/schema";
import { logAudit } from "../lib/audit";
import { generatePassword, setPassword } from "../lib/credentials";
import { normalizePhone, PHONE_RE } from "../lib/enroll";
import { createRouter, publicQuery } from "../middleware";
import { ensureTable, getDb } from "../queries/connection";

import { fail, requireAdmin } from "./shared";

export const adminUsersRouter = createRouter({
  userDetail: publicQuery
    .input(z.object({ sessionId: z.string().min(8).max(64) }))
    .query(async ({ input, ctx }) => {
      await requireAdmin(ctx.req);
      await ensureTable();
      const db = getDb();
      const people = await db
        .select()
        .from(profiles)
        .where(eq(profiles.sessionId, input.sessionId));
      const profile = people.sort((a, b) => b.id - a.id)[0];
      if (!profile) fail("NOT_FOUND", "没有找到这个人的报名资料");
      const { listPhotos } = await import("../lib/photos");
      const { participatesThisWeek } = await import("../lib/botStore");
      let datePrefs: Record<string, unknown> | null = null;
      try {
        datePrefs = profile.datePrefs
          ? (JSON.parse(profile.datePrefs) as Record<string, unknown>)
          : null;
      } catch {
        datePrefs = null;
      }
      let preferences: Record<string, unknown> | null = null;
      try {
        const facts = profile.chatFacts
          ? (JSON.parse(profile.chatFacts) as { preferences?: unknown })
          : null;
        preferences =
          facts?.preferences &&
          typeof facts.preferences === "object" &&
          !Array.isArray(facts.preferences)
            ? (facts.preferences as Record<string, unknown>)
            : null;
      } catch {
        preferences = null;
      }
      const dateMatchRows = await db
        .select()
        .from(matches)
        .where(
          or(
            eq(matches.manProfileId, profile.id),
            eq(matches.womanProfileId, profile.id),
          ),
        )
        .orderBy(desc(matches.id));
      const confirmedDates = dateMatchRows.filter(
        (r) => r.dateMerchantId != null,
      );
      const merchantRows = confirmedDates.length
        ? await db.select().from(merchants)
        : [];
      const merchantOf = new Map(merchantRows.map((m) => [m.id, m]));
      const partnerIds = [
        ...new Set(
          confirmedDates.map((r) =>
            r.manProfileId === profile.id ? r.womanProfileId : r.manProfileId,
          ),
        ),
      ];
      const partnerRows = partnerIds.length
        ? await db
            .select({ id: profiles.id, name: profiles.name })
            .from(profiles)
            .where(inArray(profiles.id, partnerIds))
        : [];
      const partnerNameOf = new Map(partnerRows.map((p) => [p.id, p.name]));
      return {
        profile: {
          id: profile.id,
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
          consentAt: profile.consentAt,
          createdAt: profile.createdAt,
        },
        photos: await listPhotos(profile.id),
        datePrefs,
        preferences,
        participate: participatesThisWeek(profile.datePrefs),
        datePlans: confirmedDates.map((r) => {
          const partnerId =
            r.manProfileId === profile.id ? r.womanProfileId : r.manProfileId;
          const merchant =
            r.dateMerchantId == null ? null : merchantOf.get(r.dateMerchantId);
          return {
            id: r.id,
            weekKey: r.weekKey,
            partnerName: partnerNameOf.get(partnerId) ?? "对方",
            merchantName: merchant?.name ?? "已删除的地点",
            merchantAddress: merchant?.address ?? null,
            timeSlot: r.dateTimeSlot,
            specificTime: r.dateTimeSpecific,
            signal: r.dateSignal,
          };
        }),
      };
    }),

  /** 管理员删除成员：二次确认由前端执行；事务清理账号及关联业务数据，不删除照片文件。 */
  adminDeleteUser: publicQuery
    .input(z.object({ profileId: z.coerce.number().int().positive() }))
    .mutation(async ({ input, ctx }) => {
      await requireAdmin(ctx.req);
      await ensureTable();
      const db = getDb();
      const [profile] = await db.select().from(profiles).where(eq(profiles.id, input.profileId)).limit(1);
      if (!profile) fail("NOT_FOUND", "没有找到这个人的报名资料");
      if (profile.mergedIntoProfileId != null)
        fail("PRECONDITION_FAILED", "这份档案已合并并只读保留，不能删除");
      await db.transaction(async (tx) => {
        const matchRows = await tx.select({ id: matches.id }).from(matches).where(or(eq(matches.manProfileId, profile.id), eq(matches.womanProfileId, profile.id)));
        const matchIds = matchRows.map((row) => row.id);
        if (matchIds.length) {
          await tx.delete(dateInvites).where(inArray(dateInvites.matchId, matchIds));
          await tx.delete(redemptions).where(inArray(redemptions.matchId, matchIds));
          await tx.delete(payments).where(inArray(payments.matchId, matchIds));
          await tx.delete(matches).where(inArray(matches.id, matchIds));
        }
        await tx.delete(webMessages).where(or(eq(webMessages.fromProfileId, profile.id), eq(webMessages.toProfileId, profile.id)));
        const botRows = await tx.select({ externalUserid: botUsers.externalUserid }).from(botUsers).where(eq(botUsers.profileId, profile.id));
        const externalIds = botRows.map((row) => row.externalUserid);
        if (externalIds.length) await tx.delete(kfMessages).where(inArray(kfMessages.externalUserid, externalIds));
        await tx.delete(botUsers).where(eq(botUsers.profileId, profile.id));
        await tx.delete(matchPairs).where(or(eq(matchPairs.leftSession, profile.sessionId), eq(matchPairs.rightSession, profile.sessionId)));
        await tx.delete(matchPool).where(eq(matchPool.profileId, profile.id));
        await tx.delete(responses).where(eq(responses.sessionId, profile.sessionId));
        await tx.delete(responsesV2).where(eq(responsesV2.sessionId, profile.sessionId));
        await tx.delete(responsesV3).where(or(eq(responsesV3.sessionId, profile.sessionId), eq(responsesV3.profileId, profile.id)));
        const others = await tx.select({ id: profiles.id }).from(profiles).where(eq(profiles.phone, profile.phone));
        if (!others.some((row) => row.id !== profile.id)) {
          await tx.delete(memberCredentials).where(eq(memberCredentials.phone, profile.phone));
        }
        // 遵守照片保护约束：photos 表及文件均不在这里删除或修改。
        await tx.delete(profiles).where(eq(profiles.id, profile.id));
      });
      await logAudit("admin", "member.deleted", `profile:${profile.id}`, { name: profile.name });
      return { ok: true, id: profile.id, name: profile.name };
    }),

  /** 管理员为成员重置密码：只返回新密码这一次，审计日志绝不记录明文密码。 */

  adminResetMemberPassword: publicQuery
    .input(z.object({ profileId: z.coerce.number().int().positive() }))
    .mutation(async ({ input, ctx }) => {
      await requireAdmin(ctx.req);
      await ensureTable();
      const [profile] = await getDb()
        .select()
        .from(profiles)
        .where(eq(profiles.id, input.profileId))
        .limit(1);
      if (!profile) fail("NOT_FOUND", "没有找到这个人的报名资料");
      const phone = normalizePhone(profile.phone);
      if (!PHONE_RE.test(phone))
        fail(
          "PRECONDITION_FAILED",
          "这个档案还没有有效手机号，不能重置登录密码",
        );
      const password = generatePassword();
      await setPassword(phone, password);
      await logAudit("admin", "member.passwordReset", `profile:${profile.id}`, {
        name: profile.name,
        phoneTail: phone.slice(-4),
      });
      return { ok: true, name: profile.name, password };
    }),

  adminMessages: publicQuery
    .input(
      z.object({
        // 只看与某个用户相关的消息（发出的 + 收到的）；不传则全量
        profileId: z.number().int().positive().optional(),
        // 只看某一类；默认全部
        kind: z.enum(["all", "note", "chat", "notify"]).default("all"),
        limit: z.number().int().min(1).max(500).default(200),
      }),
    )
    .query(async ({ input, ctx }) => {
      await requireAdmin(ctx.req);
      await ensureTable();
      const db = getDb();
      const conds = [];
      if (input.kind === "note") {
        conds.push(eq(webMessages.kind, "note"));
      } else if (input.kind === "chat") {
        conds.push(
          or(eq(webMessages.kind, "user"), eq(webMessages.kind, "bot"))!,
        );
        conds.push(eq(webMessages.notify, 0));
        conds.push(isNull(webMessages.toProfileId));
      } else if (input.kind === "notify") {
        conds.push(eq(webMessages.notify, 1));
      }
      if (input.profileId) {
        conds.push(
          or(
            eq(webMessages.fromProfileId, input.profileId),
            eq(webMessages.toProfileId, input.profileId),
          )!,
        );
      }
      const rows = await db
        .select()
        .from(webMessages)
        .where(conds.length ? and(...conds) : undefined)
        .orderBy(desc(webMessages.id))
        .limit(input.limit);
      const profRows = await db
        .select({ id: profiles.id, name: profiles.name })
        .from(profiles);
      const nameOf = new Map(profRows.map((p) => [p.id, p.name]));
      const label = (id: number | null) =>
        id == null ? "丘比特" : (nameOf.get(id) ?? `#${id}`);
      const webRows = rows.map((r) => ({
        id: r.id,
        channel: "web" as "web" | "wecom",
        category:
          r.kind === "note"
            ? ("note" as const)
            : r.notify === 1
              ? ("notify" as const)
              : ("chat" as const),
        fromName:
          r.kind === "bot" && r.toProfileId == null && r.notify !== 1
            ? "丘比特"
            : label(r.fromProfileId),
        toName:
          r.kind === "note"
            ? label(r.toProfileId)
            : r.notify === 1
              ? label(r.fromProfileId)
              : r.kind === "user"
                ? "丘比特"
                : label(r.toProfileId ?? r.fromProfileId),
        content: r.content ?? "",
        dayKey: r.dayKey,
        tag: r.tag,
        sim: r.sim === 1,
        createdAt: r.createdAt,
      }));

      // 企业微信的 kf_messages 也要进后台：user=用户给丘比特，bot=丘比特回复，relay=用户间微信传话。
      let wecomRows: typeof webRows = [];
      if (input.kind !== "notify") {
        const botRows = await db
          .select({
            externalUserid: botUsers.externalUserid,
            profileId: botUsers.profileId,
          })
          .from(botUsers);
        const profileOf = new Map(
          botRows.map((b) => [b.externalUserid, b.profileId]),
        );
        const kfConds = [];
        if (input.kind === "note") {
          kfConds.push(
            or(eq(kfMessages.origin, "relay"), eq(kfMessages.origin, "bot"))!,
          );
        } else if (input.kind === "chat") {
          kfConds.push(
            or(eq(kfMessages.origin, "user"), eq(kfMessages.origin, "bot"))!,
          );
        }
        if (input.profileId) {
          const externalIds = botRows
            .filter((b) => b.profileId === input.profileId)
            .map((b) => b.externalUserid);
          if (!externalIds.length)
            kfConds.push(eq(kfMessages.externalUserid, ""));
          else kfConds.push(inArray(kfMessages.externalUserid, externalIds));
        }
        const kfRows = await db
          .select()
          .from(kfMessages)
          .where(kfConds.length ? and(...kfConds) : undefined)
          .orderBy(desc(kfMessages.id))
          .limit(input.limit);
        const { decryptText } = await import("../lib/fieldCrypto");
        wecomRows = kfRows
          .map((r) => {
            const content = decryptText(r.content) ?? "";
            const pid = profileOf.get(r.externalUserid) ?? null;
            const deliveredNote =
              r.origin === "bot" && content.startsWith("（同桌的TA发来消息）");
            return {
              id: r.id,
              channel: "wecom" as const,
              category:
                r.origin === "relay" || deliveredNote
                  ? ("note" as const)
                  : ("chat" as const),
              fromName: r.origin === "bot" ? "丘比特" : label(pid),
              toName:
                r.origin === "user"
                  ? "丘比特"
                  : r.origin === "relay"
                    ? "同桌的TA（微信传话）"
                    : label(pid),
              content,
              dayKey: null,
              tag: r.origin,
              sim: false,
              createdAt: r.createdAt,
            };
          })
          .filter((r) => input.kind === "all" || r.category === input.kind);
      }
      return [...webRows, ...wecomRows]
        .sort(
          (a, b) =>
            new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime(),
        )
        .slice(0, input.limit);
    }),

  /** 后台消息页的用户筛选下拉：全部档案（id + 姓名 + 城市消歧） */

  adminMessageUsers: publicQuery.query(async ({ ctx }) => {
    await requireAdmin(ctx.req);
    await ensureTable();
    const rows = await getDb()
      .select({ id: profiles.id, name: profiles.name, city: profiles.city })
      .from(profiles)
      .where(isNull(profiles.mergedIntoProfileId))
      .orderBy(desc(profiles.id));
    return rows.map((r) => ({
      id: r.id,
      label: `${r.name}${r.city ? `（${r.city}）` : ""} #${r.id}`,
    }));
  }),

  /** 我本周的配对 + 对方卡片 + 小纸条记录 + 今日剩余额度 + 给我的推荐语 */
});

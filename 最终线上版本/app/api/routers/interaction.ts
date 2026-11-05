import { eq } from "drizzle-orm";
import { z } from "zod";
import { matches } from "../../db/schema";
import { createRouter, publicQuery } from "../middleware";
import { ensureTable, getDb } from "../queries/connection";

import { fail, requireMemberProfile } from "./shared";

export const interactionRouter = createRouter({
  memberMatchInfo: publicQuery.query(async ({ ctx }) => {
    const profile = await requireMemberProfile(ctx.req);
    const { noteHistory } = await import("../lib/webMember");
    return noteHistory(profile);
  }),

  /** 给对方递小纸条（周三至周五，每天一条，内容安全过滤） */

  memberSendNote: publicQuery
    .input(z.object({ text: z.string().trim().min(1).max(300) }))
    .mutation(async ({ input, ctx }) => {
      const profile = await requireMemberProfile(ctx.req);
      const { sendNote } = await import("../lib/webMember");
      return sendNote(profile, input.text);
    }),

  memberBotHistory: publicQuery.query(async ({ ctx }) => {
    const profile = await requireMemberProfile(ctx.req);
    const { botHistoryWeb } = await import("../lib/webMember");
    return botHistoryWeb(profile);
  }),

  /** 和丘比特网页对话（历史与需求沉淀进 profiles.chat_facts，与企微通道共用） */

  memberBotChat: publicQuery
    .input(z.object({ text: z.string().trim().min(1).max(500) }))
    .mutation(async ({ input, ctx }) => {
      const profile = await requireMemberProfile(ctx.req);
      const { botChatWeb } = await import("../lib/webMember");
      return botChatWeb(profile, input.text);
    }),

  /** 周一二回访（网页版）：1-5 星 + 改进意见 */

  memberWebFeedback: publicQuery
    .input(
      z.object({
        score: z.number().int().min(1).max(5),
        suggestion: z.string().trim().max(200).optional(),
      }),
    )
    .mutation(async ({ input, ctx }) => {
      const profile = await requireMemberProfile(ctx.req);
      const { webFeedback } = await import("../lib/webMember");
      return webFeedback(profile, input);
    }),

  /** 周五见面确认（网页版）：yes 想见 / maybe 对方愿意我也可以 / no 不见。
      规则：任一方 no → declined；双方都表态且没人 no → confirmed（yes+maybe、maybe+maybe 都算见）。 */

  memberConfirmDate: publicQuery
    .input(
      z.object({
        reply: z.enum(["yes", "maybe", "no"]),
        reason: z.string().trim().max(200).optional(),
      }),
    )
    .mutation(async ({ input, ctx }) => {
      const profile = await requireMemberProfile(ctx.req);
      await ensureTable();
      const db = getDb();
      const { myActiveMatch } = await import("../lib/webMember");
      const match = await myActiveMatch(profile);
      if (!match) fail("NOT_FOUND", "本周还没有匹配对象");
      if (!["sent", "chatting", "confirmed", "declined"].includes(match.state))
        fail("PRECONDITION_FAILED", "当前状态不能确认");
      const isMan = match.manProfileId === profile.id;
      const manReply = isMan ? input.reply : match.manReply;
      const womanReply = isMan ? match.womanReply : input.reply;
      const state =
        manReply === "no" || womanReply === "no"
          ? "declined"
          : manReply && womanReply
            ? "confirmed"
            : match.state;
      const patch: Record<string, unknown> = { manReply, womanReply, state };
      // 拒绝方可以顺手留一句原因（存进改进意见，admin 可见）
      if (input.reply === "no" && input.reason) {
        patch.feedbackNote = input.reason;
        patch.feedbackBy = profile.id;
      }
      await db.update(matches).set(patch).where(eq(matches.id, match.id));
      return { ok: true, state };
    }),

  /** 约会安排：商家推荐（按双方偏好适配度）+ 时间交集 */

  memberDateOptions: publicQuery.query(async ({ ctx }) => {
    const profile = await requireMemberProfile(ctx.req);
    const { dateOptions } = await import("../lib/invites");
    return dateOptions(profile);
  }),

  /** 异地配对专用：周五「是否交换微信」表态。
      双方都愿意 → 丘比特把微信号发进对方信箱；任一方不愿意 → 本周配对结束。 */

  memberExchangeWechat: publicQuery
    .input(z.object({ accept: z.boolean() }))
    .mutation(async ({ input, ctx }) => {
      const profile = await requireMemberProfile(ctx.req);
      const { exchangeWechat } = await import("../lib/webMember");
      return exchangeWechat(profile, input.accept);
    }),

  /** 发送约会邀请（商户或自定义地点 + 时段 + 具体时间 + 可选暗号，双方都确认见面后） */

  memberSendInvite: publicQuery
    .input(
      z.object({
        merchantId: z.number().int().positive().nullish(),
        timeSlot: z.string().trim().min(1).max(32),
        specificTime: z
          .string()
          .trim()
          .regex(/^([01]\d|2[0-3]):(00|30)$/, "具体时间是 HH:MM 的整点或半点"),
        signal: z.string().trim().max(64).optional(),
        customPlace: z.string().trim().min(1).max(64).optional(),
      }),
    )
    .mutation(async ({ input, ctx }) => {
      const profile = await requireMemberProfile(ctx.req);
      const { sendInvite } = await import("../lib/invites");
      return sendInvite(
        profile,
        input.merchantId ?? null,
        input.timeSlot,
        input.customPlace,
        input.specificTime,
        input.signal,
      );
    }),

  memberInvites: publicQuery.query(async ({ ctx }) => {
    const profile = await requireMemberProfile(ctx.req);
    const { listInvites } = await import("../lib/invites");
    return listInvites(profile);
  }),

  /** 应答邀请：接受=锁定本周约会（其余 pending 作废）；拒绝=对方可重提 */

  memberAnswerInvite: publicQuery
    .input(
      z.object({ inviteId: z.number().int().positive(), accept: z.boolean() }),
    )
    .mutation(async ({ input, ctx }) => {
      const profile = await requireMemberProfile(ctx.req);
      const { answerInvite } = await import("../lib/invites");
      return answerInvite(profile, input.inviteId, input.accept);
    }),

  /** 「我的信箱」未读通知数（顺带跑节点提醒的懒生成） */

  memberNotifications: publicQuery.query(async ({ ctx }) => {
    const profile = await requireMemberProfile(ctx.req);
    const { runDailyTriggers, unreadNotificationCount } =
      await import("../lib/notify");
    await runDailyTriggers(profile);
    return { unread: await unreadNotificationCount(profile) };
  }),

  /** 打开「我的信箱」即标记全部已读 */

  memberMarkRead: publicQuery.mutation(async ({ ctx }) => {
    const profile = await requireMemberProfile(ctx.req);
    const { markNotificationsRead } = await import("../lib/notify");
    await markNotificationsRead(profile.id);
    return { ok: true };
  }),
});

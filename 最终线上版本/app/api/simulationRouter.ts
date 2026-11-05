import { eq } from "drizzle-orm";
import { createRouter, publicQuery } from "./middleware";
import { getDb } from "./queries/connection";
import { profiles } from "../db/schema";
import { cstDayKey, shiftDayKey } from "./lib/visit";
import { requireMemberProfile, timeSimulationAllowed } from "./routers/shared";

/** 仅在 staging 构建中由 api/router.ts 合并；prod 构建不会包含此模块。 */
export const simulationRouter = createRouter({
  memberSimStart: publicQuery.mutation(async ({ ctx }) => {
    if (!timeSimulationAllowed(ctx.req))
      return { ok: false as const, error: "时间模拟只在测试环境可用" };
    const profile = await requireMemberProfile(ctx.req);
    const simDate = profile.simDate ?? cstDayKey();
    if (!profile.simDate)
      await getDb()
        .update(profiles)
        .set({ simDate })
        .where(eq(profiles.id, profile.id));
    return { ok: true as const, simDate };
  }),

  memberSimNextDay: publicQuery.mutation(async ({ ctx }) => {
    if (!timeSimulationAllowed(ctx.req))
      return { ok: false as const, error: "时间模拟只在测试环境可用" };
    const profile = await requireMemberProfile(ctx.req);
    const today = profile.simDate ?? cstDayKey();
    const next = shiftDayKey(today, 1);
    await getDb()
      .update(profiles)
      .set({ simDate: next })
      .where(eq(profiles.id, profile.id));
    return { ok: true as const, simDate: next };
  }),

  memberSimReset: publicQuery.mutation(async ({ ctx }) => {
    if (!timeSimulationAllowed(ctx.req))
      return { ok: false as const, error: "时间模拟只在测试环境可用" };
    const profile = await requireMemberProfile(ctx.req);
    const todayCst = cstDayKey();
    const dow = new Date(`${todayCst}T00:00:00Z`).getUTCDay();
    const tue = shiftDayKey(todayCst, -((dow + 6) % 7) + 1);
    await getDb()
      .update(profiles)
      .set({ simDate: tue })
      .where(eq(profiles.id, profile.id));
    return { ok: true as const, simDate: tue };
  }),
});

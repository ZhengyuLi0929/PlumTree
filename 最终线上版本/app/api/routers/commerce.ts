import { eq } from "drizzle-orm";
import { z } from "zod";
import { merchants, redemptions } from "../../db/schema";
import { logAudit } from "../lib/audit";
import { createRouter, publicQuery } from "../middleware";
import { ensureTable, getDb } from "../queries/connection";

import { requireAdmin } from "./shared";

export const commerceRouter = createRouter({
  merchantsList: publicQuery.query(async ({ ctx }) => {
    await requireAdmin(ctx.req);
    await ensureTable();
    return getDb().select().from(merchants);
  }),

  merchantSave: publicQuery
    .input(
      z.object({
        id: z.number().int().positive().optional(),
        name: z.string().trim().min(1).max(64),
        address: z.string().trim().max(255).optional(),
        rebateCents: z.number().int().min(0),
        status: z.enum(["active", "paused"]).default("active"),
      }),
    )
    .mutation(async ({ input, ctx }) => {
      await requireAdmin(ctx.req);
      await ensureTable();
      const db = getDb();
      if (input.id) {
        await db
          .update(merchants)
          .set({
            name: input.name,
            address: input.address || null,
            rebateCents: input.rebateCents,
            status: input.status,
          })
          .where(eq(merchants.id, input.id));
      } else {
        await db
          .insert(merchants)
          .values({
            name: input.name,
            address: input.address || null,
            rebateCents: input.rebateCents,
            status: input.status,
          });
      }
      await logAudit("admin", "merchant.save", input.name, {
        id: input.id ?? "new",
      });
      return { ok: true };
    }),

  merchantRemove: publicQuery
    .input(z.object({ id: z.number().int().positive() }))
    .mutation(async ({ input, ctx }) => {
      await requireAdmin(ctx.req);
      await ensureTable();
      await getDb().delete(merchants).where(eq(merchants.id, input.id));
      await logAudit("admin", "merchant.remove", `merchant:${input.id}`);
      return { ok: true };
    }),

  redemptionsList: publicQuery.query(async ({ ctx }) => {
    await requireAdmin(ctx.req);
    await ensureTable();
    const db = getDb();
    const rows = await db.select().from(redemptions);
    const merchRows = await db.select().from(merchants);
    const nameOf = new Map(merchRows.map((m) => [m.id, m.name]));
    return rows.map((r) => ({
      ...r,
      merchantName: nameOf.get(r.merchantId) ?? `#${r.merchantId}`,
    }));
  }),

  redemptionCreate: publicQuery
    .input(
      z.object({
        matchId: z.number().int().positive(),
        merchantId: z.number().int().positive(),
        note: z.string().trim().max(255).optional(),
      }),
    )
    .mutation(async ({ input, ctx }) => {
      await requireAdmin(ctx.req);
      await ensureTable();
      await getDb()
        .insert(redemptions)
        .values({
          matchId: input.matchId,
          merchantId: input.merchantId,
          note: input.note || null,
        });
      await logAudit(
        "admin",
        "redemption.create",
        `match:${input.matchId}`,
        input,
      );
      return { ok: true };
    }),

  redemptionConfirm: publicQuery
    .input(z.object({ id: z.number().int().positive() }))
    .mutation(async ({ input, ctx }) => {
      await requireAdmin(ctx.req);
      await ensureTable();
      await getDb()
        .update(redemptions)
        .set({ confirmedAt: new Date() })
        .where(eq(redemptions.id, input.id));
      await logAudit("admin", "redemption.confirm", `redemption:${input.id}`);
      return { ok: true };
    }),

  redemptionSettle: publicQuery
    .input(
      z.object({
        id: z.number().int().positive(),
        status: z.enum(["pending", "settled"]),
      }),
    )
    .mutation(async ({ input, ctx }) => {
      await requireAdmin(ctx.req);
      await ensureTable();
      await getDb()
        .update(redemptions)
        .set({ settleStatus: input.status })
        .where(eq(redemptions.id, input.id));
      await logAudit(
        "admin",
        "redemption.settle",
        `redemption:${input.id}`,
        input.status,
      );
      return { ok: true };
    }),

  // ===== DeepSeek 匹配后台 =====
});

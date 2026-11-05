// 仅由 __STAGING_BUILD__ 为 true 的管理后台分支动态引入；prod 构建不会包含此模块。
import { isNotNull } from "drizzle-orm";
import { profiles } from "../../db/schema";
import { getDb } from "../queries/connection";
import { timeSimulationAllowed } from "../routers/shared";

/** staging 管理员与会员使用同一个模拟周：取当前会员中最晚的模拟日期。 */
export async function stagingAdminNow(req: Request): Promise<Date> {
  if (!timeSimulationAllowed(req)) return new Date();
  const rows = await getDb()
    .select({ simDate: profiles.simDate })
    .from(profiles)
    .where(isNotNull(profiles.simDate));
  const dates = rows
    .map((row) => row.simDate)
    .filter((value): value is string => Boolean(value && /^\d{4}-\d{2}-\d{2}$/.test(value)))
    .sort();
  const latest = dates.at(-1);
  return latest ? new Date(`${latest}T12:00:00+08:00`) : new Date();
}

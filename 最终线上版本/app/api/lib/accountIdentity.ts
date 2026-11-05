import { and, eq, isNull } from "drizzle-orm";
import { profiles, responsesV3 } from "../../db/schema";
import { ensureTable, getDb } from "../queries/connection";
import { memberTokenFromRequest, readMemberToken } from "./member";

export type AccountProfile = typeof profiles.$inferSelect;

/** 已登录测试时识别当前账号；匿名、过期或已合并档案仍按匿名测试处理。 */
export async function optionalMemberProfile(req: Request): Promise<AccountProfile | null> {
  const token = memberTokenFromRequest(req);
  if (!token) return null;
  let phone = "";
  try {
    phone = await readMemberToken(token);
  } catch {
    return null;
  }
  await ensureTable();
  const people = await getDb()
    .select()
    .from(profiles)
    .where(and(eq(profiles.phone, phone), isNull(profiles.mergedIntoProfileId)));
  return people.sort((a, b) => b.id - a.id)[0] ?? null;
}

/** 测试会话可以更换，但归属账号必须稳定；认领档案时同时接管该会话的历史作答。 */
export async function linkQuizToProfile(sessionId: string, profileId: number) {
  await getDb()
    .update(responsesV3)
    .set({ profileId })
    .where(eq(responsesV3.sessionId, sessionId));
}

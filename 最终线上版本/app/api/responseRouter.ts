import { mergeRouters } from "./middleware";
import { enrollmentRouter } from "./routers/enrollment";
import { authRouter } from "./routers/auth";
import { memberRouter } from "./routers/member";
import { adminMatchingRouter } from "./routers/adminMatching";
import { adminUsersRouter } from "./routers/adminUsers";
import { commerceRouter } from "./routers/commerce";
import { interactionRouter } from "./routers/interaction";
import { operationsRouter } from "./routers/operations";

// 对外仍是一个扁平的 responseRouter：所有既有 tRPC 路径与 AppRouter 类型保持不变。
export const responseRouter = mergeRouters(
  enrollmentRouter,
  authRouter,
  memberRouter,
  adminMatchingRouter,
  adminUsersRouter,
  commerceRouter,
  interactionRouter,
  operationsRouter,
);

// 兼容既有内部调用方；实现已移至 routers/shared。
export { requireMemberProfile, timeSimulationAllowed } from "./routers/shared";

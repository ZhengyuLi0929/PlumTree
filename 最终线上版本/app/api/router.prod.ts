import { createRouter, publicQuery } from "./middleware";
import { responseRouter } from "./responseRouter";

/** 正式环境专用路由表：不要在这里合并 staging 或时间模拟模块。 */
export const appRouter = createRouter({
  ping: publicQuery.query(() => ({ ok: true, ts: Date.now() })),
  responses: responseRouter,
});

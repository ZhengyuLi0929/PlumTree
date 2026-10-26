import { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import type { HttpBindings } from "@hono/node-server";
import { fetchRequestHandler } from "@trpc/server/adapters/fetch";
import { appRouter } from "./router";
import { createContext } from "./context";
import { env, wecomConfigured } from "./lib/env";
import { wecomRouter } from "./wecomRouter";

const app = new Hono<{ Bindings: HttpBindings }>();

app.use(bodyLimit({ maxSize: 50 * 1024 * 1024 }));
app.use("/api/trpc/*", async (c) => {
  return fetchRequestHandler({
    endpoint: "/api/trpc",
    req: c.req.raw,
    router: appRouter,
    createContext,
  });
});
app.route("/api/wecom", wecomRouter);
// 健康检查：部署流水线用它确认新版本已起来。
// BUILD_ID 由部署脚本在构建时写入 dist/BUILD_ID（本地开发没有该文件，返回 dev）。
// 上线 prod 前的强制关卡就是比对「staging 正在运行的 buildId」与「本地刚构建的 buildId」。
app.get("/api/health", async (c) => {
  let buildId = "dev";
  try {
    const fs = await import("node:fs");
    const path = await import("node:path");
    buildId = fs.readFileSync(path.resolve(process.cwd(), "dist", "BUILD_ID"), "utf8").trim() || "dev";
  } catch {
    // 本地开发环境没有 BUILD_ID，正常
  }
  return c.json({ ok: true, buildId, env: process.env.TZ_ENV || "prod" });
});
// 用户照片（模糊文件名；只读）
app.get("/api/photos/:file", async (c) => {
  const { readPhoto } = await import("./lib/photos");
  const hit = await readPhoto(c.req.param("file"));
  if (!hit) return c.json({ error: "Not Found" }, 404);
  return c.body(new Uint8Array(hit.buf), 200, { "Content-Type": hit.mime, "Cache-Control": "public, max-age=31536000, immutable" });
});
app.post("/api/sms/inbound", async (c) => {
  // 兼容两种形态：自建联调 {from,text}；腾讯云上行回调 {mobile,text,extend,...}
  const body = (await c.req.json().catch(() => ({}))) as { from?: string; mobile?: string; text?: string; dayKey?: string };
  const from = body.from ?? body.mobile;
  const text = body.text;
  if (!from || !text) return c.json({ error: "from/mobile and text are required" }, 400);
  const { receiveInboundSms } = await import("./lib/smsMatch");
  const result = await receiveInboundSms({
    from,
    text,
    dayKey: env.isProduction ? undefined : body.dayKey,
  });
  return c.json(result, result.ok ? 200 : 404);
});
app.all("/api/*", (c) => c.json({ error: "Not Found" }, 404));

export default app;

if (env.isProduction) {
  const { serve } = await import("@hono/node-server");
  const { serveStaticFiles } = await import("./lib/vite");
  serveStaticFiles(app);

  // 微信客服消息轮询（配置了企业微信才启动；回调事件也会触发 sync）
  if (wecomConfigured()) {
    const { syncAndProcess } = await import("./lib/botBrain");
    setInterval(() => {
      void syncAndProcess().catch((err) => console.error("[wecom] poll:", err));
    }, 30_000);
  }

  // 每周节奏调度器（有数据库才启动）
  if (env.databaseUrl) {
    const { startScheduler } = await import("./lib/scheduler");
    startScheduler();
  }

  const port = parseInt(process.env.PORT || "3000");
  serve({ fetch: app.fetch, port }, () => {
    console.log(`Server running on http://localhost:${port}/`);
  });
}

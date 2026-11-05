import { Hono } from "hono";
import { z } from "zod";
import {
  clearStagingCookieHeader,
  signStagingSession,
  stagingAuthConfigured,
  stagingAuthEnabled,
  stagingCookieHeader,
  stagingCredentialsMatch,
  stagingUserFromRequest,
} from "../lib/stagingAuth";

export const stagingAuthRoutes = new Hono();

stagingAuthRoutes.use("*", async (c, next) => {
  if (!stagingAuthEnabled()) return c.json({ ok: false, error: "Not Found" }, 404);
  c.header("Cache-Control", "no-store");
  await next();
});

stagingAuthRoutes.get("/me", async (c) => {
  const username = await stagingUserFromRequest(c.req.raw);
  if (!username) return c.json({ ok: false, error: "请先登录测试环境" }, 401);
  return c.json({ ok: true, username });
});

stagingAuthRoutes.post("/login", async (c) => {
  if (!stagingAuthConfigured()) {
    return c.json({ ok: false, error: "测试环境登录尚未配置，请联系管理员" }, 503);
  }
  const parsed = z.object({
    username: z.string().trim().min(1).max(80),
    password: z.string().min(1).max(200),
  }).safeParse(await c.req.json().catch(() => null));
  if (!parsed.success || !stagingCredentialsMatch(parsed.data.username, parsed.data.password)) {
    return c.json({ ok: false, error: "用户名或密码不正确" }, 401);
  }
  const token = await signStagingSession(parsed.data.username);
  c.header("Set-Cookie", stagingCookieHeader(token));
  return c.json({ ok: true, username: parsed.data.username });
});

stagingAuthRoutes.post("/logout", async (c) => {
  c.header("Set-Cookie", clearStagingCookieHeader());
  return c.json({ ok: true });
});

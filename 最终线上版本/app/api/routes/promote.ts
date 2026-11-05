import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { Hono } from "hono";
import { currentBuildId } from "../lib/buildInfo";

const execFileAsync = promisify(execFile);
export const promoteRoutes = new Hono();

promoteRoutes.use("*", async (c, next) => {
  if (process.env.TZ_ENV !== "staging") return c.json({ ok: false, error: "Not Found" }, 404);
  c.header("Cache-Control", "no-store");
  await next();
});

// 全局 staging 会话中间件已验证 reviewer。这里只把当前构建号交给固定控制器，
// 不接受命令、路径、环境或其他参数；控制器会再次核验产物与人工验收。
promoteRoutes.post("/", async (c) => {
  const buildId = currentBuildId();
  try {
    const { stdout } = await execFileAsync("/usr/local/sbin/tongzhuo-promote", [buildId], {
      timeout: 180_000,
      maxBuffer: 1024 * 1024,
    });
    return c.json({ ok: true, buildId, output: stdout.trim().split("\n").slice(-4).join("\n") });
  } catch (error) {
    const detail = error && typeof error === "object"
      ? String(("stderr" in error ? error.stderr : "") || ("stdout" in error ? error.stdout : "") || ("message" in error ? error.message : ""))
          .trim().split("\n").filter(Boolean).slice(-6).join("\n")
      : "";
    console.error("[promote] failed:", detail);
    return c.json({ ok: false, error: "生产发布未完成，请查看下方原因", detail: detail.slice(0, 2000) }, 502);
  }
});

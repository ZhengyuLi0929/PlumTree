import { Hono } from "hono";
import { z } from "zod";
import fs from "node:fs/promises";
import path from "node:path";
import { currentBuildHash, currentBuildId } from "../lib/buildInfo";
import { stagingUserFromRequest } from "../lib/stagingAuth";

type Approval = {
  buildId: string;
  buildHash: string;
  approvedBy: string;
  authUser: string;
  approvedAt: string;
  note: string;
};

const approvalInput = z.object({
  buildHash: z.string().min(1).max(80),
  approvedBy: z.string().trim().min(2, "请填写验收人").max(40),
  confirmed: z.literal(true),
  note: z.string().trim().max(200).optional().default(""),
});

function approvalFile(): string {
  return process.env.STAGING_APPROVAL_FILE || "/opt/tongzhuo-staging-data/deploy-approval.json";
}

function approvalHistoryFile(): string {
  return `${approvalFile()}.history.json`;
}

async function writeJsonAtomic(file: string, value: unknown) {
  await fs.mkdir(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  await fs.writeFile(tmp, `${JSON.stringify(value, null, 2)}
`, { mode: 0o600 });
  await fs.rename(tmp, file);
}

async function readApproval(): Promise<Approval | null> {
  try {
    const value = JSON.parse(await fs.readFile(approvalFile(), "utf8")) as Approval;
    return value && typeof value.buildHash === "string" ? value : null;
  } catch {
    return null;
  }
}

async function readHistory(): Promise<Approval[]> {
  try {
    const value = JSON.parse(await fs.readFile(approvalHistoryFile(), "utf8")) as unknown;
    if (!Array.isArray(value)) return [];
    return value.filter((row): row is Approval => Boolean(
      row && typeof row === "object"
      && typeof (row as Approval).buildId === "string"
      && typeof (row as Approval).buildHash === "string"
      && typeof (row as Approval).approvedBy === "string"
      && typeof (row as Approval).approvedAt === "string",
    ));
  } catch {
    return [];
  }
}

function withCurrentApproval(history: Approval[], approval: Approval | null): Approval[] {
  const all = approval && !history.some((row) => row.buildId === approval.buildId && row.approvedAt === approval.approvedAt)
    ? [...history, approval]
    : history;
  return all.sort((a, b) => b.approvedAt.localeCompare(a.approvedAt)).slice(0, 200);
}

export const deployApprovalRoutes = new Hono();

// 验收记录只对 staging 有意义。生产环境连查询接口也不开放，避免把测试能力带进正式站。
deployApprovalRoutes.use("*", async (c, next) => {
  if (process.env.TZ_ENV !== "staging") return c.json({ ok: false, error: "版本验收只在测试环境可用" }, 404);
  c.header("Cache-Control", "no-store");
  await next();
});

deployApprovalRoutes.get("/", async (c) => {
  const approval = await readApproval();
  const history = withCurrentApproval(await readHistory(), approval);
  const buildHash = currentBuildHash();
  return c.json({
    ok: true,
    buildId: currentBuildId(),
    buildHash,
    currentApproved: approval?.buildHash === buildHash,
    approval,
    history,
  });
});

deployApprovalRoutes.post("/", async (c) => {
  // reviewer 身份来自服务端验证的 staging 会话，不能信任浏览器自报账号。
  const authUser = await stagingUserFromRequest(c.req.raw);
  if (!authUser) return c.json({ ok: false, error: "请先登录测试环境" }, 401);

  const parsed = approvalInput.safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) return c.json({ ok: false, error: "请填写验收人并确认已完成实际测试" }, 400);

  const buildHash = currentBuildHash();
  if (parsed.data.buildHash !== buildHash) {
    return c.json({ ok: false, error: "页面版本已过期，请刷新后重新验收当前版本" }, 409);
  }

  const approval: Approval = {
    buildId: currentBuildId(),
    buildHash,
    approvedBy: parsed.data.approvedBy,
    authUser,
    approvedAt: new Date().toISOString(),
    note: parsed.data.note,
  };

  // 先写临时文件再原子改名，避免发布脚本读到写了一半的 JSON。
  const file = approvalFile();
  await fs.mkdir(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  await fs.writeFile(tmp, `${JSON.stringify(approval, null, 2)}\n`, { mode: 0o600 });
  await fs.rename(tmp, file);
  return c.json({ ok: true, approval });
});

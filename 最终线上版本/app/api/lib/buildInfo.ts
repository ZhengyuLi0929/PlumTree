import fs from "node:fs";
import path from "node:path";

/** 当前运行产物的版本号；本地开发没有 dist/BUILD_ID 时返回 dev。 */
export function currentBuildId(): string {
  try {
    return fs.readFileSync(path.resolve(process.cwd(), "dist", "BUILD_ID"), "utf8").trim() || "dev";
  } catch {
    return "dev";
  }
}

/** 部署版本号最后一段是构建内容哈希，staging/prod 用它核对同一批代码。 */
export function currentBuildHash(): string {
  const buildId = currentBuildId();
  return buildId.includes("-") ? buildId.split("-").at(-1)! : buildId;
}

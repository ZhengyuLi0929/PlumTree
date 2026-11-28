// 照片迁移：把本地文件系统里的照片上传到腾讯云 COS。
//
// 背景：照片原本只存在服务器本地目录（PHOTOS_DIR）。配置好 COS_* 环境变量后，
// 新上传的照片会直接进 COS；本脚本负责把「历史存量」搬过去。
//
// 安全性设计：
// - 只增不删：脚本只上传，绝不删除本地文件（人工确认 COS 可用后再自行清理）。
// - 逐张校验：上传后用 HeadObject 比对字节数，不一致就报错重试。
// - 幂等：COS 上已存在且字节数一致的文件自动跳过，可反复运行。
//
// 运行方法（在服务器上）：
//   cd /opt/tongzhuo/app && npm run migrate:photos
// 环境变量从 /etc/tongzhuo/env 自动读取（与其它脚本一致）。
import fs from "node:fs";
import path from "node:path";

// 必须先于任何 app 模块加载：env.ts 在 import 时读 process.env（静态 import 会被提升，来不及）
if (fs.existsSync("/etc/tongzhuo/env")) {
  for (const line of fs.readFileSync("/etc/tongzhuo/env", "utf8").split("\n")) {
    const m = line.match(/^([A-Z_]+)=(.*)$/);
    if (m && !process.env[m[1]]) process.env[m[1]] = m[2].trim();
  }
}

const { env, cosConfigured } = await import("../api/lib/env");
const { ensureTable, getDb } = await import("../api/queries/connection");
const { photos } = await import("../db/schema");
const { photosDir } = await import("../api/lib/photos");

if (!cosConfigured()) {
  console.error("❌ COS 未配置。请先在 /etc/tongzhuo/env 里填好 COS_BUCKET / COS_REGION / COS_SECRET_ID / COS_SECRET_KEY 再运行。");
  process.exit(1);
}

const { S3Client, PutObjectCommand, HeadObjectCommand } = await import("@aws-sdk/client-s3");
const cos = new S3Client({
  region: env.cosRegion,
  endpoint: `https://cos.${env.cosRegion}.myqcloud.com`,
  credentials: { accessKeyId: env.cosSecretId, secretAccessKey: env.cosSecretKey },
});

await ensureTable();
const rows = await getDb().select().from(photos);
const dir = photosDir();

let ok = 0;
let skipped = 0;
let missing = 0;
let failed = 0;

for (const row of rows) {
  const local = path.join(dir, row.file);
  if (!fs.existsSync(local)) {
    console.warn(`⚠️  本地缺失 #${row.id} ${row.file}（可能已在 COS 或已丢失，跳过）`);
    missing += 1;
    continue;
  }
  const buf = fs.readFileSync(local);
  // 已在 COS 且字节数一致 → 跳过（幂等）
  try {
    const head = await cos.send(new HeadObjectCommand({ Bucket: env.cosBucket, Key: row.file }));
    if (Number(head.ContentLength) === buf.length) {
      skipped += 1;
      continue;
    }
  } catch {
    // HeadObject 404 = COS 上还没有，正常走上传
  }
  try {
    await cos.send(new PutObjectCommand({ Bucket: env.cosBucket, Key: row.file, Body: buf, ContentType: row.mime }));
    // 上传后立刻校验字节数
    const head = await cos.send(new HeadObjectCommand({ Bucket: env.cosBucket, Key: row.file }));
    if (Number(head.ContentLength) !== buf.length) throw new Error(`校验失败：本地 ${buf.length}B ≠ COS ${head.ContentLength}B`);
    ok += 1;
    console.log(`✅ #${row.id} ${row.file}（${(buf.length / 1024).toFixed(0)}KB）`);
  } catch (err) {
    failed += 1;
    console.error(`❌ #${row.id} ${row.file}：${err instanceof Error ? err.message : err}`);
  }
}

console.log(`\n完成：上传 ${ok}，已存在跳过 ${skipped}，本地缺失 ${missing}，失败 ${failed}`);
if (failed > 0) {
  console.error("有失败项，请修复后重跑（脚本是幂等的）。");
  process.exit(1);
}
console.log("提示：本地文件未删除。确认线上照片全部正常后，再考虑清理本地副本。");
process.exit(0);

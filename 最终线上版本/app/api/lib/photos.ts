// 用户照片存储：库里 photos 表只存文件名，文件本体有两个可选后端——
//
// 1) 本地文件系统（默认）：目录取 PHOTOS_DIR 环境变量，未配置时回退 <启动目录>/data/photos。
//    生产环境务必把 PHOTOS_DIR 指到代码目录之外（如 /opt/tongzhuo-data/photos），
//    让「代码发布」与「用户数据」在目录结构上彻底分离——发布流程只动代码目录，
//    从机制上杜绝部署误删照片的事故。
// 2) 腾讯云 COS 对象存储（COS_BUCKET/COS_REGION/COS_SECRET_ID/COS_SECRET_KEY 配置齐全时启用）：
//    文件本体存 COS，/api/photos/:file 仍由本服务代理回源，前端 URL 完全不变。
//    建议在 COS 控制台为桶开启「版本控制」，多一层误删保险。
import fs from "node:fs";
import path from "node:path";
import { randomBytes } from "node:crypto";
import { desc, eq } from "drizzle-orm";
import { photos } from "../../db/schema";
import { ensureTable, getDb } from "../queries/connection";
import { cosConfigured, env } from "./env";

export const MAX_PHOTOS = 9;
const MAX_BYTES = 8 * 1024 * 1024; // 单张 8MB
const MIME_EXT: Record<string, string> = {
  "image/jpeg": "jpg",
  "image/png": "png",
  "image/webp": "webp",
  "image/heic": "heic",
};

export function photosDir() {
  const dir = env.photosDir ? path.resolve(env.photosDir) : path.resolve(process.cwd(), "data", "photos");
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

// ===== COS（S3 兼容）客户端：懒加载，未配置时完全不走这条路 =====
type S3Like = {
  send: (cmd: unknown) => Promise<unknown>;
};
let cosClient: S3Like | null = null;
async function cos(): Promise<S3Like> {
  if (!cosClient) {
    const { S3Client } = await import("@aws-sdk/client-s3");
    cosClient = new S3Client({
      region: env.cosRegion,
      endpoint: `https://cos.${env.cosRegion}.myqcloud.com`,
      credentials: { accessKeyId: env.cosSecretId, secretAccessKey: env.cosSecretKey },
    }) as unknown as S3Like;
  }
  return cosClient;
}

/** 写入文件本体（COS 或本地磁盘） */
async function putPhotoFile(file: string, buf: Buffer, mime: string) {
  if (cosConfigured()) {
    const { PutObjectCommand } = await import("@aws-sdk/client-s3");
    await (await cos()).send(new PutObjectCommand({ Bucket: env.cosBucket, Key: file, Body: buf, ContentType: mime }));
    return;
  }
  fs.writeFileSync(path.join(photosDir(), file), buf);
}

/** 删除文件本体（COS 或本地磁盘；文件不存在不算错误） */
async function deletePhotoFile(file: string) {
  if (cosConfigured()) {
    const { DeleteObjectCommand } = await import("@aws-sdk/client-s3");
    await (await cos()).send(new DeleteObjectCommand({ Bucket: env.cosBucket, Key: file }));
    return;
  }
  fs.rmSync(path.join(photosDir(), file), { force: true });
}

/** 读取文件本体（COS 或本地磁盘）；不存在返回 null */
async function getPhotoFile(file: string): Promise<Buffer | null> {
  if (cosConfigured()) {
    try {
      const { GetObjectCommand } = await import("@aws-sdk/client-s3");
      const res = (await (await cos()).send(new GetObjectCommand({ Bucket: env.cosBucket, Key: file }))) as {
        Body?: { transformToByteArray: () => Promise<Uint8Array> };
      };
      if (!res.Body) return null;
      return Buffer.from(await res.Body.transformToByteArray());
    } catch {
      return null; // NoSuchKey 或网络异常都按「读不到」处理，路由层返回 404
    }
  }
  const full = path.join(photosDir(), file);
  if (!full.startsWith(photosDir())) return null;
  try {
    return fs.readFileSync(full);
  } catch {
    return null;
  }
}

export async function listPhotos(profileId: number) {
  await ensureTable();
  const rows = await getDb().select().from(photos).where(eq(photos.profileId, profileId)).orderBy(photos.id);
  return rows.map((r) => ({ id: r.id, url: `/api/photos/${r.file}`, size: r.size, mime: r.mime, createdAt: r.createdAt }));
}

/** base64 上传。返回新照片行；超限/类型不符抛错。 */
export async function addPhoto(profileId: number, mime: string, dataBase64: string) {
  const ext = MIME_EXT[mime];
  if (!ext) throw new Error("只支持 jpg / png / webp / heic 图片");
  const buf = Buffer.from(dataBase64, "base64");
  if (!buf.length) throw new Error("图片为空");
  if (buf.length > MAX_BYTES) throw new Error("单张图片不能超过 8MB");

  await ensureTable();
  const db = getDb();
  const existing = await db.select().from(photos).where(eq(photos.profileId, profileId));
  if (existing.length >= MAX_PHOTOS) throw new Error(`最多上传 ${MAX_PHOTOS} 张照片`);

  const file = `${profileId}_${Date.now().toString(36)}_${randomBytes(6).toString("hex")}.${ext}`;
  await putPhotoFile(file, buf, mime);
  await db.insert(photos).values({ profileId, file, mime, size: buf.length });
  const [row] = await db.select().from(photos).where(eq(photos.file, file)).orderBy(desc(photos.id)).limit(1);
  return { id: row.id, url: `/api/photos/${file}` };
}

/** 删除照片（仅本人）。返回是否删除成功。 */
export async function removePhoto(profileId: number, photoId: number) {
  await ensureTable();
  const db = getDb();
  const [row] = await db.select().from(photos).where(eq(photos.id, photoId));
  if (!row || row.profileId !== profileId) return false;
  await db.delete(photos).where(eq(photos.id, photoId));
  await deletePhotoFile(row.file);
  return true;
}

/** 按文件名读照片（路由用）。文件名只允许安全字符，防目录穿越。 */
export async function readPhoto(file: string): Promise<{ buf: Buffer; mime: string } | null> {
  if (!/^[A-Za-z0-9_-]+\.(jpg|png|webp|heic)$/.test(file)) return null;
  const buf = await getPhotoFile(file);
  if (!buf) return null;
  const mime = Object.entries(MIME_EXT).find(([, ext]) => file.endsWith(`.${ext}`))?.[0] ?? "application/octet-stream";
  return { buf, mime };
}

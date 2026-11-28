// /me 各 tab 共享的基础组件与类型（从原 Me.tsx 拆出，逻辑零改动）
import { trpcErrorMessage } from "@/lib/errors";
import { trpc } from "@/providers/trpc";
import { useRef, useState } from "react";

import type { Photo } from "./types";
/* ---------- 照片墙（最多 9 张；预览模式只进本地 state，不调接口） ---------- */
/** 上传前压缩：最长边 1600px、JPEG 0.85。手机原图 5MB → 约 300KB，快且不会撞 nginx 上限 */
async function compressImage(
  file: File,
): Promise<{ dataBase64: string; mime: string }> {
  const toBase64 = (blob: Blob) =>
    new Promise<string>((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result).split(",")[1] ?? "");
      reader.onerror = reject;
      reader.readAsDataURL(blob);
    });
  try {
    const bitmap = await createImageBitmap(file);
    const scale = Math.min(1, 1600 / Math.max(bitmap.width, bitmap.height));
    const canvas = document.createElement("canvas");
    canvas.width = Math.round(bitmap.width * scale);
    canvas.height = Math.round(bitmap.height * scale);
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new Error("no canvas");
    ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    const blob = await new Promise<Blob>((res, rej) =>
      canvas.toBlob(
        (b) => (b ? res(b) : rej(new Error("compress failed"))),
        "image/jpeg",
        0.85,
      ),
    );
    return { dataBase64: await toBase64(blob), mime: "image/jpeg" };
  } catch {
    // HEIC 等浏览器解不了的格式：原样传（服务端仍做 8MB 校验）
    return { dataBase64: await toBase64(file), mime: file.type };
  }
}

export function PhotoWall({
  photos,
  preview,
}: {
  photos: Photo[];
  preview: boolean;
}) {
  const utils = trpc.useUtils();
  const upload = trpc.responses.memberUploadPhoto.useMutation();
  const remove = trpc.responses.memberDeletePhoto.useMutation();
  const fileRef = useRef<HTMLInputElement>(null);
  const localId = useRef(0);
  const [err, setErr] = useState("");
  const [localPhotos, setLocalPhotos] = useState<Photo[]>([]);
  const allPhotos = preview ? [...photos, ...localPhotos] : photos;
  const left = 9 - allPhotos.length;

  const pick = async (file: File) => {
    setErr("");
    if (preview) {
      setLocalPhotos((list) => [
        ...list,
        { id: -++localId.current, url: URL.createObjectURL(file) },
      ]);
      return;
    }
    const { dataBase64, mime } = await compressImage(file);
    if (dataBase64.length > 11_000_000) {
      setErr("这张图片太大了，换一张小一点的试试（一般手机照片都没问题）");
      return;
    }
    upload.mutate(
      { mime, dataBase64 },
      {
        onSuccess: () => void utils.responses.memberMe.invalidate(),
        onError: (e) => setErr(trpcErrorMessage(e, "上传失败")),
      },
    );
  };

  const drop = (p: Photo) => {
    setErr("");
    if (p.id < 0) {
      URL.revokeObjectURL(p.url);
      setLocalPhotos((list) => list.filter((x) => x.id !== p.id));
      return;
    }
    if (preview) return;
    remove.mutate(
      { id: p.id },
      {
        onSuccess: () => void utils.responses.memberMe.invalidate(),
        onError: (e) => setErr(trpcErrorMessage(e, "删除失败")),
      },
    );
  };

  return (
    <div className="rounded-3xl p-6 mb-4" style={{ background: "#FFFDF6" }}>
      <div className="flex items-baseline justify-between mb-3">
        <h2 className="font-display text-lg" style={{ color: "#121212" }}>
          我的照片
          <span style={{ color: "#d92d20" }} aria-label="必填">
            {" "}
            *
          </span>
        </h2>
        <span className="text-xs" style={{ color: "#a3988a" }}>
          至少 1 张 · 最多 9 张，还能传 {left} 张
        </span>
      </div>
      <div className="grid grid-cols-3 gap-2">
        {allPhotos.map((p) => (
          <div
            key={p.id}
            className="relative aspect-square rounded-2xl overflow-hidden"
            style={{ background: "#F3ECD2" }}
          >
            <img src={p.url} alt="" className="w-full h-full object-cover" />
            {(!preview || p.id < 0) && (
              <button
                type="button"
                aria-label="删除"
                onClick={() => drop(p)}
                className="absolute top-1.5 right-1.5 w-6 h-6 rounded-full text-xs"
                style={{ background: "rgba(18,18,18,0.55)", color: "#FFFDF6" }}
              >
                ×
              </button>
            )}
          </div>
        ))}
        {left > 0 && (
          <button
            type="button"
            onClick={() => fileRef.current?.click()}
            disabled={upload.isPending}
            className="aspect-square rounded-2xl flex flex-col items-center justify-center gap-1 transition-all hover:scale-[1.02] disabled:opacity-50"
            style={{
              background: "#FBF3E3",
              border: "2px dashed #E8DCC0",
              color: "#F97028",
            }}
          >
            <span className="text-2xl leading-none">＋</span>
            <span className="text-xs">
              {upload.isPending ? "上传中…" : "上传照片"}
            </span>
          </button>
        )}
      </div>
      <input
        ref={fileRef}
        type="file"
        accept="image/jpeg,image/png,image/webp,image/heic"
        className="hidden"
        onChange={(e) => {
          const f = e.target.files?.[0];
          if (f) void pick(f);
          e.target.value = "";
        }}
      />
      {preview && (
        <p className="text-xs mt-2" style={{ color: "#a3988a" }}>
          预览模式，照片不会保存
        </p>
      )}
      {err && (
        <p className="text-sm mt-2" style={{ color: "#9a3412" }}>
          {err}
        </p>
      )}
    </div>
  );
}

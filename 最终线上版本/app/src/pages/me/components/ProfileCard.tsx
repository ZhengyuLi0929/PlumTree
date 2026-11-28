// /me 各 tab 共享的基础组件与类型（从原 Me.tsx 拆出，逻辑零改动）
import { trpcErrorMessage } from "@/lib/errors";
import { trpc } from "@/providers/trpc";
import { useRef, useState } from "react";

import type { MeData } from "./types";
import { Toast } from "./ui";
/* ---------- 个人信息（表单常驻，直接编辑） ---------- */
type EditForm = {
  name: string;
  gender: string;
  birthYear: string;
  wechat: string;
  phone: string;
  city: string;
  gradClass: string;
  mbti: string;
  height: string;
  job: string;
  prefMinHeight: string;
  prefBirthFrom: string;
  prefBirthTo: string;
  acceptDistance: string;
  intro: string;
  expectation: string;
  value: string;
};

export function ProfileCard({
  p,
  preview,
  photoCount,
}: {
  p: MeData["profile"];
  preview: boolean;
  photoCount: number;
}) {
  const utils = trpc.useUtils();
  const update = trpc.responses.memberUpdate.useMutation();
  const previewSave = trpc.responses.previewUpdate.useMutation();
  const [err, setErr] = useState("");
  const [missingFields, setMissingFields] = useState<string[]>([]);
  const [toast, setToast] = useState("");
  const toastTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [form, setForm] = useState<EditForm>({
    name: p.name,
    gender: p.gender,
    birthYear: p.birthYear ? String(p.birthYear) : "",
    wechat: p.wechat,
    phone: p.phone,
    city: p.city,
    gradClass: p.gradClass,
    mbti: p.mbti ?? "",
    height: p.height ? String(p.height) : "",
    job: p.job ?? "",
    prefMinHeight: p.prefMinHeight ? String(p.prefMinHeight) : "",
    prefBirthFrom: p.prefBirthFrom ? String(p.prefBirthFrom) : "",
    prefBirthTo: p.prefBirthTo ? String(p.prefBirthTo) : "",
    acceptDistance: p.acceptDistance ?? "",
    intro: p.intro ?? "",
    expectation: p.expectation ?? "",
    value: p.value ?? "",
  });

  const set =
    (k: keyof EditForm) =>
    (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) =>
      setForm((f) => ({ ...f, [k]: e.target.value }));
  const num = (s: string) => {
    const n = parseInt(s, 10);
    return Number.isFinite(n) ? n : null;
  };
  const flash = (msg: string) => {
    setToast(msg);
    if (toastTimer.current) clearTimeout(toastTimer.current);
    toastTimer.current = setTimeout(() => setToast(""), 2500);
  };

  const save = () => {
    setErr("");
    const requiredFields: Array<[keyof EditForm, string]> = [
      ["name", "姓名"],
      ["gender", "性别"],
      ["birthYear", "出生年"],
      ["phone", "手机号"],
      ["wechat", "微信号"],
      ["city", "城市"],
      ["gradClass", "届班"],
      ["intro", "自我介绍"],
    ];
    const missing = requiredFields
      .filter(([key]) => !form[key].trim())
      .map(([, label]) => label);
    // 预览照片只存在本地组件里；正式保存资料时，至少已经上传一张才可提交。
    if (!preview && photoCount < 1) missing.push("照片");
    if (missing.length) {
      setMissingFields(missing);
      return;
    }
    // 自我介绍：未改动就不传；传了新内容才校验 30 字
    const introTrimmed = form.intro.trim();
    const introChanged = introTrimmed !== (p.intro ?? "").trim();
    if (introChanged && introTrimmed && introTrimmed.length < 30) {
      return setErr(`自我介绍至少写 30 字（当前 ${introTrimmed.length} 字）`);
    }
    const phone = form.phone.trim();
    if (phone && !/^\d{11}$/.test(phone)) return setErr("手机号是 11 位数字");

    if (preview) {
      // 本地开发：预览也真写库（preview-session 档案）；线上预览：只读查看
      if (!import.meta.env.DEV) return flash("预览模式，仅供查看，不会保存");
      previewSave.mutate(
        {
          profile: {
            name: form.name.trim() || undefined,
            gender: (form.gender || undefined) as "男" | "女" | undefined,
            birthYear: num(form.birthYear),
            wechat: form.wechat.trim() || undefined,
            city: form.city.trim() || null,
            gradClass: form.gradClass.trim() || null,
            mbti: form.mbti.trim().toUpperCase() || null,
            height: num(form.height),
            job: form.job.trim() || null,
            prefMinHeight: num(form.prefMinHeight),
            prefBirthFrom: num(form.prefBirthFrom),
            prefBirthTo: num(form.prefBirthTo),
            acceptDistance: (form.acceptDistance || null) as
              "接受" | "不接受" | "看情况" | null,
            intro: introChanged && introTrimmed ? introTrimmed : undefined,
            expectation: form.expectation.trim() || undefined,
            value: form.value.trim() || undefined,
          },
        },
        {
          onSuccess: () => {
            void utils.responses.memberMe.invalidate();
            flash("已保存（预览档案）");
          },
          onError: (e) => setErr(trpcErrorMessage(e, "保存失败")),
        },
      );
      return;
    }

    update.mutate(
      {
        name: form.name.trim() || undefined,
        gender: (form.gender || undefined) as "男" | "女" | undefined,
        birthYear: num(form.birthYear) ?? undefined,
        phone: phone || undefined,
        wechat: form.wechat.trim() || undefined,
        city: form.city.trim() || undefined,
        gradClass: form.gradClass.trim() || undefined,
        mbti: form.mbti.trim().toUpperCase() || undefined,
        height: num(form.height),
        job: form.job.trim() || undefined,
        prefMinHeight: num(form.prefMinHeight),
        prefBirthFrom: num(form.prefBirthFrom),
        prefBirthTo: num(form.prefBirthTo),
        acceptDistance: (form.acceptDistance || null) as
          "接受" | "不接受" | "看情况" | null,
        intro: introChanged && introTrimmed ? introTrimmed : undefined,
        expectation: form.expectation.trim() || undefined,
        value: form.value.trim() || undefined,
      },
      {
        onSuccess: () => {
          void utils.responses.memberMe.invalidate();
          flash("已保存");
        },
        onError: (e) => setErr(trpcErrorMessage(e, "保存失败")),
      },
    );
  };

  const inputCls = "w-full px-3 py-2 rounded-xl text-sm outline-none";
  const inputStyle = { background: "#F3ECD2", color: "#121212" };
  const lbl = (t: string, required = false) => (
    <p className="text-xs mb-1" style={{ color: "#a3988a" }}>
      {t}
      {required && (
        <span style={{ color: "#d92d20" }} aria-label="必填">
          {" "}
          *
        </span>
      )}
    </p>
  );

  return (
    <div className="rounded-3xl p-6 mb-4" style={{ background: "#FFFDF6" }}>
      <h2 className="font-display text-lg mb-3" style={{ color: "#121212" }}>
        个人信息
      </h2>
      <div className="flex flex-col gap-3">
        <div className="grid grid-cols-2 gap-3">
          <div>
            {lbl("姓名", true)}
            <input
              className={inputCls}
              style={inputStyle}
              value={form.name}
              onChange={set("name")}
              maxLength={64}
            />
          </div>
          <div>
            {lbl("性别", true)}
            <div className="flex gap-2">
              {["男", "女"].map((g) => (
                <button
                  key={g}
                  type="button"
                  onClick={() => setForm((f) => ({ ...f, gender: g }))}
                  className="flex-1 py-2 rounded-xl text-sm font-semibold"
                  style={{
                    background: form.gender === g ? "#F97028" : "#FFFDF6",
                    color: form.gender === g ? "#FFFDF6" : "#5a5347",
                    border: "2px solid",
                    borderColor: form.gender === g ? "#F97028" : "#E8DCC0",
                  }}
                >
                  {g}
                </button>
              ))}
            </div>
          </div>
          <div>
            {lbl("出生年", true)}
            <input
              className={inputCls}
              style={inputStyle}
              type="number"
              value={form.birthYear}
              onChange={set("birthYear")}
            />
          </div>
          <div>
            {lbl("手机号", true)}
            <input
              className={inputCls}
              style={inputStyle}
              inputMode="numeric"
              maxLength={11}
              value={form.phone}
              onChange={(e) =>
                setForm((f) => ({
                  ...f,
                  phone: e.target.value.replace(/\D/g, "").slice(0, 11),
                }))
              }
            />
            <p className="text-xs mt-1" style={{ color: "#a3988a" }}>
              改手机号会影响下次登录用的号码
            </p>
          </div>
          <div>
            {lbl("微信号", true)}
            <input
              className={inputCls}
              style={inputStyle}
              value={form.wechat}
              onChange={set("wechat")}
            />
          </div>
          <div>
            {lbl("城市", true)}
            <input
              className={inputCls}
              style={inputStyle}
              value={form.city}
              onChange={set("city")}
            />
          </div>
          <div>
            {lbl("届班")}
            <input
              className={inputCls}
              style={inputStyle}
              value={form.gradClass}
              onChange={set("gradClass")}
            />
          </div>
          <div>
            {lbl("MBTI")}
            <input
              className={inputCls}
              style={inputStyle}
              value={form.mbti}
              onChange={set("mbti")}
              maxLength={4}
            />
          </div>
          <div>
            {lbl("身高（cm）")}
            <input
              className={inputCls}
              style={inputStyle}
              type="number"
              value={form.height}
              onChange={set("height")}
            />
          </div>
          <div>
            {lbl("职业 / 行业")}
            <input
              className={inputCls}
              style={inputStyle}
              value={form.job}
              onChange={set("job")}
            />
          </div>
        </div>
        <div className="rounded-2xl p-3" style={{ background: "#FBF3E3" }}>
          <p
            className="text-xs font-semibold mb-2"
            style={{ color: "#7a7060" }}
          >
            对对方的硬要求（可留空）
          </p>
          <div className="grid grid-cols-3 gap-2">
            <div>
              {lbl("最低身高")}
              <input
                className={inputCls}
                style={inputStyle}
                type="number"
                value={form.prefMinHeight}
                onChange={set("prefMinHeight")}
              />
            </div>
            <div>
              {lbl("出生年从")}
              <input
                className={inputCls}
                style={inputStyle}
                type="number"
                value={form.prefBirthFrom}
                onChange={set("prefBirthFrom")}
              />
            </div>
            <div>
              {lbl("出生年到")}
              <input
                className={inputCls}
                style={inputStyle}
                type="number"
                value={form.prefBirthTo}
                onChange={set("prefBirthTo")}
              />
            </div>
          </div>
          <div className="mt-2">
            {lbl("是否接受异地")}
            <div className="flex gap-2">
              {["不接受", "看情况", "接受"].map((opt) => (
                <button
                  key={opt}
                  type="button"
                  onClick={() =>
                    setForm((f) => ({
                      ...f,
                      acceptDistance: f.acceptDistance === opt ? "" : opt,
                    }))
                  }
                  className="flex-1 py-2 rounded-xl text-xs font-semibold"
                  style={{
                    background:
                      form.acceptDistance === opt ? "#F97028" : "#FFFDF6",
                    color: form.acceptDistance === opt ? "#FFFDF6" : "#5a5347",
                    border: "2px solid",
                    borderColor:
                      form.acceptDistance === opt ? "#F97028" : "#E8DCC0",
                  }}
                >
                  {opt}
                </button>
              ))}
            </div>
          </div>
        </div>
        <div>
          {lbl("自我介绍", true)}
          <textarea
            rows={3}
            className={inputCls}
            style={{ ...inputStyle, resize: "none" }}
            value={form.intro}
            onChange={set("intro")}
            maxLength={300}
          />
          <p className="text-xs mt-1" style={{ color: "#a3988a" }}>
            至少 30 字，已写 {form.intro.trim().length} 字
          </p>
        </div>
        <div>
          {lbl("理想型")}
          <textarea
            rows={2}
            className={inputCls}
            style={{ ...inputStyle, resize: "none" }}
            value={form.expectation}
            onChange={set("expectation")}
            maxLength={300}
          />
        </div>
        <div>
          {lbl("最看重")}
          <textarea
            rows={2}
            className={inputCls}
            style={{ ...inputStyle, resize: "none" }}
            value={form.value}
            onChange={set("value")}
            maxLength={300}
          />
        </div>
        {err && (
          <p className="text-sm" style={{ color: "#9a3412" }}>
            {err}
          </p>
        )}
        <button
          type="button"
          onClick={save}
          disabled={update.isPending || previewSave.isPending}
          className="w-full font-display text-base py-3 rounded-full disabled:opacity-50"
          style={{ background: "#F97028", color: "#FFFDF6" }}
        >
          {update.isPending || previewSave.isPending ? "保存中…" : "保存"}
        </button>
      </div>
      {missingFields.length > 0 && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center px-5"
          style={{ background: "rgba(18,18,18,.45)" }}
          onClick={() => setMissingFields([])}
        >
          <div
            role="alertdialog"
            aria-modal="true"
            aria-labelledby="missing-profile-title"
            className="w-full max-w-sm rounded-3xl p-6"
            style={{ background: "#FFFDF6" }}
            onClick={(e) => e.stopPropagation()}
          >
            <h3
              id="missing-profile-title"
              className="font-display text-lg mb-2"
              style={{ color: "#121212" }}
            >
              还有必填资料未填写
            </h3>
            <p className="text-sm leading-6" style={{ color: "#5a5347" }}>
              请先填写：
              <strong style={{ color: "#b42318" }}>
                {missingFields.join("、")}
              </strong>
            </p>
            <button
              type="button"
              autoFocus
              onClick={() => setMissingFields([])}
              className="w-full mt-5 py-2.5 rounded-full font-display"
              style={{ background: "#F97028", color: "#FFFDF6" }}
            >
              去填写
            </button>
          </div>
        </div>
      )}
      <Toast msg={toast} />
    </div>
  );
}

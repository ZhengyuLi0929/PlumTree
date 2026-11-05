// /me 各 tab 共享的基础组件与类型（从原 Me.tsx 拆出，逻辑零改动）
import { trpcErrorMessage } from "@/lib/errors";
import { trpc } from "@/providers/trpc";
import { useRef, useState } from "react";

import { Toast } from "./ui";
/* ---------- 修改密码 ---------- */
export function ChangePasswordCard() {
  const change = trpc.responses.memberChangePassword.useMutation();
  const [oldPw, setOldPw] = useState("");
  const [newPw, setNewPw] = useState("");
  const [newPw2, setNewPw2] = useState("");
  const [err, setErr] = useState("");
  const [toast, setToast] = useState("");
  const toastTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const flash = (msg: string) => {
    setToast(msg);
    if (toastTimer.current) clearTimeout(toastTimer.current);
    toastTimer.current = setTimeout(() => setToast(""), 2500);
  };

  const submit = () => {
    setErr("");
    if (newPw !== newPw2) return setErr("两次输入的新密码不一致");
    change.mutate(
      { oldPassword: oldPw, newPassword: newPw },
      {
        onSuccess: () => {
          setOldPw("");
          setNewPw("");
          setNewPw2("");
          flash("密码已更新，下次登录用新密码");
        },
        onError: (e) => setErr(trpcErrorMessage(e, "修改失败")),
      },
    );
  };

  const inputCls = "w-full px-4 py-3 rounded-xl text-sm outline-none";
  const inputStyle = { background: "#F3ECD2", color: "#121212" };
  return (
    <div className="rounded-3xl p-6 mb-4" style={{ background: "#FFFDF6" }}>
      <h2 className="font-display text-lg mb-1" style={{ color: "#121212" }}>
        修改密码
      </h2>
      <p className="text-xs mb-4" style={{ color: "#a3988a" }}>
        初始密码是组织者发的；改成你自己的，之后用手机号+新密码登录。
      </p>
      <div className="flex flex-col gap-3">
        <input
          type="password"
          className={inputCls}
          style={inputStyle}
          placeholder="原密码"
          value={oldPw}
          onChange={(e) => setOldPw(e.target.value)}
          maxLength={32}
        />
        <input
          type="password"
          className={inputCls}
          style={inputStyle}
          placeholder="新密码（8-32 位，字母+数字）"
          value={newPw}
          onChange={(e) => setNewPw(e.target.value)}
          maxLength={32}
        />
        <input
          type="password"
          className={inputCls}
          style={inputStyle}
          placeholder="再输一遍新密码"
          value={newPw2}
          onChange={(e) => setNewPw2(e.target.value)}
          maxLength={32}
        />
        {err && (
          <p className="text-sm" style={{ color: "#9a3412" }}>
            {err}
          </p>
        )}
        <button
          type="button"
          onClick={submit}
          disabled={change.isPending || !oldPw || !newPw}
          className="w-full font-display text-base py-3 rounded-full disabled:opacity-50"
          style={{ background: "#121212", color: "#F3ECD2" }}
        >
          {change.isPending ? "提交中…" : "保存新密码"}
        </button>
      </div>
      <Toast msg={toast} />
    </div>
  );
}

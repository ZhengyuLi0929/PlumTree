// /me 各 tab 共享的基础组件与类型（从原 Me.tsx 拆出，逻辑零改动）
import { trpcErrorMessage } from "@/lib/errors";
import { trpc } from "@/providers/trpc";
import { useState } from "react";
import { Link } from "react-router";

import { Shell } from "./Shell";
/* ---------- 登录（姓名+手机号+密码；短信验证码方式保留在后端，回滚时恢复） ---------- */
export function Login({ onOk }: { onOk: () => void }) {
  const login = trpc.responses.memberLoginPassword.useMutation();
  const register = trpc.responses.memberRegisterPassword.useMutation();
  const [mode, setMode] = useState<"login" | "register">("login");
  const [name, setName] = useState("");
  const [phone, setPhone] = useState("");
  const [password, setPassword] = useState("");
  const [passwordAgain, setPasswordAgain] = useState("");
  const [err, setErr] = useState("");
  const strongPassword = /^(?=.*[a-zA-Z])(?=.*\d)[\x21-\x7e]{8,32}$/.test(
    password,
  );
  const ready =
    name.trim().length > 0 &&
    /^1[3-9]\d{9}$/.test(phone) &&
    (mode === "login"
      ? password.length >= 6
      : strongPassword && password === passwordAgain);
  const pending = login.isPending || register.isPending;

  const submit = () => {
    setErr("");
    if (mode === "register" && password !== passwordAgain)
      return setErr("两次输入的密码不一致");
    const input = { name: name.trim(), phone, password };
    const options = {
      onSuccess: onOk,
      onError: (error: unknown) => setErr(trpcErrorMessage(error)),
    };
    if (mode === "register")
      register.mutate({ ...input, passwordAgain }, options);
    else login.mutate(input, options);
  };
  const inputCls = "w-full rounded-2xl px-4 py-3 mb-4 outline-none text-base";
  const inputStyle = { background: "#FBF6EC", border: "1px solid #E8DCC0" };

  return (
    <Shell>
      <div
        className="max-w-md mx-auto rounded-3xl p-6 sm:p-8"
        style={{ background: "#FFFDF6" }}
      >
        <p
          className="font-display text-xs tracking-widest mb-2"
          style={{ color: "#F97028" }}
        >
          同桌的TA
        </p>
        <h1 className="font-display text-3xl mb-2" style={{ color: "#121212" }}>
          {mode === "login" ? "欢迎回来" : "创建我的账号"}
        </h1>
        <p
          className="text-sm mb-5 leading-relaxed"
          style={{ color: "#7a7060" }}
        >
          {mode === "login"
            ? "用姓名、手机号和密码登录，查看自己的匹配与资料。"
            : "填写姓名和手机号，设置自己的密码。做过测试或填过资料时会绑定原档案，完成后自动登录。"}
        </p>
        <div
          className="grid grid-cols-2 gap-1 rounded-full p-1 mb-6"
          style={{ background: "#F3ECD2" }}
          role="tablist"
          aria-label="登录或注册"
        >
          {(["login", "register"] as const).map((value) => (
            <button
              key={value}
              type="button"
              role="tab"
              aria-selected={mode === value}
              onClick={() => {
                setMode(value);
                setErr("");
              }}
              className="rounded-full py-2.5 text-sm font-semibold transition-colors"
              style={{
                background: mode === value ? "#FFFDF6" : "transparent",
                color: mode === value ? "#F97028" : "#7a7060",
              }}
            >
              {value === "login" ? "登录" : "新用户注册"}
            </button>
          ))}
        </div>
        <label className="block text-xs mb-1" style={{ color: "#a3988a" }}>
          姓名
        </label>
        <input
          className={inputCls}
          style={inputStyle}
          maxLength={64}
          value={name}
          autoComplete="name"
          onChange={(e) => setName(e.target.value)}
          placeholder={mode === "login" ? "报名时填的姓名" : "你的姓名"}
        />
        <label className="block text-xs mb-1" style={{ color: "#a3988a" }}>
          手机号
        </label>
        <input
          className={inputCls}
          style={inputStyle}
          inputMode="numeric"
          maxLength={11}
          value={phone}
          autoComplete="tel"
          onChange={(e) =>
            setPhone(e.target.value.replace(/\D/g, "").slice(0, 11))
          }
          placeholder="11 位大陆手机号"
        />
        <label className="block text-xs mb-1" style={{ color: "#a3988a" }}>
          密码
        </label>
        <input
          className={inputCls}
          style={inputStyle}
          type="password"
          maxLength={32}
          value={password}
          autoComplete={mode === "login" ? "current-password" : "new-password"}
          onChange={(e) => setPassword(e.target.value)}
          placeholder={
            mode === "login" ? "输入登录密码" : "8–32 位，包含字母和数字"
          }
        />
        {mode === "register" && (
          <p className="text-xs leading-relaxed -mt-2 mb-4" style={{ color: "#7a7060" }}>
            最少 8 位、最长 32 位，须同时包含英文字母和数字。可使用英文字母、数字及英文符号（如 !@#$%^&*）；不支持空格或中文。
          </p>
        )}
        {mode === "register" && (
          <>
            <label className="block text-xs mb-1" style={{ color: "#a3988a" }}>
              再输入一遍密码
            </label>
            <input
              className={inputCls}
              style={inputStyle}
              type="password"
              maxLength={32}
              value={passwordAgain}
              autoComplete="new-password"
              onChange={(e) => setPasswordAgain(e.target.value)}
              placeholder="重复刚才设置的密码"
              onKeyDown={(e) => {
                if (e.key === "Enter" && ready && !e.nativeEvent.isComposing)
                  submit();
              }}
            />
          </>
        )}
        {err && (
          <p className="text-sm mb-3" role="alert" style={{ color: "#9a3412" }}>
            {err}
          </p>
        )}
        <button
          type="button"
          disabled={pending || !ready}
          onClick={submit}
          className="w-full font-display text-lg py-3 rounded-full mt-2 disabled:opacity-50"
          style={{ background: "#F97028", color: "#FFFDF6" }}
        >
          {pending
            ? mode === "login"
              ? "登录中…"
              : "注册中…"
            : mode === "login"
              ? "登录"
              : "注册并登录"}
        </button>
        <p
          className="text-xs text-center mt-4 leading-relaxed"
          style={{ color: "#a3988a" }}
        >
          {mode === "login"
            ? "第一次使用？切换到「新用户注册」，自己设置密码即可。"
            : "手机号已有账号时请直接登录，注册不会覆盖原有账号。"}
        </p>
        <Link
          to="/"
          className="block text-center text-xs mt-4 underline underline-offset-4"
          style={{ color: "#7a7060" }}
        >
          返回测试
        </Link>
      </div>
    </Shell>
  );
}

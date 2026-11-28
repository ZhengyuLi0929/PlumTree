import { useEffect, useState, type FormEvent, type ReactNode } from "react";
import { isStagingHost } from "@/lib/runtimeEnv";

type GateState = "checking" | "login" | "ready";

export function StagingGate({ children }: { children: ReactNode }) {
  const [state, setState] = useState<GateState>(isStagingHost ? "checking" : "ready");
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState("");
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    if (!isStagingHost) return;
    void fetch("/api/staging-auth/me", { credentials: "include", cache: "no-store" })
      .then(async (res) => {
        const body = await res.json().catch(() => null) as { ok?: boolean; error?: string } | null;
        if (res.ok && body?.ok) setState("ready");
        else {
          if (res.status !== 401) setError(body?.error || "测试环境登录检查失败，请稍后重试");
          setState("login");
        }
      })
      .catch(() => {
        setError("无法连接测试环境，请检查网络后刷新");
        setState("login");
      });
  }, []);

  if (!isStagingHost || state === "ready") return children;

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setError("");
    if (!username.trim() || !password) return setError("请输入用户名和密码");
    setSubmitting(true);
    try {
      const res = await fetch("/api/staging-auth/login", {
        method: "POST",
        credentials: "include",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ username: username.trim(), password }),
      });
      const body = await res.json().catch(() => null) as { ok?: boolean; error?: string } | null;
      if (!res.ok || !body?.ok) {
        setError(body?.error || "登录失败，请重试");
        return;
      }
      setPassword("");
      setState("ready");
    } catch {
      setError("无法连接测试环境，请稍后重试");
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="min-h-screen flex items-center justify-center px-5" style={{ background: "#F3ECD2" }}>
      <div className="w-full max-w-sm rounded-3xl p-7 shadow-sm" style={{ background: "#FFFDF6" }}>
        <div className="text-center mb-6">
          <p className="font-display text-2xl" style={{ color: "#121212" }}>同桌的TA</p>
          <h1 className="font-display text-lg mt-2" style={{ color: "#121212" }}>测试环境登录</h1>
          <p className="text-xs mt-2" style={{ color: "#7a7060" }}>内部测试专用 · 登录后进入 staging</p>
        </div>
        {state === "checking" ? (
          <p className="text-center text-sm py-5" style={{ color: "#7a7060" }}>正在检查登录状态…</p>
        ) : (
          <form onSubmit={submit} className="space-y-4">
            <label className="block">
              <span className="block text-xs mb-1" style={{ color: "#7a7060" }}>用户名</span>
              <input
                autoFocus
                autoComplete="username"
                value={username}
                onChange={(e) => setUsername(e.target.value)}
                className="w-full px-3 py-3 rounded-xl text-sm outline-none"
                style={{ background: "#F3ECD2", color: "#121212" }}
              />
            </label>
            <label className="block">
              <span className="block text-xs mb-1" style={{ color: "#7a7060" }}>密码</span>
              <input
                type="password"
                autoComplete="current-password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                className="w-full px-3 py-3 rounded-xl text-sm outline-none"
                style={{ background: "#F3ECD2", color: "#121212" }}
              />
            </label>
            {error && <p role="alert" className="text-sm" style={{ color: "#b42318" }}>{error}</p>}
            <button
              type="submit"
              disabled={submitting}
              className="w-full py-3 rounded-full font-display disabled:opacity-50"
              style={{ background: "#F97028", color: "#FFFDF6" }}
            >
              {submitting ? "登录中…" : "进入测试环境"}
            </button>
          </form>
        )}
      </div>
    </div>
  );
}

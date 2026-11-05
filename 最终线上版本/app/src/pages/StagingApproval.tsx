import { useEffect, useState } from "react";

type Approval = {
  buildId: string;
  buildHash: string;
  approvedBy: string;
  authUser: string;
  approvedAt: string;
  note: string;
};

type ApprovalState = {
  ok: boolean;
  buildId: string;
  buildHash: string;
  currentApproved: boolean;
  approval: Approval | null;
  history: Approval[];
};

export default function StagingApproval() {
  const [state, setState] = useState<ApprovalState | null>(null);
  const [approvedBy, setApprovedBy] = useState("");
  const [note, setNote] = useState("");
  const [confirmed, setConfirmed] = useState(false);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [promoting, setPromoting] = useState(false);
  const [promotedBuildId, setPromotedBuildId] = useState("");
  const [message, setMessage] = useState("");

  const load = async () => {
    setLoading(true);
    setMessage("");
    try {
      const res = await fetch("/api/deploy-approval", { cache: "no-store" });
      const body = await res.json();
      if (!res.ok || !body.ok) throw new Error(body.error || "读取版本信息失败");
      setState(body);
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "读取版本信息失败");
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => { void load(); }, []);

  const approve = async () => {
    if (!state || !approvedBy.trim() || !confirmed) return;
    setSaving(true);
    setMessage("");
    try {
      const res = await fetch("/api/deploy-approval", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          buildHash: state.buildHash,
          approvedBy,
          confirmed,
          note,
        }),
      });
      const body = await res.json();
      if (!res.ok || !body.ok) throw new Error(body.error || "验收提交失败");
      setState((old) => old ? { ...old, currentApproved: true, approval: body.approval, history: body.history ?? [body.approval, ...old.history] } : old);
      setConfirmed(false);
      setMessage("验收已记录。现在可以点击“一键发布到 prod”，将这一精确版本部署到生产。");
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "验收提交失败");
    } finally {
      setSaving(false);
    }
  };

  const promote = async () => {
    if (!state?.currentApproved || promoting || promotedBuildId === state.buildId) return;
    if (!window.confirm(`确定将已验收版本 ${state.buildId} 发布到正式环境吗？`)) return;
    setPromoting(true);
    setMessage("");
    try {
      const res = await fetch("/api/promote", { method: "POST", credentials: "include" });
      const body = await res.json();
      if (!res.ok || !body.ok) throw new Error(body.detail || body.error || "生产发布失败");
      setPromotedBuildId(state.buildId);
      setMessage(`已成功发布到正式环境：${state.buildId}`);
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "生产发布失败");
    } finally {
      setPromoting(false);
    }
  };

  return (
    <main className="min-h-dvh px-4 py-8 md:py-12" style={{ background: "#F3ECD2", color: "#121212" }}>
      <div className="mx-auto w-full max-w-3xl">
        <div className="mb-5 flex flex-wrap items-center gap-3">
          <span className="rounded-full px-3 py-1 text-xs font-semibold tracking-wide" style={{ background: "#121212", color: "#F3ECD2" }}>仅 STAGING</span>
          <span className="text-sm" style={{ color: "#6b6258" }}>内部发布门禁 · 不对外公开</span>
        </div>

        <section className="rounded-3xl p-6 md:p-8" style={{ background: "#FFFDF6", boxShadow: "0 8px 32px rgba(18,18,18,.07)" }}>
          <h1 className="font-display text-3xl md:text-4xl">Staging 上线验收</h1>
          <p className="mt-3 text-base leading-7" style={{ color: "#6b6258" }}>
            这里不是“点一下走形式”。请先在本测试站实际操作本次改动，再验收下方列出的精确版本。
          </p>

          {loading ? (
            <p className="mt-8">正在读取当前构建…</p>
          ) : state ? (
            <>
              <dl className="mt-7 grid gap-4 rounded-2xl p-5" style={{ background: "#F3ECD2" }}>
                <div>
                  <dt className="text-xs font-semibold" style={{ color: "#6b6258" }}>当前构建</dt>
                  <dd className="mt-1 break-all font-mono text-sm">{state.buildId}</dd>
                </div>
                <div>
                  <dt className="text-xs font-semibold" style={{ color: "#6b6258" }}>内容哈希</dt>
                  <dd className="mt-1 break-all font-mono text-sm">{state.buildHash}</dd>
                </div>
              </dl>

              <div className="mt-5 rounded-2xl border-2 p-4" style={{ borderColor: state.currentApproved ? "#2f7d4f" : "#D9CBA8", background: state.currentApproved ? "#EDF7F0" : "#FFFDF6" }}>
                <p className="font-semibold" style={{ color: state.currentApproved ? "#215f3b" : "#7a4b16" }}>
                  {state.currentApproved ? "当前版本已通过验收" : "当前版本尚未验收"}
                </p>
                {state.currentApproved && state.approval && (
                  <p className="mt-2 text-sm leading-6" style={{ color: "#215f3b" }}>
                    {state.approval.approvedBy}（{state.approval.authUser}）于 {new Date(state.approval.approvedAt).toLocaleString("zh-CN")} 通过。
                  </p>
                )}
              </div>

              {state.currentApproved && (
                <div className="mt-5 rounded-2xl p-5" style={{ background: "#FFF1E8" }}>
                  <h2 className="font-display text-xl">发布到正式环境</h2>
                  <p className="mt-2 text-sm leading-6" style={{ color: "#6b6258" }}>
                    只会发布上面这个已验收版本。发布前会再次核验产物和验收哈希，并自动执行健康检查与失败回滚。
                  </p>
                  <button
                    type="button"
                    onClick={() => void promote()}
                    disabled={promoting || promotedBuildId === state.buildId}
                    className="mt-4 min-h-12 w-full cursor-pointer rounded-full px-6 font-display text-lg transition-opacity hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-50"
                    style={{ background: "#121212", color: "#FFFDF6" }}
                  >
                    {promotedBuildId === state.buildId ? "已发布到 prod" : promoting ? "正在发布 prod…" : "一键发布到 prod"}
                  </button>
                </div>
              )}

              <div className="mt-7">
                <h2 className="font-display text-xl">验收前至少确认</h2>
                <ul className="mt-3 list-disc space-y-2 pl-5 text-base leading-7" style={{ color: "#5f574e" }}>
                  <li>本次变更涉及的功能已在 staging 实际操作，而不只是打开首页。</li>
                  <li>登录、匹配、信箱等基础流程没有出现明显回归。</li>
                  <li>时间模拟只在 staging 使用，没有向生产写入模拟数据。</li>
                </ul>
              </div>

              <div className="mt-7 grid gap-4">
                <label className="grid gap-2 text-sm font-semibold">
                  验收人姓名或代号
                  <input
                    value={approvedBy}
                    onChange={(event) => setApprovedBy(event.target.value)}
                    maxLength={40}
                    placeholder="例如：李正域"
                    className="min-h-11 rounded-xl border-2 px-4 text-base font-normal outline-none focus-visible:ring-2 focus-visible:ring-orange-500"
                    style={{ borderColor: "#D9CBA8", background: "#FFFDF6" }}
                  />
                </label>
                <label className="grid gap-2 text-sm font-semibold">
                  审批评论（可选）
                  <textarea
                    value={note}
                    onChange={(event) => setNote(event.target.value)}
                    maxLength={200}
                    rows={3}
                    placeholder="记录测试范围或仍需观察的事项"
                    className="rounded-xl border-2 px-4 py-3 text-base font-normal outline-none focus-visible:ring-2 focus-visible:ring-orange-500"
                    style={{ borderColor: "#D9CBA8", background: "#FFFDF6" }}
                  />
                </label>
                <label className="flex cursor-pointer items-start gap-3 rounded-2xl p-4 text-sm leading-6" style={{ background: "#F3ECD2" }}>
                  <input
                    type="checkbox"
                    checked={confirmed}
                    onChange={(event) => setConfirmed(event.target.checked)}
                    className="mt-1 h-5 w-5 shrink-0 accent-orange-600"
                  />
                  <span>我确认已在 staging 实际测试上述范围，并同意这个精确版本进入生产发布流程。</span>
                </label>
                <button
                  type="button"
                  onClick={() => void approve()}
                  disabled={saving || !approvedBy.trim() || !confirmed}
                  className="min-h-12 cursor-pointer rounded-full px-6 font-display text-lg transition-opacity hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-orange-500 focus-visible:ring-offset-2"
                  style={{ background: "#F97028", color: "#FFFDF6" }}
                >
                  {saving ? "正在记录…" : state.currentApproved ? "重新确认本次版本" : "通过本次版本验收"}
                </button>
              </div>
            </>
          ) : null}

          {state && state.history.length > 0 && (
            <div className="mt-8">
              <h2 className="font-display text-xl">版本验收记录</h2>
              <p className="mt-2 text-sm leading-6" style={{ color: "#6b6258" }}>每次验收都会追加一条记录，历史版本、审批人、评论和时间不会被下一次验收覆盖。</p>
              <div className="mt-4 grid gap-3">
                {state.history.map((item) => (
                  <article key={`${item.buildId}-${item.approvedAt}`} className="rounded-2xl p-4" style={{ background: "#FBF3E3", border: "1px solid #F3ECD2" }}>
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="rounded-full px-2.5 py-1 font-mono text-xs" style={{ background: "#121212", color: "#FFFDF6" }}>{item.buildHash}</span>
                      {item.buildId === state.buildId && <span className="rounded-full px-2.5 py-1 text-xs font-semibold" style={{ background: "#EDF7F0", color: "#215f3b" }}>当前版本</span>}
                    </div>
                    <p className="mt-3 break-all font-mono text-xs" style={{ color: "#6b6258" }}>{item.buildId}</p>
                    <p className="mt-3 text-sm font-semibold">{item.approvedBy}<span className="font-normal" style={{ color: "#6b6258" }}>（{item.authUser}）</span></p>
                    <p className="mt-1 text-xs" style={{ color: "#6b6258" }}>{new Date(item.approvedAt).toLocaleString("zh-CN", { timeZone: "Asia/Shanghai" })}</p>
                    <p className="mt-3 whitespace-pre-wrap text-sm leading-6" style={{ color: item.note ? "#3d3830" : "#8b8177" }}>{item.note || "未填写审批评论"}</p>
                  </article>
                ))}
              </div>
            </div>
          )}

          {message && <p role="status" className="mt-5 rounded-xl p-4 text-sm leading-6" style={{ background: "#F3ECD2" }}>{message}</p>}
          <button type="button" onClick={() => void load()} className="mt-5 min-h-11 cursor-pointer text-sm underline underline-offset-4 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-orange-500">刷新版本状态</button>
        </section>

        <p className="mt-5 text-sm leading-6" style={{ color: "#6b6258" }}>
          验收与构建哈希绑定。staging 部署了不同内容后，旧验收自动失效，必须重新测试并点击通过。
        </p>
      </div>
    </main>
  );
}

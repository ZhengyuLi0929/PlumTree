import { trpc } from "@/providers/trpc";

type Props = {
  sim: { date: string; label: string; dow: number } | null;
  onError: (message: string) => void;
};

/** 仅在 staging 构建中挂载；prod 构建不会包含此组件及其模拟请求。 */
export function SimulationToolbar({ sim, onError }: Props) {
  const utils = trpc.useUtils();
  const simStart = trpc.responses.memberSimStart.useMutation();
  const simNext = trpc.responses.memberSimNextDay.useMutation();
  const simReset = trpc.responses.memberSimReset.useMutation();
  const invalidateMatch = () => void utils.responses.memberMatchInfo.invalidate();

  return (
    <div className="rounded-2xl p-4 mb-4 flex items-center justify-between gap-3 flex-wrap" style={{ background: "#121212" }} aria-label="staging 时间模拟工具">
      <p className="font-display text-sm" style={{ color: "#F3ECD2" }}>
        {sim ? `⏱ 模拟中 · 今天是${sim.label}` : "⏱ 时间模拟 · 当前使用真实日期"}
      </p>
      <div className="flex gap-2 flex-wrap">
        {!sim && (
          <button
            type="button"
            onClick={() => simStart.mutate(undefined, { onSuccess: (r) => { if (r.ok) invalidateMatch(); else onError(r.error); } })}
            disabled={simStart.isPending}
            className="text-xs font-semibold px-4 py-2 rounded-full disabled:opacity-50"
            style={{ background: "#F97028", color: "#FFFDF6" }}
          >
            开启时间模拟
          </button>
        )}
        {sim && (
          <>
            <button
              type="button"
              onClick={() => simNext.mutate(undefined, { onSuccess: (r) => { if (r.ok) invalidateMatch(); else onError(r.error); } })}
              disabled={simNext.isPending}
              className="text-xs font-semibold px-4 py-2 rounded-full disabled:opacity-50"
              style={{ background: "#F97028", color: "#FFFDF6" }}
            >
              进入下一天 →
            </button>
            <button
              type="button"
              onClick={() => simReset.mutate(undefined, { onSuccess: (r) => { if (r.ok) { invalidateMatch(); void utils.responses.memberInvites.invalidate(); void utils.responses.memberDateOptions.invalidate(); } else onError(r.error); } })}
              disabled={simReset.isPending}
              className="text-xs font-semibold px-4 py-2 rounded-full disabled:opacity-50"
              style={{ background: "rgba(255,253,246,0.15)", color: "#F3ECD2" }}
              title="只调整测试时间，保留全部纸条和约会记录"
            >
              ↺ 回到本周二
            </button>
          </>
        )}
      </div>
    </div>
  );
}

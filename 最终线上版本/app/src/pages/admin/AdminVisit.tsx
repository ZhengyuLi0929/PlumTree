// 访问统计 tab（/admin/visits）：时间范围可选（7/30/90 天或全部），悬停/点击柱子看当天明细
import { useState } from "react";
import { trpc } from "@/providers/trpc";
import { Card } from "./_shared";

type Range = "7" | "30" | "90" | "all";
type VisitData = {
  today: number;
  total: number;
  firstDay: string | null;
  days: { day: string; count: number }[];
  sources: { source: string; count: number }[];
};
const RANGE_LABEL: Record<Range, string> = {
  "7": "最近 7 天",
  "30": "最近 30 天",
  "90": "最近 90 天",
  all: "全部（自上线起）",
};

export default function AdminVisit() {
  const [range, setRange] = useState<Range>("all");
  const [active, setActive] = useState<{ day: string; count: number } | null>(null);
  const stats = trpc.responses.visitStats.useQuery({ range }, { refetchInterval: 30000 });

  return (
    <>
      <div className="flex items-center justify-between mb-4 flex-wrap gap-2">
        <p className="text-sm" style={{ color: "#7a7060" }}>按天统计全站访问（同一浏览器当天只计 1 次）</p>
        <select
          value={range}
          onChange={(e) => { setRange(e.target.value as Range); setActive(null); }}
          className="text-sm px-4 py-2 rounded-full outline-none cursor-pointer"
          style={{ background: "#FFFDF6", color: "#3d3830", border: "2px solid #E8DCC0" }}
        >
          {(Object.keys(RANGE_LABEL) as Range[]).map((r) => (
            <option key={r} value={r}>{RANGE_LABEL[r]}</option>
          ))}
        </select>
      </div>
      <VisitBody range={range} active={active} setActive={setActive} isLoading={stats.isLoading} isError={Boolean(stats.error)} data={(stats.data ?? null) as VisitData | null} />
    </>
  );
}

function VisitBody({ range, active, setActive, isLoading, isError, data }: {
  range: Range;
  active: { day: string; count: number } | null;
  setActive: (v: { day: string; count: number } | null) => void;
  isLoading: boolean;
  isError: boolean;
  data: VisitData | null;
}) {
  if (isLoading) return <p className="text-center py-16 font-display" style={{ color: "#a3988a" }}>加载中…</p>;
  if (isError || !data) {
    return <p className="text-sm" style={{ color: "#a3988a" }}>还没有访问数据，或数据库未连接。</p>;
  }
  const { today, total, days, sources } = data;
  const max = Math.max(1, ...days.map((d) => d.count));
  const shown = active ?? days[days.length - 1] ?? null;

  return (
    <>
      <div className="grid grid-cols-2 gap-3 mb-4">
        <Card title="今日访问">
          <p className="font-display text-3xl" style={{ color: "#F97028" }}>{today}</p>
          <p className="text-xs mt-1" style={{ color: "#a3988a" }}>同一浏览器当天只计 1 次</p>
        </Card>
        <Card title="累计访问">
          <p className="font-display text-3xl" style={{ color: "#121212" }}>{total}</p>
          <p className="text-xs mt-1" style={{ color: "#a3988a" }}>自统计功能上线起</p>
        </Card>
      </div>

      <Card title={RANGE_LABEL[range]}>
        {/* 选中/悬停日的明细条 */}
        <p className="text-xs mb-2 font-semibold" style={{ color: "#F97028" }}>
          {shown ? `${shown.day} · ${shown.count} 次访问` : "暂无数据"}
        </p>
        <div className="flex items-stretch gap-1 h-40">
          {days.map((d) => (
            <div
              key={d.day}
              className="flex-1 h-full flex flex-col min-w-0 cursor-pointer"
              title={`${d.day} · ${d.count} 次`}
              onMouseEnter={() => setActive(d)}
              onClick={() => setActive(d)}
            >
              <div style={{ flexGrow: Math.max(0, max - d.count) }} />
              <div
                className="w-full rounded-t-sm transition-colors"
                style={{
                  flexGrow: d.count,
                  minHeight: d.count > 0 ? 4 : 0,
                  background: d.count > 0 ? (shown?.day === d.day ? "#F489A3" : "#F97028") : "transparent",
                }}
              />
            </div>
          ))}
        </div>
        <p className="text-xs mt-2" style={{ color: "#a3988a" }}>
          {days[0]?.day} — {days[days.length - 1]?.day}，共 {days.length} 天；鼠标靠近或点击柱子可看当天日期和访问数
        </p>
      </Card>

      <Card title="来源">
        {sources.length === 0 && <p className="text-sm" style={{ color: "#a3988a" }}>还没有来源数据。</p>}
        <div className="flex flex-col gap-2">
          {sources.map((s) => (
            <div key={s.source} className="flex items-center justify-between text-sm" style={{ color: "#3d3830" }}>
              <span>{s.source}</span>
              <span className="font-display" style={{ color: "#F97028" }}>{s.count}</span>
            </div>
          ))}
        </div>
      </Card>
    </>
  );
}

// /me 各 tab 共享的基础组件与类型（从原 Me.tsx 拆出，逻辑零改动）
import { useEffect, useRef } from "react";

/* ---------- 艺术字 ---------- */
export function ArtText({
  children,
  size = "1.4rem",
}: {
  children: React.ReactNode;
  size?: string;
}) {
  return (
    <span
      className="font-display"
      style={{
        fontSize: size,
        background: "linear-gradient(90deg, #F97028, #F489A3)",
        WebkitBackgroundClip: "text",
        backgroundClip: "text",
        color: "transparent",
      }}
    >
      {children}
    </span>
  );
}

/* ---------- 纸飞机图标（小纸条发送按钮用，不是普通飞机） ---------- */
export function PaperPlane({ size = 16 }: { size?: number }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden
    >
      <polygon
        points="22 2 15 22 11 13 2 9 22 2"
        fill="currentColor"
        stroke="none"
      />
      <polyline points="22 2 11 13" stroke="#F97028" />
    </svg>
  );
}

/* ---------- 浮动提示（保存成功/失败 toast） ---------- */
export function Toast({ msg }: { msg: string }) {
  if (!msg) return null;
  return (
    <div
      className="fixed top-6 left-1/2 -translate-x-1/2 z-50 animate-pop rounded-full px-5 py-2.5 text-sm font-semibold"
      style={{
        background: "#121212",
        color: "#F3ECD2",
        boxShadow: "0 8px 24px rgba(18,18,18,0.25)",
      }}
    >
      {msg}
    </div>
  );
}

/* ---------- 消息时间戳（小纸条 / 丘比特对话共用） ---------- */
/** 「周五 18:30」；超过一周则「10月3日 18:30」。createdAt 容忍 string | Date。 */
export function fmtMsgTime(v: string | Date | null | undefined): string {
  if (!v) return "";
  const d = v instanceof Date ? v : new Date(v);
  if (Number.isNaN(d.getTime())) return "";
  const hh = String(d.getHours()).padStart(2, "0");
  const mm = String(d.getMinutes()).padStart(2, "0");
  const hm = `${hh}:${mm}`;
  // 只有「同一日历周」（周一起算）才显示周几，避免跨周的消息（如上周二的提醒）被误读成今天
  const weekStart = (x: Date) => {
    const day = new Date(x.getFullYear(), x.getMonth(), x.getDate());
    return day.getTime() - ((day.getDay() + 6) % 7) * 24 * 3600 * 1000;
  };
  if (weekStart(d) === weekStart(new Date())) {
    return `${["周日", "周一", "周二", "周三", "周四", "周五", "周六"][d.getDay()]} ${hm}`;
  }
  return `${d.getMonth() + 1}月${d.getDate()}日 ${hm}`;
}

/* ---------- 具体时间滚动轮盘（限定在所选时段内，整点/半点） ---------- */
/** 时段标签 → 可选时间列表：「周六晚饭时间（17以后）」→ 17:00…23:30；解析不出 → null */
export function specificTimeOptions(
  slot: string | null | undefined,
): string[] | null {
  if (!slot) return null;
  const range = slot.match(/(\d{1,2})\s*-\s*(\d{1,2})/);
  const open = slot.match(/(\d{1,2})\s*点?\s*以后/);
  let start: number, end: number;
  if (range) {
    start = Number(range[1]);
    end = Number(range[2]);
  } else if (open) {
    start = Number(open[1]);
    end = 24;
  } else {
    return null;
  }
  const out: string[] = [];
  for (let t = start; t < end; t += 0.5) {
    const h = Math.floor(t);
    out.push(`${String(h).padStart(2, "0")}:${t % 1 === 0 ? "00" : "30"}`);
  }
  return out;
}

const WHEEL_ITEM_H = 40;
const WHEEL_VISIBLE = 5;

/** 竖向滑动轮盘：scroll-snap 吸附，居中项即选中项；点某一项也会滚过去选中 */
export function TimeWheel({
  options,
  value,
  onChange,
}: {
  options: string[];
  value: string;
  onChange: (v: string) => void;
}) {
  const listRef = useRef<HTMLDivElement | null>(null);
  const scrollTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const scrollToValue = (v: string, smooth = true) => {
    const idx = options.indexOf(v);
    const el = listRef.current;
    if (idx < 0 || !el) return;
    el.scrollTo({
      top: idx * WHEEL_ITEM_H,
      behavior: smooth ? "smooth" : "auto",
    });
  };

  // 选中值变化（含首次出现）时把该项滚到正中
  useEffect(() => {
    scrollToValue(value, false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [value, options.join(",")]);

  const onScroll = () => {
    if (scrollTimer.current) clearTimeout(scrollTimer.current);
    // 滚动停稳后再定选中项，避免手指滑动途中疯狂触发
    scrollTimer.current = setTimeout(() => {
      const el = listRef.current;
      if (!el) return;
      const idx = Math.round(el.scrollTop / WHEEL_ITEM_H);
      const v = options[Math.max(0, Math.min(options.length - 1, idx))];
      if (v && v !== value) onChange(v);
    }, 90);
  };

  const pad = ((WHEEL_VISIBLE - 1) / 2) * WHEEL_ITEM_H;
  return (
    <div
      className="relative rounded-2xl overflow-hidden"
      style={{ background: "#FFFDF6", border: "2px solid #E8DCC0" }}
    >
      {/* 正中选中行的高亮带：半透明衬底，绝不挡住文字 */}
      <div
        className="absolute left-1.5 right-1.5 rounded-xl pointer-events-none"
        style={{
          top: pad,
          height: WHEEL_ITEM_H,
          background: "rgba(249,112,40,0.10)",
          border: "2px solid rgba(249,112,40,0.55)",
        }}
      />
      {/* 上下渐隐遮罩：滚轮纵深感，半透明不糊字 */}
      <div
        className="absolute top-0 left-0 right-0 pointer-events-none"
        style={{
          height: pad,
          background:
            "linear-gradient(rgba(255,253,246,0.95), rgba(255,253,246,0))",
        }}
      />
      <div
        className="absolute bottom-0 left-0 right-0 pointer-events-none"
        style={{
          height: pad,
          background:
            "linear-gradient(rgba(255,253,246,0), rgba(255,253,246,0.95))",
        }}
      />
      <div
        ref={listRef}
        onScroll={onScroll}
        className="relative overflow-y-auto"
        style={{
          height: WHEEL_ITEM_H * WHEEL_VISIBLE,
          scrollSnapType: "y mandatory",
          scrollbarWidth: "none",
        }}
      >
        <div style={{ height: pad }} />
        {options.map((t) => (
          <button
            key={t}
            type="button"
            onClick={() => {
              onChange(t);
              scrollToValue(t);
            }}
            className="w-full font-display transition-all"
            style={{
              height: WHEEL_ITEM_H,
              scrollSnapAlign: "center",
              color: t === value ? "#F97028" : "#A3988A",
              fontSize: t === value ? "1.25rem" : "0.95rem",
              fontWeight: t === value ? 700 : 400,
            }}
          >
            {t}
          </button>
        ))}
        <div style={{ height: pad }} />
      </div>
    </div>
  );
}

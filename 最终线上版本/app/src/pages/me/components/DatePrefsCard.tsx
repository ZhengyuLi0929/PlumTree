// /me 各 tab 共享的基础组件与类型（从原 Me.tsx 拆出，逻辑零改动）
import { trpcErrorMessage } from "@/lib/errors";
import { trpc } from "@/providers/trpc";
import { useEffect, useRef, useState } from "react";

import type { DatePrefs } from "./types";
import { Toast } from "./ui";
/* ---------- 本周约会倾向（三个多选下拉） ---------- */
const DATE_LOCATIONS = [
  "国贸/CBD",
  "三里屯/亮马桥",
  "五道口/中关村",
  "什刹海/白塔寺/五道营",
  "五棵松",
];
const DATE_ACTIVITIES = [
  "一起吃顿饭",
  "喝杯下午茶",
  "一起做手工（扎染/画画/拼豆/烘焙）",
];
// 时间段：周六、周日各四档，共八个选项；具体几点钟由匹配成功的两人自行商定
const DATE_TIMES = [
  "周六上午（9-11）",
  "周六午饭时间（11-15）",
  "周六下午（15-17）",
  "周六晚饭时间（17以后）",
  "周日上午（9-11）",
  "周日午饭时间（11-15）",
  "周日下午（15-17）",
  "周日晚饭时间（17以后）",
];
const ALL_OPT = "全部选择";
const MORE_OPT = "更多偏好（请填写）";

function MultiSelect({
  label,
  options,
  withAll,
  withMore,
  values,
  custom,
  onChange,
}: {
  label: string;
  options: string[];
  withAll?: boolean;
  withMore?: boolean;
  values: string[];
  custom: string;
  onChange: (values: string[], custom: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const allOn = options.length > 0 && options.every((o) => values.includes(o));
  const moreOn = values.includes(MORE_OPT);

  const toggle = (opt: string) => {
    if (opt === ALL_OPT) {
      onChange(
        allOn
          ? values.filter((v) => !options.includes(v))
          : [...new Set([...values, ...options])],
        custom,
      );
      return;
    }
    onChange(
      values.includes(opt) ? values.filter((v) => v !== opt) : [...values, opt],
      custom,
    );
  };

  const summary =
    values.length === 0
      ? "点击选择…"
      : values
          .map((v) =>
            v === MORE_OPT
              ? custom.trim()
                ? `其他：${custom.trim()}`
                : "更多偏好"
              : v,
          )
          .join("、");

  return (
    <div className="mb-4">
      <p className="text-xs font-semibold mb-1.5" style={{ color: "#3d3830" }}>
        {label}
      </p>
      <button
        type="button"
        onClick={() => setOpen(!open)}
        className="w-full text-left px-4 py-3 rounded-xl text-sm flex items-center justify-between gap-2"
        style={{
          background: "#F3ECD2",
          color: values.length ? "#121212" : "#a3988a",
        }}
      >
        <span className="truncate">{summary}</span>
        <span style={{ color: "#a3988a" }}>{open ? "▲" : "▼"}</span>
      </button>
      {open && (
        <div
          className="mt-2 rounded-2xl p-2 flex flex-wrap gap-2"
          style={{ background: "#FBF3E3" }}
        >
          {(withAll ? [ALL_OPT, ...options] : [...options]).map((opt) => {
            const on = opt === ALL_OPT ? allOn : values.includes(opt);
            return (
              <button
                key={opt}
                type="button"
                onClick={() => toggle(opt)}
                className="text-xs px-3 py-2 rounded-full font-semibold transition-all"
                style={{
                  background: on ? "#F97028" : "#FFFDF6",
                  color: on ? "#FFFDF6" : "#5a5347",
                  border: "2px solid",
                  borderColor: on ? "#F97028" : "#E8DCC0",
                }}
              >
                {opt}
              </button>
            );
          })}
          {withMore && (
            <button
              type="button"
              onClick={() => toggle(MORE_OPT)}
              className="text-xs px-3 py-2 rounded-full font-semibold transition-all"
              style={{
                background: moreOn ? "#F489A3" : "#FFFDF6",
                color: moreOn ? "#FFFDF6" : "#5a5347",
                border: "2px solid",
                borderColor: moreOn ? "#F489A3" : "#E8DCC0",
              }}
            >
              {MORE_OPT}
            </button>
          )}
          {withMore && moreOn && (
            <input
              className="w-full px-3 py-2 rounded-xl text-sm outline-none mt-1"
              style={{ background: "#FFFDF6", color: "#121212" }}
              placeholder="请填写你的偏好"
              value={custom}
              maxLength={100}
              onChange={(e) => onChange(values, e.target.value)}
            />
          )}
        </div>
      )}
    </div>
  );
}

export function DatePrefsCard({
  raw,
  participate: initialParticipate,
  preview,
}: {
  raw: string | null;
  participate: boolean;
  preview: boolean;
}) {
  const utils = trpc.useUtils();
  const save = trpc.responses.memberSaveDatePrefs.useMutation();
  const previewSave = trpc.responses.previewUpdate.useMutation();
  const parsed = (() => {
    try {
      return raw ? (JSON.parse(raw) as Partial<DatePrefs>) : {};
    } catch {
      return {};
    }
  })();
  const [participate, setParticipate] = useState(initialParticipate);
  useEffect(() => setParticipate(initialParticipate), [initialParticipate]);
  const [locations, setLocations] = useState<string[]>(parsed.locations ?? []);
  const [activities, setActivities] = useState<string[]>(
    parsed.activities ?? [],
  );
  // 时间段选项换成「周六/周日×四档」后，旧存档里的过时标签直接丢弃，避免和别人的新标签永远没有交集
  const [times, setTimes] = useState<string[]>(
    (parsed.times ?? []).filter((t) => DATE_TIMES.includes(t)),
  );
  const [customLocation, setCustomLocation] = useState(
    parsed.customLocation ?? "",
  );
  const [customActivity, setCustomActivity] = useState(
    parsed.customActivity ?? "",
  );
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
    if (locations.includes(MORE_OPT) && !customLocation.trim())
      return setErr("选择了「更多偏好」就请填写具体地点");
    if (activities.includes(MORE_OPT) && !customActivity.trim())
      return setErr("选择了「更多偏好」就请填写具体活动");
    const payload: DatePrefs = {
      participate,
      locations,
      activities,
      times,
      customLocation: customLocation.trim() || undefined,
      customActivity: customActivity.trim() || undefined,
    };
    if (preview) {
      if (!import.meta.env.DEV) return flash("预览模式，仅供查看，不会保存");
      previewSave.mutate(
        { datePrefs: payload },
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
    save.mutate(payload, {
      onSuccess: () => {
        void utils.responses.memberMe.invalidate();
        flash("已保存");
      },
      onError: (e) => setErr(trpcErrorMessage(e, "保存失败")),
    });
  };

  return (
    <div className="rounded-3xl p-6 mb-4" style={{ background: "#FFFDF6" }}>
      <h2 className="font-display text-lg mb-1" style={{ color: "#121212" }}>
        本周约会倾向
      </h2>
      <p className="text-xs mb-4" style={{ color: "#a3988a" }}>
        告诉丘比特你这周想去哪、想做什么、什么时候有空。
      </p>
      {/* 参加过的用户后续周默认继续；主动关闭后不再自动加入 */}
      <div
        className="flex items-center justify-between rounded-2xl p-4 mb-4"
        style={{ background: participate ? "#EAF5EE" : "#FBF3E3" }}
      >
        <div>
          <p className="text-sm font-semibold" style={{ color: "#121212" }}>
            参加本周约会匹配
          </p>
          <p className="text-xs mt-0.5" style={{ color: "#7a7060" }}>
            {participate
              ? "已参加：本周会为你安排匹配；以后每周默认继续，可随时关闭"
              : "本周不参加；打开后需填齐地点、活动和时间"}
          </p>
        </div>
        <button
          type="button"
          role="switch"
          aria-checked={participate}
          onClick={() => setParticipate(!participate)}
          className="relative w-14 h-8 rounded-full transition-colors shrink-0"
          style={{ background: participate ? "#3a7d5c" : "#E8DCC0" }}
        >
          <span
            className="absolute top-1 w-6 h-6 rounded-full transition-all"
            style={{
              left: participate ? "calc(100% - 28px)" : "4px",
              background: "#FFFDF6",
              boxShadow: "0 1px 4px rgba(18,18,18,0.2)",
            }}
          />
        </button>
      </div>
      <div
        style={{
          opacity: participate ? 1 : 0.45,
          pointerEvents: participate ? "auto" : "none",
        }}
      >
        <MultiSelect
          label="倾向的见面地点（可多选）"
          options={DATE_LOCATIONS}
          withAll
          withMore
          values={locations}
          custom={customLocation}
          onChange={(v, c) => {
            setLocations(v);
            setCustomLocation(c);
          }}
        />
        <MultiSelect
          label="倾向的约会活动（可多选）"
          options={DATE_ACTIVITIES}
          withAll
          withMore
          values={activities}
          custom={customActivity}
          onChange={(v, c) => {
            setActivities(v);
            setCustomActivity(c);
          }}
        />
        <MultiSelect
          label="倾向的约会时间（可多选；确定见面后，从两人都有空的时段里定具体时间）"
          options={DATE_TIMES}
          values={times}
          custom=""
          onChange={(v) => setTimes(v)}
        />
      </div>
      {err && (
        <p className="text-sm mb-2" style={{ color: "#9a3412" }}>
          {err}
        </p>
      )}
      <button
        type="button"
        onClick={submit}
        disabled={save.isPending || previewSave.isPending}
        className="w-full font-display text-base py-3 rounded-full disabled:opacity-50"
        style={{ background: "#F97028", color: "#FFFDF6" }}
      >
        {save.isPending || previewSave.isPending ? "保存中…" : "保存本周倾向"}
      </button>
      <Toast msg={toast} />
    </div>
  );
}

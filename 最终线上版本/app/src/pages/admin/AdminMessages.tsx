// 消息记录 tab（/admin/messages）：网页与企业微信的小纸条、用户与丘比特的对话、系统通知
import { useState } from "react";
import { trpc } from "@/providers/trpc";
import { Card } from "./_shared";

type Category = "all" | "note" | "chat" | "notify";

const CATEGORY_TABS: [Category, string][] = [
  ["all", "全部"],
  ["note", "小纸条"],
  ["chat", "丘比特对话"],
  ["notify", "系统通知"],
];

const CATEGORY_STYLE: Record<string, { label: string; bg: string; color: string }> = {
  note: { label: "纸条", bg: "#F97028", color: "#FFFDF6" },
  chat: { label: "对话", bg: "#E8DCC0", color: "#5a5347" },
  notify: { label: "通知", bg: "#EAF5EE", color: "#3a7d5c" },
};

export default function AdminMessages() {
  const [category, setCategory] = useState<Category>("all");
  const [profileId, setProfileId] = useState<number | undefined>(undefined);
  const q = trpc.responses.adminMessages.useQuery({ kind: category, profileId, limit: 300 }, { refetchInterval: 30000 });
  const usersQ = trpc.responses.adminMessageUsers.useQuery();

  const rows = q.data ?? [];
  return (
    <Card title={`消息记录 · ${rows.length} 条`}>
      {/* 筛选条：消息类别 + 指定用户 */}
      <div className="flex gap-2 mb-3 flex-wrap items-center">
        {CATEGORY_TABS.map(([k, label]) => (
          <button
            key={k}
            type="button"
            onClick={() => setCategory(k)}
            className="font-display text-sm px-4 py-2 rounded-full"
            style={category === k ? { background: "#F97028", color: "#FFFDF6" } : { background: "#FBF3E3", color: "#7a7060" }}
          >
            {label}
          </button>
        ))}
        <select
          value={profileId ?? ""}
          onChange={(e) => setProfileId(e.target.value ? Number(e.target.value) : undefined)}
          className="text-sm px-3 py-2 rounded-full outline-none"
          style={{ background: "#FBF3E3", color: "#5a5347" }}
        >
          <option value="">全部用户</option>
          {(usersQ.data ?? []).map((u) => (
            <option key={u.id} value={u.id}>{u.label}</option>
          ))}
        </select>
      </div>
      {q.isLoading && <p className="text-sm" style={{ color: "#a3988a" }}>加载中…</p>}
      {!q.isLoading && rows.length === 0 && (
        <p className="text-sm" style={{ color: "#a3988a" }}>没有符合条件的消息。</p>
      )}
      <div className="flex flex-col gap-2">
        {rows.map((r) => {
          const style = CATEGORY_STYLE[r.category] ?? CATEGORY_STYLE.chat;
          return (
            <div key={`${r.channel}-${r.id}`} className="rounded-2xl p-4" style={{ background: "#FBF3E3" }}>
              <p className="text-xs mb-1 flex items-center gap-2 flex-wrap" style={{ color: "#a3988a" }}>
                <span className="text-xs px-2 py-0.5 rounded-full" style={{ background: style.bg, color: style.color }}>{style.label}</span>
                <span>{r.channel === "wecom" ? "企业微信" : "网页"}</span>
                <span className="font-semibold" style={{ color: "#F97028" }}>{r.fromName}</span>
                <span>→</span>
                <span className="font-semibold" style={{ color: "#3d3830" }}>{r.toName}</span>
                {r.sim && <span className="text-xs px-2 py-0.5 rounded-full" style={{ background: "#121212", color: "#F3ECD2" }}>模拟</span>}
                <span>{new Date(r.createdAt).toLocaleString("zh-CN", { timeZone: "Asia/Shanghai" })}</span>
              </p>
              <p className="text-sm leading-relaxed whitespace-pre-wrap" style={{ color: "#3d3830" }}>{r.content}</p>
            </div>
          );
        })}
      </div>
    </Card>
  );
}

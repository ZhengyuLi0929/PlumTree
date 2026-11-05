// /me 各 tab 共享的基础组件与类型（从原 Me.tsx 拆出，逻辑零改动）
import { trpcErrorMessage } from "@/lib/errors";
import { prefsToText } from "@/lib/mateNeeds";
import { trpc } from "@/providers/trpc";
import { useRef, useState } from "react";

import type { MeData } from "./types";
import { Toast } from "./ui";
/* ---------- 我的择偶需求（读丘比特对话沉淀的 chat_facts.preferences；可编辑，只用于后台匹配） ---------- */
export function MateNeedsCard({
  facts,
  preview,
}: {
  facts: MeData["chatFacts"];
  preview: boolean;
}) {
  const utils = trpc.useUtils();
  const save = trpc.responses.memberSavePreferences.useMutation();
  const [text, setText] = useState(prefsToText(facts?.preferences));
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
    if (preview) return flash("预览模式，仅供查看，不会保存");
    save.mutate(
      { text: text.trim() },
      {
        onSuccess: () => {
          void utils.responses.memberMe.invalidate();
          flash("已保存，本周匹配会参考它");
        },
        onError: (e) => setErr(trpcErrorMessage(e, "保存失败")),
      },
    );
  };

  return (
    <div className="rounded-3xl p-6 mb-4" style={{ background: "#FFFDF6" }}>
      <h2 className="font-display text-lg mb-1" style={{ color: "#121212" }}>
        我的择偶需求
      </h2>
      <p className="text-xs mb-4 leading-relaxed" style={{ color: "#a3988a" }}>
        这是丘比特从你们的聊天里（「我的信箱」）记下的、个人资料里没写明的择偶诉求。
        你可以直接修改补充；
        <span className="font-semibold" style={{ color: "#F97028" }}>
          只用于后台帮你挑更合适的人，不会给对方看
        </span>
        。
      </p>
      <textarea
        rows={4}
        maxLength={500}
        className="w-full px-4 py-3 rounded-xl text-sm outline-none mb-3 leading-relaxed"
        style={{ background: "#F3ECD2", color: "#121212", resize: "none" }}
        placeholder="还没有记录。去「我的信箱」和丘比特聊聊你的理想型、雷区、地域要求…它会记在这里；也可以直接在这里写。"
        value={text}
        onChange={(e) => setText(e.target.value)}
      />
      {err && (
        <p className="text-sm mb-2" style={{ color: "#9a3412" }}>
          {err}
        </p>
      )}
      <button
        type="button"
        onClick={submit}
        disabled={save.isPending}
        className="w-full font-display text-base py-3 rounded-full disabled:opacity-50"
        style={{ background: "#F97028", color: "#FFFDF6" }}
      >
        {save.isPending ? "保存中…" : "保存择偶需求"}
      </button>
      <p className="text-xs mt-2" style={{ color: "#a3988a" }}>
        清空保存即恢复为只看丘比特自动整理的内容。
      </p>
      <Toast msg={toast} />
    </div>
  );
}

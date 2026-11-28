// 「本周同桌的TA」与「我的信箱」两个 tab 的内容（从原 Me.tsx 拆出，逻辑零改动）
import { useEffect, useRef, useState } from "react";
import { Link } from "react-router";
import { trpc } from "@/providers/trpc";
import { trpcErrorMessage } from "@/lib/errors";
import { SimulationToolbar } from "@/components/SimulationToolbar";
import MatchCardEmbed from "@/components/MatchCardEmbed";
import type { CardPerson } from "@/lib/matchCard";
import { fmtMsgTime, PaperPlane, specificTimeOptions, TimeWheel, Toast, type Photo } from "./_shared";

export function cstDow() {
  return new Date(Date.now() + 8 * 3600 * 1000).getUTCDay(); // 0=周日…6=周六
}
const FEEDBACK_DOWS = [1, 2]; // 周一周二

export function MatchmakerTab({ preview, name, view }: { preview: boolean; name: string; view: "card" | "chat" }) {
  if (preview) return <MatchmakerPreview name={name} view={view} />;
  return <MatchmakerLive view={view} />;
}

type MatchInfo = {
  match: {
    id: number; weekKey: string; state: string; reason: string | null; myReply: string | null; partnerReply: string | null;
    /** 异地配对：双方不同城且都接受异地 → 周五不走选时间地点，改为「是否交换微信」 */
    longDistance: boolean;
    /** 交换微信表态（异地配对专用）：我 / TA 是否愿意，双方微信号是否已互发 */
    wechatMyReply: string | null; wechatPartnerReply: string | null; wechatExchanged: boolean;
  } | null;
  partner: { birthYear: number | null; city: string | null; job: string | null; height: number | null; mbti: string | null; intro: string | null; expectation: string | null; value: string | null; gender: string | null; typeCode: string | null; photos: Photo[] } | null;
  notes: { id: number; fromMe: boolean; content: string; createdAt: string }[];
  blessingForMe: string | null;
  quotaLeft: number;
  /** 小纸条当前是否开放（周三至周五，或约定见面时间段前后半小时） */
  noteOpen: boolean;
  /** true = 当前处于见面窗口，纸条不限量 */
  meetingOpen: boolean;
  unlimitedNotes: boolean;
  unlimitedReason: "retained" | "location" | "meeting" | null;
  /** true = 参加了本周匹配但本周没有合适的约会对象（配对已发放，自己轮空） */
  unmatchedNotice: boolean;
  retainLast: { available: boolean; open: boolean; hasChosen: boolean; myChoice: boolean; partnerChoice: boolean; mutual: boolean };
  timeline: {
    serverDate: string; currentStage: number; currentText: string; action: "date" | "chat" | "review" | null; secondaryAction: "date" | null;
    steps: { title: string; range: string; status: "done" | "current" | "upcoming" }[];
  };
  sim: { date: string; label: string; dow: number } | null;
};

const MATCH_STATE_TEXT: Record<string, string> = {
  sent: "已空投", chatting: "传话中", confirmed: "已确认见面", dating: "约会进行中", declined: "本周不见面",
};

function WeeklyTimeline({ timeline }: { timeline: MatchInfo["timeline"] }) {
  const action = timeline.action === "date"
    ? { label: "去确认本周安排", href: "/me/date" }
    : timeline.action === "chat"
      ? { label: "去我的信箱", href: "/me/chat" }
      : timeline.action === "review"
        ? { label: "去约会回访", href: "#weekly-feedback" }
        : null;
  return (
    <section className="rounded-3xl px-5 py-5 sm:px-6 mb-4 animate-pop" style={{ background: "#FFFDF6", boxShadow: "0 6px 24px rgba(18,18,18,0.06)" }} aria-labelledby="weekly-timeline-title">
      <div className="flex items-baseline justify-between gap-3 mb-4">
        <h2 id="weekly-timeline-title" className="font-display text-lg" style={{ color: "#121212" }}>本周进行到哪了</h2>
        <span className="text-[11px] shrink-0" style={{ color: "#a3988a" }}>按北京时间推进</span>
      </div>
      <ol className="mb-4">
        {timeline.steps.map((step, index) => {
          const current = step.status === "current";
          const done = step.status === "done";
          return (
            <li key={step.title} className="relative flex gap-3 pb-3 last:pb-0" aria-current={current ? "step" : undefined}>
              {index < timeline.steps.length - 1 && <span className="absolute left-[11px] top-6 bottom-0 w-px" style={{ background: done ? "#8DB9A2" : "#E8DCC0" }} />}
              <span className="relative z-10 mt-0.5 flex w-[23px] h-[23px] shrink-0 items-center justify-center rounded-full text-[11px] font-bold"
                style={{ background: current ? "#F97028" : done ? "#3A7D5C" : "#F3ECD2", color: current || done ? "#FFFDF6" : "#A3988A", border: current ? "2px solid #FFD4BD" : "2px solid transparent" }}>
                {done ? "✓" : index + 1}
              </span>
              <div className="min-w-0 flex-1 flex items-baseline justify-between gap-2">
                <p className="text-sm" style={{ color: current ? "#121212" : "#7A7060", fontWeight: current ? 700 : 500 }}>{step.title}</p>
                <p className="text-[11px] shrink-0" style={{ color: current ? "#F97028" : "#A3988A" }}>{step.range}</p>
              </div>
            </li>
          );
        })}
      </ol>
      <div className="rounded-2xl px-4 py-3" style={{ background: "#FFF1E8" }}>
        <p className="text-xs font-semibold mb-1" style={{ color: "#F97028" }}>现在 · {timeline.steps[timeline.currentStage]?.title}</p>
        <p className="text-sm leading-relaxed" style={{ color: "#5A5347" }}>{timeline.currentText}</p>
        <div className="flex flex-wrap gap-x-4 gap-y-1">
          {action && (
            action.href.startsWith("#") ? (
              <a href={action.href} className="inline-block mt-2 text-xs font-semibold underline underline-offset-4" style={{ color: "#F97028" }}>{action.label} →</a>
            ) : (
              <Link to={{ pathname: action.href, search: window.location.search }} className="inline-block mt-2 text-xs font-semibold underline underline-offset-4" style={{ color: "#F97028" }}>{action.label} →</Link>
            )
          )}
          {timeline.secondaryAction === "date" && (
            <Link to={{ pathname: "/me/date", search: window.location.search }} className="inline-block mt-2 text-xs font-semibold underline underline-offset-4" style={{ color: "#F97028" }}>去确认本周约会 →</Link>
          )}
        </div>
      </div>
    </section>
  );
}

function RetainLastMatchCard({ value }: { value: MatchInfo["retainLast"] }) {
  const utils = trpc.useUtils();
  const mutation = trpc.responses.memberSetKeepLastMatch.useMutation();
  const [error, setError] = useState("");
  if (!value.available || !value.open) return null;
  const choose = (keep: boolean) => {
    if (value.hasChosen || mutation.isPending) return;
    setError("");
    mutation.mutate({ keep }, {
      onSuccess: (result) => {
        if (!result.ok) return setError(result.error ?? "保存失败");
        void utils.responses.memberMatchInfo.invalidate();
        void utils.responses.memberMe.invalidate();
      },
      onError: (e) => setError(trpcErrorMessage(e, "保存失败")),
    });
  };
  return (
    <section className="rounded-3xl p-6 mb-4 animate-pop" style={{ background: "#FFFDF6", boxShadow: "0 6px 24px rgba(18,18,18,0.06)" }}>
      <p className="font-display text-lg mb-1" style={{ color: "#121212" }}>想和上周同桌继续聊聊吗？</p>
      <p className="text-sm leading-relaxed mb-4" style={{ color: "#7A7060" }}>
        周一、周二可以选择「保留上周同桌」。只有你们双方都选择，本周才会继续配对；成功后小纸条不限量。选择提交后不能更改。
      </p>
      <div className="grid grid-cols-2 gap-2">
        <button type="button" aria-pressed={value.hasChosen && value.myChoice} disabled={mutation.isPending || value.hasChosen} onClick={() => choose(true)}
          className="rounded-full px-3 py-3 text-sm font-semibold disabled:opacity-50"
          style={{ background: value.myChoice ? "#F97028" : "#FFF1E8", color: value.myChoice ? "#FFFDF6" : "#F97028", border: "2px solid #F97028" }}>
          {value.myChoice ? "✓ 我想保留" : "保留上周同桌"}
        </button>
        <button type="button" aria-pressed={value.hasChosen && !value.myChoice} disabled={mutation.isPending || value.hasChosen} onClick={() => choose(false)}
          className="rounded-full px-3 py-3 text-sm font-semibold disabled:opacity-50"
          style={{ background: value.hasChosen && !value.myChoice ? "#F3ECD2" : "#FFFDF6", color: "#7A7060", border: "2px solid #E8DCC0" }}>
          {value.hasChosen && !value.myChoice ? "✓ 本周重新匹配" : "本周重新匹配"}
        </button>
      </div>
      <p className="text-xs mt-3 leading-relaxed" aria-live="polite" style={{ color: value.mutual ? "#3A7D5C" : "#A3988A" }}>
        {value.mutual ? "你们都选择了保留。本周将优先生成原同桌配对，管理员确认发送后可见。" : value.hasChosen ? (value.myChoice ? (value.partnerChoice ? "TA 也选择了保留。选择已锁定，不能更改。" : "已记下你的选择，等待 TA 的选择。选择已锁定，不能更改。") : "已选择本周重新匹配。选择已锁定，不能更改。") : "请选择本周安排，提交后不能更改。"}
      </p>
      {error && <p className="text-sm mt-2" role="alert" style={{ color: "#9A3412" }}>{error}</p>}
    </section>
  );
}

function MatchmakerLive({ view }: { view: "card" | "chat" }) {
  const utils = trpc.useUtils();
  const info = trpc.responses.memberMatchInfo.useQuery(undefined, { refetchInterval: 15000 });
  const sendNote = trpc.responses.memberSendNote.useMutation();
  const botChat = trpc.responses.memberBotChat.useMutation();
  const botHistory = trpc.responses.memberBotHistory.useQuery();
  const feedback = trpc.responses.memberWebFeedback.useMutation();
  const [note, setNote] = useState("");
  const [chatText, setChatText] = useState("");
  const [fb, setFb] = useState<{ score: number; suggestion: string }>({ score: 0, suggestion: "" });
  const [toast, setToast] = useState("");
  const toastTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const chatBoxRef = useRef<HTMLDivElement | null>(null);
  const notesBoxRef = useRef<HTMLDivElement | null>(null);
  const noteInputRef = useRef<HTMLTextAreaElement | null>(null);
  useEffect(() => {
    const input = noteInputRef.current;
    if (!input) return;
    input.style.height = "auto";
    input.style.height = `${Math.min(Math.max(input.scrollHeight, 46), 160)}px`;
  }, [note]);
  const flash = (m: string) => {
    setToast(m);
    if (toastTimer.current) clearTimeout(toastTimer.current);
    toastTimer.current = setTimeout(() => setToast(""), 2500);
  };

  // 新消息进来自动滚到底（丘比特对话 + 小纸条）
  const botCount = botHistory.data?.length ?? 0;
  const noteCount = (info.data as MatchInfo | undefined)?.notes.length ?? 0;
  useEffect(() => {
    chatBoxRef.current?.scrollTo({ top: chatBoxRef.current.scrollHeight });
  }, [botCount, botChat.isPending]);
  useEffect(() => {
    notesBoxRef.current?.scrollTo({ top: notesBoxRef.current.scrollHeight });
  }, [noteCount]);

  const data = info.data as MatchInfo | undefined;
  const dow = data?.sim ? data.sim.dow : cstDow();
  // 周一、周二（含模拟周二）：本周配对还没空投，不展示任何对象信息——推荐语周三见，照片资料周五解锁
  const earlyWeek = dow === 1 || dow === 2;
  // 小纸条开关以后端为准：周三至周五每天一条；敲定见面后，见面时间段前后半小时不限量
  const noteOpen = data?.noteOpen ?? [3, 4, 5].includes(dow);
  const feedbackOpen = FEEDBACK_DOWS.includes(dow);

  const submitNote = () => {
    const text = note.trim();
    if (!text) return;
    sendNote.mutate({ text }, {
      onSuccess: (r) => {
        if (r.ok) {
          setNote("");
          flash("小纸条已递出");
          void utils.responses.memberMatchInfo.invalidate();
        } else {
          flash(r.error ?? "发送失败");
        }
      },
      onError: (e) => flash(trpcErrorMessage(e, "发送失败")),
    });
  };

  const submitChat = () => {
    const text = chatText.trim();
    if (!text) return;
    setChatText("");
    botChat.mutate({ text }, {
      onSuccess: () => void utils.responses.memberBotHistory.invalidate(),
      onError: () => flash("丘比特这会儿有点忙，等下再聊"),
    });
  };

  const submitFeedback = () => {
    if (fb.score === 0) return flash("先评个星再提交");
    feedback.mutate({ score: fb.score, suggestion: fb.suggestion.trim() || undefined }, {
      onSuccess: (r) => flash(r.ok ? "收到，谢谢你认真反馈" : (r.error ?? "提交失败")),
      onError: (e) => flash(trpcErrorMessage(e, "提交失败")),
    });
  };

  return (
    <>
      {__STAGING_BUILD__ && data && <SimulationToolbar sim={data.sim} onError={flash} />}

      {info.error && (
        <p className="text-sm mb-3 rounded-xl p-3" style={{ background: "#FDEAE0", color: "#9a3412" }}>
          网络有点不稳，匹配信息没刷出来。下拉刷新或稍等片刻会自动重试～
        </p>
      )}

      {view === "card" ? (
      <>
      {data?.timeline && <WeeklyTimeline timeline={data.timeline} />}
      {earlyWeek && data?.retainLast && <RetainLastMatchCard value={data.retainLast} />}
      {/* 周一/周二：配对还没影儿（真实日期和模拟周二都走这里；服务端这时也不会返回配对） */}
      {earlyWeek && (
        <div className="rounded-3xl p-8 mb-4 text-center animate-pop" style={{ background: "#FFFDF6", boxShadow: "0 6px 24px rgba(18,18,18,0.06)" }}>
          <div className="text-5xl mb-4">🌙</div>
          <h2 className="font-display text-xl mb-2" style={{ color: "#121212" }}>配对还没影儿呢</h2>
          <p className="text-sm leading-relaxed" style={{ color: "#7a7060" }}>
            别急别急，丘比特周三晚上才上班～<br />这周会有一个很棒的人空降给你，先把「参加本周约会」的开关确认好，养精蓄锐！
          </p>
        </div>
      )}

      {!earlyWeek && (
      <>

      {/* 周三/周四首次亮相：丘比特推荐语（而不是对方简介）。
          模拟周三与真实周三/周四都展示；真实流程下推荐语还没生成好就先不展示这张卡 */}
      {data?.match && (data?.sim?.dow === 3 || (!data?.sim && [3, 4].includes(dow) && Boolean(data.blessingForMe))) && (
        <div className="rounded-3xl p-6 mb-4 animate-pop" style={{ background: "linear-gradient(135deg, #F97028, #F489A3)", boxShadow: "0 8px 28px rgba(249,112,40,0.3)" }}>
          <p className="font-display text-lg mb-1" style={{ color: "#FFFDF6" }}>🎉 配对出炉！</p>
          {data.blessingForMe ? (
            <p className="text-sm leading-relaxed" style={{ color: "rgba(255,253,246,0.95)" }}>{data.blessingForMe}</p>
          ) : (
            <p className="text-sm" style={{ color: "rgba(255,253,246,0.85)" }}>丘比特正在斟酌推荐语…刷新一下看看</p>
          )}
          {data?.sim && (
            <p className="text-xs mt-3" style={{ color: "rgba(255,253,246,0.75)" }}>（生产流程：配对先在后台等管理员「确认发送」，这一步在模拟里帮你跳过了）</p>
          )}
        </div>
      )}

      {/* 本周配对卡 */}
      <div className="rounded-3xl p-6 mb-4 animate-pop" style={{ background: "#FFFDF6", boxShadow: "0 6px 24px rgba(18,18,18,0.06)" }}>
        <h2 className="font-display text-lg mb-3" style={{ color: "#121212" }}>本周的同桌</h2>
        {info.isLoading && <p className="text-sm" style={{ color: "#a3988a" }}>加载中…</p>}
        {/* 参加了本周匹配但轮空：配对已发放而自己没有合适对象 */}
        {data && !data.match && data.unmatchedNotice && (
          <div className="rounded-2xl p-4" style={{ background: "#FBF3E3" }}>
            <p className="text-sm leading-relaxed" style={{ color: "#5a5347" }}>
              很遗憾由于种种原因（包括但不限于见面地点、时间、性别比例失衡等），您本周没有合适的约会对象。欢迎下周继续参与匹配哦~
            </p>
          </div>
        )}
        {/* 没参加本周匹配（或配对还没发放）：保持原提示 */}
        {data && !data.match && !data.unmatchedNotice && <p className="text-sm" style={{ color: "#a3988a" }}>本周还没有匹配对象。</p>}
        {data?.match && data.partner && (() => {
          // 周三、周四锁定：照片和介绍要到周五才解锁，先靠小纸条聊天
          const locked = [3, 4].includes(dow);
          const photo = data.partner!.photos[0];
          if (locked) {
            return (
              <div className="relative rounded-2xl overflow-hidden" style={{ background: "#F3ECD2" }}>
                {photo ? (
                  <img src={photo.url} alt="" className="w-full h-56 object-cover" style={{ filter: "blur(20px)", transform: "scale(1.15)" }} />
                ) : (
                  <div className="w-full h-40" style={{ background: "linear-gradient(135deg, #E8DCC0, #F3ECD2)" }} />
                )}
                <div className="absolute inset-0 flex flex-col items-center justify-center px-6 text-center" style={{ background: "rgba(18,18,18,0.35)" }}>
                  <span className="text-4xl mb-2">🔒</span>
                  <p className="font-display text-base" style={{ color: "#FFFDF6" }}>本周同桌的照片和介绍待解锁</p>
                  <p className="text-xs mt-1.5 leading-relaxed" style={{ color: "rgba(255,253,246,0.85)" }}>
                    先递张小纸条聊聊天吧，周五就揭晓 TA 的照片和自我介绍～
                  </p>
                </div>
              </div>
            );
          }
          const cardPerson: CardPerson = {
            name: "本周同桌",
            gender: data.partner!.gender,
            birthYear: data.partner!.birthYear,
            city: data.partner!.city,
            job: data.partner!.job,
            height: data.partner!.height,
            mbti: data.partner!.mbti,
            intro: data.partner!.intro,
            expectation: data.partner!.expectation,
            value: data.partner!.value,
            typeCode: data.partner!.typeCode,
            photos: data.partner!.photos,
          };
          return (
            <>
              {/* 周五起解锁：完整资料名片（和 admin 资料卡片同一套模板） */}
              <MatchCardEmbed person={cardPerson} />
              <p className="text-xs text-center mt-2" style={{ color: "#a3988a" }}>{MATCH_STATE_TEXT[data.match!.state] ?? data.match!.state}</p>
              {data.blessingForMe && !(data.sim && data.sim.dow === 3) && (
                <details className="rounded-2xl mt-3" style={{ background: "#FBF3E3" }}>
                  <summary className="px-4 py-3 text-sm cursor-pointer select-none" style={{ color: "#F97028" }}>
                    看看丘比特当时怎么说 ▾
                  </summary>
                  <p className="text-sm leading-relaxed px-4 pb-4" style={{ color: "#3d3830" }}>{data.blessingForMe}</p>
                </details>
              )}
            </>
          );
        })()}
      </div>

      {/* 约会安排：整个流程（见面确认、时间地点选择）都在「我的信箱」里和丘比特一起完成 */}
      {data?.match && datePlanVisible(data.match, dow) && (
        <Link
          to={{ pathname: "/me/chat", search: window.location.search }}
          className="block rounded-3xl p-6 mb-4 animate-pop transition-all hover:scale-[1.01]"
          style={{ background: "linear-gradient(135deg, #F97028, #F489A3)", boxShadow: "0 8px 28px rgba(249,112,40,0.3)" }}
        >
          <p className="font-display text-lg mb-1" style={{ color: "#FFFDF6" }}>💌 约会安排</p>
          <p className="text-sm leading-relaxed" style={{ color: "rgba(255,253,246,0.95)" }}>
            {["confirmed", "dating"].includes(data.match.state)
              ? "你们都想见面！去「我的信箱」，丘比特正等着帮你俩定时间地点～"
              : "今天可以做见面决定啦！去「我的信箱」告诉丘比特你的想法～"}
          </p>
          <p className="text-xs mt-2 font-semibold" style={{ color: "#FFFDF6" }}>去信箱看看 →</p>
        </Link>
      )}
      </>
      )}

      {/* 约会回访：星级 + 改进意见 */}
      <div id="weekly-feedback" className="rounded-3xl p-6 animate-pop scroll-mt-6" style={{ background: "#FFFDF6", boxShadow: "0 6px 24px rgba(18,18,18,0.06)" }}>
        <h2 className="font-display text-lg mb-1" style={{ color: "#121212" }}>约会回访</h2>
        <p className="text-xs mb-3" style={{ color: "#a3988a" }}>周一、周二开放，说说上周末的约会怎么样。</p>
        {feedbackOpen ? (
          <>
            <p className="text-xs mb-2" style={{ color: "#a3988a" }}>给上周的约会评个分</p>
            <div className="flex gap-1.5 mb-4">
              {[1, 2, 3, 4, 5].map((s) => (
                <button
                  key={s}
                  type="button"
                  onClick={() => setFb((f) => ({ ...f, score: s }))}
                  className="text-3xl leading-none transition-transform hover:scale-110"
                  style={{ color: s <= fb.score ? "#F97028" : "#E8DCC0" }}
                  aria-label={`${s} 星`}
                >
                  {s <= fb.score ? "★" : "☆"}
                </button>
              ))}
            </div>
            <p className="text-xs mb-2" style={{ color: "#a3988a" }}>改进意见：我们如何做的更好？（可选）</p>
            <textarea
              rows={2}
              maxLength={200}
              className="w-full px-4 py-3 rounded-xl text-sm outline-none mb-4"
              style={{ background: "#F3ECD2", color: "#121212", resize: "none" }}
              placeholder="比如推荐的地方太远、时间不合适、想多了解对方哪方面…"
              value={fb.suggestion}
              onChange={(e) => setFb((f) => ({ ...f, suggestion: e.target.value }))}
            />
            <button
              type="button"
              onClick={submitFeedback}
              disabled={feedback.isPending}
              className="w-full font-display text-base py-3 rounded-full disabled:opacity-50"
              style={{ background: "#F97028", color: "#FFFDF6" }}
            >
              {feedback.isPending ? "提交中…" : "提交回访"}
            </button>
          </>
        ) : (
          <p className="text-sm" style={{ color: "#a3988a" }}>还没到回访时间，周一见。</p>
        )}
      </div>
      </>
      ) : (
      /* 我的信箱：小纸条在上、丘比特在下，整栏宽度 */
      <>
      {/* 小纸条 */}
      <div className="rounded-3xl p-6 mb-4 animate-pop" style={{ background: "#FFFDF6", boxShadow: "0 6px 24px rgba(18,18,18,0.06)" }}>
        <h2 className="font-display text-lg mb-1" style={{ color: "#121212" }}>递小纸条</h2>
        <p className="text-xs mb-3" style={{ color: "#a3988a" }}>
          周三到周五每天一张；双方确定见面地点、选择保留同桌，或到了约定见面前后半小时，小纸条都会不限量。
        </p>
        {data?.match ? (
          <>
            {data.notes.length > 0 && (
              <div ref={notesBoxRef} className="flex flex-col gap-2 mb-3 max-h-96 overflow-auto">
                {data.notes.map((n) => (
                  <div key={n.id} className={`max-w-[85%] ${n.fromMe ? "self-end" : "self-start"}`}>
                    <div className={`text-sm rounded-2xl px-4 py-2.5 whitespace-pre-wrap break-words [overflow-wrap:anywhere] ${n.fromMe ? "rounded-br-sm" : "rounded-bl-sm"}`}
                      style={{ background: n.fromMe ? "#F97028" : "#F3ECD2", color: n.fromMe ? "#FFFDF6" : "#121212" }}>
                      {n.content}
                    </div>
                    <p className={`text-[10px] mt-0.5 px-1 ${n.fromMe ? "text-right" : "text-left"}`} style={{ color: "#b6ab98" }}>
                      {fmtMsgTime(n.createdAt)}
                    </p>
                  </div>
                ))}
              </div>
            )}
            {noteOpen ? (
              data.unlimitedNotes || data.quotaLeft > 0 ? (
                <>
                  {data.unlimitedNotes && (
                    <p className="text-xs mb-2 rounded-xl p-2" style={{ background: "#EAF5EE", color: "#3a7d5c" }}>
                      {data.unlimitedReason === "retained"
                        ? "你们选择了保留上周同桌，本周小纸条不限量，接着慢慢聊吧～"
                        : data.unlimitedReason === "location"
                          ? "见面时间和地点都定好了，小纸条已不限量，碰头细节随时沟通～"
                          : "约定见面时间的前后半小时，小纸条不限量——几点到、在哪碰头、怎么认出彼此，趁现在敲定～"}
                    </p>
                  )}
                  <div className="flex items-end gap-2">
                  <textarea
                    ref={noteInputRef}
                    rows={1}
                    className="flex-1 min-w-0 px-4 py-3 rounded-xl text-sm outline-none leading-relaxed overflow-y-auto"
                    style={{ background: "#F3ECD2", color: "#121212", resize: "none", minHeight: 46, maxHeight: 160 }}
                    placeholder="写一句给对方的话…"
                    aria-label="小纸条内容，Enter 换行，点击按钮发送"
                    value={note}
                    maxLength={300}
                    onChange={(e) => setNote(e.target.value)}
                  />
                  <button
                    type="button"
                    onClick={submitNote}
                    disabled={sendNote.isPending || !note.trim()}
                    className="font-display text-sm px-4 sm:px-5 h-[46px] shrink-0 rounded-full disabled:opacity-50 transition-all hover:scale-105"
                    style={{ background: "#F97028", color: "#FFFDF6" }}
                    aria-label="递出小纸条"
                  >
                    {sendNote.isPending ? "…" : (
                      <span className="inline-flex items-center gap-1.5"><PaperPlane />飞出去</span>
                    )}
                  </button>
                  </div>
                  <p className="text-[11px] mt-1.5" style={{ color: "#A3988A" }}>Enter 换行 · 点击按钮发送 · 最多 300 字</p>
                </>
              ) : (
                <p className="text-sm" style={{ color: "#a3988a" }}>今天的小纸条额度用完啦，明天再来。</p>
              )
            ) : (
              <p className="text-sm" style={{ color: "#a3988a" }}>小纸条一般在周三到周五开放；双方确定见面地点、选择保留同桌，或到了约定见面前后半小时，会额外不限量开放。</p>
            )}
          </>
        ) : (
          <p className="text-sm" style={{ color: "#a3988a" }}>有了本周的同桌之后，就可以递小纸条了。</p>
        )}
      </div>

      {/* 丘比特对话（系统通知、约会安排卡片也出现在这里） */}
      <div className="rounded-3xl p-6 mb-4 animate-pop" style={{ background: "#FFFDF6", boxShadow: "0 6px 24px rgba(18,18,18,0.06)" }}>
        <div className="flex items-center gap-3 mb-3">
          <img src="/cupid/preview-b09934.png" alt="丘比特" className="w-11 h-11 rounded-full object-cover" style={{ background: "#FBF3E3", border: "2px solid #F3ECD2" }} />
          <div>
            <h2 className="font-display text-lg" style={{ color: "#121212" }}>和丘比特聊聊</h2>
            <p className="text-xs" style={{ color: "#a3988a" }}>丘比特会记下你说的每一句话。更了解你的偏好才能匹配到更合适的TA哦～</p>
          </div>
        </div>
        <div ref={chatBoxRef} className="flex flex-col gap-2 mb-3 overflow-auto" style={{ maxHeight: "30rem" }}>
          {(botHistory.data ?? []).length === 0 && !botChat.isPending && (
            <div className="flex items-end gap-2 self-start max-w-[90%]">
              <img src="/cupid/preview-b09934.png" alt="" className="w-8 h-8 rounded-full object-cover shrink-0" style={{ background: "#FBF3E3" }} />
              <div className="text-sm rounded-2xl rounded-bl-sm px-4 py-2.5 leading-relaxed" style={{ background: "#F3ECD2", color: "#121212" }}>
                嗨呀，我是丘比特 🏹 专门管你这周的爱情运势！最近有什么想倾诉的吗？心动瞬间、理想型、感情小烦恼……统统可以跟我说，我超会保密的！
              </div>
            </div>
          )}
          {(botHistory.data ?? []).map((m) =>
            m.fromMe ? (
              <div key={m.id} className="max-w-[85%] self-end">
                <div className="text-sm rounded-2xl rounded-br-sm px-4 py-2.5 leading-relaxed"
                  style={{ background: "#F97028", color: "#FFFDF6" }}>
                  {m.content}
                </div>
                <p className="text-[10px] mt-0.5 px-1 text-right" style={{ color: "#b6ab98" }}>{fmtMsgTime(m.createdAt)}</p>
              </div>
            ) : (
              <div key={m.id} className="flex items-end gap-2 self-start max-w-[90%]">
                <img src="/cupid/preview-b09934.png" alt="" className="w-8 h-8 rounded-full object-cover shrink-0" style={{ background: "#FBF3E3" }} />
                <div>
                  <div className="text-sm rounded-2xl rounded-bl-sm px-4 py-2.5 leading-relaxed" style={{ background: "#F3ECD2", color: "#121212" }}>
                    {m.content}
                  </div>
                  <p className="text-[10px] mt-0.5 px-1" style={{ color: "#b6ab98" }}>{fmtMsgTime(m.createdAt)}</p>
                </div>
              </div>
            ),
          )}
          {botChat.isPending && (
            <div className="flex items-end gap-2 self-start">
              <img src="/cupid/preview-b09934.png" alt="" className="w-8 h-8 rounded-full object-cover shrink-0" style={{ background: "#FBF3E3" }} />
              <p className="text-xs" style={{ color: "#a3988a" }}>丘比特正在输入…</p>
            </div>
          )}
          {/* 约会安排流程卡：见面确认、时间地点选择都在对话框里完成（以丘比特消息的形式出现） */}
          {data?.match && <DatePlanChatCard match={data.match} dow={dow} />}
        </div>
        <div className="flex gap-2">
          <input
            className="flex-1 px-4 py-3 rounded-xl text-sm outline-none"
            style={{ background: "#F3ECD2", color: "#121212" }}
            placeholder="和丘比特说点什么…"
            aria-label="和丘比特的对话内容，点击按钮发送"
            value={chatText}
            maxLength={500}
            onChange={(e) => setChatText(e.target.value)}
          />
          <button
            type="button"
            onClick={submitChat}
            disabled={botChat.isPending || !chatText.trim()}
            className="font-display text-sm px-5 rounded-full disabled:opacity-50"
            style={{ background: "#121212", color: "#F3ECD2" }}
          >
            发送
          </button>
        </div>
      </div>

      </>
      )}
      <Toast msg={toast} />
    </>
  );
}

/* ---------- 约会安排（周五确认后：推荐商家 + 时间交集 + 邀请/反邀请） ---------- */
type MerchantOpt = { id: number; name: string; address: string | null; area: string | null; category: string | null; fit: number };
type DateOpts =
  | { ok: false; error: string }
  | {
      ok: true;
      matchId: number;
      locked: {
        merchantId: number;
        timeSlot: string;
        specificTime: string | null;
        signal: string | null;
        merchantName?: string | null;
        merchantAddress?: string | null;
      } | null;
      merchants: MerchantOpt[];
      time: { slots: string[]; noOverlap: boolean };
    };
type InviteRow = { id: number; fromMe: boolean; merchant: string; merchantAddress: string | null; timeSlot: string; specificTime: string | null; signal: string | null; status: string };

/** 自己填地点的选项 id（商家列表之外的固定项） */
const CUSTOM_PLACE = -1;

/** 约会安排流程当前是否该出现：周五起做见面确认；双方都想见之后安排时间地点 */
function datePlanVisible(match: NonNullable<MatchInfo["match"]>, dow: number): boolean {
  const planningOpen = ["confirmed", "dating"].includes(match.state);
  const confirmOpen = !planningOpen && [5, 6, 0].includes(dow);
  return planningOpen || confirmOpen;
}

/** 对话框内嵌版：以丘比特消息的形式出现的约会安排卡片（见面确认 + 时间地点选择） */
function DatePlanChatCard({ match, dow }: { match: NonNullable<MatchInfo["match"]>; dow: number }) {
  if (!datePlanVisible(match, dow)) return null;
  return (
    <div className="flex items-start gap-2 self-start w-full max-w-[95%] mt-1">
      <img src="/cupid/preview-b09934.png" alt="" className="w-8 h-8 rounded-full object-cover shrink-0 mt-1" style={{ background: "#FBF3E3" }} />
      <div className="flex-1 rounded-2xl rounded-bl-sm p-4" style={{ background: "#FFFDF6", border: "2px solid #F3ECD2", boxShadow: "0 4px 16px rgba(18,18,18,0.06)" }}>
        <DatePlanFlow match={match} dow={dow} />
      </div>
    </div>
  );
}

/** 异地配对专属流程：周五起不问时间地点，改为「是否交换微信」。
 *  双方都愿意 → 丘比特把微信号分别送进双方信箱；任一方不愿意 → 本周配对和平结束。 */
function LongDistanceFlow({ match, dow }: { match: NonNullable<MatchInfo["match"]>; dow: number }) {
  const utils = trpc.useUtils();
  const exchange = trpc.responses.memberExchangeWechat.useMutation();
  const [toast, setToast] = useState("");
  const toastTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const flash = (m: string) => {
    setToast(m);
    if (toastTimer.current) clearTimeout(toastTimer.current);
    toastTimer.current = setTimeout(() => setToast(""), 3000);
  };
  const weekend = [6, 0].includes(dow);
  const answer = (accept: boolean) => {
    exchange.mutate({ accept }, {
      onSuccess: (r) => {
        if (r.ok) {
          flash(r.exchanged ? "交换成功！微信号已飞进你的信箱 📮" : accept ? "已记下，等 TA 也点头就交换～" : "没关系，这周先好好生活～");
          void utils.responses.memberMatchInfo.invalidate();
        } else {
          flash(r.error ?? "操作失败");
        }
      },
      onError: (e) => flash(trpcErrorMessage(e, "操作失败")),
    });
  };
  return (
    <>
      {/* 双方微信号已互发 */}
      {match.wechatExchanged && (
        <div className="rounded-2xl p-5" style={{ background: "linear-gradient(135deg, #F97028, #F489A3)" }}>
          <p className="font-display text-lg mb-2" style={{ color: "#FFFDF6" }}>交换成功！🎉</p>
          <p className="text-sm leading-relaxed" style={{ color: "rgba(255,253,246,0.95)" }}>
            TA 的微信号已经由丘比特送进你的「信箱」啦。加好友时备注「同桌的TA」，开始你们的故事吧～
          </p>
        </div>
      )}
      {/* 任一方不愿意 / 周末未表态自动结束 */}
      {!match.wechatExchanged && match.state === "declined" && (
        <p className="text-sm leading-relaxed" style={{ color: "#5a5347" }}>
          {match.wechatMyReply === "no"
            ? "你选择这周先不交换联系方式，没关系，按自己的节奏来就好 💛"
            : match.wechatPartnerReply === "no"
              ? "TA 这周想先不交换联系方式。别灰心，下周丘比特继续帮你安排～"
              : "周末到啦，这周没来得及完成交换。别灰心，下周丘比特继续帮你安排～"}
        </p>
      )}
      {/* 我已表态愿意，等 TA */}
      {!match.wechatExchanged && match.state !== "declined" && match.wechatMyReply && (
        <div className="rounded-2xl p-4" style={{ background: "#FBF3E3" }}>
          <p className="text-sm" style={{ color: "#3d3830" }}>
            你愿意交换微信 ✅ 等 TA 也点头，丘比特就会把微信号分别送到你们手上～
            {weekend && <span style={{ color: "#9a3412" }}> 都周末了 TA 还没表态，这周可能赶不上啦。</span>}
          </p>
        </div>
      )}
      {/* 我还没表态：选择卡片 */}
      {!match.wechatExchanged && match.state !== "declined" && !match.wechatMyReply && (
        <>
          <p className="text-sm mb-1 leading-relaxed" style={{ color: "#5a5347" }}>
            你和 TA 不在同一个城市，这周就不约线下见面啦～
          </p>
          <p className="text-sm mb-3 leading-relaxed" style={{ color: "#5a5347" }}>
            想和 TA 交换微信，线上继续聊吗？
            <span style={{ color: "#a3988a" }}>（只有你们双方都愿意，丘比特才会把微信号交给对方）</span>
          </p>
          <div className="flex flex-col gap-2">
            <button
              type="button"
              onClick={() => answer(true)}
              disabled={exchange.isPending}
              className="w-full font-display text-sm py-3 rounded-full disabled:opacity-50 transition-all hover:scale-[1.02]"
              style={{ background: "#F97028", color: "#FFFDF6" }}
            >
              愿意交换微信 💌
            </button>
            <button
              type="button"
              onClick={() => answer(false)}
              disabled={exchange.isPending}
              className="w-full font-display text-sm py-3 rounded-full disabled:opacity-50"
              style={{ background: "#FFFDF6", color: "#7a7060", border: "2px solid #E8DCC0" }}
            >
              本周先不交换
            </button>
          </div>
        </>
      )}
      <Toast msg={toast} />
    </>
  );
}

/** 约会安排流程本体（不含外壳）：见面意向确认 → 推荐商家 + 时段交集 + 具体时间轮盘 + 暗号 → 邀请/反邀请 */
function DatePlanFlow({ match, dow }: { match: NonNullable<MatchInfo["match"]>; dow: number }) {
  const utils = trpc.useUtils();
  const optsQ = trpc.responses.memberDateOptions.useQuery(undefined, { refetchInterval: 15000 });
  const invitesQ = trpc.responses.memberInvites.useQuery(undefined, { refetchInterval: 15000 });
  const send = trpc.responses.memberSendInvite.useMutation();
  const answer = trpc.responses.memberAnswerInvite.useMutation();
  const confirmDate = trpc.responses.memberConfirmDate.useMutation();
  const [merchantId, setMerchantId] = useState<number | null>(null);
  const [customPlace, setCustomPlace] = useState("");
  const [timeSlot, setTimeSlot] = useState("");
  const [specificTime, setSpecificTime] = useState("");
  const [signal, setSignal] = useState("");
  const [confirmed, setConfirmed] = useState(false);
  const [toast, setToast] = useState("");
  const toastTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const flash = (m: string) => {
    setToast(m);
    if (toastTimer.current) clearTimeout(toastTimer.current);
    toastTimer.current = setTimeout(() => setToast(""), 3000);
  };

  const planningOpen = ["confirmed", "dating"].includes(match.state);
  // 周五（含周末）才做见面确认；在那之前这张卡不出现
  const confirmOpen = !planningOpen && [5, 6, 0].includes(dow);
  if (!planningOpen && !confirmOpen) return null;

  const doConfirm = (reply: "yes" | "maybe" | "no") => {
    confirmDate.mutate({ reply }, {
      onSuccess: () => {
        flash(reply === "no" ? "没关系，这周先好好休息，下周再战！" : "好耶！心意已记下，等 TA 也表态就安排起来～");
        void utils.responses.memberMatchInfo.invalidate();
        void utils.responses.memberDateOptions.invalidate();
      },
      onError: (e) => flash(trpcErrorMessage(e, "操作失败")),
    });
  };
  const submitDeclineReason = () => {
    const reason = declineReason.trim();
    if (!reason) return;
    confirmDate.mutate({ reply: "no", reason }, {
      onSuccess: () => setReasonSent(true),
      onError: (e) => flash(trpcErrorMessage(e, "提交失败")),
    });
  };
  const [declineReason, setDeclineReason] = useState("");
  const [reasonSent, setReasonSent] = useState(false);
  const opts = optsQ.data as DateOpts | undefined;
  const invites = (invitesQ.data?.invites ?? []) as InviteRow[];
  const lockedMerchant = opts?.ok && opts.locked
    ? {
        name: opts.locked.merchantName ?? opts.merchants.find((m) => m.id === opts.locked!.merchantId)?.name ?? "定好的商家",
        address: opts.locked.merchantAddress ?? opts.merchants.find((m) => m.id === opts.locked!.merchantId)?.address ?? null,
      }
    : null;
  const incoming = invites.find((i) => !i.fromMe && i.status === "pending");
  const outgoing = invites.find((i) => i.fromMe && i.status === "pending");
  const rejectedOut = [...invites].reverse().find((i) => i.fromMe && i.status === "rejected");
  const weekend = [6, 0].includes(dow);

  // 异地配对：不走选时间地点流程，整张卡替换为「是否交换微信」
  if (match.longDistance) return <LongDistanceFlow match={match} dow={dow} />;

  const doSend = () => {
    const isCustom = merchantId === CUSTOM_PLACE;
    if ((!merchantId || (isCustom && !customPlace.trim())) || !timeSlot) return flash("先选好地点和时段哦");
    if (!specificTime) return flash("再选一个具体的见面时间（滑轮盘选一个整点或半点）");
    if (!confirmed) return flash("记得勾选：已与商家确认时间");
    send.mutate({
      merchantId: isCustom ? null : merchantId,
      timeSlot,
      specificTime,
      signal: signal.trim() || undefined,
      customPlace: isCustom ? customPlace.trim() : undefined,
    }, {
      onSuccess: (r) => {
        if (r.ok) {
          flash("邀请飞出去了！TA 接受就成行～");
          setMerchantId(null); setCustomPlace(""); setTimeSlot(""); setSpecificTime(""); setSignal(""); setConfirmed(false);
          void utils.responses.memberInvites.invalidate();
        } else flash(r.error ?? "发送失败");
      },
      onError: (e) => flash(trpcErrorMessage(e, "发送失败")),
    });
  };

  const doAnswer = (inviteId: number, accept: boolean) => {
    answer.mutate({ inviteId, accept }, {
      onSuccess: (r) => {
        if (r.ok) {
          flash(accept ? "好耶！这周就这么定了 🎉" : "已婉拒，TA 会收到通知再来一版");
          void utils.responses.memberInvites.invalidate();
          void utils.responses.memberDateOptions.invalidate();
          void utils.responses.memberMatchInfo.invalidate();
        } else flash(r.error ?? "操作失败");
      },
      onError: (e) => flash(trpcErrorMessage(e, "操作失败")),
    });
  };

  return (
    <>
      {/* 周五见面确认：还没定见不见之前，先不问时间地点 */}
      {!planningOpen && match.state === "declined" && (
        match.myReply === "no" ? (
          <div>
            <p className="text-sm leading-relaxed mb-3" style={{ color: "#5a5347" }}>
              收到～这次就先不安排见面啦，谢谢你按自己的真实感觉做选择。<br />
              如果方便的话，也想请你告诉我们一句：最主要让你决定这次不见面的原因是什么？这会帮助我们下一轮给你更合适的人。
            </p>
            {reasonSent ? (
              <p className="text-sm" style={{ color: "#3a7d5c" }}>已收到，谢谢你 💛</p>
            ) : (
              <div className="flex gap-2">
                <input
                  className="flex-1 px-4 py-3 rounded-xl text-sm outline-none"
                  style={{ background: "#F3ECD2", color: "#121212" }}
                  placeholder="比如：状态不对、时间不合适、感觉聊不来…"
                  maxLength={200}
                  value={declineReason}
                  onChange={(e) => setDeclineReason(e.target.value)}
                />
                <button
                  type="button"
                  disabled={confirmDate.isPending || !declineReason.trim()}
                  onClick={submitDeclineReason}
                  className="text-sm px-4 rounded-full disabled:opacity-50"
                  style={{ background: "#121212", color: "#F3ECD2" }}
                >
                  提交
                </button>
              </div>
            )}
          </div>
        ) : (
          <p className="text-sm leading-relaxed" style={{ color: "#5a5347" }}>
            收到你的选择啦，谢谢你愿意认真考虑这次见面 💛<br />
            这次因为双方最终的见面意愿没有完全对上，所以本周就先不安排线下见面了。<br />
            不用把它理解成对你的评价，大家在第一次匹配时的感觉和状态都会不一样。我们会把这一轮的信息带到后续匹配里，希望下一次能给你一个更合适、双方意愿也更一致的人。
          </p>
        )
      )}
      {!planningOpen && match.state !== "declined" && (
        match.myReply ? (
          <div className="rounded-2xl p-4" style={{ background: "#FBF3E3" }}>
            <p className="text-sm" style={{ color: "#3d3830" }}>
              {match.myReply === "maybe" ? "你说了「TA 愿意你就试试」🤔 " : "你已经举小手啦 ✋ "}
              {[6, 0].includes(dow)
                ? "不过都周末了 TA 还没表态，这周可能赶不上啦——别灰心，下周丘比特继续帮你安排～"
                : "等 TA 也表态，就可以一起挑时间地点咯～"}
            </p>
          </div>
        ) : (
          <>
            <p className="text-sm mb-3" style={{ color: "#5a5347" }}>聊了几天啦，本周想和 TA 见一面吗？</p>
            <div className="flex flex-col gap-2">
              <button
                type="button"
                onClick={() => doConfirm("yes")}
                disabled={confirmDate.isPending}
                className="w-full font-display text-sm py-3 rounded-full disabled:opacity-50 transition-all hover:scale-[1.02]"
                style={{ background: "#F97028", color: "#FFFDF6" }}
              >
                我想与对方见面 💘
              </button>
              <button
                type="button"
                onClick={() => doConfirm("maybe")}
                disabled={confirmDate.isPending}
                className="w-full font-display text-sm py-3 rounded-full disabled:opacity-50"
                style={{ background: "#FFF1E8", color: "#F97028", border: "2px solid #F97028" }}
              >
                有一点犹豫，但如果 TA 也愿意见，我可以试试 🤔
              </button>
              <button
                type="button"
                onClick={() => doConfirm("no")}
                disabled={confirmDate.isPending}
                className="w-full font-display text-sm py-3 rounded-full disabled:opacity-50"
                style={{ background: "#FFFDF6", color: "#7a7060", border: "2px solid #E8DCC0" }}
              >
                本周不想见TA
              </button>
            </div>
          </>
        )
      )}

      {planningOpen && (
      <>
      {/* 邀请表单只在「无进行中邀请」时展开：收到邀请就先应答（拒绝后自动展开让你提新版），等回复时就耐心等 */}
      {opts?.ok && !opts.locked && !incoming && !outgoing && (
        <p className="text-xs mb-3 leading-relaxed" style={{ color: "#a3988a" }}>
          都想见面！挑个地方、选个你俩都空的时段，再定一个具体的见面时间点，还可以留个暗号方便认出彼此～
        </p>
      )}

      {/* 已定案：大卡，时间、地点、暗号一眼看全 */}
      {opts?.ok && opts.locked && (() => {
        const dowLabel = opts.locked.timeSlot.includes("周六") ? "周六" : opts.locked.timeSlot.includes("周日") ? "周日" : "";
        return (
          <div className="rounded-2xl p-5 mb-3" style={{ background: "linear-gradient(135deg, #F97028, #F489A3)" }}>
            <p className="font-display text-lg mb-3" style={{ color: "#FFFDF6" }}>定了！🎉</p>
            <p className="font-display mb-1" style={{ color: "#FFFDF6", fontSize: "1.75rem", lineHeight: 1.2 }}>
              {dowLabel && `${dowLabel} `}{opts.locked.specificTime ?? opts.locked.timeSlot}
            </p>
            {opts.locked.specificTime && (
              <p className="text-xs mb-3" style={{ color: "rgba(255,253,246,0.8)" }}>（{opts.locked.timeSlot}）</p>
            )}
            <div className="rounded-xl px-4 py-3 mb-2" style={{ background: "rgba(255,253,246,0.16)" }}>
              <p className="text-sm font-semibold leading-relaxed whitespace-normal break-words [overflow-wrap:anywhere]" style={{ color: "#FFFDF6" }}>
                📍 {lockedMerchant?.name ?? "定好的商家"}
              </p>
              {lockedMerchant?.address && (
                <p className="text-xs mt-1 leading-relaxed whitespace-normal break-words [overflow-wrap:anywhere]" style={{ color: "rgba(255,253,246,0.85)" }}>{lockedMerchant.address}</p>
              )}
            </div>{opts.locked.signal && (
              <p className="text-sm leading-relaxed mb-2" style={{ color: "#FFFDF6" }}>🔑 暗号：{opts.locked.signal}</p>
            )}
            <p className="text-xs mt-2 leading-relaxed" style={{ color: "rgba(255,253,246,0.85)" }}>
              记得提前一点点到～{opts.locked.specificTime ? "约定时间的前后半小时" : "约会时间段的前后半小时"}小纸条会不限量开放，临时找人就靠它了。
            </p>
          </div>
        );
      })()}

      {/* 收到邀请 */}
      {!opts?.ok || opts.locked ? null : incoming ? (
        <div className="rounded-2xl p-4 mb-3" style={{ background: "#EAF5EE" }}>
          <p className="font-display text-base mb-1" style={{ color: "#121212" }}>叮咚！TA 发来一个约会邀请 ✉️</p>
          <p className="text-sm mb-1" style={{ color: "#3d3830" }}>{incoming.timeSlot}{incoming.specificTime ? ` ${incoming.specificTime}` : ""}</p>
          <p className="text-sm mb-1 font-semibold leading-relaxed whitespace-normal break-words [overflow-wrap:anywhere]" style={{ color: "#3d3830" }}>📍 {incoming.merchant}</p>
          {incoming.merchantAddress && <p className="text-xs mb-1 leading-relaxed whitespace-normal break-words [overflow-wrap:anywhere]" style={{ color: "#5A5347" }}>{incoming.merchantAddress}</p>}
          {incoming.signal && <p className="text-sm mb-1" style={{ color: "#3d3830" }}>暗号：{incoming.signal}</p>}
          <div className="flex gap-2 mt-3">
            <button onClick={() => doAnswer(incoming.id, true)} disabled={answer.isPending}
              className="flex-1 font-display text-sm py-3 rounded-full disabled:opacity-50" style={{ background: "#3a7d5c", color: "#FFFDF6" }}>
              接受！就这了
            </button>
            <button onClick={() => doAnswer(incoming.id, false)} disabled={answer.isPending}
              className="flex-1 font-display text-sm py-3 rounded-full disabled:opacity-50" style={{ background: "#FFFDF6", color: "#7a7060", border: "2px solid #E8DCC0" }}>
              拒绝，我来提一版
            </button>
          </div>
        </div>
      ) : null}

      {/* 等待对方 */}
      {opts?.ok && !opts.locked && outgoing && (
        <div className="rounded-2xl p-4 mb-3" style={{ background: "#FBF3E3" }}>
          <div className="text-sm" style={{ color: "#3d3830" }}>
            <p className="mb-1">你的邀请（{outgoing.timeSlot}{outgoing.specificTime ? ` ${outgoing.specificTime}` : ""}）正在等 TA 回复～</p>
            <p className="font-semibold leading-relaxed whitespace-normal break-words [overflow-wrap:anywhere]">📍 {outgoing.merchant}</p>
            {outgoing.merchantAddress && <p className="text-xs mt-1 leading-relaxed whitespace-normal break-words [overflow-wrap:anywhere]">{outgoing.merchantAddress}</p>}
            {weekend && <p className="mt-1" style={{ color: "#9a3412" }}>都周末啦 TA 还没回，时间有点紧，做好这周转下周的心理准备哦。</p>}
          </div>
        </div>
      )}

      {/* TA 婉拒了我的邀请 */}
      {opts?.ok && !opts.locked && !outgoing && !incoming && rejectedOut && (
        <div className="rounded-2xl p-4 mb-3" style={{ background: "#FDEAE0" }}>
          <div className="text-sm" style={{ color: "#9a3412" }}>
            <p className="mb-1">TA 婉拒了你上一版邀请（{rejectedOut.timeSlot}{rejectedOut.specificTime ? ` ${rejectedOut.specificTime}` : ""}）。别气馁，换个时间或地方再发一版～</p>
            <p className="leading-relaxed whitespace-normal break-words [overflow-wrap:anywhere]">📍 {rejectedOut.merchant}</p>
            {rejectedOut.merchantAddress && <p className="text-xs mt-1 leading-relaxed whitespace-normal break-words [overflow-wrap:anywhere]">{rejectedOut.merchantAddress}</p>}
          </div>
        </div>
      )}

      {/* 发起邀请表单（有进行中邀请时收起：先应答或等回复） */}
      {opts?.ok && !opts.locked && !incoming && !outgoing && (
        <>
          {opts.time.noOverlap && (
            <p className="text-xs mb-3 rounded-xl p-2" style={{ background: "#FDEAE0", color: "#9a3412" }}>
              你俩填的时间没交集，先全量展示了——递张小纸条商量一下呗。
            </p>
          )}
          <p className="text-xs font-semibold mb-1.5" style={{ color: "#3d3830" }}>选个地方（按你俩的口味排的）</p>
          <div className="flex flex-col gap-1.5 mb-3">
            {opts.merchants.slice(0, 6).map((m) => (
              <button key={m.id} type="button" onClick={() => setMerchantId(m.id)}
                className="w-full text-left px-4 py-3 rounded-xl text-sm leading-relaxed whitespace-normal break-words [overflow-wrap:anywhere] transition-all"
                style={{
                  background: merchantId === m.id ? "#F97028" : "#F3ECD2",
                  color: merchantId === m.id ? "#FFFDF6" : "#121212",
                }}>
                <span className="block font-semibold">{m.name}</span>
                {m.address && <span className="block text-xs mt-1 leading-relaxed" style={{ opacity: 0.86 }}>{m.address}</span>}
                {m.fit >= 6 ? <span className="block text-xs mt-1" style={{ opacity: 0.85 }}>超合你俩</span> : m.fit >= 3 ? <span className="block text-xs mt-1" style={{ opacity: 0.8 }}>挺合适</span> : null}
              </button>
            ))}
            {/* 自定义地点 */}
            <button type="button" onClick={() => setMerchantId(CUSTOM_PLACE)}
              className="text-left px-4 py-2.5 rounded-xl text-sm transition-all"
              style={{
                background: merchantId === CUSTOM_PLACE ? "#F489A3" : "#FBF3E3",
                color: merchantId === CUSTOM_PLACE ? "#FFFDF6" : "#5a5347",
                border: "2px dashed",
                borderColor: merchantId === CUSTOM_PLACE ? "#F489A3" : "#E8DCC0",
              }}>
              以上都不合适，让我自己确定一个地点 ✏️
            </button>
            {merchantId === CUSTOM_PLACE && (
              <input
                className="w-full px-4 py-2.5 rounded-xl text-sm outline-none"
                style={{ background: "#FFFDF6", color: "#121212", border: "2px solid #F489A3" }}
                placeholder="写下你想去的地点或商家名…"
                maxLength={64}
                value={customPlace}
                onChange={(e) => setCustomPlace(e.target.value)}
                autoFocus
              />
            )}
          </div>
          <p className="text-xs font-semibold mb-1.5" style={{ color: "#3d3830" }}>选个时段（你俩都空的时段交集）</p>
          <div className="flex flex-wrap gap-2 mb-3">
            {opts.time.slots.map((t) => (
              <button key={t} type="button" onClick={() => { setTimeSlot(t); setSpecificTime(""); }}
                className="text-xs px-4 py-2.5 rounded-full font-semibold transition-all"
                style={{
                  background: timeSlot === t ? "#F97028" : "#FFFDF6",
                  color: timeSlot === t ? "#FFFDF6" : "#5a5347",
                  border: "2px solid",
                  borderColor: timeSlot === t ? "#F97028" : "#E8DCC0",
                }}>
                {t}
              </button>
            ))}
          </div>

          {/* 具体时间：选定时段后出现轮盘，只能在时段范围内选整点/半点 */}
          {timeSlot && (() => {
            const options = specificTimeOptions(timeSlot);
            return (
              <div className="mb-3">
                <p className="text-xs font-semibold mb-1.5" style={{ color: "#3d3830" }}>
                  定个具体时间（滑动轮盘选一个；只能选「{timeSlot}」范围内的整点/半点）
                </p>
                {options ? (
                  <TimeWheel options={options} value={specificTime || options[0]} onChange={setSpecificTime} />
                ) : (
                  <input
                    className="w-full px-4 py-2.5 rounded-xl text-sm outline-none"
                    style={{ background: "#FFFDF6", color: "#121212", border: "2px solid #E8DCC0" }}
                    placeholder="填个整点或半点，如 18:30"
                    maxLength={5}
                    value={specificTime}
                    onChange={(e) => setSpecificTime(e.target.value.trim())}
                  />
                )}
                {specificTime && (
                  <p className="text-xs mt-1.5 font-semibold" style={{ color: "#F97028" }}>约了 {timeSlot} {specificTime}</p>
                )}
              </div>
            );
          })()}

          {/* 见面暗号/穿着特征（可选）：帮两个人在店里认出彼此 */}
          <p className="text-xs font-semibold mb-1.5" style={{ color: "#3d3830" }}>见面暗号或穿着特征（可选，方便认出彼此）</p>
          <input
            className="w-full px-4 py-2.5 rounded-xl text-sm outline-none mb-3"
            style={{ background: "#FFFDF6", color: "#121212", border: "2px solid #E8DCC0" }}
            placeholder="比如：我穿白色卫衣、背帆布包；或对暗号「同桌的你」"
            maxLength={64}
            value={signal}
            onChange={(e) => setSignal(e.target.value)}
          />

          <label className="flex items-start gap-2.5 cursor-pointer select-none mb-3">
            <input type="checkbox" checked={confirmed} onChange={(e) => setConfirmed(e.target.checked)}
              className="mt-0.5 w-4 h-4 shrink-0 accent-[#F97028]" />
            <span className="text-xs leading-relaxed" style={{ color: "#5a5347" }}>
              我已经和商家打电话确认过这个时间有位子，并且那天我会准时到！
            </span>
          </label>
          <button
            type="button"
            onClick={doSend}
            disabled={send.isPending}
            className="w-full font-display text-base py-3.5 rounded-full disabled:opacity-50 transition-all hover:scale-[1.02]"
            style={{ background: "#F97028", color: "#FFFDF6", boxShadow: "0 8px 24px rgba(249,112,40,0.35)" }}
          >
            {send.isPending ? "发送中…" : "发送约会邀请 →"}
          </button>
        </>
      )}
      {optsQ.data && !(optsQ.data as DateOpts).ok && (
        <p className="text-sm" style={{ color: "#a3988a" }}>{(optsQ.data as { error?: string }).error}</p>
      )}
      </>
      )}
      <Toast msg={toast} />
    </>
  );
}

/** 预览模式下的 beta tab：静态假数据，看个样子 */
function MatchmakerPreview({ name, view }: { name: string; view: "card" | "chat" }) {
  if (view === "chat") {
    return (
      <>
        {["递小纸条（周三至周五，每天一条）", "和丘比特聊聊"].map((t) => (
          <div key={t} className="rounded-3xl p-6 mb-4" style={{ background: "#FFFDF6" }}>
            <h2 className="font-display text-lg" style={{ color: "#121212" }}>{t.split("（")[0]}</h2>
            <p className="text-xs mt-1" style={{ color: "#a3988a" }}>预览模式，登录后这里是真的能聊的。</p>
          </div>
        ))}
      </>
    );
  }
  return (
    <>
      <div className="rounded-3xl p-6 mb-4 animate-pop" style={{ background: "#FFFDF6" }}>
        <h2 className="font-display text-lg mb-3" style={{ color: "#121212" }}>本周的同桌</h2>
        <div className="rounded-2xl p-4 mb-3" style={{ background: "linear-gradient(135deg, #FFF1E8, #FBEDF1)" }}>
          <p className="text-sm font-semibold mb-1" style={{ color: "#121212" }}>
            1998 年生 · 北京 · 产品经理 · 168cm · INFJ<span className="text-xs font-normal ml-2" style={{ color: "#F97028" }}>传话中</span>
          </p>
          <p className="text-xs leading-relaxed mt-1" style={{ color: "#5a5347" }}>周末爬山、做饭、看纪录片，最近在学陶艺。</p>
        </div>
        <div className="rounded-2xl p-4" style={{ background: "#FBF3E3" }}>
          <p className="font-display text-sm mb-1" style={{ color: "#F97028" }}>丘比特悄悄话</p>
          <p className="text-sm leading-relaxed" style={{ color: "#3d3830" }}>
            {name}，听我说！TA 是那个会把「随便吃点」做成四菜一汤的人。你爱看展 TA 爱拍照，你俩站一块就是周末海报本人。别犹豫了，周三给 TA 递张纸条吧！
          </p>
        </div>
      </div>
      {["约会回访（周一、周二）"].map((t) => (
        <div key={t} className="rounded-3xl p-6 mb-4" style={{ background: "#FFFDF6" }}>
          <h2 className="font-display text-lg" style={{ color: "#121212" }}>{t.split("（")[0]}</h2>
          <p className="text-xs mt-1" style={{ color: "#a3988a" }}>预览模式，登录后这里是真的能用的。</p>
        </div>
      ))}
    </>
  );
}

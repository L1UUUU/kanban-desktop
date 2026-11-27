// 工作区共享件：需求头（阶段轨道 + 标题 + 依据 + 会话胶囊）+ 合并时间线 + composer
import type { ReactNode } from "react";
import { CLI, PLACEHOLDER, REQUIREMENTS, STAGES, type Ev, type Requirement } from "./data";
import { Btn, Kbd, SessionGutter, StageTicks } from "./ui";

/** 需求头：左 2px 阶段轨道贯穿；标题 + 五段刻度 + 依据 + 会话胶囊（色条即 CLI） */
export function ReqHead({ r, drawer }: { r: Requirement; drawer?: boolean }) {
  const stage = STAGES.find((s) => s.key === r.stage)!;
  return (
    <div className="flex flex-none items-stretch border-b border-seam">
      <span className="w-0.5 flex-none" style={{ background: stage.color }} />
      <div className="flex min-w-0 flex-1 items-center gap-3 px-4 py-2">
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-2">
            <span className={`${"font-mono"} text-[11px] text-ink-3`}>{r.id}</span>
            <h2 className="truncate font-display text-[14px] font-semibold leading-tight text-ink">{r.title}</h2>
            {r.uncertain ? <span className="flex-none text-[11px] text-amber">待确认</span> : null}
            {r.verified ? <span className="flex-none text-[11px] text-moss">verified</span> : null}
          </div>
          <div className="mt-0.5 flex items-center gap-2 text-[11px] text-ink-3">
            <StageTicks stage={r.stage} />
            <span>{stage.label}</span>
            {r.basis ? <span className="truncate">· {r.basis}</span> : null}
          </div>
        </div>
        {drawer ? null : (
          <button type="button" className="flex h-7 items-center gap-1 rounded-sm border border-seam-2 px-2 text-[12px] text-ink-2 transition-colors hover:border-ink-3 hover:text-ink">
            <span className="icon-[lucide--panel-right] size-3.5" />
            详情
          </button>
        )}
      </div>
    </div>
  );
}

/** 会话胶囊：CLI 色条 + 标题 + 状态 */
export function SessionChips({ r }: { r: Requirement }) {
  return (
    <div className="flex flex-none items-center gap-1 overflow-hidden">
      {r.sessions.map((s) => (
        <span key={s.id} className="flex h-6 items-center gap-1.5 overflow-hidden rounded-xs border border-seam-2 pl-0 pr-2 text-[11px] text-ink-2">
          <SessionGutter cli={s.cli} />
          <span className="truncate pl-2">{s.title}</span>
          <span className={`${"font-mono"} flex-none text-[10.5px] text-ink-3`}>{s.model}</span>
        </span>
      ))}
    </div>
  );
}

/** 合并时间线：所有会话按时间成一条流；会话块左 1px CLI 色缝；阶段/错误为无色全宽事件 */
export function Timeline({ events }: { events: Ev[] }) {
  const cliOf = (id: string) => {
    for (const r of REQUIREMENTS) {
      const s = r.sessions.find((x) => x.id === id);
      if (s) return s.cli;
    }
    return "codex" as const;
  };
  return (
    <div className="flex flex-col">
      {events.map((e, i) => {
        if (e.k === "stage") {
          return (
            <div key={i} className="flex items-center gap-2 py-1.5 text-[11px] text-ink-3">
              <span className="h-px flex-1 bg-seam" />
              <span className={`${"font-mono"} text-ink-3`}>{e.at}</span>
              <span className="truncate">{e.text}</span>
              <span className="h-px flex-1 bg-seam" />
            </div>
          );
        }
        if (e.k === "user") {
          return (
            <div key={i} className="flex justify-end py-1.5 pl-16">
              <div className="max-w-[78%]">
                <div className={`mb-0.5 ${"font-mono"} text-right text-[10.5px] text-ink-3`}>{e.at} · 你</div>
                <div className="rounded-md bg-raised px-3 py-1.5 text-[12.5px] leading-[1.6] text-ink">{e.text}</div>
              </div>
            </div>
          );
        }
        const cli = cliOf(e.s);
        return (
          <div key={i} className="relative ml-2 pl-3">
            <SessionGutter cli={cli} />
            {e.k === "assistant" ? (
              <div className="py-1">
                <div className={`mb-0.5 flex items-center gap-1.5 text-[10.5px] text-ink-3`}>
                  <span className={`${"font-mono"}`}>{e.at}</span>
                  <span className="size-1.5 rounded-full" style={{ background: CLI[cli].color }} />
                  {CLI[cli].name}
                </div>
                <div className="text-[12.5px] leading-[1.65] text-ink">
                  {e.text}
                  {e.streaming ? <span className="ml-0.5 inline-block h-[13px] w-[6px] translate-y-0.5 bg-moss animate-pulse" /> : null}
                </div>
              </div>
            ) : e.k === "tool" ? (
              <ToolBlock e={e} at={e.at} />
            ) : e.k === "approval" ? (
              <ApprovalBlock e={e} />
            ) : (
              <ErrorBlock e={e} />
            )}
          </div>
        );
      })}
    </div>
  );
}

function ToolBlock({ e, at }: { e: Extract<Ev, { k: "tool" }>; at: string }) {
  return (
    <div className="py-0.5">
      <div className={`flex h-7 items-center gap-2 ${"font-mono"} text-[12px]`}>
        <span className="w-11 flex-none text-[10.5px] text-ink-3">{at}</span>
        {e.running ? <span className="size-3 flex-none animate-spin rounded-full border border-seam-2 border-t-moss" /> : <span className="text-moss">✓</span>}
        <span className="text-ink">{e.name}</span>
        <span className="min-w-0 flex-1 truncate text-ink-3">{e.args}</span>
        <span className="flex-none text-[11px] text-ink-3">{e.dur}</span>
      </div>
      {e.out ? (
        <div className={`mb-1 ml-[52px] border-l border-seam-2 pl-3 ${"font-mono"} text-[12px] leading-[1.6] text-ink-2`}>
          {e.out.map((l, i) => (
            <div key={i} className="whitespace-pre">
              {l}
            </div>
          ))}
        </div>
      ) : null}
    </div>
  );
}

function ApprovalBlock({ e }: { e: Extract<Ev, { k: "approval" }> }) {
  return (
    <div className="my-1.5 rounded-md border border-amber/40 bg-amber/6">
      <div className="flex items-center gap-2 px-3 pt-2 text-[12px]">
        <span className="icon-[lucide--shield-alert] size-3.5 text-amber" />
        <span className="text-ink">需要审批</span>
        <code className={`${"font-mono"} text-[12px] text-ink`}>{e.cmd}</code>
      </div>
      <div className="px-3 pt-1 text-[11px] text-ink-2">建议：{e.hint}</div>
      <div className="flex items-center gap-1.5 px-3 py-2">
        <Btn tone="moss">允许一次</Btn>
        <Btn tone="moss">总是允许</Btn>
        <Btn tone="danger">拒绝</Btn>
        <span className="ml-auto flex items-center gap-1">
          <Kbd>1</Kbd>
          <Kbd>2</Kbd>
          <Kbd>3</Kbd>
        </span>
      </div>
    </div>
  );
}

function ErrorBlock({ e }: { e: Extract<Ev, { k: "error" }> }) {
  return (
    <div className="my-1.5 rounded-md border border-rose/40 bg-panel">
      <div className="flex items-center gap-2 border-b border-seam px-3 py-2 text-[12px] font-medium text-rose">
        <span className="icon-[lucide--octagon-alert] size-3.5" />
        CLI 进程异常退出
        <code className={`${"font-mono"} ml-auto text-[11px] font-normal text-ink-3`}>{e.code}</code>
      </div>
      <div className="px-3 py-2 text-[12px] text-ink">
        {e.lead}
        <div className={`mt-1 text-[11px] text-ink-2`}>原始信息：{e.raw}。常见原因：CLI 自身崩溃、被系统终止、或机器资源不足。不会自动重放任何未完成的操作。</div>
      </div>
      <div className="flex justify-end gap-1.5 px-3 pb-2.5">
        <Btn>知道了</Btn>
        <Btn tone="primary">读取原生历史并恢复</Btn>
      </div>
    </div>
  );
}

type Mode = "running" | "idle" | "waiting" | "blank";
/** composer：无框、上方一条缝；底部一行控件；主按钮中性亮灰 */
export function Composer({ mode, perm = "自动", model, note, text }: { mode: Mode; perm?: string; model?: string; note?: string; text?: string }) {
  const disabled = mode === "running" || mode === "blank";
  return (
    <div className="flex-none px-6 pb-3 pt-2">
      <div className={`mx-auto flex max-w-[820px] flex-col rounded-md border bg-panel transition-colors ${mode === "idle" || text ? "border-ink-3" : "border-seam-2"}`}>
        <div className={`min-h-[54px] px-3 pb-1 pt-2.5 text-[12.5px] leading-[1.6] ${text ? "text-ink" : "text-ink-3"}`}>
          {text ?? (mode === "running" ? "本轮执行中，输入将在下一轮发送…" : PLACEHOLDER)}
        </div>
        <div className="flex items-center gap-1 px-2 pb-1.5">
          <button type="button" disabled={disabled} className={`h-6 rounded-xs border px-2 text-[11px] transition-colors disabled:border-seam disabled:text-ink-3 ${mode === "waiting" ? "border-amber/50 text-amber" : "border-seam-2 text-ink-2 hover:border-ink-3"}`}>
            <span className="icon-[lucide--zap] mr-1 inline-block size-3 align-[-2px]" />
            {perm}
          </button>
          <button type="button" disabled={disabled} className="h-6 rounded-xs border border-seam-2 px-2 text-[11px] text-ink-2 transition-colors hover:border-ink-3 disabled:border-seam disabled:text-ink-3">
            <span className={`${"font-mono"}`}>{model ?? "选择模型"}</span>
            <span className="icon-[lucide--chevron-down] ml-1 inline-block size-3 align-[-2px]" />
          </button>
          <span className="flex-1" />
          {mode === "running" ? (
            <Btn tone="danger">
              <span className="icon-[lucide--square] size-3" />
              停止输出
            </Btn>
          ) : (
            <Btn tone="primary" disabled={disabled}>
              发送
              <Kbd>⏎</Kbd>
            </Btn>
          )}
        </div>
      </div>
      {note ? <p className="mx-auto mt-1.5 max-w-[820px] text-center text-[11px] text-ink-3">{note}</p> : null}
    </div>
  );
}

export function Row({ left, right }: { left: ReactNode; right?: ReactNode }) {
  return (
    <div className="flex min-h-7 items-center gap-2 text-[12px]">
      <span className="min-w-0 flex-1 truncate text-ink-2">{left}</span>
      {right}
    </div>
  );
}

// 聊天屏共享件：视图头（CLI 色点 + 标题 + 状态胶囊 + REQ + 模型）+ composer（三态：运行中禁用 / 空闲发送 / 空态禁用）+ 消息块
import type { ReactNode } from "react";
import { CHAT_PLACEHOLDER, CLI, PERM, type Cli, type Status } from "./data";
import { Btn, IconBtn, Kbd, StatusPill } from "./ui";

export const CHAT_COL = "mx-auto w-full max-w-[760px] px-6";

/** 聊天视图头 */
export function ChatHead({
  cli,
  title,
  status,
  req,
  model,
  worktree,
  draft,
  blank,
}: {
  cli?: Cli;
  title: string;
  status?: Status;
  req?: string;
  model?: string;
  worktree?: string;
  draft?: boolean;
  blank?: boolean;
}) {
  return (
    <div className="flex h-11 flex-none items-center gap-2.5 border-b border-border px-4">
      {cli ? <span className="size-1.5 flex-none rounded-full" style={{ background: CLI[cli].color }} /> : null}
      <h2 className="truncate text-[14px] font-semibold tracking-tight">{title}</h2>
      {status ? <StatusPill status={status} /> : null}
      {draft ? <span className="text-[12px] text-muted">草稿</span> : null}
      {blank ? <span className="text-[12px] text-muted">未选择会话</span> : null}
      {req ? (
        <span className="flex h-[18px] flex-none items-center rounded-sm border border-border-strong px-1.5 font-mono text-[11px] text-muted transition-colors hover:border-primary hover:text-primary-hover">
          {req}
        </span>
      ) : null}
      {worktree ? <span className="flex-none font-mono text-[11px] text-accent">worktree: {worktree}</span> : null}
      <span className="flex-1" />
      {model ? <span className="flex-none text-[12px] text-muted-dim">{model}</span> : null}
      {!blank && !draft ? (
        <>
          <IconBtn icon="icon-[lucide--archive]" title="归档会话" />
          <IconBtn icon="icon-[lucide--trash-2]" title="删除会话" />
        </>
      ) : null}
    </div>
  );
}

type ComposerMode = "running" | "idle" | "blank" | "draft";
/** composer：raised 输入框 + 底栏（权限 chip / 模型 chip / 发送或停止） */
export function Composer({ mode, perm = "auto", model, text, note }: { mode: ComposerMode; perm?: keyof typeof PERM; model?: string; text?: string; note?: string }) {
  const disabled = mode === "running" || mode === "blank";
  const p = PERM[perm];
  const permCls: Record<keyof typeof PERM, string> = {
    ask: "border-warn/45 text-warn",
    auto: "border-ok/45 text-ok",
    full: "border-border text-muted",
  };
  const chip = "inline-flex h-[26px] items-center gap-1.5 rounded-md border px-2 text-[12px] whitespace-nowrap";
  return (
    <div className="flex-none px-6 pb-3.5 pt-2.5">
      <div className={`mx-auto flex max-w-[760px] flex-col rounded-lg border bg-surface-raised transition-colors ${mode === "draft" || text ? "border-primary shadow-focus" : "border-border"}`}>
        <div className={`min-h-[58px] px-3 pb-1 pt-2.5 text-[13px] leading-relaxed ${text ? "text-surface-foreground" : "text-muted-dim"}`}>
          {text ?? (mode === "running" ? "本轮执行中，输入将在下一轮发送…" : CHAT_PLACEHOLDER)}
        </div>
        <div className="flex items-center gap-1.5 px-2 pb-2 pt-1.5">
          <button type="button" disabled={disabled} className={`${chip} ${disabled ? "border-border text-muted-dim" : permCls[perm]} transition-colors hover:border-border-strong`}>
            <span className={`${p.icon} size-3`} />
            {p.label}
          </button>
          <button type="button" disabled={disabled} className={`${chip} ${disabled ? "border-border text-muted-dim" : "border-border text-muted"} transition-colors hover:border-border-strong hover:text-surface-foreground`}>
            {model ?? "选择模型"}
            <span className="icon-[lucide--chevron-down] size-3" />
          </button>
          <span className="flex-1" />
          {mode === "running" ? (
            <Btn variant="danger" sm className="h-7">
              <span className="icon-[lucide--square] size-3.5" />
              停止输出
            </Btn>
          ) : (
            <Btn variant="primary" sm disabled={disabled} className="h-7">
              发送
              <span className="icon-[lucide--send] size-3.5" />
            </Btn>
          )}
        </div>
      </div>
      {note ? <p className="mx-auto mt-1.5 max-w-[760px] text-center text-[12px] text-muted-dim">{note}</p> : null}
    </div>
  );
}

/** 用户消息：右对齐浅底块 */
export function UserMsg({ time, children }: { time: string; children: ReactNode }) {
  return (
    <div className="mb-4 flex flex-col items-end">
      <div className="mb-1 flex items-center gap-1.5 text-[12px] text-muted">
        <span className="font-mono text-[11px] text-muted-dim">{time}</span>
        你
      </div>
      <div className="max-w-[84%] whitespace-pre-wrap rounded-lg border border-border bg-surface-raised px-3 py-2 text-[13px] leading-relaxed">{children}</div>
    </div>
  );
}

/** 助手消息：无框正文 + 发送者标签行 */
export function AssistantMsg({ cli, time, children, streaming }: { cli: Cli; time: string; children: ReactNode; streaming?: boolean }) {
  return (
    <div className="mb-4">
      <div className="mb-1 flex items-center gap-1.5 text-[12px] text-muted">
        <span className="size-1.5 rounded-full" style={{ background: CLI[cli].color }} />
        {CLI[cli].name}
        <span className="font-mono text-[11px] text-muted-dim">{time}</span>
      </div>
      <div className="whitespace-pre-wrap text-[13px] leading-[1.65]">
        {children}
        {streaming ? <span className="ml-0.5 inline-block h-[15px] w-[7px] translate-y-0.5 bg-primary animate-pulse" /> : null}
      </div>
    </div>
  );
}

/** 行内代码 */
export function Code({ children }: { children: ReactNode }) {
  return <code className="rounded-sm border border-border bg-surface-raised px-1.5 py-px font-mono text-[12px]">{children}</code>;
}

/** 键帽组 */
export function Keys({ keys }: { keys: string[] }) {
  return (
    <span className="flex items-center gap-1">
      {keys.map((k) => (
        <Kbd key={k}>{k}</Kbd>
      ))}
    </span>
  );
}

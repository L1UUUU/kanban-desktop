// 共享 UI 词汇（Linear 规范）：状态环 / 键帽 / 按钮 / 提示条 / 视图头 / 弹层骨架 / 会话行操作
import type { ReactNode } from "react";
import type { Status } from "./data";

/** 会话状态环：空闲空心 / 运行中青色进度 / 等待黄 / 断开灰虚线（12px，2px 描边） */
export function StatusRing({ status, className = "" }: { status: Status; className?: string }) {
  const base = "size-3 flex-none rounded-full border-2";
  if (status === "running") {
    return <span className={`${base} border-accent ${className}`} style={{ background: "conic-gradient(#26b5ce 55%, transparent 0)" }} />;
  }
  if (status === "waiting") {
    return <span className={`${base} border-warn ${className}`} style={{ background: "conic-gradient(#f2c94c 30%, transparent 0)" }} />;
  }
  if (status === "disconnected") {
    return <span className={`${base} border-dashed border-muted-dim ${className}`} />;
  }
  return <span className={`${base} border-muted-dim ${className}`} />;
}

/** 状态胶囊（只用于状态标签，不做胶囊按钮） */
export function StatusPill({ status }: { status: Status }) {
  const meta: Record<Status, { label: string; cls: string }> = {
    idle: { label: "空闲", cls: "border-transparent px-0 text-muted-dim" },
    running: { label: "运行中", cls: "border-accent/40 text-accent" },
    waiting: { label: "等待审批", cls: "border-warn/40 text-warn" },
    disconnected: { label: "已断开", cls: "border-transparent px-0 text-muted-dim" },
  };
  const m = meta[status];
  return <span className={`flex h-[18px] flex-none items-center rounded-full border px-2 text-[11px] leading-none ${m.cls}`}>{m.label}</span>;
}

/** 键帽：等宽 + 1px 边 + 2px 下沿 */
export function Kbd({ children }: { children: ReactNode }) {
  return (
    <kbd className="inline-flex h-5 min-w-5 items-center justify-center rounded-sm border border-border border-b-2 bg-surface-raised px-1.5 font-mono text-[11px] leading-[18px] text-muted">
      {children}
    </kbd>
  );
}

type BtnVariant = "default" | "primary" | "danger" | "ghost" | "warn";
/** 按钮：紧凑 32px（sm=26px）；主色只给一个主操作 */
export function Btn({
  variant = "default",
  sm = false,
  disabled = false,
  className = "",
  children,
  title,
}: {
  variant?: BtnVariant;
  sm?: boolean;
  disabled?: boolean;
  className?: string;
  children: ReactNode;
  title?: string;
}) {
  const v: Record<BtnVariant, string> = {
    default: "border-border text-surface-foreground hover:bg-surface-raised",
    primary: "border-primary bg-primary text-primary-foreground hover:bg-primary-hover",
    danger: "border-danger/60 text-danger hover:bg-danger/10",
    ghost: "border-transparent text-muted hover:text-surface-foreground",
    warn: "border-warn/55 text-warn hover:bg-warn/10",
  };
  return (
    <button
      type="button"
      disabled={disabled}
      title={title}
      className={`inline-flex flex-none items-center justify-center gap-1.5 rounded-md border font-medium transition-colors disabled:cursor-not-allowed disabled:border-surface-active disabled:text-muted-dim ${
        sm ? "h-[26px] px-2 text-[12px]" : "h-8 px-3 text-[13px]"
      } ${v[variant]} ${className}`}
    >
      {children}
    </button>
  );
}

/** 图标钮（28px 方） */
export function IconBtn({ icon, title, className = "" }: { icon: string; title: string; className?: string }) {
  return (
    <button
      type="button"
      title={title}
      className={`flex h-7 w-7 flex-none items-center justify-center rounded-md text-muted transition-colors hover:bg-surface-raised hover:text-surface-foreground ${className}`}
    >
      <span className={`${icon} size-4`} />
    </button>
  );
}

type Tone = "plain" | "info" | "warn" | "danger";
/** 会话内/全局提示条：贴视图头下，发丝线下沿 + 8% 底色 */
export function Bar({ tone = "plain", icon, children, actions }: { tone?: Tone; icon?: string; children: ReactNode; actions?: ReactNode }) {
  const t: Record<Tone, string> = {
    plain: "border-border bg-surface-raised text-muted",
    info: "border-primary/50 bg-primary/10 text-primary-soft",
    warn: "border-warn/35 bg-warn/8 text-warn",
    danger: "border-danger/40 bg-danger/8 text-danger",
  };
  return (
    <div className={`flex h-8 flex-none items-center gap-2 border-b px-4 text-[12px] ${t[tone]}`}>
      {icon ? <span className={`${icon} size-3.5 flex-none`} /> : null}
      <span className="min-w-0 flex-1 truncate">{children}</span>
      {actions ? <span className="flex flex-none items-center gap-1.5">{actions}</span> : null}
    </div>
  );
}

/** 视图头（44px）：标题下沉到各视图 */
export function ViewHead({ children }: { children: ReactNode }) {
  return <div className="flex h-11 flex-none items-center gap-2.5 border-b border-border px-4">{children}</div>;
}

/** 弹层骨架：raised + 1px 边 + 12px 圆角 + shadow-lg（唯一允许大阴影处）+ 遮罩 */
export function Dialog({
  width,
  title,
  children,
  footer,
  onClose,
}: {
  width: number;
  title: ReactNode;
  children: ReactNode;
  footer?: ReactNode;
  onClose?: () => void;
}) {
  return (
    <div className="absolute inset-0 z-20 flex items-center justify-center bg-black/55">
      <div className="flex max-h-[84%] flex-col overflow-hidden rounded-xl border border-border bg-surface-raised shadow-lg" style={{ width }}>
        <div className="flex h-11 flex-none items-center gap-2 border-b border-border px-4 text-[13px] font-semibold">
          <span className="min-w-0 flex-1 truncate">{title}</span>
          {onClose ? (
            <button type="button" onClick={onClose} className="flex h-6 w-6 items-center justify-center rounded text-muted hover:text-surface-foreground" title="关闭">
              <span className="icon-[lucide--x] size-4" />
            </button>
          ) : null}
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto px-4 py-3">{children}</div>
        {footer ? <div className="flex h-12 flex-none items-center justify-end gap-2 border-t border-border px-4">{footer}</div> : null}
      </div>
    </div>
  );
}

/** 等宽 11px 元信息 */
export function Mono({ children, className = "" }: { children: ReactNode; className?: string }) {
  return <span className={`font-mono text-[11px] text-muted-dim ${className}`}>{children}</span>;
}

/** 工具调用头行（38px 等宽：名称 / 参数 / 时长） */
export function ToolRow({
  state,
  name,
  args,
  dur,
  output,
}: {
  state: "done" | "running";
  name: string;
  args: string;
  dur: string;
  output?: string[];
}) {
  return (
    <div className="mb-2 overflow-hidden rounded-lg border border-border bg-surface-raised">
      <div className="flex h-[38px] items-center gap-2 px-3 font-mono text-[12px]">
        {state === "done" ? (
          <span className="font-semibold text-ok">✓</span>
        ) : (
          <span className="size-3 flex-none animate-spin rounded-full border-2 border-border-strong border-t-accent" />
        )}
        <span className="font-semibold text-surface-foreground">{name}</span>
        <span className="min-w-0 flex-1 truncate text-muted">{args}</span>
        <span className="flex-none text-[11px] text-muted-dim">{dur}</span>
      </div>
      {output ? (
        <div className="border-t border-border px-3 py-2 font-mono text-[12px] leading-relaxed text-muted">
          {output.map((l, i) => (
            <div key={i} className="whitespace-pre">
              {l}
            </div>
          ))}
        </div>
      ) : null}
    </div>
  );
}

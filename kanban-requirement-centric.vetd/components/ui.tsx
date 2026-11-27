// 共享词汇：阶段轨道 / 会话缝条 / 行体系 / 等宽元信息 / 键帽 / 弹层
import type { ReactNode } from "react";
import { CLI, STAGES, type Cli, type Stage, type Status } from "./data";

export const MONO = "font-mono tabular-nums";

/** 阶段色（轨道 / 点） */
export function stageColor(stage: Stage): string {
  return STAGES.find((s) => s.key === stage)!.color;
}

/** 阶段轨道：2px 竖条，贯穿列表行、时间线头、抽屉标题 */
export function StageRail({ stage, className = "" }: { stage: Stage; className?: string }) {
  return <span className={`block w-0.5 flex-none self-stretch ${className}`} style={{ background: stageColor(stage) }} />;
}

/** 阶段进度：五段小刻度，走到当前阶段为止亮 */
export function StageTicks({ stage }: { stage: Stage }) {
  const ix = STAGES.findIndex((s) => s.key === stage);
  return (
    <span className="flex items-center gap-px">
      {STAGES.map((s, i) => (
        <span key={s.key} className="block h-1 w-2 rounded-[1px]" style={{ background: i <= ix ? s.color : "var(--color-seam-2)" }} />
      ))}
    </span>
  );
}

/** 会话状态点：运行 = 苔绿实心带脉动 / 等待 = 琥珀 / 断开 = 空心灰 / 空闲 = 灰点 */
export function StatusDot({ status }: { status: Status }) {
  if (status === "running") return <span className="size-1.5 flex-none rounded-full bg-moss animate-pulse" />;
  if (status === "waiting") return <span className="size-1.5 flex-none rounded-full bg-amber" />;
  if (status === "disconnected") return <span className="size-1.5 flex-none rounded-full border border-ink-3" />;
  return <span className="size-1.5 flex-none rounded-full bg-ink-3" />;
}

/** 会话缝条：时间线每个会话块的 1px 左竖条（CLI 色） */
export function SessionGutter({ cli }: { cli: Cli }) {
  return <span className="absolute inset-y-0 left-0 w-px" style={{ background: CLI[cli].color, opacity: 0.7 }} />;
}

/** 键帽 */
export function Kbd({ children }: { children: ReactNode }) {
  return <kbd className={`inline-flex h-[18px] min-w-[18px] items-center justify-center rounded-xs border border-seam-2 bg-raised px-1 ${MONO} text-[11px] leading-none text-ink-2`}>{children}</kbd>;
}

type Tone = "idle" | "primary" | "warn" | "danger" | "moss";
/** 按钮：28px；主色只用中性亮灰填充（选中/提交），不用彩色 */
export function Btn({ tone = "idle", children, className = "", disabled, title }: { tone?: Tone; children: ReactNode; className?: string; disabled?: boolean; title?: string }) {
  const t: Record<Tone, string> = {
    idle: "border-seam-2 text-ink-2 hover:bg-hover hover:text-ink",
    primary: "border-ink bg-ink text-ground hover:bg-ink-2",
    warn: "border-amber/50 text-amber hover:bg-amber/10",
    danger: "border-rose/50 text-rose hover:bg-rose/10",
    moss: "border-moss/50 text-moss hover:bg-moss/10",
  };
  return (
    <button type="button" disabled={disabled} title={title} className={`inline-flex h-7 flex-none items-center gap-1.5 rounded-sm border px-2.5 text-[12px] font-medium transition-colors disabled:cursor-not-allowed disabled:border-seam disabled:text-ink-3 ${t[tone]} ${className}`}>
      {children}
    </button>
  );
}

/** 图标钮 24px */
export function IconBtn({ icon, title }: { icon: string; title: string }) {
  return (
    <button type="button" title={title} className="flex size-6 items-center justify-center rounded-xs text-ink-3 transition-colors hover:bg-hover hover:text-ink">
      <span className={`${icon} size-3.5`} />
    </button>
  );
}

/** 区块小标：12px 灰、句首大写，无大写追踪 */
export function Label({ children, right }: { children: ReactNode; right?: ReactNode }) {
  return (
    <div className="flex h-6 items-center gap-2 px-3 text-[12px] text-ink-3">
      <span className="min-w-0 flex-1 truncate">{children}</span>
      {right}
    </div>
  );
}

/** 弹层：raised + 1px 缝 + 8px 圆角 + 浮层阴影（唯一允许阴影处） */
export function Dialog({ width, title, children, footer }: { width: number; title: ReactNode; children: ReactNode; footer?: ReactNode }) {
  return (
    <div className="absolute inset-0 z-20 flex items-center justify-center bg-ground/70">
      <div className="flex max-h-[86%] flex-col overflow-hidden rounded-lg border border-seam-2 bg-panel shadow-float" style={{ width }}>
        <div className="flex h-10 flex-none items-center gap-2 border-b border-seam px-4 font-display text-[13px] font-semibold text-ink">
          <span className="min-w-0 flex-1 truncate">{title}</span>
          <IconBtn icon="icon-[lucide--x]" title="关闭" />
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto p-4">{children}</div>
        {footer ? <div className="flex h-11 flex-none items-center justify-end gap-1.5 border-t border-seam px-4">{footer}</div> : null}
      </div>
    </div>
  );
}

/** 工具行：无框、等宽、一行 28px；展开后输出块带缝 */
export function ToolLine({ name, args, dur, running, out }: { name: string; args: string; dur: string; running?: boolean; out?: string[] }) {
  return (
    <div className="py-0.5">
      <div className={`flex h-7 items-center gap-2 ${MONO} text-[12px]`}>
        {running ? <span className="size-3 flex-none animate-spin rounded-full border border-seam-2 border-t-moss" /> : <span className="text-moss">✓</span>}
        <span className="text-ink">{name}</span>
        <span className="min-w-0 flex-1 truncate text-ink-3">{args}</span>
        <span className="flex-none text-[11px] text-ink-3">{dur}</span>
      </div>
      {out ? (
        <div className={`mb-1 ml-5 border-l border-seam-2 pl-3 ${MONO} text-[12px] leading-[1.6] text-ink-2`}>
          {out.map((l, i) => (
            <div key={i} className="whitespace-pre">
              {l}
            </div>
          ))}
        </div>
      ) : null}
    </div>
  );
}

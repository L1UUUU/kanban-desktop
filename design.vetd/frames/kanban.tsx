// 看板：五列（未开始/Design/Implement/PR/Retro）开放式列（列头 + 发丝线）；卡片 raised + 1px 边 + 6px 圆角；点卡片 → 详情
export const frame = { width: 1440, height: 900, title: "看板" };

import { Link } from "react-router";
import { BOARD, STAGES } from "../components/data";
import { Btn, ViewHead } from "../components/ui";

const DOT: Record<(typeof STAGES)[number], string> = {
  未开始: "bg-muted-dim",
  Design: "bg-primary",
  Implement: "bg-ok",
  PR: "bg-opencode",
  Retro: "bg-pty",
};

export default function Kanban() {
  const total = STAGES.reduce((n, k) => n + BOARD[k].length, 0);
  return (
    <div className="flex h-full flex-col">
      <ViewHead>
        <h2 className="text-[14px] font-semibold tracking-tight">看板</h2>
        <span className="font-mono text-[11px] text-muted-dim">{total} 需求</span>
        <span className="flex-1" />
        <Btn sm variant="ghost">
          <span className="icon-[lucide--rotate-cw] size-3.5" />
          刷新
        </Btn>
      </ViewHead>
      <div className="grid min-h-0 flex-1 grid-cols-5 gap-0 overflow-hidden">
        {STAGES.map((stage) => (
          <section key={stage} className="flex min-w-0 flex-col border-r border-border last:border-r-0">
            {/* 列头：色点 + 列名 + 计数 + 新建；下沿发丝线 */}
            <div className="flex h-9 flex-none items-center gap-2 border-b border-border px-3">
              <span className={`size-2 flex-none rounded-full ${DOT[stage]}`} />
              <h3 className="text-[12px] font-medium text-surface-foreground">{stage}</h3>
              <span className="font-mono text-[11px] text-muted-dim">{BOARD[stage].length}</span>
              {stage === "未开始" ? (
                <button type="button" title="新建需求" className="ml-auto flex h-5 w-5 items-center justify-center rounded text-muted transition-colors hover:bg-surface-raised hover:text-surface-foreground">
                  <span className="icon-[lucide--plus] size-3.5" />
                </button>
              ) : null}
            </div>
            <div className="flex min-h-0 flex-1 flex-col gap-2 overflow-y-auto p-2">
              {BOARD[stage].map((c) => (
                <Link
                  key={c.id}
                  to="/kanban-detail"
                  className="group relative rounded-md border border-border bg-surface-raised px-2.5 py-2 transition-colors hover:border-primary-hover"
                >
                  <p className="pr-5 text-[13px] leading-snug text-surface-foreground">{c.title}</p>
                  <div className="mt-1 flex flex-wrap items-center gap-1.5 text-[11px] text-muted-dim">
                    <span className="flex items-center gap-1">
                      <span className="icon-[lucide--message-square] size-3" />
                      {c.sessions}
                    </span>
                    {c.uncertain ? (
                      <span className="flex h-[16px] items-center rounded-full border border-warn/55 bg-warn/10 px-1.5 text-warn">待确认</span>
                    ) : null}
                    {c.verified ? <span className="flex h-[16px] items-center rounded-full border border-ok/50 px-1.5 text-ok">verified</span> : null}
                  </div>
                  {c.basis ? <p className="mt-1 truncate font-mono text-[11px] text-muted-dim">{c.basis}</p> : null}
                  <span className="icon-[lucide--pencil] absolute right-2 top-2 hidden size-3.5 text-muted-dim group-hover:block" />
                </Link>
              ))}
            </div>
          </section>
        ))}
      </div>
    </div>
  );
}

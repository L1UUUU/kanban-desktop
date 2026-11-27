// 看板 · 详情：看板 + 右侧 360px 面板（标题 / uncertain 提示条 + 确认 / 五段阶段条 / 关联会话 / 需求经验 / 删除）
export const frame = { width: 1440, height: 900, title: "看板 · 需求详情" };

import { Link } from "react-router";
import { BOARD, CLI, STAGES } from "../components/data";
import { Btn, IconBtn, ViewHead } from "../components/ui";

const ACTIVE_ID = "REQ-019";

function Board() {
  return (
    <div className="grid min-h-0 flex-1 grid-cols-5 overflow-hidden">
      {STAGES.map((stage) => (
        <section key={stage} className="flex min-w-0 flex-col border-r border-border">
          <div className="flex h-9 flex-none items-center gap-2 border-b border-border px-3">
            <h3 className="text-[12px] font-medium">{stage}</h3>
            <span className="font-mono text-[11px] text-muted-dim">{BOARD[stage].length}</span>
          </div>
          <div className="flex min-h-0 flex-1 flex-col gap-2 overflow-y-auto p-2">
            {BOARD[stage].map((c) => (
              <div
                key={c.id}
                className={`rounded-md border bg-surface-raised px-2.5 py-2 ${c.id === ACTIVE_ID ? "border-primary ring-1 ring-primary" : "border-border"}`}
              >
                <p className="text-[13px] leading-snug">{c.title}</p>
                <div className="mt-1 flex items-center gap-1.5 text-[11px] text-muted-dim">
                  <span>{c.sessions} 会话</span>
                  {c.uncertain ? <span className="rounded-full border border-warn/55 px-1.5 text-warn">待确认</span> : null}
                  {c.verified ? <span className="rounded-full border border-ok/50 px-1.5 text-ok">verified</span> : null}
                </div>
              </div>
            ))}
          </div>
        </section>
      ))}
    </div>
  );
}

export default function KanbanDetail() {
  return (
    <div className="flex h-full flex-col">
      <ViewHead>
        <h2 className="text-[14px] font-semibold tracking-tight">看板</h2>
        <span className="text-muted-dim">/</span>
        <span className="truncate text-[13px]">Diff 截断保护的三类上限提示</span>
      </ViewHead>
      <div className="relative flex min-h-0 flex-1">
        <div className="flex min-w-0 flex-1 flex-col">
          <Board />
        </div>
        {/* 右侧 360 面板：压在看板上，左侧发丝线 */}
        <aside className="absolute inset-y-0 right-0 flex w-[360px] flex-col border-l border-border bg-surface shadow-lg">
          <div className="flex h-11 flex-none items-center gap-2 border-b border-border px-3.5">
            <h3 className="min-w-0 flex-1 truncate text-[14px] font-semibold tracking-tight">Diff 截断保护的三类上限提示</h3>
            <IconBtn icon="icon-[lucide--x]" title="关闭详情" />
          </div>
          <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto px-3.5 py-3">
            {/* uncertain 提示条 + 确认按钮 */}
            <div className="flex items-center gap-2 rounded-md border border-warn/40 bg-warn/8 px-2.5 py-2 text-[12px] text-warn">
              <span className="min-w-0 flex-1">阶段由 self_reported 信号（implement-spec · Codex）驱动，尚未经独立验证</span>
              <button type="button" className="h-6 flex-none rounded-md border border-warn/55 px-2 text-[12px] transition-colors hover:bg-warn/10">
                确认当前阶段
              </button>
            </div>
            {/* 五段阶段条 */}
            <section className="flex flex-col gap-2">
              <h4 className="text-[11px] text-muted">阶段（点击修正；立即生效，可被后续有效事件覆盖）</h4>
              <div className="flex gap-1">
                {STAGES.map((s) => (
                  <button
                    key={s}
                    type="button"
                    className={`h-7 flex-1 rounded-md border text-[12px] transition-colors ${s === "Implement" ? "border-primary bg-primary/10 text-surface-foreground" : "border-border text-muted hover:border-primary-hover"}`}
                  >
                    {s}
                  </button>
                ))}
              </div>
              <p className="text-[11px] text-muted-dim">当前依据：implement-spec · Codex · self_reported · 11-26 14:20</p>
            </section>
            {/* 关联会话 */}
            <section className="flex flex-col gap-1.5">
              <h4 className="text-[11px] text-muted">关联会话（1）</h4>
              <div className="flex items-center gap-2 rounded-md border border-border bg-surface-raised px-2.5 py-1.5 text-[12px]">
                <span className="size-1.5 flex-none rounded-full" style={{ background: CLI.codex.color }} />
                <span className="min-w-0 flex-1 truncate">梳理 Diff 视图的截断保护</span>
                <button type="button" className="flex-none rounded-md border border-border px-2 py-0.5 text-[11px] text-muted transition-colors hover:border-primary hover:text-primary-hover">
                  跳转
                </button>
                <button type="button" className="flex-none rounded-md border border-border px-2 py-0.5 text-[11px] text-muted transition-colors hover:border-danger hover:text-danger">
                  解除
                </button>
              </div>
              <div className="flex items-center gap-1.5">
                <button type="button" className="rounded-md border border-border px-2 py-1 text-[12px] text-muted transition-colors hover:border-primary hover:text-primary-hover">
                  ＋ 新建会话（自动关联）
                </button>
                <button type="button" className="truncate rounded-md border border-border px-2 py-1 text-[12px] text-muted-dim transition-colors hover:text-surface-foreground">
                  关联已有会话…
                </button>
              </div>
            </section>
            {/* 需求经验 */}
            <section className="flex flex-col gap-2">
              <h4 className="text-[11px] text-muted">需求经验</h4>
              <button type="button" className="self-start rounded-md border border-primary bg-primary/15 px-2.5 py-1 text-[12px] transition-colors hover:bg-primary/25">
                提取需求经验
              </button>
              <div className="flex flex-col gap-1 rounded-md border border-border px-2.5 py-2 text-[12px]">
                <div className="flex items-center gap-2">
                  <b className="font-medium">批次 7f3a</b>
                  <span className="font-mono text-[11px] text-muted-dim">11-25 16:02</span>
                  <span className="ml-auto rounded-full border border-ok/40 px-2 text-[11px] text-ok">已完成</span>
                </div>
                <p className="text-[11px] text-muted-dim">来源 2 会话 · 缺失 0 · 分段 5 · 模型调用 5 次 · 候选 3 条（待审 1）</p>
              </div>
              <div className="flex flex-col gap-1.5 rounded-md border border-border px-2.5 py-2">
                <p className="text-[12px] leading-snug">Diff 超限时按 maxBytes / maxFiles / maxUntrackedLines 三类分别计数，提示条须标明触发的是哪一类</p>
                <div className="flex flex-wrap items-center gap-1.5 text-[11px] text-muted-dim">
                  <span className="rounded-full border border-border px-2">批次 7f3a</span>
                  <span className="rounded-full border border-primary/40 px-2 text-primary-hover">适用范围：apps/desktop/src/features/diff</span>
                  <span>来源 1 会话</span>
                  <span className="rounded-full border border-warn/40 px-2 text-warn">待审核</span>
                </div>
                <div className="flex gap-1.5">
                  <button type="button" className="rounded-md border border-primary bg-primary/15 px-2 py-0.5 text-[11px] transition-colors hover:bg-primary/25">
                    接受（并存）
                  </button>
                  <button type="button" className="rounded-md border border-border px-2 py-0.5 text-[11px] text-muted transition-colors hover:border-primary hover:text-surface-foreground">
                    编辑后接受
                  </button>
                  <button type="button" className="rounded-md border border-border px-2 py-0.5 text-[11px] text-muted transition-colors hover:border-primary hover:text-surface-foreground">
                    忽略
                  </button>
                </div>
              </div>
            </section>
            {/* 需求信息 + 删除 */}
            <section className="mt-auto flex flex-col gap-2">
              <h4 className="text-[11px] text-muted">需求</h4>
              <p className="font-mono text-[11px] text-muted-dim">REQ-019 · 关联会话 1</p>
              <Link to="/confirm-delete" className="self-start rounded-md border border-danger/50 px-2.5 py-1 text-[12px] text-danger transition-colors hover:bg-danger/10">
                删除需求
              </Link>
            </section>
          </div>
        </aside>
      </div>
    </div>
  );
}

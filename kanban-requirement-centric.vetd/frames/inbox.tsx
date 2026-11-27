// 收件箱：跨需求的待处理事项汇总（待审批 / 待确认阶段 / 待审候选 / 已断开）—— 按紧急度分组，行式
export const frame = { width: 1440, height: 900, title: "收件箱" };

import { Link } from "react-router";
import { CLI, KNOWLEDGE, REQ_ROUTE, REQUIREMENTS } from "../components/data";
import { Btn, Label, StageRail, StatusDot } from "../components/ui";

type Item = { kind: "approval" | "confirm" | "candidate" | "disconnected"; req: string; title: string; meta: string; when: string };

export default function Inbox() {
  const items: Item[] = [];
  for (const r of REQUIREMENTS) {
    const w = r.sessions.find((s) => s.status === "waiting");
    if (w) items.push({ kind: "approval", req: r.id, title: `${CLI[w.cli].name} 请求执行：pnpm opencode models --json`, meta: w.title, when: "已阻塞 2m" });
    if (r.needs === "confirm") items.push({ kind: "confirm", req: r.id, title: `阶段 ${r.stage} 由 self_reported 信号驱动，尚未确认`, meta: r.basis, when: "14:20" });
    const d = r.sessions.find((s) => s.status === "disconnected");
    if (d) items.push({ kind: "disconnected", req: r.id, title: `会话「${d.title}」的 CLI 已退出（CLI_EXIT）`, meta: "缓存消息不替代原生历史", when: "昨天 18:44" });
  }
  for (const k of KNOWLEDGE.filter((x) => x.status === "pending")) {
    items.push({ kind: "candidate", req: k.req, title: k.claim, meta: `${k.id} · 范围 ${k.scope} · 批次 7f3a`, when: "11-25" });
  }
  const order: Item["kind"][] = ["approval", "confirm", "candidate", "disconnected"];
  const groupLabel: Record<Item["kind"], { t: string; c: string }> = {
    approval: { t: "等待你的审批", c: "text-amber" },
    confirm: { t: "待确认阶段", c: "text-amber" },
    candidate: { t: "待审知识候选", c: "text-ink-2" },
    disconnected: { t: "已断开的会话", c: "text-ink-2" },
  };
  return (
    <div className="flex h-full flex-col">
      <div className="flex h-12 flex-none items-center gap-3 border-b border-seam px-6">
        <h2 className="font-display text-[16px] font-semibold">收件箱</h2>
        <span className={`${"font-mono"} text-[12px] text-ink-3`}>{items.length} 项待处理</span>
        <span className="flex-1" />
        <Btn>
          <span className="icon-[lucide--check] size-3" />
          全部标为已读
        </Btn>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto">
        {order.map((kind) => {
          const g = items.filter((i) => i.kind === kind);
          if (g.length === 0) return null;
          const reqOf = (id: string) => REQUIREMENTS.find((r) => r.id === id)!;
          return (
            <section key={kind} className="border-b border-seam last:border-b-0">
              <div className={`flex h-7 items-center gap-2 px-6 text-[12px] ${groupLabel[kind].c}`}>
                {kind === "approval" || kind === "confirm" ? <StatusDot status="waiting" /> : null}
                {groupLabel[kind].t}
                <span className={`${"font-mono"} text-[11px] text-ink-3`}>{g.length}</span>
              </div>
              {g.map((it, i) => (
                <Link key={i} to={REQ_ROUTE[it.req] ?? "/"} className="group flex items-stretch border-t border-seam/60 transition-colors hover:bg-hover">
                  <div className="py-2 pl-6 pr-3">
                    <StageRail stage={reqOf(it.req).stage} />
                  </div>
                  <div className="min-w-0 flex-1 py-2">
                    <div className="flex items-center gap-2">
                      <span className={`${"font-mono"} text-[11px] text-ink-3`}>{it.req}</span>
                      <span className="truncate text-[12.5px] text-ink">{it.title}</span>
                    </div>
                    <div className={`${"font-mono"} mt-0.5 truncate text-[11px] text-ink-3`}>{it.meta}</div>
                  </div>
                  <div className="flex flex-none items-center gap-2 py-2 pr-6">
                    <span className={`${"font-mono"} text-[11px] text-ink-3`}>{it.when}</span>
                    {kind === "approval" ? (
                      <>
                        <Btn tone="moss" className="h-6">允许</Btn>
                        <Btn tone="danger" className="h-6">拒绝</Btn>
                      </>
                    ) : kind === "confirm" ? (
                      <Btn className="h-6">确认阶段</Btn>
                    ) : kind === "candidate" ? (
                      <>
                        <Btn tone="primary" className="h-6">接受</Btn>
                        <Btn className="h-6">忽略</Btn>
                      </>
                    ) : (
                      <Btn className="h-6">恢复</Btn>
                    )}
                    <span className="icon-[lucide--chevron-right] size-3.5 text-ink-3 opacity-0 transition-opacity group-hover:opacity-100" />
                  </div>
                </Link>
              ))}
            </section>
          );
        })}
      </div>
    </div>
  );
}

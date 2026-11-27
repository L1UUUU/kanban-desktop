// 记忆：搜索框 + 已接受知识列表（claim / 范围徽标 / 来源 / 编辑·复制路径·复制内容）+ 需求总结行
export const frame = { width: 1440, height: 900, title: "记忆" };

import { Link } from "react-router";
import { Btn, ViewHead } from "../components/ui";

const KNOWLEDGE = [
  { no: "K-012", claim: "侧栏宽度偏好落盘前必须等 bounds 就绪，否则 clamp 会用临时上限覆盖已存值", scope: "apps/desktop/src/lib", src: 2, status: "已编辑" },
  { no: "K-011", claim: "Diff 截断提示需标明触发上限的类型（maxBytes / maxFiles / maxUntrackedLines）", scope: "apps/desktop/src/features/diff", src: 1, status: "已接受" },
  { no: "K-010", claim: "看板阶段只由 skill 信号或人工修正驱动，聊天文本不直接改阶段", scope: "tracker", src: 3, status: "已接受" },
  { no: "K-009", claim: "PTY 终端不参与需求经验提取（无 skill 信号）", scope: "memory", src: 1, status: "已接受" },
  { no: "K-008", claim: "删除需求保留已接受知识；需求总结与待审候选一并删除", scope: "memory", src: 2, status: "已接受" },
];

const SUMMARIES = [
  { id: "REQ-021", title: "侧栏宽度拖拽与偏好持久化", at: "2026-11-25 17:40" },
  { id: "REQ-017", title: "看板卡片行内重命名", at: "2026-11-22 10:12" },
];

const ghost = "rounded-md border border-border px-2 py-0.5 text-[11px] text-muted transition-colors hover:border-primary hover:text-primary-hover";

export default function Memory() {
  return (
    <div className="flex h-full flex-col">
      <ViewHead>
        <h2 className="text-[14px] font-semibold tracking-tight">记忆</h2>
        <span className="text-[12px] text-muted">kanban-desktop · 项目记忆</span>
        <span className="flex-1" />
        <div className="flex h-8 w-[440px] items-center gap-2 rounded-md border border-border bg-surface-raised px-2.5 text-[13px] transition-colors focus-within:border-primary focus-within:shadow-focus">
          <span className="icon-[lucide--search] size-3.5 text-muted-dim" />
          <input className="min-w-0 flex-1 bg-transparent text-[13px] outline-none placeholder:text-muted-dim" placeholder="搜索已接受知识与需求总结（标题+正文，大小写不敏感）…" />
          <kbd className="rounded-sm border border-border border-b-2 bg-surface px-1 font-mono text-[11px] text-muted">/</kbd>
        </div>
      </ViewHead>
      <div className="min-h-0 flex-1 overflow-y-auto px-6 py-4">
        <div className="mx-auto flex max-w-[920px] flex-col gap-5">
          {/* 已接受知识：行式（发丝线分隔），非卡片 */}
          <section>
            <div className="flex items-center gap-2 pb-2 text-[11px] text-muted">
              已接受知识
              <span className="font-mono text-muted-dim">{KNOWLEDGE.length}</span>
            </div>
            <div className="flex flex-col">
              {KNOWLEDGE.map((k) => (
                <div key={k.no} className="group flex items-start gap-4 border-t border-border py-3 last:border-b">
                  <span className="w-12 flex-none pt-0.5 font-mono text-[11px] text-muted-dim">{k.no}</span>
                  <div className="min-w-0 flex-1">
                    <p className="text-[13px] leading-relaxed">{k.claim}</p>
                    <div className="mt-1.5 flex flex-wrap items-center gap-2 text-[11px] text-muted-dim">
                      <span className="rounded-full border border-primary/40 px-2 py-px text-primary-hover">适用范围：{k.scope}</span>
                      <span>来源 {k.src} 会话</span>
                      <span className={`rounded-full border px-2 py-px ${k.status === "已编辑" ? "border-primary/40 text-primary-hover" : "border-ok/40 text-ok"}`}>{k.status}</span>
                    </div>
                  </div>
                  <div className="flex flex-none items-center gap-1.5 pt-0.5">
                    <button type="button" className={ghost}>
                      编辑
                    </button>
                    <button type="button" className={ghost}>
                      复制路径
                    </button>
                    <button type="button" className={ghost}>
                      复制内容
                    </button>
                  </div>
                </div>
              ))}
            </div>
          </section>
          {/* 需求总结行 */}
          <section>
            <div className="flex items-center gap-2 pb-2 text-[11px] text-muted">
              需求总结
              <span className="font-mono text-muted-dim">{SUMMARIES.length}</span>
            </div>
            <div className="flex flex-col">
              {SUMMARIES.map((s) => (
                <div key={s.id} className="flex items-center gap-3 border-t border-border py-2.5 text-[13px] last:border-b">
                  <span className="font-mono text-[11px] text-muted-dim">{s.id}</span>
                  <span className="truncate">{s.title}</span>
                  <span className="text-[11px] text-muted-dim">更新于 {s.at}</span>
                  <span className="flex-1" />
                  <button type="button" className={ghost}>
                    查看
                  </button>
                  <button type="button" className={ghost}>
                    编辑
                  </button>
                  <button type="button" className={ghost}>
                    复制路径
                  </button>
                </div>
              ))}
            </div>
          </section>
          <Link to="/memory-dialogs" className="self-end">
            <Btn sm variant="ghost">
              对比弹层示例 →
            </Btn>
          </Link>
        </div>
      </div>
    </div>
  );
}

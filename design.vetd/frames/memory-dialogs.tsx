// 记忆 · 两个弹层示例并排：总结对比（人工版 ↔ 新版两栏）+ 候选编辑（可编辑 claim/scope + 只读溯源）；共用一层遮罩
export const frame = { width: 1440, height: 900, title: "记忆 · 弹层" };

import { Btn } from "../components/ui";

const field = "w-full rounded-md border border-border bg-surface px-2.5 py-2 text-[13px] outline-none transition-colors focus:border-primary focus:shadow-focus";

/** 弹层壳：raised + 1px 边 + 12px 圆角 + shadow-lg（唯一允许大阴影处） */
function Shell({ width, title, children }: { width: number; title: string; children: React.ReactNode }) {
  return (
    <div className="flex flex-col overflow-hidden rounded-xl border border-border bg-surface-raised shadow-lg" style={{ width }}>
      <div className="flex h-11 flex-none items-center border-b border-border px-4 text-[13px] font-semibold">
        <span className="min-w-0 flex-1 truncate">{title}</span>
        <span className="icon-[lucide--x] size-4 cursor-pointer text-muted" />
      </div>
      <div className="px-4 py-3">{children}</div>
    </div>
  );
}

export default function MemoryDialogs() {
  return (
    <div className="relative h-full bg-surface">
      {/* 背景压暗的记忆列表轮廓（仅示意层次） */}
      <div className="flex h-11 items-center gap-2.5 border-b border-border px-4 text-[13px]">
        <span className="font-semibold">记忆</span>
        <span className="text-[12px] text-muted">kanban-desktop · 项目记忆</span>
      </div>
      <div className="absolute inset-0 z-10 bg-black/55" />
      <div className="absolute inset-0 z-20 flex items-center justify-center gap-6 px-10">
        {/* 弹层一：总结对比（520） */}
        <Shell width={520} title="总结对比 · 人工版 ↔ 新版（批次 7f3a）">
          <div className="grid grid-cols-2 gap-3">
            <div className="min-h-[240px] rounded-lg border border-dashed border-border p-2.5 text-[12px] leading-relaxed text-muted">
              <span className="mb-1 block text-[11px] text-muted-dim">人工版（当前生效）</span>
              <p>侧栏宽度从 240 改为可拖拽，范围 180–480；偏好写入 localStorage，键名含项目 id。</p>
              <p className="mt-2">（人工补充：缩窄窗口时宽度按视口 40% 钳制，并写回钳制后的值。）</p>
            </div>
            <div className="min-h-[240px] rounded-lg border border-primary/40 p-2.5 text-[12px] leading-relaxed text-muted">
              <span className="mb-1 block text-[11px] text-muted-dim">新版（待处置）</span>
              <p>侧栏宽度可拖拽，范围 180–480。落盘前需等 bounds 就绪；读取阶段只校验数值合法性，钳制推迟到首次 layout effect。</p>
              <p className="mt-2">视口缩小时按 40% 钳制，钳制结果不写回存储。</p>
            </div>
          </div>
          <div className="mt-4 flex justify-end gap-2">
            <Btn sm>关闭</Btn>
            <Btn sm variant="primary">
              采纳新版
            </Btn>
            <Btn sm>保留人工版</Btn>
          </div>
        </Shell>

        {/* 弹层二：候选编辑（420） */}
        <Shell width={420} title="编辑知识候选">
          <div className="flex flex-col gap-3">
            <label className="flex flex-col gap-1 text-[11px] text-muted">
              知识内容（claim）— 可编辑
              <textarea rows={3} className={`${field} resize-y`} defaultValue="Diff 超限时按 maxBytes / maxFiles / maxUntrackedLines 三类分别计数，提示条须标明触发的是哪一类" />
            </label>
            <label className="flex flex-col gap-1 text-[11px] text-muted">
              适用范围（scope）— 可编辑
              <input className={field} defaultValue="apps/desktop/src/features/diff" />
            </label>
            <div className="rounded-lg border border-dashed border-border px-2.5 py-2 text-[11px] leading-relaxed text-muted-dim">
              溯源信息（只读，保证可追溯）：
              <br />
              来源会话：Codex · 9c1e42
              <br />
              证据摘录：「已有 truncated 提示条，但没有说明是哪一类上限触发的」
              <br />
              批次：7f3a · 候选编号 2
            </div>
            <div className="flex justify-end gap-2">
              <Btn sm>取消</Btn>
              <Btn sm variant="primary">
                保存（标记为已编辑）
              </Btn>
            </div>
          </div>
        </Shell>
      </div>
    </div>
  );
}

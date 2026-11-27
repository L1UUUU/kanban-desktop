// 设置弹层（560）：日志两动作、自动归档开关 + 天数、已归档会话按项目分组（一组展开）
export const frame = { width: 1440, height: 900, title: "设置" };

import { CLI } from "../components/data";
import { Btn, Dialog } from "../components/ui";

const GROUPS = [
  { name: "kanban-desktop", open: true, items: [
    { cli: "claude" as const, title: "看板详情面板的阶段条键盘导航", last: "2026-09-28 21:10", archived: "2026-11-02 09:00" },
    { cli: "codex" as const, title: "补 Modal 焦点陷阱的 e2e", last: "2026-09-12 15:44", archived: "2026-10-20 09:00" },
  ] },
  { name: "dotfiles", open: false, items: [{ cli: "claude" as const, title: "alias 整理", last: "2026-08-30 11:02", archived: "2026-10-01 09:00" }] },
];

export default function Settings() {
  return (
    <div className="relative h-full">
      <Dialog
        width={560}
        title="设置"
        onClose={() => undefined}
        footer={
          <Btn sm variant="primary">
            完成
          </Btn>
        }
      >
        {/* 日志 */}
        <section className="border-b border-border py-2">
          <div className="mb-2 text-[12px] text-muted">日志</div>
          <div className="flex items-center gap-2">
            <Btn sm>打开日志文件</Btn>
            <Btn sm>复制日志文件路径</Btn>
          </div>
        </section>
        {/* 会话自动归档 */}
        <section className="border-b border-border py-2">
          <div className="mb-2 text-[12px] text-muted">会话自动归档</div>
          <div className="flex items-center gap-2.5 text-[13px]">
            <button type="button" role="switch" aria-checked className="relative h-5 w-9 flex-none rounded-full bg-primary transition-colors">
              <span className="absolute left-[18px] top-0.5 size-4 rounded-full bg-surface-foreground" />
            </button>
            <span>超过</span>
            <input className="h-7 w-16 rounded-md border border-border bg-surface px-2 text-[13px] outline-none focus:border-primary" defaultValue="30" />
            <span>天未活跃的会话自动归档</span>
          </div>
          <p className="mt-1.5 text-[11px] leading-relaxed text-muted-dim">
            默认关闭；启动时与修改设置时扫描。跳过正在运行 / 等待审批 / 进程仍存活的会话（含空闲终端）；已归档会话不计入。取消归档会重置活跃时间。
          </p>
          <p className="mt-1 text-[11px] text-muted-dim">上次扫描：归档 1 条会话。</p>
        </section>
        {/* 已归档会话 */}
        <section className="py-2">
          <div className="mb-2 text-[12px] text-muted">已归档会话（按项目分组）</div>
          <div className="flex flex-col gap-2">
            {GROUPS.map((g) => (
              <div key={g.name} className="overflow-hidden rounded-lg border border-border">
                <button type="button" className="flex h-8 w-full items-center gap-2 bg-surface-hover px-3 text-left text-[12px] transition-colors hover:bg-surface-active">
                  <span className={`icon-[lucide--chevron-right] size-3.5 text-muted-dim transition-transform ${g.open ? "rotate-90" : ""}`} />
                  <span className="icon-[lucide--folder] size-3.5 text-muted" />
                  <span>{g.name}</span>
                  <span className="ml-auto font-mono text-[11px] text-muted-dim">{g.items.length} 条</span>
                </button>
                {g.open
                  ? g.items.map((it) => (
                      <div key={it.title} className="flex items-center gap-2 border-t border-border px-3 py-2 text-[12px]">
                        <span className="size-1.5 flex-none rounded-full" style={{ background: CLI[it.cli].color }} />
                        <span className="min-w-0 truncate">{it.title}</span>
                        <span className="min-w-0 flex-1 truncate text-[11px] text-muted-dim">
                          {CLI[it.cli].name} · 最后活跃 {it.last} · 归档于 {it.archived}
                        </span>
                        <button type="button" className="rounded-md border border-border px-2 py-0.5 text-[11px] text-muted transition-colors hover:border-primary hover:text-primary-hover">
                          取消归档
                        </button>
                        <button type="button" className="rounded-md border border-border px-2 py-0.5 text-[11px] text-muted transition-colors hover:border-danger hover:text-danger">
                          删除
                        </button>
                      </div>
                    ))
                  : null}
              </div>
            ))}
          </div>
        </section>
      </Dialog>
    </div>
  );
}

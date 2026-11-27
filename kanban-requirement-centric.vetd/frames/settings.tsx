// 设置弹层 560：日志两动作 / 自动归档开关 + 天数 / 已归档会话按项目分组（一组展开）
export const frame = { width: 1440, height: 900, title: "设置" };

import { CLI, REQUIREMENTS } from "../components/data";
import { Btn, Dialog } from "../components/ui";

const GROUPS = [
  { name: "kanban-desktop", open: true, items: [
    { cli: "claude" as const, title: "看板详情面板的阶段条键盘导航", meta: "最后活跃 09-28 21:10 · 归档于 11-02" },
    { cli: "codex" as const, title: "补 Modal 焦点陷阱的 e2e", meta: "最后活跃 09-12 15:44 · 归档于 10-20" },
  ] },
  { name: "dotfiles", open: false, items: [{ cli: "claude" as const, title: "alias 整理", meta: "最后活跃 08-30 · 归档于 10-01" }] },
];

export default function Settings() {
  const r = REQUIREMENTS[0];
  return (
    <div className="relative flex h-full flex-col">
      {/* 背后的工作区轮廓 */}
      <div className="flex h-9 flex-none items-center border-b border-seam px-4 text-[13px] text-ink-2">{r.title}</div>
      <div className="flex-1" />
      <Dialog
        width={560}
        title="设置"
        footer={<Btn tone="primary">完成</Btn>}
      >
        <section className="flex items-center gap-4 border-b border-seam py-2.5">
          <div className="w-40 flex-none text-[12.5px] text-ink">日志</div>
          <div className="flex items-center gap-1.5">
            <Btn>打开日志文件</Btn>
            <Btn>复制日志文件路径</Btn>
          </div>
        </section>
        <section className="flex items-start gap-4 border-b border-seam py-2.5">
          <div className="w-40 flex-none text-[12.5px] text-ink">会话自动归档</div>
          <div className="min-w-0 flex-1">
            <div className="flex items-center gap-2 text-[12.5px] text-ink-2">
              <button type="button" role="switch" aria-checked className="relative h-4 w-7 flex-none rounded-full bg-moss">
                <span className="absolute right-0.5 top-0.5 size-3 rounded-full bg-ground" />
              </button>
              超过
              <input className={`${"font-mono"} h-6 w-12 rounded-xs border border-seam-2 bg-ground px-1.5 text-[12px] text-ink outline-none focus:border-ink-3`} defaultValue="30" />
              天未活跃的会话自动归档
            </div>
            <p className="mt-1 text-[11px] leading-relaxed text-ink-3">
              启动时与修改设置时扫描。跳过正在运行 / 等待审批 / 进程仍存活的会话（含空闲终端）；已归档会话不计入。
            </p>
          </div>
        </section>
        <section className="flex items-start gap-4 py-2.5">
          <div className="w-40 flex-none text-[12.5px] text-ink">
            已归档会话
            <div className={`${"font-mono"} mt-0.5 text-[11px] text-ink-3`}>按项目分组</div>
          </div>
          <div className="flex min-w-0 flex-1 flex-col gap-1.5">
            {GROUPS.map((g) => (
              <div key={g.name} className="overflow-hidden rounded-sm border border-seam-2">
                <button type="button" className="flex h-7 w-full items-center gap-2 bg-raised px-2 text-left text-[12px] text-ink-2 hover:text-ink">
                  <span className={`icon-[lucide--chevron-right] size-3 text-ink-3 ${g.open ? "rotate-90" : ""}`} />
                  <span className="icon-[lucide--folder] size-3 text-ink-3" />
                  {g.name}
                  <span className={`${"font-mono"} ml-auto text-[11px] text-ink-3`}>{g.items.length}</span>
                </button>
                {g.open
                  ? g.items.map((it) => (
                      <div key={it.title} className="flex items-center gap-2 border-t border-seam px-2 py-1.5 text-[12px]">
                        <span className="size-1.5 flex-none rounded-full" style={{ background: CLI[it.cli].color }} />
                        <span className="min-w-0 flex-1 truncate text-ink-2">{it.title}</span>
                        <span className={`${"font-mono"} truncate text-[10.5px] text-ink-3`}>{it.meta}</span>
                        <Btn className="h-5 px-1.5 text-[11px]">取消归档</Btn>
                        <Btn tone="danger" className="h-5 px-1.5 text-[11px]">删除</Btn>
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

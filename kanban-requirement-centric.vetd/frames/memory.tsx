// 记忆：按需求聚合的知识（非扁平列表）—— 左：需求分组与计数；右：选中需求的知识行 + 来源会话
export const frame = { width: 1440, height: 900, title: "记忆" };

import { Link } from "react-router";
import { CLI, KNOWLEDGE, REQUIREMENTS } from "../components/data";
import { Btn, Label, StageRail } from "../components/ui";

export default function Memory() {
  const groups = REQUIREMENTS.filter((r) => KNOWLEDGE.some((k) => k.req === r.id));
  const sel = "REQ-021";
  const rows = KNOWLEDGE.filter((k) => k.req === sel);
  const r = REQUIREMENTS.find((x) => x.id === sel)!;
  const src = r.sessions[0];
  return (
    <div className="flex h-full flex-col">
      <div className="flex h-12 flex-none items-center gap-3 border-b border-seam px-6">
        <h2 className="font-display text-[16px] font-semibold">记忆</h2>
        <span className="text-[12px] text-ink-3">kanban-desktop · 按需求聚合</span>
        <span className="flex-1" />
        <div className="flex h-7 w-[300px] items-center gap-2 rounded-sm border border-seam-2 bg-panel px-2 text-[12px] text-ink-3">
          <span className="icon-[lucide--search] size-3" />
          搜索知识…
        </div>
      </div>
      <div className="flex min-h-0 flex-1">
        {/* 左：需求分组 240 */}
        <aside className="flex w-[240px] flex-none flex-col overflow-y-auto border-r border-seam py-2">
          <Label right={<span className={`${"font-mono"} text-[11px]`}>{KNOWLEDGE.length}</span>}>知识</Label>
          {groups.map((g) => {
            const n = KNOWLEDGE.filter((k) => k.req === g.id).length;
            const on = g.id === sel;
            return (
              <Link key={g.id} to="/memory" className={`flex items-stretch ${on ? "bg-active" : "hover:bg-hover"}`}>
                <div className="py-1.5 pl-4 pr-2">
                  <StageRail stage={g.stage} />
                </div>
                <div className="min-w-0 flex-1 py-1.5 pr-2">
                  <div className={`${"font-mono"} text-[10.5px] ${on ? "text-ink-2" : "text-ink-3"}`}>{g.id}</div>
                  <div className={`truncate text-[12px] ${on ? "text-ink" : "text-ink-2"}`}>{g.title}</div>
                </div>
                <span className={`${"font-mono"} py-1.5 pr-3 text-[11px] text-ink-3`}>{n}</span>
              </Link>
            );
          })}
          <Label right={<span className={`${"font-mono"} text-[11px]`}>3</span>}>需求总结</Label>
          <div className="px-4 text-[12px] text-ink-2">
            <div className="py-0.5">REQ-021 · 侧栏宽度…</div>
            <div className="py-0.5">REQ-017 · 看板卡片行内…</div>
            <div className="py-0.5">REQ-014 · 记忆候选的冲突…</div>
          </div>
        </aside>
        {/* 右：选中需求的知识 */}
        <div className="min-w-0 flex-1 overflow-y-auto">
          <div className="flex h-10 flex-none items-center gap-2 border-b border-seam px-5">
            <span className={`${"font-mono"} text-[11px] text-ink-3`}>{r.id}</span>
            <span className="truncate text-[13px] text-ink">{r.title}</span>
            <span className="flex-1" />
            <Btn className="h-6">
              <span className="icon-[lucide--sparkles] size-3" />
              提取需求经验
            </Btn>
          </div>
          <div className="px-5 py-3">
            <div className="flex items-center gap-2 text-[11px] text-ink-3">
              <span className="icon-[lucide--git-branch] size-3" />
              来源会话
              <span className="size-1.5 rounded-full" style={{ background: CLI[src.cli].color }} />
              <span className="text-ink-2">{src.title}</span>
              <span className={`${"font-mono"}`}>· {src.model}</span>
            </div>
            <div className="mt-3 flex flex-col">
              {rows.map((k) => (
                <div key={k.id} className="group flex items-start gap-4 border-t border-seam py-2.5 last:border-b">
                  <span className={`${"font-mono"} w-10 flex-none pt-0.5 text-[11px] text-ink-3`}>{k.id}</span>
                  <div className="min-w-0 flex-1">
                    <p className="text-[12.5px] leading-[1.55] text-ink">{k.claim}</p>
                    <div className={`${"font-mono"} mt-1 flex items-center gap-2 text-[10.5px] text-ink-3`}>
                      <span>范围 {k.scope}</span>
                      <span>来源 {k.from} 会话</span>
                      <span className={k.status === "edited" ? "text-sky" : k.status === "pending" ? "text-amber" : "text-moss"}>{k.status === "edited" ? "已编辑" : k.status === "pending" ? "待审" : "已接受"}</span>
                    </div>
                  </div>
                  <div className="flex flex-none items-center gap-1 pt-0.5 opacity-0 transition-opacity group-hover:opacity-100">
                    <Btn className="h-5 px-1.5 text-[11px]">编辑</Btn>
                    <Btn className="h-5 px-1.5 text-[11px]">复制路径</Btn>
                    <Btn className="h-5 px-1.5 text-[11px]">复制内容</Btn>
                  </div>
                </div>
              ))}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}

// 工作区 · 详情抽屉展开：时间线收窄 + 右侧 320 抽屉（阶段 / 会话 / 需求经验 / 变更文件含展开 hunk）
export const frame = { width: 1440, height: 900, title: "工作区 · 详情抽屉" };

import { Link } from "react-router";
import { ACTIVE, CHANGES, CLI, HUNK, KNOWLEDGE, REQUIREMENTS, STAGES, TIMELINE } from "../components/data";
import { Btn, Label, StageTicks } from "../components/ui";
import { Composer, ReqHead, Timeline } from "../components/workspace";

export default function WorkspaceDrawer() {
  const r = REQUIREMENTS.find((x) => x.id === ACTIVE)!;
  const stage = STAGES.find((s) => s.key === r.stage)!;
  const pending = KNOWLEDGE.filter((k) => k.req === r.id && k.status === "pending");
  return (
    <div className="flex h-full flex-col">
      <ReqHead r={r} drawer />
      <div className="relative flex min-h-0 flex-1">
        {/* 时间线：收窄，内容仍 820 列 */}
        <div className="flex min-w-0 flex-1 flex-col">
          <div className="min-h-0 flex-1 overflow-y-auto pb-4 pt-3">
            <div className="mx-auto w-full max-w-[780px] px-6">
              <Timeline events={TIMELINE} />
            </div>
          </div>
          <Composer mode="running" model="gpt-5.6-luna" />
        </div>
        {/* 抽屉 320：左 2px 阶段轨道 + 缝 */}
        <aside className="flex w-[320px] flex-none flex-col overflow-hidden border-l border-seam bg-panel">
          <span className="h-0.5 w-full flex-none" style={{ background: stage.color }} />
          <div className="flex h-9 flex-none items-center gap-2 border-b border-seam px-3">
            <span className="text-[12px] font-medium text-ink">详情</span>
            <span className={`${"font-mono"} text-[11px] text-ink-3`}>{r.id}</span>
            <span className="flex-1" />
            <Btn className="h-6">
              <span className="icon-[lucide--panel-right] size-3" />
              收起
            </Btn>
          </div>
          <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto p-3">
            {/* 阶段 */}
            <section>
              <Label right={<span className={`${"font-mono"} text-[11px] text-ink-3`}>可修正</span>}>阶段</Label>
              <div className="flex items-stretch gap-px rounded-sm border border-seam-2">
                {STAGES.map((s) => (
                  <button key={s.key} type="button" className={`flex h-7 flex-1 items-center justify-center text-[11px] transition-colors ${s.key === r.stage ? "bg-active text-ink" : "text-ink-3 hover:text-ink"}`}>
                    {s.label}
                  </button>
                ))}
              </div>
              <div className="mt-1.5 flex items-center gap-2">
                <StageTicks stage={r.stage} />
                <span className={`${"font-mono"} truncate text-[11px] text-ink-3`}>{r.basis}</span>
              </div>
              <div className="mt-2 flex items-center gap-2 rounded-sm border border-amber/40 bg-amber/6 px-2 py-1.5 text-[11.5px] text-amber">
                <span className="min-w-0 flex-1">阶段由 self_reported 信号驱动，尚未经独立验证</span>
                <Btn tone="warn" className="h-6">
                  确认当前阶段
                </Btn>
              </div>
            </section>
            {/* 会话 */}
            <section>
              <Label right={<Btn className="h-5 px-1.5 text-[11px]">＋ 关联</Btn>}>会话 {r.sessions.length}</Label>
              {r.sessions.map((s) => (
                <div key={s.id} className="relative flex h-7 items-center gap-2 rounded-xs bg-raised pl-2.5 pr-1 text-[12px]">
                  <span className="absolute inset-y-0 left-0 w-px" style={{ background: CLI[s.cli].color, opacity: 0.7 }} />
                  <span className="min-w-0 flex-1 truncate text-ink">{s.title}</span>
                  <span className={`${"font-mono"} text-[10.5px] text-ink-3`}>{s.model}</span>
                  <Btn className="h-5 px-1.5 text-[11px]">跳转</Btn>
                  <Btn className="h-5 px-1.5 text-[11px]">解除</Btn>
                </div>
              ))}
            </section>
            {/* 需求经验 */}
            <section>
              <Label right={<Btn tone="primary" className="h-5 px-1.5 text-[11px]">提取</Btn>}>需求经验</Label>
              <div className={`${"font-mono"} mt-1 flex items-center gap-3 overflow-hidden whitespace-nowrap px-0.5 text-[11px] text-ink-3`}>
                <span className="flex-none">批次 7f3a · 11-25</span>
                <span className="flex-none text-moss">已完成</span>
                <span className="truncate">来源 1 · 分段 3 · 调用 3</span>
              </div>
              {pending.map((k) => (
                <div key={k.id} className="mt-1.5 rounded-sm border border-seam-2 p-2">
                  <p className="text-[12px] leading-[1.5] text-ink">{k.claim}</p>
                  <div className={`${"font-mono"} mt-1 flex items-center gap-2 text-[10.5px] text-ink-3`}>
                    <span>{k.id}</span>
                    <span className="text-amber">待审</span>
                    <span>范围 {k.scope}</span>
                  </div>
                  <div className="mt-1.5 flex gap-1">
                    <Btn tone="primary" className="h-5 px-1.5 text-[11px]">接受</Btn>
                    <Btn className="h-5 px-1.5 text-[11px]">编辑</Btn>
                    <Btn className="h-5 px-1.5 text-[11px]">忽略</Btn>
                  </div>
                </div>
              ))}
            </section>
            {/* 变更文件 */}
            <section>
              <Label right={<span className={`${"font-mono"} text-[11px] text-ink-3`}>+99 −15</span>}>变更 · 未提交</Label>
              <div className="overflow-hidden rounded-sm border border-seam-2">
                {CHANGES.map((f) => (
                  <div key={f.path} className="border-b border-seam last:border-b-0">
                    <div className={`flex h-7 items-center gap-2 px-2 ${"font-mono"} text-[11px]`}>
                      <span className={`icon-[lucide--chevron-right] size-3 text-ink-3 ${f.open ? "rotate-90" : ""}`} />
                      <span className={{ M: "text-sky", A: "text-moss" }[f.type]}>{f.type}</span>
                      <span className="min-w-0 flex-1 truncate text-ink-2">{f.path}</span>
                      <span className="text-moss">+{f.adds}</span>
                      {f.dels > 0 ? <span className="text-rose">−{f.dels}</span> : null}
                    </div>
                    {f.open ? (
                      <div className={`overflow-hidden border-t border-seam ${"font-mono"} text-[11px] leading-[1.65]`}>
                        {HUNK.map((l, i) => (
                          <div key={i} className={`truncate whitespace-pre px-3 ${l.kind === "add" ? "bg-diff-add text-diff-add-fg" : l.kind === "del" ? "bg-diff-del text-diff-del-fg" : l.kind === "hunk" ? "bg-diff-hunk text-ink-3" : "text-ink-3"}`}>
                            {l.kind === "add" ? "+" : l.kind === "del" ? "−" : " "}
                            {l.text}
                          </div>
                        ))}
                      </div>
                    ) : null}
                  </div>
                ))}
              </div>
            </section>
            {/* 删除 */}
            <section className="mt-auto pt-2">
              <Link to="/confirm-delete" className="text-[11.5px] text-rose/80 hover:text-rose">
                删除需求…
              </Link>
            </section>
          </div>
        </aside>
      </div>
    </div>
  );
}

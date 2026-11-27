// 全局条叠放：退出条（最上，中性）→ 残留进程条 + 进程表（琥珀）→ 工作区
export const frame = { width: 1440, height: 900, title: "退出与残留进程" };

import { ACTIVE, REQUIREMENTS, TIMELINE } from "../components/data";
import { Btn } from "../components/ui";
import { Composer, ReqHead, SessionChips, Timeline } from "../components/workspace";

const ROWS = [
  { pid: 48212, path: "C:\\Users\\liuy\\AppData\\Roaming\\npm\\node_modules\\@anthropic-ai\\claude-code\\cli.js", at: "11-25 22:14", rel: "会话「修复侧栏拖拽抖动」（上次运行遗留）", checked: true },
  { pid: 51077, path: "C:\\Users\\liuy\\AppData\\Roaming\\npm\\node_modules\\@openai\\codex\\bin\\codex.js", at: "11-26 09:02", rel: "无会话记录（可能是你手动打开的）", checked: false },
];

export default function Residue() {
  const r = REQUIREMENTS.find((x) => x.id === ACTIVE)!;
  return (
    <div className="flex h-full flex-col">
      {/* 退出条：中性，最上 */}
      <div className="flex h-7 flex-none items-center gap-2 border-b border-seam bg-raised px-4 text-[11.5px] text-ink-2">
        <span className="icon-[lucide--power] size-3.5 text-ink-3" />
        正在退出应用：已停止接收新请求，正在有序结束会话…
      </div>
      {/* 残留条 + 进程表：琥珀 */}
      <div className="flex-none border-b border-amber/30 bg-amber/6 text-amber">
        <div className="flex h-7 items-center gap-2 px-4 text-[11.5px]">
          <span className="icon-[lucide--brush] size-3.5" />
          <span className="min-w-0 flex-1 truncate">检测到 {ROWS.length} 个疑似残留 CLI 进程（不属于本应用管理）。清理前请确认它们不是你自己打开的。</span>
          <Btn tone="danger" className="h-5 text-[11px]">清理选中</Btn>
          <Btn tone="warn" className="h-5 text-[11px]">忽略本次</Btn>
        </div>
        <table className="w-full border-collapse font-mono text-[11px] leading-none">
          <thead>
            <tr className="text-left text-[10.5px] text-amber/70">
              <th className="w-8 py-1 pl-4 font-normal" />
              <th className="py-1 pr-3 font-normal">PID</th>
              <th className="py-1 pr-3 font-normal">进程</th>
              <th className="py-1 pr-3 font-normal">启动时间</th>
              <th className="py-1 font-normal">关联记录</th>
            </tr>
          </thead>
          <tbody>
            {ROWS.map((row) => (
              <tr key={row.pid} className="border-t border-amber/15 text-ink">
                <td className="py-1 pl-4">
                  <input type="checkbox" defaultChecked={row.checked} className="size-3 accent-amber" />
                </td>
                <td className="py-1 pr-3">{row.pid}</td>
                <td className="max-w-[460px] truncate py-1 pr-3 text-ink-2" title={row.path}>{row.path}</td>
                <td className="py-1 pr-3 text-ink-2">{row.at}</td>
                <td className="py-1 font-sans text-[11.5px] text-ink-2">{row.rel}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {/* 工作区 */}
      <ReqHead r={r} />
      <div className="flex h-7 flex-none items-center gap-2 border-b border-seam px-4">
        <span className="text-[11px] text-ink-3">会话</span>
        <SessionChips r={r} />
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto pb-4 pt-3">
        <div className="mx-auto w-full max-w-[820px] px-6">
          <Timeline events={TIMELINE.slice(0, 4)} />
        </div>
      </div>
      <Composer mode="running" model="gpt-5.6-luna" />
    </div>
  );
}

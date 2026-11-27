// 残留进程 + 退出提示条：退出条最上（全局层）、残留条其下 + 进程表（勾选/PID/路径/启动时间/关联记录），黄色警示
export const frame = { width: 1440, height: 900, title: "残留进程" };

import { Bar, Btn } from "../components/ui";

const ROWS = [
  { pid: 48212, path: "C:\\Users\\liuy\\AppData\\Roaming\\npm\\node_modules\\@anthropic-ai\\claude-code\\cli.js", at: "2026-11-25 22:14", rel: "会话「修复侧栏拖拽抖动」（上次运行遗留）", checked: true },
  { pid: 51077, path: "C:\\Users\\liuy\\AppData\\Roaming\\npm\\node_modules\\@openai\\codex\\bin\\codex.js", at: "2026-11-26 09:02", rel: "无会话记录（可能是你手动打开的）", checked: false },
];

export default function Residue() {
  return (
    <div className="flex h-full flex-col">
      {/* 叠放顺序：退出条（全局，最上） */}
      <Bar tone="plain" icon="icon-[lucide--triangle-alert]">
        正在退出应用：已停止接收新请求，正在有序结束会话…
      </Bar>
      {/* 残留条（全局，其下）+ 进程表 */}
      <div className="flex-none border-b border-warn/35 bg-warn/8 text-warn">
        <div className="flex h-8 items-center gap-2 px-4 text-[12px]">
          <span className="icon-[lucide--brush] size-3.5 flex-none" />
          <span className="min-w-0 flex-1 truncate">检测到 {ROWS.length} 个疑似残留 CLI 进程（不属于本应用管理）。清理前请确认它们不是你自己打开的。</span>
          <Btn sm variant="danger" className="h-6 border-danger/60 text-danger">
            清理选中
          </Btn>
          <Btn sm variant="warn" className="h-6 border-warn/60 text-warn">
            忽略本次
          </Btn>
        </div>
        <table className="w-full border-collapse px-4 pb-2 font-mono text-[12px]">
          <thead>
            <tr className="text-left text-[11px] text-muted-dim">
              <th className="w-8 py-1 pl-4 font-normal" />
              <th className="py-1 pr-3 font-normal">PID</th>
              <th className="py-1 pr-3 font-normal">进程</th>
              <th className="py-1 pr-3 font-normal">启动时间</th>
              <th className="py-1 font-normal">关联记录</th>
            </tr>
          </thead>
          <tbody>
            {ROWS.map((r) => (
              <tr key={r.pid} className="border-t border-warn/20 text-surface-foreground">
                <td className="py-1 pl-4">
                  <input type="checkbox" defaultChecked={r.checked} className="size-3 accent-warn" />
                </td>
                <td className="py-1 pr-3">{r.pid}</td>
                <td className="max-w-[440px] truncate py-1 pr-3" title={r.path}>
                  {r.path}
                </td>
                <td className="py-1 pr-3">{r.at}</td>
                <td className="py-1 font-sans text-[12px] text-muted">{r.rel}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {/* 其下：会话视图（示意层次，保留运行中会话正文首屏） */}
      <div className="flex min-h-0 flex-1 flex-col">
        <div className="flex h-11 flex-none items-center gap-2.5 border-b border-border px-4">
          <span className="size-1.5 rounded-full bg-codex" />
          <h2 className="truncate text-[14px] font-semibold tracking-tight">侧栏宽度拖拽与偏好持久化</h2>
          <span className="flex-1" />
          <span className="text-[12px] text-muted-dim">Codex · gpt-5.6-luna</span>
        </div>
        <div className="mx-auto flex w-full max-w-[760px] flex-col px-6 pt-4">
          <div className="mb-1 flex items-center gap-1.5 text-[12px] text-muted">
            <span className="font-mono text-[11px] text-muted-dim">14:02</span>
            你
          </div>
          <div className="self-end rounded-lg border border-border bg-surface-raised px-3 py-2 text-[13px]">
            侧栏拖拽到窗口右缘后，重启应用宽度会回到 240。
          </div>
        </div>
      </div>
    </div>
  );
}

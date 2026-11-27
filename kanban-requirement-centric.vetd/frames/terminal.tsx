// 项目终端：项目级（非会话级）—— 标签行 + 深黑终端区
export const frame = { width: 1440, height: 900, title: "终端" };

import { Btn } from "../components/ui";

const LINES = [
  { t: "prompt", s: "pnpm test --filter @kanban/ipc-schema" },
  { t: "out", s: "" },
  { t: "out", s: "✓ packages/ipc-schema/src/schema.test.ts (42) 312ms" },
  { t: "out", s: "✓ packages/ipc-schema/src/events.test.ts (18) 97ms" },
  { t: "ok", s: "Test Files  2 passed (2)" },
  { t: "ok", s: "     Tests  60 passed (60)" },
  { t: "dim", s: "  Duration  1.94s" },
  { t: "out", s: "" },
  { t: "prompt", s: "pnpm typecheck▍" },
];

export default function Terminal() {
  return (
    <div className="flex h-full flex-col">
      <div className="flex h-9 flex-none items-center gap-1 border-b border-seam px-2">
        <span className="flex h-7 items-center gap-1.5 rounded-sm bg-active px-2 text-[12px] text-ink">
          <span className="size-1.5 rounded-full bg-pty" />
          zsh · kanban-desktop
        </span>
        <button type="button" className="flex size-7 items-center justify-center rounded-xs text-ink-3 hover:bg-hover hover:text-ink" title="新建终端">
          <span className="icon-[lucide--plus] size-3.5" />
        </button>
        <span className="flex-1" />
        <span className={`${"font-mono"} truncate text-[11px] text-ink-3`}>C:\project2\kanban-desktop</span>
        <Btn tone="danger" className="ml-2 h-6">
          <span className="icon-[lucide--square] size-3" />
          停止
        </Btn>
      </div>
      <div className="flex-1 overflow-hidden bg-term px-4 py-3 font-mono text-[12.5px] leading-[1.7] text-ink">
        {LINES.map((l, i) => (
          <div key={i} className="flex gap-2 whitespace-pre">
            {l.t === "prompt" ? (
              <>
                <span className="text-moss">❯</span>
                <span>{l.s}</span>
              </>
            ) : (
              <span className={`pl-3 ${l.t === "ok" ? "text-moss" : l.t === "dim" ? "text-ink-3" : "text-ink-2"}`}>{l.s}</span>
            )}
          </div>
        ))}
      </div>
    </div>
  );
}

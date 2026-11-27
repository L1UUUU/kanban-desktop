// 终端：终端头行（标题 + cwd + 停止终端）+ 深黑 xterm 区（等宽文本模拟几行输出）
export const frame = { width: 1440, height: 900, title: "终端" };

import { Btn } from "../components/ui";

const LINES = [
  { t: "prompt", p: "liuy@DESKTOP C:\\project2\\kanban-desktop", s: "pnpm test --filter @kanban/ipc-schema" },
  { t: "out", s: "> @kanban/ipc-schema test vitest run" },
  { t: "out", s: "" },
  { t: "out", s: " ✓ packages/ipc-schema/src/schema.test.ts (42 tests) 312ms" },
  { t: "out", s: " ✓ packages/ipc-schema/src/events.test.ts (18 tests) 97ms" },
  { t: "ok", s: " Test Files  2 passed (2)" },
  { t: "ok", s: "      Tests  60 passed (60)" },
  { t: "dim", s: "   Start at  14:21" },
  { t: "dim", s: "   Duration  1.94s" },
  { t: "out", s: "" },
  { t: "prompt", p: "liuy@DESKTOP C:\\project2\\kanban-desktop", s: "pnpm typecheck▍" },
];

export default function Terminal() {
  return (
    <div className="grid h-full min-h-0 grid-rows-[44px_1fr]">
      <div className="flex items-center gap-2.5 border-b border-border px-4">
        <span className="size-1.5 flex-none rounded-full bg-pty" />
        <h2 className="truncate text-[14px] font-semibold tracking-tight">zsh · kanban-desktop</h2>
        <span className="truncate font-mono text-[11px] text-muted-dim" title="C:\project2\kanban-desktop">
          C:\project2\kanban-desktop
        </span>
        <span className="flex-1" />
        <Btn sm variant="danger">
          <span className="icon-[lucide--square] size-3.5" />
          停止终端
        </Btn>
      </div>
      <div className="overflow-hidden bg-term px-3.5 py-3 font-mono text-[12.5px] leading-[1.7] text-surface-foreground">
        {LINES.map((l, i) => (
          <div key={i} className="flex gap-2 whitespace-pre">
            {l.t === "prompt" ? (
              <>
                <span className="text-ok">{l.p}</span>
                <span className="text-muted-dim">❯</span>
                <span>{l.s}</span>
              </>
            ) : (
              <span className={l.t === "ok" ? "text-ok" : l.t === "dim" ? "text-muted-dim" : ""}>{l.s}</span>
            )}
          </div>
        ))}
      </div>
    </div>
  );
}

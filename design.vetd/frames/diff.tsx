// Diff：头部统计（6 文件 +184 −37 · 未提交 HEAD 对比）+ 文件列表（M/A/D/R/U 徽标 + 等宽路径）；一个文件展开显示 hunk 头 / 增 / 删 / 上下文
export const frame = { width: 1440, height: 900, title: "Diff" };

import { DIFF_FILES } from "../components/data";
import { Btn, ViewHead } from "../components/ui";

const BADGE: Record<string, { cls: string; title: string }> = {
  M: { cls: "bg-primary/15 text-primary-hover", title: "修改" },
  A: { cls: "bg-ok/15 text-ok", title: "新增" },
  D: { cls: "bg-danger/15 text-danger", title: "删除" },
  R: { cls: "bg-primary/15 text-primary-hover", title: "重命名" },
  U: { cls: "bg-warn/15 text-warn", title: "未跟踪" },
};

const HUNK = [
  { kind: "hunk", text: "@@ -12,7 +12,9 @@ export function usePanelSize(key: string, bounds: Bounds) {" },
  { kind: "ctx", text: "  const stored = readSize(key);" },
  { kind: "del", text: "  return clampToBounds(stored ?? defaultSize, bounds);" },
  { kind: "add", text: "  if (stored === null) return defaultSize;" },
  { kind: "add", text: "  if (!Number.isFinite(stored) || stored <= 0) return defaultSize;" },
  { kind: "add", text: "  return stored; // 钳制推迟到首次 layout effect（bounds 就绪后）" },
  { kind: "ctx", text: "}" },
] as const;

export default function Diff() {
  const files = DIFF_FILES.length;
  const adds = DIFF_FILES.reduce((n, f) => n + f.adds, 0);
  const dels = DIFF_FILES.reduce((n, f) => n + f.dels, 0);
  return (
    <div className="flex h-full flex-col">
      <ViewHead>
        <h2 className="text-[14px] font-semibold tracking-tight">工作区变更</h2>
        <span className="font-mono text-[12px] text-muted">
          {files} 个文件 · <span className="text-ok">+{adds}</span> <span className="text-danger">{"-"}{dels}</span> · 未提交（HEAD 对比）
        </span>
        <span className="flex-1" />
        <Btn sm variant="ghost">
          <span className="icon-[lucide--rotate-cw] size-3.5" />
          刷新
        </Btn>
      </ViewHead>
      <div className="min-h-0 flex-1 overflow-y-auto p-4">
        <div className="mx-auto flex max-w-[980px] flex-col gap-1.5">
          {DIFF_FILES.map((f) => {
            const b = BADGE[f.type];
            const open = "open" in f && f.open;
            return (
              <div key={f.path} className="overflow-hidden rounded-lg border border-border bg-surface-raised">
                <button type="button" className="flex h-9 w-full items-center gap-2 px-3 text-left transition-colors hover:bg-surface-hover">
                  <span className={`icon-[lucide--chevron-right] size-3.5 flex-none text-muted-dim transition-transform ${open ? "rotate-90" : ""}`} />
                  <span className={`flex h-[18px] w-5 flex-none items-center justify-center rounded font-mono text-[11px] font-semibold ${b.cls}`} title={b.title}>
                    {f.type}
                  </span>
                  <span className="min-w-0 truncate font-mono text-[12px]">{f.path}</span>
                  {"oldPath" in f && f.oldPath ? <span className="hidden truncate font-mono text-[11px] text-muted-dim sm:inline">← {f.oldPath}</span> : null}
                  {f.type === "U" ? <span className="ml-auto flex-none text-[11px] text-muted-dim">新文件（未跟踪）</span> : null}
                  {f.type === "R" ? <span className="ml-auto flex-none text-[11px] text-muted-dim">仅重命名</span> : null}
                  {f.type !== "U" && f.type !== "R" ? (
                    <span className="ml-auto flex-none font-mono text-[11px]">
                      {f.adds > 0 ? <span className="text-ok">+{f.adds}</span> : null}
                      {f.adds > 0 && f.dels > 0 ? " " : null}
                      {f.dels > 0 ? <span className="text-danger">-{f.dels}</span> : null}
                    </span>
                  ) : null}
                </button>
                {open ? (
                  <div className="border-t border-border font-mono text-[12px] leading-[1.7]">
                    {HUNK.map((l, i) => {
                      if (l.kind === "hunk") {
                        return (
                          <div key={i} className="whitespace-pre bg-diff-hunk px-3 text-muted">
                            {l.text}
                          </div>
                        );
                      }
                      if (l.kind === "add") {
                        return (
                          <div key={i} className="whitespace-pre bg-diff-add px-3 text-diff-add-fg">
                            +{l.text}
                          </div>
                        );
                      }
                      if (l.kind === "del") {
                        return (
                          <div key={i} className="whitespace-pre bg-diff-del px-3 text-diff-del-fg">
                            -{l.text}
                          </div>
                        );
                      }
                      return (
                        <div key={i} className="whitespace-pre px-3 text-muted">
                          {" "}
                          {l.text}
                        </div>
                      );
                    })}
                  </div>
                ) : null}
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}

// 用途：断开 Pi 会话的只读历史读回提示条（#100 / US09）—— 读回中提示；读不回时显示 Main 给的具体原因
//（文件不存在 / 不是有效会话文件 / 版本不支持 / 无法读取）与「重试」。读回成功不渲染（历史直接进时间线）。
import type { HistoryState } from "../chat-store";

export function HistoryNotice({ state, onRetry }: { state: Exclude<HistoryState, "unloaded" | null>; onRetry(): void }) {
  if (state === "loading") {
    return (
      <div data-testid="history-notice" className="mx-auto mb-3.5 max-w-[860px] text-center text-xs text-muted-foreground">
        正在读取已保存的会话历史…
      </div>
    );
  }
  return (
    <div
      data-testid="history-notice"
      className="mx-auto mb-3.5 flex max-w-[860px] items-center gap-2 rounded-[10px] border border-warn/40 bg-warn/10 px-3.5 py-2 text-xs text-warn"
    >
      <span>
        ⚠ 无法读取会话历史：{state.failed}。恢复会话需要这份历史。
      </span>
      <button type="button" onClick={onRetry} className="ml-auto shrink-0 rounded-md border border-warn/60 px-3 py-1 text-xs text-warn hover:bg-warn/10">
        重试
      </button>
    </div>
  );
}

// 用途：断开 Pi 会话的历史与恢复编排（#100 / US09、ID02）—— 把「读历史」与「重连」拆成两条链：
// loadHistoryChain：断开的 Pi 会话被选中时只读读回已保存的历史（session:readHistory → applySnapshot）——不启动 Agent、不调模型、不写历史；
//   读不回把 Main 给的具体原因（文件不存在 / 不是有效会话文件 / 版本不支持 / 无法读取）放进 historyState.failed，不以空历史冒充恢复结果。
// resumePiChain：「恢复会话」只重连（session:resume），不再读历史——视图里已是最新历史（只读读回的快照，或失联前的实时内容
//   与本地回显的用户消息），重读快照会把这些清掉。成功收敛由 resume 后的实时 session_status 驱动。
import type { IpcRequest, IpcResult } from "@kanban/ipc-schema";
import type { ChatTransport } from "../../lib/kanban-api";
import { createScopedLogger } from "../../lib/logger";
import type { ChatStore } from "./chat-store";

// 本文件日志出口（scope 固定 chat，经 lib/logger 唯一出口发出）
const log = createScopedLogger("chat");

/** 调一条会话 IPC：出站异常（桥断开等）归一为 E_INTERNAL 错误结果（message 保留异常原文），不向上抛 */
async function invokeSession(transport: ChatTransport, req: IpcRequest): Promise<IpcResult> {
  try {
    return await transport.invoke(req);
  } catch (err) {
    return { ok: false, error: { code: "E_INTERNAL", message: err instanceof Error ? err.message : String(err) } };
  }
}

/** 只读读回断开 Pi 会话的已保存历史（模块级可直测）：读回中 → 快照重建 → 已读回；读不回 → 历史状态附具体原因 */
export async function loadHistoryChain(store: ChatStore, transport: ChatTransport, sessionId: string): Promise<void> {
  store.setHistoryState(sessionId, "loading");
  const r = await invokeSession(transport, { channel: "session:readHistory", sessionId });
  const view = store.getSession(sessionId);
  // 读回在途时会话已被恢复 / 移除：迟到的快照不覆盖视图（恢复后历史以实时流为准）
  if (!view || view.kind !== "structured" || view.historyState !== "loading") return;
  if (!r.ok) {
    store.setHistoryState(sessionId, { failed: r.error.message });
    log.error("只读历史读回失败", { sessionId, code: r.error.code, message: r.error.message });
    return;
  }
  store.applySnapshot(sessionId, r.events ?? []);
  store.setHistoryState(sessionId, null);
}

/** 恢复断开的 Pi 会话：只重连，不读历史（失败进恢复失败态，重试 / 复制详情沿用恢复引导条三态） */
export async function resumePiChain(store: ChatStore, transport: ChatTransport, sessionId: string): Promise<void> {
  store.markResuming(sessionId);
  const r = await invokeSession(transport, { channel: "session:resume", sessionId });
  if (r.ok) return;
  store.markResumeFailed(sessionId, r.error.code, r.error.message);
  log.error("会话恢复失败（resume）", { sessionId, code: r.error.code, message: r.error.message });
}

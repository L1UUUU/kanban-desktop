// 用途：Worker 失联的 Main 侧处理（#100 / ID02、US08）—— Worker 意外退出后，它持有的全部结构化会话都退出运行 / 等待态：
// 未归档且状态不是 disconnected 的结构化会话统一置 disconnected（断开态 = 恢复入口：历史可只读读回、resume 可续接），
// 并逐条经 session:event 轻通道通知 renderer 同步状态（无 seq、无 ChatEvent 合成）。
// 该代次的迟到事件已在 CliHostClient 的代次守卫处丢弃；这里不依赖失效进程重放，也不自动重发任何消息或重做工具动作。
import type { SessionEventWire } from "@kanban/ipc-schema";
import type { LogFn } from "./logger";
import type { SessionRecord, SessionStore } from "./session-store";

export interface WorkerLossDeps {
  sessions: SessionStore;
  /** session:event 轻通道发送器（窗口不在时由发送器丢弃） */
  notify(event: SessionEventWire): void;
  /** 运行时种类过滤（#107）：生产只处理当前启用的运行时，跳过已退役原生 CLI 存量行（不改写旧库数据）；缺省全放行供单测 */
  isSupportedCli?(cli: string): boolean;
  log?: LogFn;
}

/** Worker 退出描述（CliHostClient 的 onWorkerExit 载荷的 Main 内部形状） */
export interface WorkerExit {
  code: number;
  signal: string | null;
}

/** 构造失联处理器：返回本次受影响（已被置断开）的会话行 */
export function createWorkerLossHandler(deps: WorkerLossDeps): (exit: WorkerExit) => SessionRecord[] {
  return (exit) => {
    const affected = deps.sessions
      .listAll()
      .filter(
        (r) =>
          r.kind === "structured" &&
          r.archivedAt == null &&
          r.status !== "disconnected" &&
          (deps.isSupportedCli ? deps.isSupportedCli(r.cli) : true),
      );
    for (const r of affected) {
      // 先落库再通知：renderer 收到通知时 DB 已是断开态（与通知语义「main 侧 DB 已更新」一致）
      deps.sessions.updateStatus(r.id, "disconnected");
      deps.notify({
        type: "disconnected",
        sessionId: r.id,
        message: `会话运行时意外退出（exit ${exit.code}${exit.signal ? `，${exit.signal}` : ""}），会话已断开；已保存的对话可以查看，恢复后可继续`,
      });
    }
    if (affected.length > 0) deps.log?.("warn", "lifecycle", `Worker 失联：${affected.length} 个结构化会话置断开（恢复入口可用，不自动重发）`);
    return affected;
  };
}

// 用途：会话级权限档位变更编排（#102 / US07；模块级可直测，与 setModelChain 同形）—— 乐观更新 chip → session:setPermMode 下发
//（Main 落库并交给运行时：Pi 会话的下一个工具动作即按新档位判定）；失败（ok:false / 抛异常）回滚为切换前值，并按会话内既有错误形态展示。
import type { PermMode } from "@kanban/ipc-schema";
import { createScopedLogger } from "../../lib/logger";
import type { ChatTransport } from "../../lib/kanban-api";
import { exitSessionError } from "./chat-error";
import type { ChatStore } from "./chat-store";

// 本文件日志出口（scope 固定 chat，经 lib/logger 唯一出口发出）
const log = createScopedLogger("chat");

export async function setPermChain(store: ChatStore, transport: ChatTransport, sessionId: string, permMode: PermMode): Promise<boolean> {
  const session = store.getSession(sessionId);
  // 权限档位为结构化会话专属（PTY 无此概念）：非结构化行不可达
  const prev = session?.kind === "structured" ? session.permMode : undefined;
  if (prev === undefined) return false;
  if (prev === permMode) return true; // 幂等：同值不下发
  store.updateSession(sessionId, { permMode }); // 乐观更新：chip 立即显示新档位
  try {
    const r = await transport.invoke({ channel: "session:setPermMode", sessionId, permMode });
    if (r.ok) return true;
    store.updateSession(sessionId, { permMode: prev }); // 回滚为切换前值
    const error = exitSessionError(store, sessionId, r.error); // 会话内既有错误形态（错误卡直达，arch C7 统一出口）
    log.error("会话权限档位切换失败", { sessionId, code: error.code, message: error.message, permMode });
    return false;
  } catch (err: unknown) {
    store.updateSession(sessionId, { permMode: prev });
    const error = exitSessionError(store, sessionId, err);
    log.error("会话权限档位切换失败", { sessionId, code: error.code, message: error.message, permMode });
    return false;
  }
}

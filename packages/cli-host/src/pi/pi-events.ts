// 用途：Pi 事件 / 工具调用到 Kanban 契约的纯映射助手（#99）—— 审批卡命令文案、工具参数摘要、工具结果文本、
// Pi 错误文本 → SessionErrorCode 归类；全部是无副作用函数，供 PiAdapter 的事件映射与审批桥复用
import type { SessionErrorCode } from "@kanban/ipc-schema";
import { isAuthFailureText, isProtocolDisconnectText } from "../session-error";
import type { ToolCallRequest } from "./tool-gate";

/** SDK 在本轮被取消时给工具结果的固定文本（agent-loop.js createErrorToolResult("Operation aborted")） */
export const PI_ABORTED_TOOL_TEXT = "Operation aborted";

/** 工具参数摘要上限（tool_started.argsSummary） */
const ARGS_SUMMARY_MAX = 200;

/** 工具结果输出上限（tool_completed.output；完整结果留在 Pi 会话历史里） */
const TOOL_OUTPUT_MAX = 4000;

/** 截断到上限（超出以 … 结尾） */
export function truncate(text: string, max: number): string {
  return text.length > max ? `${text.slice(0, max)}…` : text;
}

/** 审批卡上的命令文案：工具名 + 最能标识这次操作的参数（路径或命令） */
export function describeToolCall(call: ToolCallRequest): string {
  const primary = typeof call.input.path === "string" ? call.input.path : typeof call.input.command === "string" ? call.input.command : undefined;
  return primary ? `${call.toolName} ${primary}` : `${call.toolName} ${JSON.stringify(call.input)}`;
}

/** tool_started 的参数摘要（JSON 截断） */
export function summarizeArgs(args: unknown): string {
  return truncate(typeof args === "string" ? args : JSON.stringify(args) ?? "", ARGS_SUMMARY_MAX);
}

/** SDK 工具结果 → 展示文本：字符串原样；AgentToolResult 取 content 里的 text 块；其余 JSON 兜底 */
export function toolResultText(result: unknown): string {
  if (typeof result === "string") return truncate(result, TOOL_OUTPUT_MAX);
  if (result && typeof result === "object" && Array.isArray((result as { content?: unknown }).content)) {
    const text = (result as { content: Array<{ type?: string; text?: string }> })
      .content.filter((c) => c.type === "text" && typeof c.text === "string")
      .map((c) => c.text)
      .join("\n");
    if (text) return truncate(text, TOOL_OUTPUT_MAX);
  }
  return truncate(JSON.stringify(result) ?? String(result), TOOL_OUTPUT_MAX);
}

/**
 * Pi 的错误文本（assistant 消息 errorMessage，形如 "500: {...}" / "terminated: other side closed (UND_ERR_SOCKET)"）
 * → 会话错误码：401/403 或鉴权文案 → AUTH_EXPIRED；传输断连类 → PROTOCOL_DISCONNECT；其余 → INTERNAL。
 */
export function classifyPiError(message: string): SessionErrorCode {
  const status = /^(\d{3})\b/.exec(message)?.[1];
  if ((status && (status === "401" || status === "403")) || isAuthFailureText(message)) return "AUTH_EXPIRED";
  if (
    isProtocolDisconnectText(message) ||
    /stream ended without finish_reason|terminated|UND_ERR_SOCKET|other side closed|ECONNRESET|ETIMEDOUT/i.test(message)
  ) {
    return "PROTOCOL_DISCONNECT";
  }
  return "INTERNAL";
}

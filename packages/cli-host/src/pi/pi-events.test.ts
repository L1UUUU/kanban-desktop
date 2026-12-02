// 用途：Pi 事件 / 工具调用纯映射助手的密封测试（#99）—— 审批卡命令文案、参数摘要、工具结果文本、错误码归类
import { describe, expect, it } from "vitest";
import { PI_ABORTED_TOOL_TEXT, classifyPiError, describeToolCall, summarizeArgs, toolResultText, truncate } from "./pi-events";

describe("describeToolCall（审批卡命令文案）", () => {
  it("写 / 读类工具显示路径；命令类工具显示命令；其它工具显示参数 JSON", () => {
    expect(describeToolCall({ toolCallId: "c1", toolName: "write", input: { path: "C:/tmp/a.txt", content: "x" } })).toBe("write C:/tmp/a.txt");
    expect(describeToolCall({ toolCallId: "c2", toolName: "bash", input: { command: "echo hi" } })).toBe("bash echo hi");
    expect(describeToolCall({ toolCallId: "c3", toolName: "custom", input: { a: 1 } })).toBe('custom {"a":1}');
  });
});

describe("toolResultText / summarizeArgs / truncate", () => {
  it("SDK 的 AgentToolResult 取 content 里的 text 块；字符串原样；超长截断", () => {
    expect(toolResultText({ content: [{ type: "text", text: "行1" }, { type: "text", text: "行2" }], details: {} })).toBe("行1\n行2");
    expect(toolResultText("纯文本")).toBe("纯文本");
    expect(toolResultText({ odd: true })).toBe('{"odd":true}');
    expect(truncate("a".repeat(10), 4)).toBe("aaaa…");
    expect(summarizeArgs({ command: "x".repeat(500) })).toHaveLength(201);
  });

  it("SDK 取消时的工具结果文本是固定值（适配器据此把工具终态映射为 interrupted）", () => {
    expect(toolResultText({ content: [{ type: "text", text: PI_ABORTED_TOOL_TEXT }], details: {} })).toBe(PI_ABORTED_TOOL_TEXT);
  });
});

describe("classifyPiError（Pi 错误文本 → SessionErrorCode）", () => {
  it("401/403 与鉴权文案 → AUTH_EXPIRED", () => {
    expect(classifyPiError('401: {"error":{"message":"Incorrect API key"}}')).toBe("AUTH_EXPIRED");
    expect(classifyPiError("403: forbidden")).toBe("AUTH_EXPIRED");
    expect(classifyPiError("Provider is not configured: invalid api key")).toBe("AUTH_EXPIRED");
  });

  it("传输断连（连接被对端关闭、流缺 finish_reason、fetch failed）→ PROTOCOL_DISCONNECT", () => {
    expect(classifyPiError("terminated: other side closed (UND_ERR_SOCKET)")).toBe("PROTOCOL_DISCONNECT");
    expect(classifyPiError("Stream ended without finish_reason")).toBe("PROTOCOL_DISCONNECT");
    expect(classifyPiError("fetch failed")).toBe("PROTOCOL_DISCONNECT");
  });

  it("其它（5xx、网关错误体）→ INTERNAL", () => {
    expect(classifyPiError('500: {"code":null,"message":"boom"}')).toBe("INTERNAL");
    expect(classifyPiError("something odd")).toBe("INTERNAL");
  });
});

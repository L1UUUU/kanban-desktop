// 用途：测试网关的目录与对话脚本预设（#99；DECISIONS D-05 第 10 条的场景清单）—— 函数式预设 + 可组合的 ChatScript，
// 后续票按需在此追加场景（空目录、资料不足、模型被移除、连错服务等都由「目录条目 / hello 覆盖 / 脚本」三种原料组合出来）
import type { ChatReply, ChatScript, GatewayCatalogEntry, GatewayRequest } from "./test-gateway";

/** 缺省合成模型 ID（目录与 chat 请求都用它；完整 ID 含斜杠，形如真实网关的 provider/model） */
export const DEFAULT_MODEL_ID = "fake/model-a";

/** 资料齐全的合成模型条目（字段形状取自真实网关只读探测，值全为合成） */
export function usableModelEntry(id: string = DEFAULT_MODEL_ID): GatewayCatalogEntry {
  return {
    id,
    object: "model",
    type: "model",
    display_name: id === DEFAULT_MODEL_ID ? "Model A" : id,
    owned_by: id.includes("/") ? id.slice(0, id.indexOf("/")) : "fake",
    reasoning: false,
    reasoning_levels: [],
    supported_reasoning_levels: [],
    tool_call: true,
    context_window: 200000,
    max_output_tokens: 8192,
    modalities: { input: ["text"], output: ["text"] },
  };
}

/** 缺省目录：一条资料齐全的模型 */
export function defaultGatewayCatalog(): GatewayCatalogEntry[] {
  return [usableModelEntry()];
}

/** 资料不足的条目：缺 context_window / max_output_tokens / tool_call（文档写明这些字段「已知时才有」） */
export function insufficientMetadataEntry(id: string): GatewayCatalogEntry {
  return { id, object: "model", display_name: id, owned_by: "fake", reasoning: false, reasoning_levels: [] };
}

/** 路由组条目（id 以 group/ 开头）：网关会在成员之间自动回退，最终模型无法核对 */
export function routingGroupEntry(id: string = "group/smart"): GatewayCatalogEntry {
  return { ...usableModelEntry(id), magpie_label: "Smart · routing group", native_endpoints: [] };
}

/** 请求的最后一条消息是否是工具结果（工具调用之后的下一次请求） */
export function hasToolResult(request: GatewayRequest): boolean {
  const messages = (request.body as { messages?: Array<{ role: string }> } | null)?.messages;
  return messages?.at(-1)?.role === "tool";
}

/** 纯文本流（每次请求同样应答） */
export function textStream(chunks: readonly string[]): ChatScript {
  return () => ({ kind: "text", chunks });
}

/** 先发工具调用；带工具结果的请求回一段收尾文本（批准后执行、被拒绝、被中断三种工具结果都走同一收尾） */
export function toolCallThenText(tool: { name: string; arguments: Record<string, unknown> }, finalChunks: readonly string[], chunksBefore: readonly string[] = []): ChatScript {
  return (request) => (hasToolResult(request) ? { kind: "text", chunks: finalChunks } : { kind: "toolCall", tool, chunks: chunksBefore });
}

/** HTTP 错误（状态码 + 真实网关同形错误体）；缺省 500 */
export function httpError(status = 500, message = "fake gateway failure", type = "server_error"): ChatScript {
  return () => ({ kind: "httpError", status, message, type });
}

/** 中途断流：发若干增量后断开连接（无 finish_reason、无 [DONE]） */
export function streamBreak(chunks: readonly string[] = ["半截"]): ChatScript {
  return () => ({ kind: "break", chunks });
}

/** 发首段增量后挂起，直到网关 release()（取消 / 进程收尾类用例用） */
export function hangUntilReleased(chunks: readonly string[] = ["开始"]): ChatScript {
  return () => ({ kind: "hang", chunks });
}

/** 按 chat 请求序号依次套用脚本（第 n 个请求用第 n 个脚本；超出范围用最后一个） */
export function scriptSequence(scripts: readonly ChatScript[]): ChatScript {
  return (request, nth) => scripts[Math.min(nth, scripts.length) - 1](request, nth);
}

/** 常用应答字面量（测试断言锚点） */
export const REPLIES = {
  /** 默认流式回复：时间线应拼出这一整句 */
  streamedReply: ["你好，", "这是来自", "测试网关的流式回复。"] as const,
  /** 工具调用后的收尾文本 */
  afterTool: ["工具已处理，", "本轮结束。"] as const,
} satisfies Record<string, readonly string[]>;

/** 便捷构造：纯文本流应答 */
export const text = (chunks: readonly string[]): ChatReply => ({ kind: "text", chunks });

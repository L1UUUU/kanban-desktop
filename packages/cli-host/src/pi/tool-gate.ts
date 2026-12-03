// 用途：工具执行前的单一拦截点（#99；DECISIONS ID05、#102 的三档权限策略挂在这里）—— Pi 没有内置 permission 模式，
// 工具是否执行完全由宿主在扩展事件 tool_call 里决定。本模块把「档位判定（策略）」与「询问用户（审批桥）」拆成两个注入点：
//   policy：按工具调用与会话权限档位给出 allow / ask / deny（#99 只有「每个工具都询问」一种策略；#102 在这里挂三档判定）
//   bridge：ask 时发起审批并等待决定；拦截点自己监听 abort 信号，取消时立即 settle（否则 SDK 的 abort() 会一直等这个处理器）
// 「总是允许」的有效范围 = 当前会话内的同一实际操作，由本会话的 ToolGate 实例记忆；操作键缺省为「工具名 + 规范化参数」，
// 可经 keyOf 注入换成「工具名 + 规范化后的目标」（#102 三档策略）。
import type { ExtensionAPI, ExtensionContext, ExtensionFactory, ToolCallEvent, ToolCallEventResult } from "@earendil-works/pi-coding-agent";
import type { PermMode } from "@kanban/ipc-schema";

/** 一次待判定的工具调用（请求标识 = SDK 的 toolCallId） */
export interface ToolCallRequest {
  toolCallId: string;
  toolName: string;
  input: Record<string, unknown>;
}

/** 策略判定结果：放行 / 询问用户 / 拒绝 */
export type ToolVerdict = "allow" | "ask" | "deny";

/** 档位判定策略（#102 的扩展入口）：输入工具调用与会话当前权限档位，输出判定 */
export interface ToolPolicy {
  decide(call: ToolCallRequest, mode: PermMode): ToolVerdict;
}

/** 宿主审批桥：发起审批并等待用户决定（true = 放行）；signal 供宿主在取消时收口自己的待决条目 */
export interface ApprovalBridge {
  request(call: ToolCallRequest, signal: AbortSignal | undefined): Promise<boolean>;
}

export interface ToolGateOptions {
  policy: ToolPolicy;
  bridge: ApprovalBridge;
  /** 会话当前权限档位（运行中切档后下次调用即生效） */
  getMode: () => PermMode;
  /** 「总是允许」的操作键算法（缺省 = 工具名 + 规范化参数 operationKey）；三档策略改用「工具名 + 规范化后的目标」（tool-policy.permissionKey） */
  keyOf?: (call: ToolCallRequest) => string;
}

/** 用户拒绝时回给模型的理由（模型据此改走别的路或收尾） */
export const TOOL_DENIED_REASON = "用户拒绝了这次工具调用，该操作未执行";

/** 本轮被取消时回给模型的理由 */
export const TOOL_ABORTED_REASON = "本轮已取消，这次工具调用未执行";

/** #99 的唯一策略：权限只有「请求」档语义——每个工具调用都询问用户（与 permMode 取值无关） */
export function createAskAlwaysPolicy(): ToolPolicy {
  return { decide: (): ToolVerdict => "ask" };
}

/** 规范化 JSON（键排序）：同一实际操作不因参数键序不同而被当成两个操作 */
function stableJson(value: unknown): string {
  return JSON.stringify(value, (_key, v: unknown) =>
    v && typeof v === "object" && !Array.isArray(v) ? Object.fromEntries(Object.entries(v as Record<string, unknown>).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))) : v,
  );
}

/** 操作键：工具名 + 规范化参数（与调用 id 无关） */
export function operationKey(call: ToolCallRequest): string {
  return `${call.toolName}\n${stableJson(call.input)}`;
}

/** 工具拦截点：每会话一个实例（记忆本会话的「总是允许」操作） */
export class ToolGate {
  /** 本会话已「总是允许」的操作键 */
  readonly alwaysAllowed = new Set<string>();
  private readonly keyOf: (call: ToolCallRequest) => string;

  constructor(private readonly options: ToolGateOptions) {
    this.keyOf = options.keyOf ?? operationKey;
  }

  /** 记住一次「总是允许」（有效范围 = 本会话的同一实际操作，键由 keyOf 给出） */
  remember(call: ToolCallRequest): void {
    this.alwaysAllowed.add(this.keyOf(call));
  }

  /** 给 SDK 的 tool_call 处理结果：undefined = 放行执行；{ block, reason } = 拦截 */
  async handle(call: ToolCallRequest, signal: AbortSignal | undefined): Promise<ToolCallEventResult | undefined> {
    const verdict = this.options.policy.decide(call, this.options.getMode());
    if (verdict === "allow") return undefined;
    if (verdict === "deny") return { block: true, reason: TOOL_DENIED_REASON };
    if (this.alwaysAllowed.has(this.keyOf(call))) return undefined;
    if (signal?.aborted) return { block: true, reason: TOOL_ABORTED_REASON };
    const allowed = await Promise.race([
      this.options.bridge.request(call, signal),
      // 审批桥可能永不应答（无人点卡片）：abort 一到就以「已取消」收口，不让 SDK 的 abort() 卡住
      new Promise<false>((resolve) => signal?.addEventListener("abort", () => resolve(false), { once: true })),
    ]);
    if (!allowed && signal?.aborted) return { block: true, reason: TOOL_ABORTED_REASON };
    return allowed ? undefined : { block: true, reason: TOOL_DENIED_REASON };
  }

  /** SDK 资源加载器的内联扩展工厂：把 tool_call 事件连同当前 run 的 abort 信号交给拦截点 */
  extension(): ExtensionFactory {
    return (pi: ExtensionAPI) => {
      pi.on("tool_call", (event: ToolCallEvent, ctx: ExtensionContext) =>
        this.handle({ toolCallId: event.toolCallId, toolName: event.toolName, input: (event.input ?? {}) as Record<string, unknown> }, ctx.signal),
      );
    };
  }
}

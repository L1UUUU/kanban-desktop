// 用途：一次性无工具模型调用（#104；ID06、DECISIONS §6）—— 标题摘要与需求经验提取共用的窄接口：输入完整模型 ID + 消息
//（+ 取消信号、超时）→ 输出文本，或以明确原因失败。与聊天走同一个 Magpie 网关配置对象和同一个模型运行时（prepare 由 PiAdapter 提供：
// 发现网关 → 拉目录 → 注册 provider）；请求不带工具、SDK 与 HTTP 层重试均关闭、不换模型、不启动任何 CLI 进程。
// 所选模型不可用（已移除 / 资料不足 / 路由组）或网关不可用在发请求前即失败（零请求）；取消与超时经 AbortSignal 中止在途请求。
import type { LogKind, ModelEntry } from "@kanban/ipc-schema";
import type { ModelRuntime } from "@earendil-works/pi-coding-agent";
import { AdapterError } from "../adapter";
import type { PiGatewayConfig } from "./gateway-config";
import { requireUsableModel } from "./model-selection";

/** 一次性调用的消息（无工具、无会话上下文；当前两类调用都只发单条用户消息） */
export interface OneShotMessage {
  role: "user";
  content: string;
}

/** 一次一次性调用 */
export interface OneShotCall {
  /** 调用标识（取消锚点；同一时刻不得重复） */
  callId: string;
  /** 所选模型的完整 ID（Magpie 目录 provider/model）；调用方按场景解析，本模块不替它选模型 */
  model: string;
  messages: readonly OneShotMessage[];
  /** 超时 ms（到点中止请求并归 timeout；两类调用各自给定） */
  timeoutMs: number;
}

/** 调用终态（与 run-once 同形语义：调用级结果按终态返回，供管线归类） */
export type OneShotOutcome =
  | { status: "completed"; text: string }
  | { status: "cancelled" }
  | { status: "timeout" }
  | { status: "failed"; reason: string };

/** 调用已发起后的未完成原因：取消 / 超时 / 模型请求失败（含输出被截断、返回工具调用） */
export type OneShotFailure = "cancelled" | "timeout" | "request-failed";

/** 一次性调用未完成（取消与超时也经它表达；调用方按 failure 归类） */
export class OneShotError extends Error {
  constructor(
    readonly failure: OneShotFailure,
    message: string,
  ) {
    super(message);
    this.name = "OneShotError";
  }
}

/** 一次调用可用的模型来源：与聊天同一网关配置对象、同一模型运行时 */
export interface OneShotPrepared {
  gateway: PiGatewayConfig;
  runtime: ModelRuntime;
  /** 最新目录（含不可用条目）：发请求前按它校验所选模型 */
  catalog: ModelEntry[];
}

/** 模型来源端口（PiAdapter 实现：发现网关 → 加载 SDK → 拉目录并注册 provider）；失败抛 AdapterError */
export interface OneShotModelSource {
  prepare(): Promise<OneShotPrepared>;
}

/** SDK 的应答消息类型（经 ModelRuntime.completeSimple 的返回类型取用；SDK 根入口不再导出它） */
type SdkReply = Awaited<ReturnType<ModelRuntime["completeSimple"]>>;

/** 把中止信号并进一个 Promise：信号触发时按 reason 拒绝，原 Promise 的后续结果丢弃（不再发请求、不采用迟到应答） */
function abortable<T>(promise: Promise<T>, signal: AbortSignal, reason: () => OneShotError): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const onAbort = (): void => reject(reason());
    if (signal.aborted) {
      reject(reason());
      return;
    }
    signal.addEventListener("abort", onAbort, { once: true });
    promise.then(
      (value) => {
        signal.removeEventListener("abort", onAbort);
        resolve(value);
      },
      (err: unknown) => {
        signal.removeEventListener("abort", onAbort);
        reject(err);
      },
    );
  });
}

/** 应答里的文本（多段文本按序拼接；thinking 与工具调用不是输出） */
function replyText(reply: SdkReply): string {
  return reply.content
    .filter((block): block is Extract<(typeof reply.content)[number], { type: "text" }> => block.type === "text")
    .map((block) => block.text)
    .join("");
}

/** 未正常结束的应答 → 可定位原因（一次性调用不带工具：返回工具调用视为失败，不执行） */
function describeUnfinished(reply: SdkReply): string {
  switch (reply.stopReason) {
    case "error":
      return `模型请求失败：${reply.errorMessage ?? "网关未返回原因"}`;
    case "length":
      return "模型输出因达到最大输出长度被截断";
    case "toolUse":
      return "模型返回了工具调用（一次性调用不带工具，未执行）";
    default:
      return `模型未正常结束（stopReason=${reply.stopReason}${reply.errorMessage ? `：${reply.errorMessage}` : ""}）`;
  }
}

/** 进行中的调用（取消锚点）：stop 登记首个到达的中止原因并中止请求（用户取消与超时竞争时不改判） */
interface InFlight {
  stop(failure: Extract<OneShotFailure, "cancelled" | "timeout">): void;
}

/**
 * 一次性调用执行器：每个 callId 一个在途调用（取消锚点），外部取消信号、超时、cancel(callId) 三者都经同一个 AbortSignal 中止。
 * 发请求前先过模型可用性校验（已移除 / 资料不足 / 路由组 → AdapterError，零请求）；请求带 maxRetries: 0，失败不重试、不换模型。
 */
export class OneShotCompleter {
  /** 进行中的调用（callId → 中止入口） */
  private readonly inflight = new Map<string, InFlight>();

  constructor(
    private readonly source: OneShotModelSource,
    private readonly log?: (kind: LogKind, detail: string) => void,
  ) {}

  /** 发起一次调用，成功返回模型文本；取消 / 超时 / 请求失败抛 OneShotError，发请求前的失败抛 AdapterError */
  async complete(call: OneShotCall, signal?: AbortSignal): Promise<string> {
    if (this.inflight.has(call.callId)) {
      throw new AdapterError("E_INTERNAL", `一次性模型调用的 callId 重复：${call.callId}（已有同名调用进行中）`);
    }
    const controller = new AbortController();
    let interrupted: OneShotError | null = null;
    const entry: InFlight = {
      stop: (failure) => {
        interrupted ??= new OneShotError(failure, `一次性模型调用已${failure === "timeout" ? `超时（${call.timeoutMs}ms）` : "取消"}（callId=${call.callId}，已中止请求）`);
        controller.abort();
      },
    };
    this.inflight.set(call.callId, entry);
    const onAbort = (): void => entry.stop("cancelled");
    signal?.addEventListener("abort", onAbort);
    if (signal?.aborted) onAbort();
    const timer = setTimeout(() => entry.stop("timeout"), call.timeoutMs);
    try {
      if (interrupted) throw interrupted; // 发起前已取消：零请求
      const prepared = await abortable(this.source.prepare(), controller.signal, () => interrupted!);
      requireUsableModel(prepared.catalog, call.model, "一次性模型调用");
      const model = prepared.runtime.getModel(prepared.gateway.providerId, call.model);
      if (!model) throw new AdapterError("E_INTERNAL", `一次性模型调用不可用，模型不可用：${call.model}`);
      const reply = await abortable(
        prepared.runtime.completeSimple(model, { messages: call.messages.map((m) => ({ role: "user" as const, content: m.content, timestamp: Date.now() })) }, { signal: controller.signal, maxRetries: 0 }),
        controller.signal,
        () => interrupted!,
      );
      if (reply.stopReason !== "stop") {
        throw interrupted ?? new OneShotError("request-failed", describeUnfinished(reply));
      }
      return replyText(reply);
    } catch (err) {
      if (err instanceof OneShotError) {
        this.log?.("pi-error", `一次性模型调用未完成（callId=${call.callId}，模型 ${call.model}）：${err.message}`);
      }
      throw err;
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener("abort", onAbort);
      this.inflight.delete(call.callId);
    }
  }

  /** 取消进行中的一次性调用（终结为 cancelled）；不存在 / 已结束返回 false */
  cancel(callId: string): boolean {
    const entry = this.inflight.get(callId);
    if (!entry) return false;
    entry.stop("cancelled");
    return true;
  }

  /** 取消全部进行中的调用（停机用） */
  cancelAll(): void {
    for (const entry of this.inflight.values()) entry.stop("cancelled");
  }
}

/** 调用级结果 → 终态结果：取消 / 超时 / 请求失败归为对应终态；发请求前的失败（网关不可用、所选模型不可用）原样上抛（调用未成立） */
export async function settleOneShot(run: () => Promise<string>): Promise<OneShotOutcome> {
  try {
    return { status: "completed", text: await run() };
  } catch (err) {
    if (err instanceof OneShotError) {
      if (err.failure === "cancelled") return { status: "cancelled" };
      if (err.failure === "timeout") return { status: "timeout" };
      return { status: "failed", reason: err.message };
    }
    throw err;
  }
}

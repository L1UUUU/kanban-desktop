// 用途：工具执行前单一拦截点的密封测试（#99；#102 三档策略的挂载点）—— 只经 ToolGate 的公共面断言：策略判定三分支、
// 审批桥等待、abort 时立即 settle（否则 SDK 的 abort() 会卡住）、「总是允许」只对同一实际操作生效、扩展工厂把 SDK 事件接到拦截点
import { describe, expect, it, vi } from "vitest";
import type { ExtensionAPI, ToolCallEvent } from "@earendil-works/pi-coding-agent";
import { TOOL_ABORTED_REASON, TOOL_DENIED_REASON, ToolGate, operationKey, type ToolCallRequest, type ToolPolicy } from "./tool-gate";

const CALL: ToolCallRequest = { toolCallId: "call_1", toolName: "write", input: { path: "C:/tmp/a.txt", content: "hi" } };

/** 永不 resolve 的审批桥（模拟无人应答的审批卡） */
const neverBridge = () => ({ request: () => new Promise<boolean>(() => {}) });

const policy = (verdicts: Array<"allow" | "ask" | "deny">): ToolPolicy & { calls: ToolCallRequest[]; modes: string[] } => {
  const seen = { calls: [] as ToolCallRequest[], modes: [] as string[] };
  return {
    ...seen,
    decide(call, mode) {
      seen.calls.push(call);
      seen.modes.push(mode);
      return verdicts[Math.min(seen.calls.length, verdicts.length) - 1] ?? "ask";
    },
  };
};

describe("策略判定三分支", () => {
  it("allow → 直接放行，不进审批", async () => {
    const bridge = neverBridge();
    const gate = new ToolGate({ policy: policy(["allow"]), bridge, getMode: () => "auto" });
    await expect(gate.handle(CALL, new AbortController().signal)).resolves.toBeUndefined();
  });

  it("deny → 拦截并以拒绝理由回给模型，不进审批", async () => {
    const gate = new ToolGate({ policy: policy(["deny"]), bridge: neverBridge(), getMode: () => "ask" });
    await expect(gate.handle(CALL, new AbortController().signal)).resolves.toEqual({ block: true, reason: TOOL_DENIED_REASON });
  });

  it("ask → 等审批桥的决定：同意放行，拒绝拦截", async () => {
    const yes = vi.fn<(call: ToolCallRequest, signal: AbortSignal | undefined) => Promise<boolean>>(async () => true);
    const gateYes = new ToolGate({ policy: policy(["ask"]), bridge: { request: yes }, getMode: () => "ask" });
    await expect(gateYes.handle(CALL, new AbortController().signal)).resolves.toBeUndefined();
    expect(yes).toHaveBeenCalledWith(CALL, expect.any(AbortSignal));

    const gateNo = new ToolGate({ policy: policy(["ask"]), bridge: { request: async () => false }, getMode: () => "ask" });
    await expect(gateNo.handle(CALL, new AbortController().signal)).resolves.toEqual({ block: true, reason: TOOL_DENIED_REASON });
  });

  it("每次调用都读取当前权限档位（运行中切档立即生效）", async () => {
    const p = policy(["ask"]);
    let mode: "ask" | "auto" | "full" = "ask";
    const gate = new ToolGate({ policy: p, bridge: { request: async () => true }, getMode: () => mode });
    await gate.handle(CALL, new AbortController().signal);
    mode = "full";
    await gate.handle(CALL, new AbortController().signal);
    expect(p.modes).toEqual(["ask", "full"]);
  });
});

describe("等待审批时取消（abort）", () => {
  it("abort 信号到来即以「已取消」拦截并 settle，即使审批桥永不应答", async () => {
    const gate = new ToolGate({ policy: policy(["ask"]), bridge: neverBridge(), getMode: () => "ask" });
    const controller = new AbortController();
    const pending = gate.handle(CALL, controller.signal);
    controller.abort();
    await expect(pending).resolves.toEqual({ block: true, reason: TOOL_ABORTED_REASON });
  });

  it("传入时已 abort 的信号同样立即拦截", async () => {
    const gate = new ToolGate({ policy: policy(["ask"]), bridge: neverBridge(), getMode: () => "ask" });
    const controller = new AbortController();
    controller.abort();
    await expect(gate.handle(CALL, controller.signal)).resolves.toEqual({ block: true, reason: TOOL_ABORTED_REASON });
  });
});

describe("「总是允许」的有效范围 = 当前会话的同一实际操作", () => {
  it("记住某操作后，同一操作不再询问；不同参数的操作仍询问", async () => {
    const bridge = { request: vi.fn<(call: ToolCallRequest, signal: AbortSignal | undefined) => Promise<boolean>>(async () => true) };
    const gate = new ToolGate({ policy: policy(["ask"]), bridge, getMode: () => "ask" });
    gate.alwaysAllowed.add(operationKey(CALL));
    // 同一操作：input 键序不同也算同一操作
    await expect(gate.handle({ ...CALL, toolCallId: "call_2", input: { content: "hi", path: "C:/tmp/a.txt" } }, new AbortController().signal)).resolves.toBeUndefined();
    await gate.handle({ ...CALL, toolCallId: "call_3", input: { path: "C:/tmp/b.txt", content: "hi" } }, new AbortController().signal);
    expect(bridge.request).toHaveBeenCalledTimes(1);
    expect(bridge.request.mock.calls[0][0].toolCallId).toBe("call_3");
  });

  it("operationKey 只看工具名与参数，不看调用 id", () => {
    expect(operationKey(CALL)).toBe(operationKey({ ...CALL, toolCallId: "other" }));
    expect(operationKey(CALL)).not.toBe(operationKey({ ...CALL, toolName: "bash" }));
  });
});

describe("扩展工厂：把 SDK 的 tool_call 事件接到拦截点", () => {
  it("注册 tool_call 处理器；处理器把 toolCallId / toolName / input 与当前 run 的 signal 交给拦截点", async () => {
    const handlers = new Map<string, (event: unknown, ctx: { signal?: AbortSignal }) => Promise<unknown>>();
    const pi = { on: (name: string, handler: (event: unknown, ctx: { signal?: AbortSignal }) => Promise<unknown>) => handlers.set(name, handler) } as unknown as ExtensionAPI;
    const gate = new ToolGate({ policy: policy(["deny"]), bridge: neverBridge(), getMode: () => "ask" });
    gate.extension()(pi);

    const handler = handlers.get("tool_call");
    expect(handler).toBeTypeOf("function");
    const signal = new AbortController().signal;
    const event = { type: "tool_call", toolName: "bash", toolCallId: "call_9", input: { command: "echo hi" } } as unknown as ToolCallEvent;
    await expect(handler!(event, { signal })).resolves.toEqual({ block: true, reason: TOOL_DENIED_REASON });
  });
});

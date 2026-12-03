// 用途：Pi 会话「三档权限 / 审批 / 取消」经聊天 IPC 处理器的集成测试（#102；US06–08、ID01 / ID02 / ID05；A 类「经真实 TurnKernel 与聊天 IPC 处理器」）——
// 真 SessionStore（SQLite）+ 真 createSessionLifecycle + 真事件泵 + 真 CliHostClient（注入 fork 替身）+ 真 CliHost + 真 PiAdapter（真实 SDK）+ 进程内测试网关，
// 全部经 handleIpc 的 session:* 通道驱动：批准 → 文件出现、拒绝 → 文件不出现、批准前无副作用；运行中切档落库并即时生效；等待审批时取消
//（终态顺序、队列清空、迟到批准被拒）；Worker 断开后未决审批与迟到回复不能触发工具执行；另一会话不受影响。工具只在临时目录里操作，不碰真实模型。
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

// node 测试环境无 Electron 运行时：桩掉 utilityProcess（worker 一律经 fork 注入替身）
vi.mock("electron", () => ({
  utilityProcess: {
    fork: (): never => {
      throw new Error("测试必须注入 fork 替身");
    },
  },
}));

import type { ChatEvent, IpcResult } from "@kanban/ipc-schema";
import { DEFAULT_MODEL_ID, hasToolResult, textStream, type ChatReply, type ChatScript, type GatewayRequest } from "@kanban/cli-host/testing";
import { cleanupPiIpcRigs, makePiIpcRig, waitForRig, type PiIpcRig } from "../../tests/pi-ipc-rig";

afterEach(cleanupPiIpcRigs);

type ToolCall = { name: string; arguments: Record<string, unknown> };
type Approval = Extract<ChatEvent, { type: "approval_requested" }>;

const FINAL: ChatReply = { kind: "text", chunks: ["好"] };

/** 对话脚本：不带工具结果的请求依次发 toolCalls 里的下一个调用（用完重复最后一个）；带工具结果的请求回收尾文本 */
function toolCallsInOrder(toolCalls: ToolCall[]): ChatScript {
  let next = 0;
  return (request) => (hasToolResult(request) ? FINAL : { kind: "toolCall", tool: toolCalls[Math.min(next++, toolCalls.length - 1)], chunks: [] });
}

/** 请求里是否带过这段用户消息（多会话共用网关时区分回合） */
function userSaid(request: GatewayRequest, text: string): boolean {
  const messages = (request.body as { messages?: Array<{ role: string; content: unknown }> } | null)?.messages ?? [];
  return messages.some((m) => m.role === "user" && JSON.stringify(m.content).includes(text));
}

/** 经 IPC 建一个 Pi 会话（不带首条消息）并返回应用会话 id */
async function createPiSession(rig: PiIpcRig, permMode: "ask" | "auto" | "full"): Promise<string> {
  const r = await rig.ipc({ channel: "session:create", cli: "pi", cwd: rig.cwd, projectId: "p-1", model: DEFAULT_MODEL_ID, permMode });
  if (!r.ok) throw new Error(`session:create 失败：${JSON.stringify(r.error)}`);
  return r.sessionId!;
}

const send = (rig: PiIpcRig, sessionId: string, text: string): Promise<IpcResult> => rig.ipc({ channel: "session:send", sessionId, text });
const resolve = (rig: PiIpcRig, sessionId: string, requestId: string, decision: "allow-once" | "allow-always" | "deny"): Promise<IpcResult> =>
  rig.ipc({ channel: "session:resolveApproval", sessionId, requestId, decision });

/** 等到会话出现第 n 个审批请求（n 从 1 起） */
function waitApproval(rig: PiIpcRig, sessionId: string, nth: number): Promise<Approval> {
  return waitForRig(() => rig.chat(sessionId).filter((e): e is Approval => e.type === "approval_requested")[nth - 1], `第 ${nth} 个审批请求`);
}

/** 等到会话最后的状态事件为指定状态 */
async function waitStatus(rig: PiIpcRig, sessionId: string, status: string): Promise<void> {
  await waitForRig(() => {
    const last = rig.chat(sessionId).at(-1);
    return last?.type === "session_status" && last.status === status;
  }, `会话状态变为 ${status}`);
}

const approvalsOf = (rig: PiIpcRig, sessionId: string): Approval[] => rig.chat(sessionId).filter((e): e is Approval => e.type === "approval_requested");
const toolStatusesOf = (rig: PiIpcRig, sessionId: string): string[] =>
  rig.chat(sessionId).filter((e) => e.type === "tool_completed").map((e) => (e as { status: string }).status);

describe("从时间线批准或拒绝实际工具请求（US06）", () => {
  it("批准前文件不存在 → 允许一次后存在；再来一次拒绝后文件不存在、工具卡「已拒绝」；等待态经事件泵落库", async () => {
    const rig = await makePiIpcRig(({ cwd }) =>
      toolCallsInOrder([{ name: "write", arguments: { path: join(cwd, "a.txt"), content: "a" } }, { name: "write", arguments: { path: join(cwd, "b.txt"), content: "b" } }]),
    );
    const fileA = join(rig.cwd, "a.txt");
    const fileB = join(rig.cwd, "b.txt");
    const sessionId = await createPiSession(rig, "ask");
    expect(rig.sessions.get(sessionId)?.permMode).toBe("ask");
    // 批准：批准前没有副作用；等待态落库
    await send(rig, sessionId, "写 a");
    const requestA = await waitApproval(rig, sessionId, 1);
    expect(requestA.command).toContain("a.txt");
    expect(existsSync(fileA)).toBe(false);
    expect(rig.sessions.get(sessionId)?.status).toBe("waiting");
    expect((await resolve(rig, sessionId, requestA.requestId, "allow-once")).ok).toBe(true);
    await waitStatus(rig, sessionId, "idle");
    expect(readFileSync(fileA, "utf8")).toBe("a");
    // 拒绝：文件保持不存在，工具卡「已拒绝」
    await send(rig, sessionId, "写 b");
    const requestB = await waitApproval(rig, sessionId, 2);
    expect(existsSync(fileB)).toBe(false);
    expect((await resolve(rig, sessionId, requestB.requestId, "deny")).ok).toBe(true);
    await waitStatus(rig, sessionId, "idle");
    expect(existsSync(fileB)).toBe(false);
    expect(toolStatusesOf(rig, sessionId)).toEqual(["completed", "denied"]);
    // 已决的请求再回复：明确错误码，不会重复执行
    expect(await resolve(rig, sessionId, requestA.requestId, "allow-once")).toMatchObject({ ok: false, error: { code: "E_APPROVAL_EXPIRED" } });
  }, 60_000);

  it("自动档（缺省）：项目内只读不弹审批直接完成", async () => {
    const rig = await makePiIpcRig(({ cwd }) => toolCallsInOrder([{ name: "read", arguments: { path: join(cwd, "note.txt") } }]));
    writeFileSync(join(rig.cwd, "note.txt"), "hello");
    const sessionId = await createPiSession(rig, "auto");
    expect(rig.sessions.get(sessionId)?.permMode).toBe("auto");
    await send(rig, sessionId, "读");
    await waitStatus(rig, sessionId, "idle");
    expect(approvalsOf(rig, sessionId)).toEqual([]);
    expect(toolStatusesOf(rig, sessionId)).toEqual(["completed"]);
  }, 60_000);
});

describe("运行中切换权限档位（US07）：session:setPermMode 落库并下发运行时", () => {
  it("切到完全访问：下一个工具动作不再询问直接执行；sessions.perm_mode 与 session:list 回带新档位；切回自动后写入重新进入审批", async () => {
    const rig = await makePiIpcRig(({ cwd }) => toolCallsInOrder([{ name: "write", arguments: { path: join(cwd, "out.txt"), content: "x" } }]));
    const out = join(rig.cwd, "out.txt");
    const sessionId = await createPiSession(rig, "ask");
    await send(rig, sessionId, "写");
    await waitApproval(rig, sessionId, 1);
    await rig.ipc({ channel: "session:interrupt", sessionId });
    await waitStatus(rig, sessionId, "interrupted");

    expect((await rig.ipc({ channel: "session:setPermMode", sessionId, permMode: "full" })).ok).toBe(true);
    expect(rig.sessions.get(sessionId)?.permMode).toBe("full");
    const list = await rig.ipc({ channel: "session:list" });
    expect(list.ok && list.sessions?.find((r) => r.id === sessionId)?.permMode).toBe("full");
    await send(rig, sessionId, "写");
    await waitStatus(rig, sessionId, "idle");
    expect(readFileSync(out, "utf8")).toBe("x");
    expect(approvalsOf(rig, sessionId)).toHaveLength(1);

    expect((await rig.ipc({ channel: "session:setPermMode", sessionId, permMode: "auto" })).ok).toBe(true);
    await send(rig, sessionId, "再写");
    await waitApproval(rig, sessionId, 2);
    expect(rig.sessions.get(sessionId)?.permMode).toBe("auto");
  }, 60_000);

  it("未知会话 → E_SESSION_NOT_FOUND；PTY 行 → 拒绝；非法档位 → E_SCHEMA", async () => {
    const rig = await makePiIpcRig(() => textStream(["不应到达"]));
    const sessionId = await createPiSession(rig, "auto");
    expect(await rig.ipc({ channel: "session:setPermMode", sessionId: "nope", permMode: "auto" })).toMatchObject({ ok: false, error: { code: "E_SESSION_NOT_FOUND" } });
    rig.sessions.insert({ id: "term-1", kind: "pty", cli: "pty", nativeSessionId: null, projectId: null, title: "终端", cwd: null, permMode: null, lastActiveAt: null, archivedAt: null });
    expect(await rig.ipc({ channel: "session:setPermMode", sessionId: "term-1", permMode: "full" })).toMatchObject({ ok: false, error: { code: "E_INTERNAL" } });
    expect(await rig.ipc({ channel: "session:setPermMode", sessionId, permMode: "yolo" as never })).toMatchObject({ ok: false, error: { code: "E_SCHEMA" } });
    expect(rig.sessions.get(sessionId)?.permMode).toBe("auto");
  }, 60_000);
});

describe("等待审批时取消（US08）", () => {
  it("终态顺序 turn_interrupted → session_status interrupted；排队消息不自动发送；迟到批准 E_APPROVAL_EXPIRED、文件不存在；可继续发新消息", async () => {
    const rig = await makePiIpcRig(({ cwd }) => {
      const write: ToolCall = { name: "write", arguments: { path: join(cwd, "late.txt"), content: "x" } };
      return (request) => (hasToolResult(request) || userSaid(request, "继续") ? FINAL : { kind: "toolCall", tool: write, chunks: [] });
    });
    const file = join(rig.cwd, "late.txt");
    const sessionId = await createPiSession(rig, "ask");
    await send(rig, sessionId, "写");
    const request = await waitApproval(rig, sessionId, 1);
    // 等待期间再发一条：进入排队，不发模型请求
    expect((await send(rig, sessionId, "排队的消息")).ok).toBe(true);
    expect(rig.chatRequests()).toBe(1);
    // 取消：审批结束、回合以固定终态顺序收口并落库
    expect((await rig.ipc({ channel: "session:interrupt", sessionId })).ok).toBe(true);
    await waitStatus(rig, sessionId, "interrupted");
    expect(rig.chat(sessionId).at(-2)?.type).toBe("turn_interrupted");
    expect(rig.chat(sessionId).at(-1)).toMatchObject({ type: "session_status", status: "interrupted" });
    expect(rig.sessions.get(sessionId)?.status).toBe("interrupted");
    // 排队消息没有自动发送；迟到的批准被拒、文件不存在
    await new Promise((r) => setTimeout(r, 500));
    expect(rig.chatRequests()).toBe(1);
    expect(await resolve(rig, sessionId, request.requestId, "allow-once")).toMatchObject({ ok: false, error: { code: "E_APPROVAL_EXPIRED" } });
    expect(existsSync(file)).toBe(false);
    // 会话保留，可继续发新消息
    expect((await send(rig, sessionId, "继续")).ok).toBe(true);
    await waitStatus(rig, sessionId, "idle");
    expect(rig.chatRequests()).toBe(2);
  }, 60_000);
});

describe("断开后的未决审批与迟到回复不能触发工具执行（ID02）", () => {
  it("等待审批时 Worker 被硬杀：会话置断开并通知；迟到的批准被拒、文件不存在；不自动重发", async () => {
    const rig = await makePiIpcRig(({ cwd }) => toolCallsInOrder([{ name: "write", arguments: { path: join(cwd, "lost.txt"), content: "x" } }]));
    const file = join(rig.cwd, "lost.txt");
    const sessionId = await createPiSession(rig, "ask");
    await send(rig, sessionId, "写");
    const request = await waitApproval(rig, sessionId, 1);
    rig.workers[0].kill();
    await waitForRig(() => rig.notifications.some((e) => e.type === "disconnected" && e.sessionId === sessionId), "断开通知");
    expect(rig.sessions.get(sessionId)?.status).toBe("disconnected");
    // 旧代次 Worker 迟到的消息（例：它那份未决审批「已执行完」的工具结果）不转发给渲染端——离线期间与重建之后都不转发
    const stale = { event: { type: "tool_completed", sessionId, seq: 9999, at: "2026-12-03T00:00:00Z", itemId: "call_stale", status: "completed", durationMs: 1, output: "" } };
    const staleForwarded = (): boolean => rig.forwarded.some((e) => "type" in e && "itemId" in e && e.itemId === "call_stale");
    rig.workers[0].proc.postToMain(stale);
    expect(staleForwarded()).toBe(false);
    // 迟到的批准：Worker 重建、会话以断开态重新收养后送达 → 那里没有待决审批 → 明确拒绝
    expect(await resolve(rig, sessionId, request.requestId, "allow-once")).toMatchObject({ ok: false, error: { code: "E_APPROVAL_EXPIRED" } });
    expect(rig.workers.length).toBeGreaterThan(1); // 确实经历了重建
    rig.workers[0].proc.postToMain(stale);
    expect(staleForwarded()).toBe(false);
    expect(existsSync(file)).toBe(false);
    expect(rig.chatRequests()).toBe(1); // 不自动重发
  }, 60_000);
});

describe("另一会话不受影响（US08）", () => {
  it("会话 A 等待审批时取消，正在流式的会话 B 照常运行到完成", async () => {
    const rig = await makePiIpcRig(({ cwd }) => {
      const write: ToolCall = { name: "write", arguments: { path: join(cwd, "a.txt"), content: "x" } };
      return (request) => (hasToolResult(request) ? FINAL : userSaid(request, "A-写") ? { kind: "toolCall", tool: write, chunks: [] } : { kind: "hang", chunks: ["B 的回复"] });
    });
    const a = await createPiSession(rig, "ask");
    const b = await createPiSession(rig, "auto");
    await send(rig, a, "A-写");
    await waitApproval(rig, a, 1);
    await send(rig, b, "B-聊");
    await waitForRig(() => rig.chat(b).some((e) => e.type === "message_delta"), "B 的首批增量");
    await rig.ipc({ channel: "session:interrupt", sessionId: a });
    await waitStatus(rig, a, "interrupted");
    expect(rig.sessions.get(b)?.status).toBe("running"); // B 仍在运行
    expect(approvalsOf(rig, b)).toEqual([]);
    rig.gw.release();
    await waitStatus(rig, b, "idle");
    expect(rig.chat(b).at(-2)?.type).toBe("turn_completed");
    expect(rig.chat(a).at(-1)).toMatchObject({ type: "session_status", status: "interrupted" });
  }, 60_000);
});

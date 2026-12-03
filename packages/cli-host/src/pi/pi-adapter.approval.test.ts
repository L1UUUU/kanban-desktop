// 用途：Pi 运行时「三档权限 / 审批 / 取消」的接线测试（#102；US06–08、ID01 / ID02 / ID05）—— 真实 Pi SDK + 进程内测试网关，
// 经 PiAdapter 的公共契约面（CliAdapter）断言：三档判定落到真实工具执行、批准前零副作用、拒绝后未执行、「总是允许」的作用范围、
// 多个工具请求以请求标识绑定、运行中切档、两种时机的取消与终态顺序、断开后的审批负例。全程只打 127.0.0.1 上的测试网关，不碰真实模型；
// 工具只在临时目录里操作（写临时文件、echo、sleep）。
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { AdapterEvent, ChatEvent } from "@kanban/ipc-schema";
import { PiAdapter } from "./pi-adapter";
import { startTestGateway, hasToolResult, usableModelEntry, type ChatReply, type ChatScript, type GatewayRequest, type TestGateway } from "../testing";

const opened: TestGateway[] = [];
const dirs: string[] = [];
afterEach(async () => {
  await Promise.all(opened.splice(0).map((g) => g.close()));
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

/** 建临时目录（用例结束后清理） */
function tmpDir(prefix: string): string {
  const d = mkdtempSync(join(tmpdir(), `kb-pia-${prefix}-`));
  dirs.push(d);
  return d;
}

/** 起测试网关（缺省一条可用模型） */
async function gateway(chat: ChatScript): Promise<TestGateway> {
  const gw = await startTestGateway({ catalog: [usableModelEntry()], chat });
  opened.push(gw);
  return gw;
}

/** 请求里最后一条用户消息是否就是这段文本（恢复后的请求带着整段历史，不能按「包含」判断） */
function lastUserSays(request: GatewayRequest, text: string): boolean {
  const messages = (request.body as { messages?: Array<{ role: string; content: unknown }> } | null)?.messages ?? [];
  const last = [...messages].reverse().find((m) => m.role === "user");
  return last !== undefined && JSON.stringify(last.content).includes(text);
}

/** 一套被测件：适配器 + 按会话取事件的收集器；dataDir 缺省新建（收养 / 恢复场景要复用同一段历史时传入） */
function makeAdapter(gw: TestGateway, dataDir: string = tmpDir("data")): { adapter: PiAdapter; chat: (sessionId: string) => ChatEvent[] } {
  const adapter = new PiAdapter({ dataDir, gateway: { baseUrl: gw.baseUrl, apiKey: "magpie-kanban-desktop", providerId: "magpie" } });
  const events: AdapterEvent[] = [];
  adapter.subscribe((e) => events.push(e));
  return { adapter, chat: (sessionId) => events.filter((e): e is ChatEvent => "type" in e && e.sessionId === sessionId) };
}

/** 轮询等待条件成立（真实 SDK / HTTP / 子进程为异步流） */
async function waitFor<T>(probe: () => T | undefined | false, what: string, timeoutMs = 20_000): Promise<T> {
  const start = Date.now();
  for (;;) {
    const value = probe();
    if (value !== undefined && value !== false) return value;
    if (Date.now() - start > timeoutMs) throw new Error(`等待超时（${timeoutMs}ms）：${what}`);
    await new Promise((r) => setTimeout(r, 50));
  }
}

/** 等到会话的最后一个事件是指定状态的 session_status，返回该会话的全部事件 */
async function waitStatus(chat: (sessionId: string) => ChatEvent[], sessionId: string, status: string): Promise<ChatEvent[]> {
  await waitFor(() => {
    const last = chat(sessionId).at(-1);
    return last?.type === "session_status" && last.status === status;
  }, `会话状态变为 ${status}`);
  return chat(sessionId);
}

/** 取会话里第一个指定类型的事件 */
function firstEvent<T extends ChatEvent["type"]>(events: ChatEvent[], type: T): Extract<ChatEvent, { type: T }> {
  const hit = events.find((e) => e.type === type);
  if (!hit) throw new Error(`没有 ${type} 事件`);
  return hit as Extract<ChatEvent, { type: T }>;
}

const approvalsOf = (events: ChatEvent[]): Extract<ChatEvent, { type: "approval_requested" }>[] =>
  events.filter((e): e is Extract<ChatEvent, { type: "approval_requested" }> => e.type === "approval_requested");

/** 等到会话出现第 n 个审批请求（n 从 1 起），返回它 */
async function waitApproval(chat: (sessionId: string) => ChatEvent[], sessionId: string, nth: number): Promise<Extract<ChatEvent, { type: "approval_requested" }>> {
  return waitFor(() => approvalsOf(chat(sessionId))[nth - 1], `第 ${nth} 个审批请求`);
}

/** 建会话（显式模型；permMode 缺省 = 自动档）并返回会话 id */
async function createSession(adapter: PiAdapter, cwd: string, permMode?: "ask" | "auto" | "full"): Promise<string> {
  const { sessionId } = await adapter.createSession({ cwd, model: "fake/model-a", ...(permMode ? { permMode } : {}) });
  return sessionId;
}

/** 网关收到的对话请求 */
function chatRequests(gw: TestGateway): GatewayRequest[] {
  return gw.requests().filter((r) => r.path === "/v1/chat/completions");
}

const FINAL: ChatReply = { kind: "text", chunks: ["好"] };

/** 对话脚本：每个「不带工具结果」的请求依次发 toolCalls 里的下一个工具调用；带工具结果的请求回一段收尾文本 */
function toolCallsInOrder(toolCalls: Array<{ name: string; arguments: Record<string, unknown> }>): ChatScript {
  let next = 0;
  return (request) => (hasToolResult(request) ? FINAL : { kind: "toolCall", tool: toolCalls[next++], chunks: [] });
}

describe("三档判定落到真实工具执行（US07）", () => {
  it("自动档（缺省）：项目目录内的只读操作直接执行、不弹审批；写文件进入审批，批准前没有副作用", async () => {
    const cwd = tmpDir("cwd");
    writeFileSync(join(cwd, "note.txt"), "hello");
    const out = join(cwd, "out.txt");
    const gw = await gateway(toolCallsInOrder([{ name: "read", arguments: { path: "note.txt" } }, { name: "write", arguments: { path: out, content: "x" } }]));
    const { adapter, chat } = makeAdapter(gw);
    const sessionId = await createSession(adapter, cwd);
    // 只读：整回合结束，没有任何审批请求，工具完成
    await adapter.sendTurn({ sessionId, text: "读" });
    const read = await waitStatus(chat, sessionId, "idle");
    expect(read.some((e) => e.type === "approval_requested")).toBe(false);
    expect(read.some((e) => e.type === "session_status" && e.status === "waiting")).toBe(false);
    expect(firstEvent(read, "tool_completed").status).toBe("completed");
    // 写：进入审批，批准前文件不存在
    await adapter.sendTurn({ sessionId, text: "写" });
    const request = await waitApproval(chat, sessionId, 1);
    expect(existsSync(out)).toBe(false);
    await adapter.resolveApproval({ sessionId, requestId: request.requestId, decision: "allow-once" });
    const written = await waitStatus(chat, sessionId, "idle");
    expect(readFileSync(out, "utf8")).toBe("x");
    expect(firstEvent(written.slice(read.length), "tool_completed").status).toBe("completed");
    expect(chatRequests(gw)).toHaveLength(4); // 读 + 收尾、写 + 收尾：各恰一次工具调用
  }, 40_000);

  it("自动档：越出项目目录的读与无法确认的读都进入审批", async () => {
    const cwd = tmpDir("cwd");
    const outside = tmpDir("outside");
    writeFileSync(join(outside, "secret.txt"), "s");
    const gw = await gateway(toolCallsInOrder([{ name: "read", arguments: { path: join(outside, "secret.txt") } }, { name: "read", arguments: { path: join(cwd, "missing.txt") } }]));
    const { adapter, chat } = makeAdapter(gw);
    const sessionId = await createSession(adapter, cwd);
    await adapter.sendTurn({ sessionId, text: "读外面" });
    expect((await waitApproval(chat, sessionId, 1)).command).toContain("secret.txt");
    await adapter.interruptTurn(sessionId);
    await waitStatus(chat, sessionId, "interrupted");
    await adapter.sendTurn({ sessionId, text: "读不存在的" });
    expect((await waitApproval(chat, sessionId, 2)).command).toContain("missing.txt");
  }, 40_000);

  it("请求档：只读操作也要逐次确认（两次读各弹一次审批）", async () => {
    const cwd = tmpDir("cwd");
    writeFileSync(join(cwd, "note.txt"), "hello");
    const gw = await gateway(toolCallsInOrder([{ name: "read", arguments: { path: "note.txt" } }, { name: "read", arguments: { path: "note.txt" } }]));
    const { adapter, chat } = makeAdapter(gw);
    const sessionId = await createSession(adapter, cwd, "ask");
    for (const [i, text] of ["读一", "读二"].entries()) {
      await adapter.sendTurn({ sessionId, text });
      const request = await waitApproval(chat, sessionId, i + 1);
      await adapter.resolveApproval({ sessionId, requestId: request.requestId, decision: "allow-once" });
      await waitStatus(chat, sessionId, "idle");
    }
    expect(approvalsOf(chat(sessionId))).toHaveLength(2);
    expect(new Set(approvalsOf(chat(sessionId)).map((e) => e.requestId)).size).toBe(2); // 逐次确认：两次读各一个请求标识
  }, 40_000);

  it("完全访问：显式选择后写文件不弹审批直接执行", async () => {
    const cwd = tmpDir("cwd");
    const out = join(cwd, "out.txt");
    const gw = await gateway(toolCallsInOrder([{ name: "write", arguments: { path: out, content: "直接" } }]));
    const { adapter, chat } = makeAdapter(gw);
    const sessionId = await createSession(adapter, cwd, "full");
    await adapter.sendTurn({ sessionId, text: "写" });
    const events = await waitStatus(chat, sessionId, "idle");
    expect(events.some((e) => e.type === "approval_requested")).toBe(false);
    expect(readFileSync(out, "utf8")).toBe("直接");
    expect(firstEvent(events, "tool_completed").status).toBe("completed");
  }, 40_000);
});

describe("「允许一次」只处理当前请求；「总是允许」仅适用于同一会话内的同一实际操作（ID05）", () => {
  it("总是允许：同目标再写（内容不同）不再询问；不同目标仍询问；其它会话仍按自己的权限处理", async () => {
    const cwd = tmpDir("cwd");
    const fileA = join(cwd, "a.txt");
    const fileB = join(cwd, "b.txt");
    const writeA = (content: string) => ({ name: "write", arguments: { path: fileA, content } });
    const gw = await gateway(toolCallsInOrder([writeA("第一次"), writeA("第二次"), { name: "write", arguments: { path: fileB, content: "b" } }, writeA("别的会话")]));
    const { adapter, chat } = makeAdapter(gw);
    const s1 = await createSession(adapter, cwd, "ask");
    // 第一次写 a.txt：弹审批 → 总是允许 → 执行
    await adapter.sendTurn({ sessionId: s1, text: "写 a" });
    const first = await waitApproval(chat, s1, 1);
    await adapter.resolveApproval({ sessionId: s1, requestId: first.requestId, decision: "allow-always" });
    await waitStatus(chat, s1, "idle");
    expect(readFileSync(fileA, "utf8")).toBe("第一次");
    // 同一会话再写 a.txt（内容不同）：同一实际操作 → 不再询问，直接执行
    await adapter.sendTurn({ sessionId: s1, text: "再写 a" });
    expect(approvalsOf(await waitStatus(chat, s1, "idle"))).toHaveLength(1);
    expect(readFileSync(fileA, "utf8")).toBe("第二次");
    // 写 b.txt：不同操作 → 仍然询问
    await adapter.sendTurn({ sessionId: s1, text: "写 b" });
    const other = await waitApproval(chat, s1, 2);
    expect(other.command).toContain("b.txt");
    await adapter.resolveApproval({ sessionId: s1, requestId: other.requestId, decision: "deny" });
    await waitStatus(chat, s1, "idle");
    expect(existsSync(fileB)).toBe(false);
    // 其它会话写 a.txt：不继承总是允许，按它自己的权限处理（请求档 → 询问）
    const s2 = await createSession(adapter, cwd, "ask");
    await adapter.sendTurn({ sessionId: s2, text: "写 a" });
    const foreign = await waitApproval(chat, s2, 1);
    expect(foreign.command).toContain("a.txt");
    await adapter.resolveApproval({ sessionId: s2, requestId: foreign.requestId, decision: "deny" });
    await waitStatus(chat, s2, "idle");
    expect(readFileSync(fileA, "utf8")).toBe("第二次"); // 另一会话的拒绝没有改动 a.txt
  }, 40_000);

  it("允许一次：同目标的下一次写入仍要询问", async () => {
    const cwd = tmpDir("cwd");
    const fileA = join(cwd, "a.txt");
    const writeA = (content: string) => ({ name: "write", arguments: { path: fileA, content } });
    const gw = await gateway(toolCallsInOrder([writeA("一"), writeA("二")]));
    const { adapter, chat } = makeAdapter(gw);
    const sessionId = await createSession(adapter, cwd, "ask");
    await adapter.sendTurn({ sessionId, text: "写" });
    await adapter.resolveApproval({ sessionId, requestId: (await waitApproval(chat, sessionId, 1)).requestId, decision: "allow-once" });
    await waitStatus(chat, sessionId, "idle");
    await adapter.sendTurn({ sessionId, text: "再写" });
    await waitApproval(chat, sessionId, 2); // 允许一次只处理当前请求
  }, 40_000);
});

describe("运行中切换权限档位：下一个工具动作按新档位判定", () => {
  it("请求 → 完全访问：同会话里原本要审批的写入不再询问；再切回请求：下一次写入重新询问；切自动：项目内只读放行、写入仍询问", async () => {
    const cwd = tmpDir("cwd");
    writeFileSync(join(cwd, "note.txt"), "hello");
    const out = join(cwd, "out.txt");
    const writeOut = { name: "write", arguments: { path: out, content: "x" } };
    // 依次：第 1 回合（请求档，取消）→ 第 2 回合（完全访问）→ 第 3 回合（切回请求，取消）→ 第 4 回合（自动档的只读）→ 第 5 回合（自动档的写入）
    const gw = await gateway(toolCallsInOrder([writeOut, writeOut, writeOut, { name: "read", arguments: { path: "note.txt" } }, writeOut]));
    const { adapter, chat } = makeAdapter(gw);
    const sessionId = await createSession(adapter, cwd, "ask");
    // 请求档：写入要审批 —— 先取消这一回合，不产生副作用
    await adapter.sendTurn({ sessionId, text: "写" });
    await waitApproval(chat, sessionId, 1);
    await adapter.interruptTurn(sessionId);
    await waitStatus(chat, sessionId, "interrupted");
    // 切到完全访问：下一次写入直接执行
    await adapter.setPermMode({ sessionId, permMode: "full" });
    await adapter.sendTurn({ sessionId, text: "写" });
    expect(approvalsOf(await waitStatus(chat, sessionId, "idle"))).toHaveLength(1);
    expect(readFileSync(out, "utf8")).toBe("x");
    // 切回请求：下一次写入重新询问
    await adapter.setPermMode({ sessionId, permMode: "ask" });
    await adapter.sendTurn({ sessionId, text: "写" });
    await waitApproval(chat, sessionId, 2);
    await adapter.interruptTurn(sessionId);
    await waitStatus(chat, sessionId, "interrupted");
    // 切到自动：项目内只读放行；之后的写入仍进入审批
    await adapter.setPermMode({ sessionId, permMode: "auto" });
    await adapter.sendTurn({ sessionId, text: "读" });
    expect(approvalsOf(await waitStatus(chat, sessionId, "idle"))).toHaveLength(2);
    await adapter.sendTurn({ sessionId, text: "写" });
    await waitApproval(chat, sessionId, 3);
  }, 40_000);

  it("切档只影响目标会话；未知会话 → E_SESSION_NOT_FOUND", async () => {
    const cwd = tmpDir("cwd");
    const out = join(cwd, "out.txt");
    const writeOut = { name: "write", arguments: { path: out, content: "x" } };
    const gw = await gateway(toolCallsInOrder([writeOut, writeOut]));
    const { adapter, chat } = makeAdapter(gw);
    const a = await createSession(adapter, cwd, "ask");
    const b = await createSession(adapter, cwd, "ask");
    await adapter.setPermMode({ sessionId: a, permMode: "full" });
    await adapter.sendTurn({ sessionId: b, text: "写" }); // b 仍是请求档
    await waitApproval(chat, b, 1);
    await adapter.resolveApproval({ sessionId: b, requestId: approvalsOf(chat(b))[0].requestId, decision: "deny" });
    await waitStatus(chat, b, "idle");
    await adapter.sendTurn({ sessionId: a, text: "写" });
    expect(approvalsOf(await waitStatus(chat, a, "idle"))).toHaveLength(0);
    expect(readFileSync(out, "utf8")).toBe("x");
    await expect(adapter.setPermMode({ sessionId: "nope", permMode: "auto" })).rejects.toMatchObject({ code: "E_SESSION_NOT_FOUND" });
  }, 40_000);

  it("断开的会话也可切档：恢复后按新档位判定", async () => {
    const cwd = tmpDir("cwd");
    const dataDir = tmpDir("data");
    const out = join(cwd, "out.txt");
    const writeOut = { name: "write", arguments: { path: out, content: "x" } };
    const gw = await gateway((request) => (hasToolResult(request) || lastUserSays(request, "你好") ? FINAL : { kind: "toolCall", tool: writeOut, chunks: [] }));
    const { adapter, chat } = makeAdapter(gw, dataDir);
    const created = await adapter.createSession({ cwd, model: "fake/model-a", permMode: "ask" });
    await adapter.sendTurn({ sessionId: created.sessionId, text: "你好" }); // 留下一段已落盘的对话
    await waitStatus(chat, created.sessionId, "idle");
    await adapter.dispose({ sessionId: created.sessionId });
    // 应用重启后的收养形态：登记为断开态 → 切档 → 恢复 → 下一个工具动作按新档位判定
    await adapter.adoptSession({ sessionId: created.sessionId, nativeSessionId: created.nativeSessionId!, cwd, permMode: "ask" });
    await adapter.setPermMode({ sessionId: created.sessionId, permMode: "full" });
    await adapter.resume(created.sessionId);
    await adapter.sendTurn({ sessionId: created.sessionId, text: "写" });
    const events = await waitStatus(chat, created.sessionId, "idle");
    expect(events.filter((e) => e.type === "approval_requested")).toHaveLength(0); // 恢复后的写入按完全访问档直接执行
    expect(readFileSync(out, "utf8")).toBe("x");
  }, 40_000);
});

describe("取消的两种时机（US08）", () => {
  /** 进程是否还活着（Windows 上 process.kill(pid, 0) 只做存在性探测） */
  const alive = (pid: number): boolean => {
    try {
      process.kill(pid, 0);
      return true;
    } catch {
      return false;
    }
  };

  it.skipIf(process.platform !== "win32")("执行工具时取消：获准的长跑命令连同其进程被结束，工具卡「已中断」，终态顺序固定，会话可继续", async () => {
    const cwd = tmpDir("cwd");
    const pidFile = join(cwd, "pid.txt");
    // 获准命令 = 当前 Windows 用户权限下的 powershell：写下自己的 pid 后长跑（无害：只写临时文件、sleep）
    const command = `$PID | Set-Content -LiteralPath '${pidFile.replace(/'/g, "''")}' ; Start-Sleep -Seconds 60`;
    const gw = await gateway((request) =>
      hasToolResult(request) || JSON.stringify(request.body ?? "").includes("继续") ? FINAL : { kind: "toolCall", tool: { name: "powershell", arguments: { command } }, chunks: [] },
    );
    const { adapter, chat } = makeAdapter(gw);
    const sessionId = await createSession(adapter, cwd, "ask");
    await adapter.sendTurn({ sessionId, text: "跑" });
    const request = await waitApproval(chat, sessionId, 1);
    await adapter.resolveApproval({ sessionId, requestId: request.requestId, decision: "allow-once" });
    await waitFor(() => existsSync(pidFile), "命令进程启动并写下自己的 pid");
    const pid = Number(readFileSync(pidFile, "utf8").trim());
    expect(alive(pid)).toBe(true);
    // 执行中取消
    await adapter.interruptTurn(sessionId);
    const events = await waitStatus(chat, sessionId, "interrupted");
    expect(events.at(-2)?.type).toBe("turn_interrupted");
    expect(events.at(-1)).toMatchObject({ type: "session_status", status: "interrupted" });
    expect(events.filter((e) => e.type === "tool_completed").at(-1)).toMatchObject({ itemId: request.itemId, status: "interrupted" });
    await waitFor(() => !alive(pid), "命令进程被结束", 10_000);
    expect(chatRequests(gw)).toHaveLength(1); // 取消后没有把工具结果再送去模型
    // 会话保留，可继续
    await adapter.sendTurn({ sessionId, text: "继续" });
    const next = await waitStatus(chat, sessionId, "idle");
    expect(next.filter((e) => e.type === "turn_started")).toHaveLength(2);
  }, 60_000);

  it("等待审批时取消：队列清空（等待期间排队的消息不自动发送）、迟到批准无效、工具未执行", async () => {
    const cwd = tmpDir("cwd");
    const file = join(cwd, "queued.txt");
    const gw = await gateway((request) => (hasToolResult(request) || JSON.stringify(request.body ?? "").includes("继续") ? FINAL : { kind: "toolCall", tool: { name: "write", arguments: { path: file, content: "x" } }, chunks: [] }));
    const { adapter, chat } = makeAdapter(gw);
    const sessionId = await createSession(adapter, cwd, "ask");
    await adapter.sendTurn({ sessionId, text: "写" });
    const request = await waitApproval(chat, sessionId, 1);
    await adapter.sendTurn({ sessionId, text: "排队的那条" }); // 忙态 → 入队
    expect(chatRequests(gw)).toHaveLength(1);
    await adapter.interruptTurn(sessionId);
    const events = await waitStatus(chat, sessionId, "interrupted");
    expect(events.at(-2)?.type).toBe("turn_interrupted");
    await new Promise((r) => setTimeout(r, 400));
    expect(chatRequests(gw)).toHaveLength(1); // 排队消息没有自动发送
    expect(existsSync(file)).toBe(false);
    await expect(adapter.resolveApproval({ sessionId, requestId: request.requestId, decision: "allow-once" })).rejects.toMatchObject({ code: "E_APPROVAL_EXPIRED" });
    await adapter.sendTurn({ sessionId, text: "继续" }); // 新消息才开新回合
    await waitStatus(chat, sessionId, "idle");
    expect(chatRequests(gw)).toHaveLength(2);
  }, 40_000);
});

describe("多个工具请求以各自的请求标识关联决策（ID05）", () => {
  it("同一条助手消息里的两个工具调用：审批逐个到达、标识各异；用第一个的标识回复第二个 → E_APPROVAL_EXPIRED，第二个仍待决且未执行", async () => {
    const cwd = tmpDir("cwd");
    const fileA = join(cwd, "a.txt");
    const fileB = join(cwd, "b.txt");
    const gw = await gateway((request) =>
      hasToolResult(request)
        ? FINAL
        : { kind: "toolCall", tool: [{ name: "write", arguments: { path: fileA, content: "A" } }, { name: "write", arguments: { path: fileB, content: "B" } }] },
    );
    const { adapter, chat } = makeAdapter(gw);
    const sessionId = await createSession(adapter, cwd, "ask");
    await adapter.sendTurn({ sessionId, text: "写两个" });
    const first = await waitApproval(chat, sessionId, 1);
    // 第一个待决期间第二个请求还没出现（SDK 逐个准备工具调用）：任一时刻至多一张待决审批，两个文件都还没有副作用
    await new Promise((r) => setTimeout(r, 300));
    expect(approvalsOf(chat(sessionId))).toHaveLength(1);
    expect(existsSync(fileA)).toBe(false);
    expect(existsSync(fileB)).toBe(false);
    // 允许第一个 → 第二个请求随后到达，标识不同
    await adapter.resolveApproval({ sessionId, requestId: first.requestId, decision: "allow-once" });
    const second = await waitApproval(chat, sessionId, 2);
    expect(second.requestId).not.toBe(first.requestId);
    // 用第一个（已决）的标识回复第二个：明确拒绝；第二个仍待决、未被放行
    await expect(adapter.resolveApproval({ sessionId, requestId: first.requestId, decision: "allow-once" })).rejects.toMatchObject({ code: "E_APPROVAL_EXPIRED" });
    await new Promise((r) => setTimeout(r, 300));
    expect(existsSync(fileB)).toBe(false);
    expect(chat(sessionId).at(-1)).toMatchObject({ type: "session_status", status: "waiting" });
    // 拒绝第二个：a 已写入、b 未写入，两张工具卡各是各的终态（被拒的调用在准备阶段即终结，获准的调用随后才执行——终态先后与卡片顺序无关）
    await adapter.resolveApproval({ sessionId, requestId: second.requestId, decision: "deny" });
    const events = await waitStatus(chat, sessionId, "idle");
    expect(readFileSync(fileA, "utf8")).toBe("A");
    expect(existsSync(fileB)).toBe(false);
    const statusByItem: Record<string, string> = {};
    for (const e of events) if (e.type === "tool_completed") statusByItem[e.itemId] = e.status;
    expect(statusByItem).toEqual({ [first.itemId]: "completed", [second.itemId]: "denied" });
  }, 40_000);

  it.skipIf(process.platform !== "win32")("同一 requestId 回复两次只执行一次（获准命令以追加方式写临时文件，文件里恰一行）", async () => {
    const cwd = tmpDir("cwd");
    const file = join(cwd, "count.txt");
    const append = { name: "powershell", arguments: { command: `Add-Content -LiteralPath '${file.replace(/'/g, "''")}' -Value 'line'` } };
    const gw = await gateway(toolCallsInOrder([append]));
    const { adapter, chat } = makeAdapter(gw);
    const sessionId = await createSession(adapter, cwd, "ask");
    await adapter.sendTurn({ sessionId, text: "追加一行" });
    const request = await waitApproval(chat, sessionId, 1);
    expect(request.command).toContain("Add-Content");
    await adapter.resolveApproval({ sessionId, requestId: request.requestId, decision: "allow-once" });
    const events = await waitStatus(chat, sessionId, "idle");
    expect(firstEvent(events, "tool_completed").status).toBe("completed");
    expect(readFileSync(file, "utf8").trim()).toBe("line");
    // 同一标识再回复一次：明确拒绝，命令没有再执行
    await expect(adapter.resolveApproval({ sessionId, requestId: request.requestId, decision: "allow-once" })).rejects.toMatchObject({ code: "E_APPROVAL_EXPIRED" });
    await new Promise((r) => setTimeout(r, 300));
    expect(readFileSync(file, "utf8").trim()).toBe("line");
    expect(chatRequests(gw)).toHaveLength(2);
  }, 40_000);
});

// 用途：Pi 运行时「会话登记 / 历史 / 恢复」的接线测试（#100；ID01 / ID02、US03 / US08 / US09）—— 真实 Pi SDK + 进程内测试网关，
// 经 PiAdapter 的公共契约面断言：「已接受 / 已落盘」判定点、只读历史投影（历史字节一致、不需网关、缺失原因）、续写同一会话文件的恢复、
// 重启不自动重发、两条会话并行互不串扰。全程只打 127.0.0.1 上的测试网关，不碰真实模型。
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { AdapterEvent, ChatEvent } from "@kanban/ipc-schema";
import { startTestGateway, type ChatScript, type TestGateway } from "../testing/test-gateway";
import { DEFAULT_MODEL_ID, REPLIES, hangUntilReleased, textStream, toolCallThenText, usableModelEntry } from "../testing/test-gateway-scripts";
import { PiAdapter } from "./pi-adapter";
import { findPiSessionFile } from "./session-file";
import { resolvePiPaths } from "./session-store";

const sha = (text: string): string => createHash("sha256").update(text).digest("hex");

const opened: TestGateway[] = [];
const dirs: string[] = [];
afterEach(async () => {
  await Promise.all(opened.splice(0).map((g) => g.close()));
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

/** 建临时目录（用例结束后清理） */
function tmpDir(prefix: string): string {
  const d = mkdtempSync(join(tmpdir(), `kb-pis-${prefix}-`));
  dirs.push(d);
  return d;
}

/** 起测试网关（缺省一条可用模型） */
async function gateway(chat?: ChatScript): Promise<TestGateway> {
  const gw = await startTestGateway({ catalog: [usableModelEntry()], ...(chat ? { chat } : {}) });
  opened.push(gw);
  return gw;
}

/** 一套被测件：适配器 + 按会话取事件的收集器；gw 为 null = 未配置网关；dataDir 缺省新建（重开场景传入上一段的数据目录） */
function makeAdapter(gw: TestGateway | null, dataDir: string = tmpDir("data")): { adapter: PiAdapter; dataDir: string; chat: (sessionId: string) => ChatEvent[] } {
  const adapter = new PiAdapter({ dataDir, gateway: gw ? { baseUrl: gw.baseUrl, apiKey: "magpie-kanban-desktop", providerId: "magpie" } : null });
  const events: AdapterEvent[] = [];
  adapter.subscribe((e) => events.push(e));
  return { adapter, dataDir, chat: (sessionId) => events.filter((e): e is ChatEvent => "type" in e && e.sessionId === sessionId) };
}

/** 轮询等待条件成立（真实 SDK / HTTP / 落盘为异步流） */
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

/** 建会话（显式模型）并返回应用会话 id 与 Pi 会话 id */
async function createSession(adapter: PiAdapter, cwd: string): Promise<{ sessionId: string; nativeSessionId: string }> {
  const r = await adapter.createSession({ cwd, model: DEFAULT_MODEL_ID });
  return { sessionId: r.sessionId, nativeSessionId: r.nativeSessionId! };
}

/** 网关收到的对话请求数 */
function chatRequests(gw: TestGateway): number {
  return gw.requests().filter((r) => r.path === "/v1/chat/completions").length;
}

/** 会话文件全文（不存在即抛并附目录内容） */
function sessionText(dataDir: string, nativeSessionId: string): string {
  const sessionsDir = resolvePiPaths(dataDir).sessionsDir;
  const file = findPiSessionFile(sessionsDir, nativeSessionId);
  if (!file) throw new Error(`会话文件不存在：${nativeSessionId}；目录内容：${readdirSync(sessionsDir).join(", ")}`);
  return readFileSync(file, "utf8");
}

describe("「已接受 / 已落盘」判定点（ID01）", () => {
  it("sendTurn 在运行时接受回合并把用户消息落盘之后才返回：返回时会话文件已存在且含这条消息", async () => {
    // 首个对话请求挂起不放：回合停在流式阶段，sendTurn 的返回时刻只取决于「接受 + 落盘」，与回合结束无关
    const gw = await gateway(hangUntilReleased(["开始"]));
    const { adapter, dataDir, chat } = makeAdapter(gw);
    const { sessionId, nativeSessionId } = await createSession(adapter, tmpDir("cwd"));

    await adapter.sendTurn({ sessionId, text: "首条消息" });

    expect(sessionText(dataDir, nativeSessionId)).toContain("首条消息");
    expect(chatRequests(gw)).toBe(0); // 返回时首个模型请求尚未发出（落盘先于请求）
    // 返回时回合仍在进行（最后一个状态事件是 running；首个模型响应尚未到达）
    const statuses = chat(sessionId).filter((e) => e.type === "session_status");
    expect(statuses.at(-1)).toMatchObject({ type: "session_status", status: "running" });
    // 回合继续：模型请求发出、流挂起直到网关放行，放行后回合正常收尾
    await waitFor(() => chatRequests(gw) === 1, "首个对话请求");
    gw.release();
    await waitStatus(chat, sessionId, "idle");
  }, 40_000);

  it("SDK 事实：用户消息落盘先于首个模型请求（未落盘 ⇒ 尚未发出任何模型请求，回滚重发不会造成重复执行）", async () => {
    const gw = await gateway(textStream([...REPLIES.streamedReply]));
    const { adapter, dataDir, chat } = makeAdapter(gw);
    const { sessionId, nativeSessionId } = await createSession(adapter, tmpDir("cwd"));
    void adapter.sendTurn({ sessionId, text: "先落盘再请求" }).catch(() => undefined);
    await waitFor(() => chatRequests(gw) >= 1, "首个对话请求");
    expect(sessionText(dataDir, nativeSessionId)).toContain("先落盘再请求");
    await waitStatus(chat, sessionId, "idle");
  }, 40_000);
});

describe("首条消息的落盘边界", () => {
  it("网关不可用时创建会话：明确失败、不建会话目录（无会话可登记）", async () => {
    const { adapter, dataDir } = makeAdapter(null);
    await expect(adapter.createSession({ cwd: tmpDir("cwd"), model: DEFAULT_MODEL_ID })).rejects.toMatchObject({ code: "E_INTERNAL" });
    expect(existsSync(resolvePiPaths(dataDir).sessionsDir)).toBe(false);
  }, 40_000);

  it("首条已被接受并落盘、随后网关出错：回合以明确失败收口，会话与首条消息保留（不重跑）", async () => {
    const gw = await gateway(() => ({ kind: "httpError", status: 503, message: "gateway down", type: "server_error" }));
    const { adapter, dataDir, chat } = makeAdapter(gw);
    const { sessionId, nativeSessionId } = await createSession(adapter, tmpDir("cwd"));
    await adapter.sendTurn({ sessionId, text: "网关会失败" });
    const events = await waitStatus(chat, sessionId, "idle");
    expect(events.some((e) => e.type === "session_error")).toBe(true);
    expect(sessionText(dataDir, nativeSessionId)).toContain("网关会失败");
    expect(chatRequests(gw)).toBe(1);
  }, 40_000);
});

/** 第一段：跑一个「工具调用 → 批准 → 收尾文本」的回合，留下含工具结果的历史；返回会话身份与数据目录 */
async function runToolTurn(): Promise<{ dataDir: string; cwd: string; sessionId: string; nativeSessionId: string; path: string; file: string }> {
  const cwd = tmpDir("cwd");
  const file = join(cwd, "approved.txt");
  const gw = await gateway(toolCallThenText({ name: "write", arguments: { path: file, content: "kanban" } }, [...REPLIES.afterTool], ["我来写文件。"]));
  const { adapter, dataDir, chat } = makeAdapter(gw);
  const { sessionId, nativeSessionId } = await createSession(adapter, cwd);
  await adapter.sendTurn({ sessionId, text: "写文件" });
  const waiting = await waitFor(() => {
    const hit = chat(sessionId).find((e): e is Extract<ChatEvent, { type: "approval_requested" }> => e.type === "approval_requested");
    return hit ? chat(sessionId) : false;
  }, "审批请求");
  const request = waiting.find((e): e is Extract<ChatEvent, { type: "approval_requested" }> => e.type === "approval_requested")!;
  await adapter.resolveApproval({ sessionId, requestId: request.requestId, decision: "allow-once" });
  await waitStatus(chat, sessionId, "idle");
  await adapter.dispose(); // 正常退出
  opened.splice(opened.indexOf(gw), 1);
  await gw.close(); // 之后网关不可用
  const path = findPiSessionFile(resolvePiPaths(dataDir).sessionsDir, nativeSessionId)!;
  return { dataDir, cwd, sessionId, nativeSessionId, path, file };
}

describe("只读查看历史（US09：重启后按已登记身份读回，不启动 Agent、不调模型、不写历史）", () => {
  it("重开后 readHistory 读回已保存的助手文本与工具卡；不需要网关；读取前后历史文件字节一致、目录无新文件", async () => {
    const { dataDir, cwd, sessionId, nativeSessionId, path } = await runToolTurn();
    const before = sha(readFileSync(path, "utf8"));

    // 重开：新适配器实例（同一数据目录），未配置网关
    const { adapter } = makeAdapter(null, dataDir);
    await adapter.adoptSession({ sessionId, nativeSessionId, cwd });
    const events = await adapter.readHistory(sessionId);

    const text = events.filter((e): e is Extract<ChatEvent, { type: "message_delta" }> => e.type === "message_delta").map((e) => e.delta).join("");
    expect(text).toBe("我来写文件。" + REPLIES.afterTool.join(""));
    const tool = events.find((e): e is Extract<ChatEvent, { type: "tool_completed" }> => e.type === "tool_completed");
    expect(tool).toMatchObject({ status: "completed" });
    expect(events.some((e) => e.type === "tool_started" && e.tool === "write")).toBe(true);
    const seqs = events.map((e) => e.seq);
    expect(seqs[0]).toBe(1);
    for (let i = 1; i < seqs.length; i++) expect(seqs[i]).toBeGreaterThan(seqs[i - 1]);
    expect(events.every((e) => e.sessionId === sessionId)).toBe(true);
    expect(events.some((e) => e.type === "session_status")).toBe(false); // 不用历史状态冒充当前态
    // 只读：字节一致、无新文件
    expect(sha(readFileSync(path, "utf8"))).toBe(before);
    expect(readdirSync(resolvePiPaths(dataDir).sessionsDir)).toEqual([basename(path)]);
  }, 60_000);

  it("readTranscript：user / assistant 双视角转录（工具调用带标注），来自同一份会话文件", async () => {
    const { dataDir, cwd, sessionId, nativeSessionId, path } = await runToolTurn();
    const before = sha(readFileSync(path, "utf8"));
    const { adapter } = makeAdapter(null, dataDir);
    await adapter.adoptSession({ sessionId, nativeSessionId, cwd });
    const transcript = await adapter.readTranscript(sessionId);
    expect(transcript).toEqual([
      { role: "user", text: "写文件" },
      { role: "assistant", text: "我来写文件。" },
      { role: "assistant", text: "", tool: { name: "write", summary: expect.stringContaining("approved.txt") } },
      { role: "assistant", text: REPLIES.afterTool.join("") },
    ]);
    expect(sha(readFileSync(path, "utf8"))).toBe(before);
  }, 60_000);

  it("历史缺失 / 无法读取：按具体原因拒绝（文件不存在 / 不是有效会话文件 / 版本不支持），不返回空历史冒充成功", async () => {
    const { adapter, dataDir } = makeAdapter(null);
    const cwd = tmpDir("cwd");
    await adapter.adoptSession({ sessionId: "s-nofile", nativeSessionId: "s-nofile", cwd });
    await expect(adapter.readHistory("s-nofile")).rejects.toMatchObject({ code: "E_INTERNAL", message: expect.stringContaining("不存在") });

    const sessionsDir = resolvePiPaths(dataDir).sessionsDir;
    mkdirSync(sessionsDir, { recursive: true });
    writeFileSync(join(sessionsDir, "2026-12-02T10-00-00-000Z_s-empty.jsonl"), "", "utf8");
    writeFileSync(
      join(sessionsDir, "2026-12-02T10-00-00-000Z_s-newer.jsonl"),
      `${JSON.stringify({ type: "session", version: 99, id: "s-newer", timestamp: "2026-12-02T10:00:00.000Z", cwd })}\n`,
      "utf8",
    );
    await adapter.adoptSession({ sessionId: "a-empty", nativeSessionId: "s-empty", cwd });
    await adapter.adoptSession({ sessionId: "a-newer", nativeSessionId: "s-newer", cwd });
    await expect(adapter.readHistory("a-empty")).rejects.toMatchObject({ code: "E_INTERNAL", message: expect.stringContaining("不是有效的 Pi 会话文件") });
    await expect(adapter.readHistory("a-newer")).rejects.toMatchObject({ code: "E_INTERNAL", message: expect.stringContaining("版本") });
    // 转录入口：尚无历史返回空数组（诚实），损坏 / 版本不支持同样明确拒绝
    expect(await adapter.readTranscript("s-nofile")).toEqual([]);
    await expect(adapter.readTranscript("a-newer")).rejects.toMatchObject({ code: "E_INTERNAL" });
  }, 40_000);
});

describe("恢复（US09：模型可用后从这条 Kanban 会话继续；US08：不自动重发、不重做工具动作）", () => {
  it("断开会话 resume 续接同一会话文件：不新建文件、旧内容原样保留、新消息追加在后；沿用会话记录的模型；seq 接在只读投影之后", async () => {
    const { dataDir, cwd, sessionId, nativeSessionId, path } = await runToolTurn();
    const before = readFileSync(path, "utf8");
    const gw = await gateway(textStream(["恢复后的回答"]));
    const { adapter, chat } = makeAdapter(gw, dataDir);
    await adapter.adoptSession({ sessionId, nativeSessionId, cwd });
    const projection = await adapter.readHistory(sessionId);

    await adapter.resume(sessionId);
    expect(chat(sessionId).at(-1)).toMatchObject({ type: "session_status", status: "idle" });
    expect(chatRequests(gw)).toBe(0); // 恢复本身不发消息

    await adapter.sendTurn({ sessionId, text: "恢复后继续" });
    await waitStatus(chat, sessionId, "idle");

    // 同一文件被续写：目录里仍只有它，旧字节是前缀，新对话追加在后
    expect(readdirSync(resolvePiPaths(dataDir).sessionsDir)).toEqual([basename(path)]);
    const after = readFileSync(path, "utf8");
    expect(after.startsWith(before)).toBe(true);
    expect(after).toContain("恢复后继续");
    // 模型 = 会话里记录的最后一次选择（目录完整 ID）
    expect(gw.requests().filter((r) => r.path === "/v1/chat/completions").map((r) => r.model)).toEqual([DEFAULT_MODEL_ID]);
    // seq 续接：快照 = 只读投影 + 之后的实时事件，整体严格递增
    const snapshot = await adapter.readHistory(sessionId);
    expect(snapshot.slice(0, projection.length)).toEqual(projection);
    expect(snapshot.length).toBeGreaterThan(projection.length);
    const seqs = snapshot.map((e) => e.seq);
    for (let i = 1; i < seqs.length; i++) expect(seqs[i]).toBeGreaterThan(seqs[i - 1]);
    expect(sha(readFileSync(path, "utf8"))).toBe(sha(after)); // readHistory 不写文件
  }, 60_000);

  it("网关不可用时 resume 明确失败（不换模型、零对话请求）；已保存的历史仍可查看、字节不变", async () => {
    const { dataDir, cwd, sessionId, nativeSessionId, path } = await runToolTurn();
    const before = sha(readFileSync(path, "utf8"));
    // 指向一个没有服务听的回环端口 = 网关未运行
    const { adapter } = makeAdapter(null, dataDir);
    await adapter.adoptSession({ sessionId, nativeSessionId, cwd });
    const unreachable = new PiAdapter({ dataDir, gateway: { baseUrl: "http://127.0.0.1:1", apiKey: "magpie-kanban-desktop", providerId: "magpie" } });
    await unreachable.adoptSession({ sessionId, nativeSessionId, cwd });
    // #101：网关未运行是可区分的来源状态（E_GATEWAY_UNREACHABLE），不再是笼统的 E_INTERNAL
    await expect(unreachable.resume(sessionId)).rejects.toMatchObject({ code: "E_GATEWAY_UNREACHABLE", message: expect.stringContaining("不可达") });
    await expect(adapter.resume(sessionId)).rejects.toMatchObject({ code: "E_INTERNAL" }); // 未配置网关
    await expect(unreachable.sendTurn({ sessionId, text: "不应发出" })).rejects.toMatchObject({ code: "E_INTERNAL" });
    expect((await adapter.readHistory(sessionId)).length).toBeGreaterThan(0);
    expect(sha(readFileSync(path, "utf8"))).toBe(before);
  }, 60_000);

  it("会话记录的模型已不在目录里：resume 拒绝并说明原因，不回退到别的模型、零对话请求", async () => {
    const { dataDir, cwd, sessionId, nativeSessionId } = await runToolTurn();
    const gw = await startTestGateway({ catalog: [usableModelEntry("fake/other-model")] });
    opened.push(gw);
    const { adapter } = makeAdapter(gw, dataDir);
    await adapter.adoptSession({ sessionId, nativeSessionId, cwd });
    await expect(adapter.resume(sessionId)).rejects.toMatchObject({ code: "E_INTERNAL", message: expect.stringContaining(DEFAULT_MODEL_ID) });
    expect(chatRequests(gw)).toBe(0);
  }, 60_000);

  it("重启收养不自动重发：adoptSession 只登记断开态（唯一事件 = session_status disconnected），恢复后也不发任何消息，直到用户再发", async () => {
    const { dataDir, cwd, sessionId, nativeSessionId } = await runToolTurn();
    const gw = await gateway(textStream(["不应被请求到"]));
    const { adapter, chat } = makeAdapter(gw, dataDir);
    await adapter.adoptSession({ sessionId, nativeSessionId, cwd });
    expect(chat(sessionId).map((e) => e.type)).toEqual(["session_status"]);
    expect(chat(sessionId)[0]).toMatchObject({ status: "disconnected" });
    await adapter.resume(sessionId);
    await new Promise((r) => setTimeout(r, 300));
    expect(chatRequests(gw)).toBe(0);
    expect(chat(sessionId).map((e) => e.type)).toEqual(["session_status", "session_status"]);
  }, 60_000);

  it("在线会话 resume 不重建：回到空闲即可继续，历史文件不变", async () => {
    const gw = await gateway(textStream(["好"]));
    const { adapter, dataDir, chat } = makeAdapter(gw);
    const { sessionId, nativeSessionId } = await createSession(adapter, tmpDir("cwd"));
    await adapter.sendTurn({ sessionId, text: "x" });
    await waitStatus(chat, sessionId, "idle");
    const before = sha(sessionText(dataDir, nativeSessionId));
    await adapter.resume(sessionId);
    expect(chat(sessionId).at(-1)).toMatchObject({ type: "session_status", status: "idle" });
    expect(sha(sessionText(dataDir, nativeSessionId))).toBe(before);
  }, 40_000);

  it("没有历史文件也没有已登记模型的会话：resume 拒绝（不把无历史的恢复当成功）", async () => {
    const gw = await gateway();
    const { adapter } = makeAdapter(gw);
    await adapter.adoptSession({ sessionId: "s-bare", nativeSessionId: "s-bare", cwd: tmpDir("cwd") });
    await expect(adapter.resume("s-bare")).rejects.toMatchObject({ code: "E_INTERNAL", message: expect.stringContaining("不存在") });
    expect(chatRequests(gw)).toBe(0);
  }, 40_000);
});

describe("两条会话并行（US03：工作目录与对话独立，互不串扰）", () => {
  it("两条会话同时运行各自完成：各自独立的会话文件（会话 id、工作目录各不相同），回复与历史互不混入", async () => {
    // 两条会话的首个对话请求都挂起：直到两边都进入流式阶段才一起放行，证明二者确实同时在跑
    const gw = await gateway(hangUntilReleased(["开始"]));
    const { adapter, dataDir, chat } = makeAdapter(gw);
    const cwdA = tmpDir("cwdA");
    const cwdB = tmpDir("cwdB");
    const a = await createSession(adapter, cwdA);
    const b = await createSession(adapter, cwdB);
    expect(a.nativeSessionId).not.toBe(b.nativeSessionId);

    await adapter.sendTurn({ sessionId: a.sessionId, text: "问 A" });
    await adapter.sendTurn({ sessionId: b.sessionId, text: "问 B" });
    // 同步点：两边都收到了网关的首个增量（请求已到网关并挂在流式阶段）——此刻两条会话确实同时在跑
    await waitFor(() => chat(a.sessionId).some((e) => e.type === "message_delta") && chat(b.sessionId).some((e) => e.type === "message_delta"), "两条会话都在运行");
    expect(chat(a.sessionId).every((e) => e.sessionId === a.sessionId)).toBe(true);
    expect(chat(b.sessionId).every((e) => e.sessionId === b.sessionId)).toBe(true);

    gw.release();
    await waitStatus(chat, a.sessionId, "idle");
    await waitStatus(chat, b.sessionId, "idle");

    // 各自的会话文件：文件名带各自的 Pi 会话 id，会话头的工作目录各自独立，内容只含各自的提问
    const sessionsDir = resolvePiPaths(dataDir).sessionsDir;
    const fileA = findPiSessionFile(sessionsDir, a.nativeSessionId)!;
    const fileB = findPiSessionFile(sessionsDir, b.nativeSessionId)!;
    expect(readdirSync(sessionsDir).sort()).toEqual([basename(fileA), basename(fileB)].sort());
    const textA = readFileSync(fileA, "utf8");
    const textB = readFileSync(fileB, "utf8");
    expect(textA).toContain("问 A");
    expect(textA).not.toContain("问 B");
    expect(textB).toContain("问 B");
    expect(textB).not.toContain("问 A");
    // 会话头 cwd：按真实路径比较（SDK 会对 cwd 做规范化，临时目录可能有 8.3 短名）
    expect(realpathSync(JSON.parse(textA.split("\n")[0]).cwd)).toBe(realpathSync(cwdA));
    expect(realpathSync(JSON.parse(textB.split("\n")[0]).cwd)).toBe(realpathSync(cwdB));
    // 读回的历史互不混入
    const histA = await adapter.readHistory(a.sessionId);
    const histB = await adapter.readHistory(b.sessionId);
    expect(histA.every((e) => e.sessionId === a.sessionId)).toBe(true);
    expect(histB.every((e) => e.sessionId === b.sessionId)).toBe(true);
    expect(chatRequests(gw)).toBe(2);
  }, 60_000);
});

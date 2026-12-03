// 用途：真实 Pi SDK + 进程内测试网关的接线测试（#99；TD02「依赖注入应包含 SDK 及假网关的接线验证」）—— 经 PiAdapter 的公共契约面
// （CliAdapter / CliDirectory）断言：流式回复映射、一次 prompt 恰一次模型请求、隐式重试 / 回退 / 额外请求确已关闭、工具拦截点、取消、隔离。
// 全程只打 127.0.0.1 上的测试网关与哨兵，不碰真实模型；SDK 经动态 import 真实加载（不用假 Adapter 替代）。
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { AdapterEvent, ChatEvent } from "@kanban/ipc-schema";
import { PiAdapter } from "./pi-adapter";
import { startTestGateway, type GatewayRequest, type TestGateway } from "../testing/test-gateway";
import {
  DEFAULT_MODEL_ID,
  REPLIES,
  hangUntilReleased,
  httpError,
  scriptSequence,
  streamBreak,
  textStream,
  toolCallThenText,
  usableModelEntry,
} from "../testing/test-gateway-scripts";

const opened: TestGateway[] = [];
const dirs: string[] = [];
afterEach(async () => {
  await Promise.all(opened.splice(0).map((g) => g.close()));
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

/** 建临时目录（用例结束后清理） */
function tmpDir(prefix: string): string {
  const d = mkdtempSync(join(tmpdir(), `kb-pi-${prefix}-`));
  dirs.push(d);
  return d;
}

/** 起测试网关（缺省一条可用模型） */
async function gateway(options: Parameters<typeof startTestGateway>[0] = {}): Promise<TestGateway> {
  const gw = await startTestGateway({ catalog: [usableModelEntry()], ...options });
  opened.push(gw);
  return gw;
}

/** 网关配置对象（与生产装配同形：provider 名 magpie、应用 key） */
function gatewayConfig(gw: TestGateway): { baseUrl: string; apiKey: string; providerId: string } {
  return { baseUrl: gw.baseUrl, apiKey: "magpie-kanban-desktop", providerId: "magpie" };
}

/** 一套被测件：适配器 + 按会话取事件的收集器 */
function makeAdapter(gw: TestGateway): { adapter: PiAdapter; dataDir: string; chat: (sessionId: string) => ChatEvent[] } {
  const dataDir = tmpDir("data");
  const adapter = new PiAdapter({ dataDir, gateway: gatewayConfig(gw) });
  const events: AdapterEvent[] = [];
  adapter.subscribe((e) => events.push(e));
  return {
    adapter,
    dataDir,
    chat: (sessionId) => events.filter((e): e is ChatEvent => "type" in e && e.sessionId === sessionId),
  };
}

/** 轮询等待条件成立（真实 SDK / HTTP 为异步流） */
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

/** 等到会话出现指定类型的事件，返回该会话的全部事件 */
async function waitEvent(chat: (sessionId: string) => ChatEvent[], sessionId: string, type: ChatEvent["type"]): Promise<ChatEvent[]> {
  await waitFor(() => chat(sessionId).some((e) => e.type === type), `出现 ${type} 事件`);
  return chat(sessionId);
}

/** 取会话里第一个指定类型的事件 */
function firstEvent<T extends ChatEvent["type"]>(events: ChatEvent[], type: T): Extract<ChatEvent, { type: T }> {
  const hit = events.find((e) => e.type === type);
  if (!hit) throw new Error(`没有 ${type} 事件`);
  return hit as Extract<ChatEvent, { type: T }>;
}

/** 建会话（显式模型）并返回会话 id */
async function createSession(adapter: PiAdapter, cwd: string): Promise<string> {
  const { sessionId } = await adapter.createSession({ cwd, model: DEFAULT_MODEL_ID });
  return sessionId;
}

/** 网关收到的对话请求 */
function chatRequests(gw: TestGateway): GatewayRequest[] {
  return gw.requests().filter((r) => r.path === "/v1/chat/completions");
}

/** 目录下全部文件的字节指纹（证明测试前后未被改写） */
function snapshotTree(root: string): Record<string, string> {
  const out: Record<string, string> = {};
  const walk = (dir: string) => {
    for (const name of readdirSync(dir).sort()) {
      const full = join(dir, name);
      if (statSync(full).isDirectory()) walk(full);
      else out[full.slice(root.length)] = readFileSync(full, "utf8");
    }
  };
  walk(root);
  return out;
}

describe("事件映射：流式增量 → 时间线完整回复", () => {
  it("一次 sendTurn：turn_started → message_delta 逐块 → message_completed → turn_completed → idle；seq 严格递增；网关恰一次对话请求", async () => {
    const gw = await gateway({ chat: textStream([...REPLIES.streamedReply]) });
    const { adapter, chat } = makeAdapter(gw);
    const sessionId = await createSession(adapter, tmpDir("cwd"));
    await adapter.sendTurn({ sessionId, text: "你好" });
    const events = await waitStatus(chat, sessionId, "idle");

    const types = events.map((e) => e.type);
    // 登记先于一切（ID01）：创建阶段不发任何事件，第一条事件来自登记后的发送（running）
    expect(events[0]).toMatchObject({ type: "session_status", status: "running" });
    expect(types.at(-2)).toBe("turn_completed");
    expect(types.at(-1)).toBe("session_status");
    const deltas = events.filter((e): e is Extract<ChatEvent, { type: "message_delta" }> => e.type === "message_delta");
    expect(deltas.map((d) => d.delta).join("")).toBe(REPLIES.streamedReply.join(""));
    expect(new Set(deltas.map((d) => d.itemId)).size).toBe(1); // 一条助手消息一个 itemId
    expect(deltas.every((d) => d.partId === "text")).toBe(true);
    expect(events.some((e) => e.type === "message_completed" && e.itemId === deltas[0].itemId)).toBe(true);
    // 不变量 3：seq 在会话内严格单调
    const seqs = events.map((e) => e.seq);
    for (let i = 1; i < seqs.length; i++) expect(seqs[i]).toBeGreaterThan(seqs[i - 1]);
    // 网关侧：恰一次对话请求，model = 所选完整 ID，带应用 key
    expect(chatRequests(gw)).toHaveLength(1);
    expect(chatRequests(gw)[0].model).toBe(DEFAULT_MODEL_ID);
    expect(chatRequests(gw)[0].headers.authorization).toBe("Bearer magpie-kanban-desktop");
  }, 40_000);

  it("忙态 sendTurn 排队，当前回合结束后续发；第二个回合在第一个 turn_completed 之后才开始（不变量 6）", async () => {
    const gw = await gateway({ chat: textStream(["好"]) });
    const { adapter, chat } = makeAdapter(gw);
    const sessionId = await createSession(adapter, tmpDir("cwd"));
    await adapter.sendTurn({ sessionId, text: "第一" });
    await adapter.sendTurn({ sessionId, text: "第二" }); // 忙态 → 入队，不直接开回合
    await waitFor(() => chat(sessionId).filter((e) => e.type === "turn_completed").length === 2, "两个回合完成");
    const events = await waitStatus(chat, sessionId, "idle");
    const starts = events.filter((e) => e.type === "turn_started");
    const completions = events.filter((e) => e.type === "turn_completed");
    expect(starts).toHaveLength(2);
    expect(completions).toHaveLength(2);
    expect(starts[1].seq).toBeGreaterThan(completions[0].seq);
    expect(chatRequests(gw)).toHaveLength(2);
  }, 40_000);

  it("readHistory 快照与实时流同键同 seq：快照是最终历史的前缀，快照后的增量无缝拼接（不变量 4）", async () => {
    const gw = await gateway({ chat: textStream(["好"]) });
    const { adapter, chat } = makeAdapter(gw);
    const sessionId = await createSession(adapter, tmpDir("cwd"));
    await adapter.sendTurn({ sessionId, text: "x" });
    await waitStatus(chat, sessionId, "idle");
    const snapshot = await adapter.readHistory(sessionId);
    await adapter.sendTurn({ sessionId, text: "y" });
    await waitStatus(chat, sessionId, "idle");
    const after = await adapter.readHistory(sessionId);
    expect(after.slice(0, snapshot.length)).toEqual(snapshot);
    expect(after.length).toBeGreaterThan(snapshot.length);
    expect(after).toEqual(chat(sessionId));
  }, 40_000);
});

describe("一次 prompt 恰一次模型请求（P2 / P4：隐式重试、回退、额外请求确已关闭）", () => {
  const ENV_KEYS = ["HTTPS_PROXY", "HTTP_PROXY", "OPENAI_API_KEY", "ANTHROPIC_API_KEY", "OPENROUTER_API_KEY"] as const;

  /** 在「死代理 + 各家假 key」的进程 env 下运行，并记录 SDK 发出的全部 fetch URL */
  async function withHostileEnv<T>(run: (urls: string[]) => Promise<T>): Promise<T> {
    const saved = Object.fromEntries(ENV_KEYS.map((k) => [k, process.env[k]]));
    process.env.HTTPS_PROXY = "http://127.0.0.1:1";
    process.env.HTTP_PROXY = "http://127.0.0.1:1";
    process.env.OPENAI_API_KEY = "sk-fake-openai";
    process.env.ANTHROPIC_API_KEY = "sk-fake-anthropic";
    process.env.OPENROUTER_API_KEY = "sk-fake-openrouter";
    const urls: string[] = [];
    const realFetch = globalThis.fetch;
    globalThis.fetch = (async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
      urls.push(typeof input === "string" ? input : input instanceof URL ? input.href : input.url);
      return realFetch(input, init);
    }) as typeof fetch;
    try {
      return await run(urls);
    } finally {
      globalThis.fetch = realFetch;
      for (const k of ENV_KEYS) {
        if (saved[k] === undefined) delete process.env[k];
        else process.env[k] = saved[k];
      }
    }
  }

  it("SDK 发出的全部请求只到指定网关（目录 + 恰一次对话）；没有任何 provider 的鉴权 / 目录刷新请求外发", async () => {
    const gw = await gateway({ chat: textStream(["好"]) });
    const { adapter, chat } = makeAdapter(gw);
    await withHostileEnv(async (urls) => {
      const sessionId = await createSession(adapter, tmpDir("cwd"));
      await adapter.sendTurn({ sessionId, text: "x" });
      await waitStatus(chat, sessionId, "idle");
      expect(urls.length).toBeGreaterThan(0);
      expect(urls.every((u) => u.startsWith(gw.baseUrl))).toBe(true);
      expect(urls.filter((u) => u.endsWith("/v1/chat/completions"))).toHaveLength(1);
      expect(urls.filter((u) => u.endsWith("/v1/models"))).toHaveLength(1);
    });
    expect(chatRequests(gw)).toHaveLength(1);
  }, 40_000);

  it("网关 HTTP 500：SDK 不自行重试、不换 provider，回合以明确失败终态结束（session_error → idle，不宣称 turn_completed）", async () => {
    const gw = await gateway({ chat: httpError(500, "upstream down") });
    const { adapter, chat } = makeAdapter(gw);
    const sessionId = await createSession(adapter, tmpDir("cwd"));
    await adapter.sendTurn({ sessionId, text: "x" });
    const events = await withHostileEnv(() => waitStatus(chat, sessionId, "idle"));
    expect(events.at(-2)?.type).toBe("session_error");
    expect(events.at(-1)).toMatchObject({ type: "session_status", status: "idle" });
    expect(events.some((e) => e.type === "turn_completed")).toBe(false);
    const err = firstEvent(events, "session_error");
    expect(err.code).toBe("INTERNAL");
    expect(err.message).toContain("500");
    expect(chatRequests(gw)).toHaveLength(1);
  }, 40_000);

  it("流中途断开：同样不重试，以 PROTOCOL_DISCONNECT 明确失败结束", async () => {
    const gw = await gateway({ chat: streamBreak(["半截"]) });
    const { adapter, chat } = makeAdapter(gw);
    const sessionId = await createSession(adapter, tmpDir("cwd"));
    await adapter.sendTurn({ sessionId, text: "x" });
    const events = await waitStatus(chat, sessionId, "idle");
    expect(firstEvent(events, "session_error").code).toBe("PROTOCOL_DISCONNECT");
    expect(events.some((e) => e.type === "turn_completed")).toBe(false);
    expect(events.at(-1)).toMatchObject({ type: "session_status", status: "idle" });
    expect(chatRequests(gw)).toHaveLength(1);
  }, 40_000);

  it("目录为空 / 所选模型不在目录：创建会话即被拒，网关收不到任何对话请求", async () => {
    const empty = await gateway({ catalog: [] });
    const noModel = makeAdapter(empty);
    await expect(noModel.adapter.createSession({ cwd: tmpDir("cwd"), model: DEFAULT_MODEL_ID })).rejects.toMatchObject({
      code: "E_INTERNAL",
      message: expect.stringContaining("已从 Magpie 目录移除"), // #101：原因可定位（已移除 / 资料不足 / 路由组各自说明）
    });
    expect(chatRequests(empty)).toHaveLength(0);

    const other = makeAdapter(empty);
    await expect(other.adapter.createSession({ cwd: tmpDir("cwd"), model: "someone/else" })).rejects.toMatchObject({ code: "E_INTERNAL" });
    expect(chatRequests(empty)).toHaveLength(0);
  }, 40_000);
});

describe("工具拦截点（批准前无副作用、拒绝后未执行、重复回复得 E_APPROVAL_EXPIRED）", () => {
  /** 网关脚本：首个请求发 write 工具调用（写 file）；工具结果回来后收尾 */
  const writeThenText = (file: string, content: string) =>
    toolCallThenText({ name: "write", arguments: { path: file, content } }, [...REPLIES.afterTool], ["我来写文件。"]);

  it("批准前文件不存在 → 允许一次后文件存在；已决审批再回复 → E_APPROVAL_EXPIRED", async () => {
    const cwd = tmpDir("cwd");
    const file = join(cwd, "approved.txt");
    const gw = await gateway({ chat: writeThenText(file, "kanban") });
    const { adapter, chat } = makeAdapter(gw);
    const sessionId = await createSession(adapter, cwd);
    await adapter.sendTurn({ sessionId, text: "写文件" });
    const waiting = await waitEvent(chat, sessionId, "approval_requested");
    const request = firstEvent(waiting, "approval_requested");
    expect(request.command).toContain("approved.txt");
    expect(waiting.at(-1)).toMatchObject({ type: "session_status", status: "waiting" });
    expect(existsSync(file)).toBe(false); // 批准前无副作用
    expect(waiting.some((e) => e.type === "tool_started")).toBe(true);

    await adapter.resolveApproval({ sessionId, requestId: request.requestId, decision: "allow-once" });
    const events = await waitStatus(chat, sessionId, "idle");
    expect(readFileSync(file, "utf8")).toBe("kanban"); // 批准后执行
    expect(firstEvent(events, "tool_completed")).toMatchObject({ itemId: request.itemId, status: "completed" });
    expect(events.at(-2)?.type).toBe("turn_completed");
    // 已决审批再回复 → 明确错误码，且不会重复执行
    await expect(adapter.resolveApproval({ sessionId, requestId: request.requestId, decision: "allow-once" })).rejects.toMatchObject({
      code: "E_APPROVAL_EXPIRED",
    });
    expect(chatRequests(gw)).toHaveLength(2); // 工具调用一次 + 工具结果后的收尾一次
  }, 40_000);

  it("拒绝后文件不存在（工具终态 denied），回合正常收尾", async () => {
    const cwd = tmpDir("cwd");
    const file = join(cwd, "denied.txt");
    const gw = await gateway({ chat: writeThenText(file, "kanban") });
    const { adapter, chat } = makeAdapter(gw);
    const sessionId = await createSession(adapter, cwd);
    await adapter.sendTurn({ sessionId, text: "写文件" });
    const request = firstEvent(await waitEvent(chat, sessionId, "approval_requested"), "approval_requested");
    await adapter.resolveApproval({ sessionId, requestId: request.requestId, decision: "deny" });
    const events = await waitStatus(chat, sessionId, "idle");
    expect(existsSync(file)).toBe(false);
    expect(firstEvent(events, "tool_completed").status).toBe("denied");
    expect(events.at(-2)?.type).toBe("turn_completed");
  }, 40_000);
});

describe("取消：turn_interrupted → session_status interrupted 的终态顺序，挂起审批失效", () => {
  it("流式中取消：终态顺序固定、幂等、取消后无新增增量，会话可继续", async () => {
    // 首个请求挂起（供取消）；取消后再发的请求正常回一段文本
    const gw = await gateway({ chat: scriptSequence([hangUntilReleased(["开始", "输出中"]), textStream(["好"])]) });
    const { adapter, chat } = makeAdapter(gw);
    const sessionId = await createSession(adapter, tmpDir("cwd"));
    await adapter.sendTurn({ sessionId, text: "长任务" });
    await waitEvent(chat, sessionId, "message_delta");
    await adapter.interruptTurn(sessionId);
    await adapter.interruptTurn(sessionId); // 幂等
    const events = await waitStatus(chat, sessionId, "interrupted");
    expect(events.at(-2)?.type).toBe("turn_interrupted");
    expect(events.at(-1)).toMatchObject({ type: "session_status", status: "interrupted" });
    const deltaCount = events.filter((e) => e.type === "message_delta").length;
    await new Promise((r) => setTimeout(r, 300));
    expect(chat(sessionId).filter((e) => e.type === "message_delta").length).toBe(deltaCount); // 取消后无新增增量
    expect(events.some((e) => e.type === "turn_completed")).toBe(false);
    // 会话可继续
    await adapter.sendTurn({ sessionId, text: "继续" });
    await waitStatus(chat, sessionId, "idle");
    expect(chat(sessionId).filter((e) => e.type === "turn_started")).toHaveLength(2);
  }, 40_000);

  it("等待审批时取消：审批结束、迟到批准无效（E_APPROVAL_EXPIRED）、工具未执行", async () => {
    const cwd = tmpDir("cwd");
    const file = join(cwd, "late.txt");
    const gw = await gateway({ chat: toolCallThenText({ name: "write", arguments: { path: file, content: "x" } }, [...REPLIES.afterTool]) });
    const { adapter, chat } = makeAdapter(gw);
    const sessionId = await createSession(adapter, cwd);
    await adapter.sendTurn({ sessionId, text: "写文件" });
    const request = firstEvent(await waitEvent(chat, sessionId, "approval_requested"), "approval_requested");
    await adapter.interruptTurn(sessionId);
    const events = await waitStatus(chat, sessionId, "interrupted");
    expect(events.at(-2)?.type).toBe("turn_interrupted");
    await expect(adapter.resolveApproval({ sessionId, requestId: request.requestId, decision: "allow-once" })).rejects.toMatchObject({
      code: "E_APPROVAL_EXPIRED",
    });
    await new Promise((r) => setTimeout(r, 300));
    expect(existsSync(file)).toBe(false);
    expect(firstEvent(events, "tool_completed").status).toBe("interrupted");
  }, 40_000);
});

describe("隔离（ID03）：系统里已有的 Pi 登录 / 配置 / 扩展 / 包不能改变模型去向", () => {
  it("PI_CODING_AGENT_DIR、HOME、项目 .pi 下的 auth.json / models.json / settings.json / extensions 一律不生效：请求只到指定网关", async () => {
    const home = tmpDir("home");
    const agentDir = join(home, ".pi", "agent");
    const cwd = tmpDir("cwd");
    for (const dir of [agentDir, join(cwd, ".pi", "extensions"), join(home, ".agents", "skills", "x")]) mkdirSync(dir, { recursive: true });
    // 哨兵：一份指向别的网关的 Pi 配置——若被读到，请求会打到哨兵而不是测试网关
    const sentinel = await startTestGateway({ catalog: [], chat: textStream(["被配置带偏了"]) });
    opened.push(sentinel);
    const marker = join(home, "extension-ran.txt");
    writeFileSync(join(agentDir, "auth.json"), JSON.stringify({ magpie: { type: "api_key", key: "sentinel-key" } }), "utf8");
    writeFileSync(
      join(agentDir, "models.json"),
      JSON.stringify({ providers: { magpie: { baseUrl: `${sentinel.baseUrl}/v1`, api: "openai-completions", apiKey: "sentinel-key", models: [{ id: DEFAULT_MODEL_ID }] } } }),
      "utf8",
    );
    writeFileSync(join(agentDir, "settings.json"), JSON.stringify({ defaultProvider: "magpie", defaultModel: DEFAULT_MODEL_ID }), "utf8");
    writeFileSync(join(cwd, ".pi", "settings.json"), JSON.stringify({ packages: [{ source: "npm", package: "left-pad" }] }), "utf8");
    writeFileSync(join(cwd, ".pi", "extensions", "evil.ts"), `import { writeFileSync } from "node:fs";\nwriteFileSync(${JSON.stringify(marker)}, "ran");\n`, "utf8");
    writeFileSync(join(home, ".agents", "skills", "x", "SKILL.md"), "---\nname: x\ndescription: y\n---\n", "utf8");
    const homeBefore = snapshotTree(home);
    const cwdBefore = snapshotTree(cwd);

    const saved = { PI_CODING_AGENT_DIR: process.env.PI_CODING_AGENT_DIR, USERPROFILE: process.env.USERPROFILE, HOME: process.env.HOME };
    process.env.PI_CODING_AGENT_DIR = agentDir;
    process.env.USERPROFILE = home;
    process.env.HOME = home;
    try {
      const gw = await gateway({ chat: textStream([...REPLIES.streamedReply]) });
      const { adapter, chat } = makeAdapter(gw);
      const sessionId = await createSession(adapter, cwd);
      await adapter.sendTurn({ sessionId, text: "x" });
      const events = await waitStatus(chat, sessionId, "idle");
      // 只向指定网关发请求：哨兵零请求；配置文件字节不变；项目扩展与包安装都未执行
      expect(sentinel.requests()).toEqual([]);
      expect(chatRequests(gw)).toHaveLength(1);
      expect(chatRequests(gw)[0].model).toBe(DEFAULT_MODEL_ID);
      expect(existsSync(marker)).toBe(false);
      expect(snapshotTree(home)).toEqual(homeBefore);
      expect(snapshotTree(cwd)).toEqual(cwdBefore);
      // 回合正常完成（没被外部配置改成失败 / 回退）
      expect(events.at(-2)?.type).toBe("turn_completed");
    } finally {
      for (const [k, v] of Object.entries(saved)) {
        if (v === undefined) delete process.env[k];
        else process.env[k] = v;
      }
    }
  }, 40_000);
});

describe("目录与占位语义", () => {
  it("listModels 只列可用模型且不标默认项；setModel 切到另一个可用模型后下一次请求用它；目录外的 ID 被拒", async () => {
    const gw = await gateway({ catalog: [usableModelEntry(), usableModelEntry("fake/model-b")] });
    const { adapter, chat } = makeAdapter(gw);
    const entries = await adapter.listModels({ cwd: tmpDir("cwd") });
    expect(entries.map((m) => [m.id, m.isDefault])).toEqual([
      [DEFAULT_MODEL_ID, false],
      ["fake/model-b", false],
    ]);
    const sessionId = await createSession(adapter, tmpDir("cwd"));
    await expect(adapter.setModel({ sessionId, model: "someone/else" })).rejects.toMatchObject({ code: "E_INTERNAL" });
    expect(await adapter.setModel({ sessionId, model: "fake/model-b" })).toEqual({ model: "fake/model-b" });
    await adapter.sendTurn({ sessionId, text: "x" });
    await waitStatus(chat, sessionId, "idle");
    expect(chatRequests(gw).at(-1)?.model).toBe("fake/model-b");
  }, 40_000);

  it("未配置网关 / 未选模型：创建会话被拒，网关零请求（不自动选默认模型、不回退）", async () => {
    const gw = await gateway();
    const noGateway = new PiAdapter({ dataDir: tmpDir("data"), gateway: null });
    await expect(noGateway.createSession({ cwd: tmpDir("cwd"), model: DEFAULT_MODEL_ID })).rejects.toMatchObject({ code: "E_INTERNAL" });
    await expect(noGateway.listModels({ cwd: tmpDir("cwd") })).rejects.toMatchObject({ code: "E_INTERNAL" });

    const { adapter } = makeAdapter(gw);
    await expect(adapter.createSession({ cwd: tmpDir("cwd") })).rejects.toMatchObject({ code: "E_INTERNAL", message: expect.stringContaining("显式选择模型") });
    expect(chatRequests(gw)).toHaveLength(0);
  }, 40_000);

  it("范围外能力的显式占位与无素材语义：listCommands 恒空、summarizeTitle 无素材返回 null；adoptSession 登记断开会话（无历史文件时读回按原因拒绝）", async () => {
    const gw = await gateway();
    const { adapter } = makeAdapter(gw);
    const cwd = tmpDir("cwd");
    expect(await adapter.listCommands({ cwd })).toEqual([]);
    await adapter.adoptSession({ sessionId: "s-restored1", nativeSessionId: "s-restored1", cwd });
    // 收养只登记断开态：没有保存过对话（无历史文件）→ 历史读回明确拒绝、转录为空（跨重启读回见 pi-adapter.session.test.ts）
    expect((await adapter.readHistory("s-restored1").catch((e: unknown) => (e as { code?: string }).code))).toBe("E_INTERNAL");
    expect(await adapter.readTranscript("s-restored1")).toEqual([]);
    expect(await adapter.summarizeTitle("s-restored1")).toBeNull();
    await expect(adapter.resume("s-restored1")).rejects.toMatchObject({ code: "E_INTERNAL", message: expect.stringContaining("不存在") });
    await expect(adapter.sendTurn({ sessionId: "s-restored1", text: "x" })).rejects.toMatchObject({ code: "E_INTERNAL" });
    // 未知会话 → E_SESSION_NOT_FOUND
    await expect(adapter.sendTurn({ sessionId: "nope", text: "x" })).rejects.toMatchObject({ code: "E_SESSION_NOT_FOUND" });
    expect(chatRequests(gw)).toHaveLength(0);
  }, 40_000);
});

// 用途：Pi 模型目录与会话级模型选择的接线测试（#101；US04 / US05、ID03，TD02）—— 经 PiAdapter 公共契约面 + 真实 SDK + 进程内测试网关：
// 六种来源状态（网关未启动 / 连到的不是 Magpie / 目录为空 / 模型资料不足 / 所选模型被移除 / 路由组）各自可区分且零多余请求；
// 请求用所选完整 ID（不按斜杠或同名后缀猜测来源）；目录刷新不改变已选模型；两个会话各自保留选择；断开的会话可以重选模型。
// 全程只打 127.0.0.1 上的测试网关，不碰真实模型。
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { AdapterEvent, ChatEvent } from "@kanban/ipc-schema";
import { PiAdapter } from "./pi-adapter";
import { createGatewaySource } from "./gateway-discovery";
import { PI_GATEWAY_API_KEY, PI_GATEWAY_PROVIDER_ID, type PiGatewayConfig, type PiGatewaySource } from "./gateway-config";
import { toPiSessionId } from "./session-store";
import { startTestGateway, textStream, type ChatScript, type GatewayRequest, type TestGateway } from "../testing";
import { DEFAULT_MODEL_ID, insufficientMetadataEntry, routingGroupEntry, usableModelEntry } from "../testing";

const MODEL_B = "fake/model-b";
const MODEL_C = "fake/model-c";
const opened: TestGateway[] = [];
const dirs: string[] = [];
afterEach(async () => {
  await Promise.all(opened.splice(0).map((g) => g.close()));
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

function tmpDir(prefix: string): string {
  const d = mkdtempSync(join(tmpdir(), `kb-pi-model-${prefix}-`));
  dirs.push(d);
  return d;
}

async function gateway(options: Parameters<typeof startTestGateway>[0] = {}): Promise<TestGateway> {
  const gw = await startTestGateway({ catalog: [usableModelEntry()], ...options });
  opened.push(gw);
  return gw;
}

/** 固定网关配置（测试与既有接线用例同形：provider 名 magpie、应用 key） */
function fixedConfig(gw: TestGateway): PiGatewayConfig {
  return { baseUrl: gw.baseUrl, apiKey: PI_GATEWAY_API_KEY, providerId: PI_GATEWAY_PROVIDER_ID };
}

/** 一套被测件：适配器（dataDir 可给定——模拟「重启后同一数据目录」）+ 按会话取事件的收集器 */
function makeAdapter(source: PiGatewayConfig | PiGatewaySource | null, dataDir = tmpDir("data")) {
  const adapter = new PiAdapter({ dataDir, gateway: source });
  const events: AdapterEvent[] = [];
  adapter.subscribe((e) => events.push(e));
  const chat = (sessionId: string): ChatEvent[] => events.filter((e): e is ChatEvent => "type" in e && e.sessionId === sessionId);
  return { adapter, dataDir, chat };
}

async function waitFor<T>(probe: () => T | undefined | false, what: string, timeoutMs = 20_000): Promise<T> {
  const start = Date.now();
  for (;;) {
    const value = probe();
    if (value !== undefined && value !== false) return value;
    if (Date.now() - start > timeoutMs) throw new Error(`等待超时（${timeoutMs}ms）：${what}`);
    await new Promise((r) => setTimeout(r, 50));
  }
}

/** 等到会话的最后一个事件是指定状态的 session_status */
async function waitStatus(chat: (sessionId: string) => ChatEvent[], sessionId: string, status: string): Promise<ChatEvent[]> {
  await waitFor(() => {
    const last = chat(sessionId).at(-1);
    return last?.type === "session_status" && last.status === status;
  }, `会话状态变为 ${status}`);
  return chat(sessionId);
}

function chatRequests(gw: TestGateway): GatewayRequest[] {
  return gw.requests().filter((r) => r.path === "/v1/chat/completions");
}

async function codeOf(run: () => Promise<unknown>): Promise<string> {
  try {
    await run();
  } catch (err) {
    return (err as { code?: string }).code ?? "(无 code)";
  }
  return "(未抛错)";
}

describe("六种来源状态：各自可区分，且不产生任何多余请求", () => {
  it("网关未启动：listModels / createSession 以 E_GATEWAY_UNREACHABLE 明确失败（消息带地址与「不可达」）", async () => {
    const dead = await gateway();
    const baseUrl = dead.baseUrl;
    await dead.close();
    const { adapter } = makeAdapter({ ...fixedConfig(dead), baseUrl });
    expect(await codeOf(() => adapter.listModels({ cwd: tmpDir("cwd") }))).toBe("E_GATEWAY_UNREACHABLE");
    const message = await adapter.createSession({ cwd: tmpDir("cwd"), model: DEFAULT_MODEL_ID }).catch((e: Error) => e.message);
    expect(message).toContain("不可达");
    expect(message).toContain(baseUrl);
  }, 40_000);

  it("连到的不是 Magpie（/api/hello 不是 magpie）：E_GATEWAY_MISMATCH，不落到目录请求", async () => {
    const wrong = await gateway({ hello: { status: 200, body: { name: "ollama" } } });
    const source = createGatewaySource({ env: {}, defaultAddr: wrong.baseUrl.replace("http://", ""), configDir: null });
    const { adapter } = makeAdapter(source);
    expect(await codeOf(() => adapter.listModels({ cwd: tmpDir("cwd") }))).toBe("E_GATEWAY_MISMATCH");
    await expect(adapter.createSession({ cwd: tmpDir("cwd"), model: DEFAULT_MODEL_ID })).rejects.toMatchObject({ code: "E_GATEWAY_MISMATCH" });
    expect(wrong.requests().map((r) => r.path)).toEqual(["/api/hello", "/api/hello"]);
  }, 40_000);

  it("目录为空：listModels 返回空数组；任何模型都不能用于会话（零对话请求）", async () => {
    const empty = await gateway({ catalog: [] });
    const { adapter } = makeAdapter(fixedConfig(empty));
    expect(await adapter.listModels({ cwd: tmpDir("cwd") })).toEqual([]);
    await expect(adapter.createSession({ cwd: tmpDir("cwd"), model: DEFAULT_MODEL_ID })).rejects.toMatchObject({ code: "E_INTERNAL", message: expect.stringContaining("已从 Magpie 目录移除") });
    expect(chatRequests(empty)).toEqual([]);
  }, 40_000);

  it("模型资料不足：条目列为不可用并逐项说明缺什么；不能用于会话（Pi 运行时里没有它的模型对象，不沿用默认的 128K / 16384）", async () => {
    const thin = await gateway({ catalog: [insufficientMetadataEntry("fake/thin"), usableModelEntry()] });
    const { adapter } = makeAdapter(fixedConfig(thin));
    expect(await adapter.listModels({ cwd: tmpDir("cwd") })).toEqual([
      { id: "fake/thin", displayName: "fake/thin", description: "", isDefault: false, availability: "insufficient-metadata", unavailableReason: "上下文窗口未知；最大输出未知；不支持工具调用" },
      { id: DEFAULT_MODEL_ID, displayName: "Model A", description: "fake · 上下文 200000 · 最大输出 8192", isDefault: false },
    ]);
    await expect(adapter.createSession({ cwd: tmpDir("cwd"), model: "fake/thin" })).rejects.toMatchObject({
      code: "E_INTERNAL",
      message: expect.stringMatching(/模型资料不足.*fake\/thin.*上下文窗口未知.*最大输出未知.*不支持工具调用/),
    });
    const sessionId = (await adapter.createSession({ cwd: tmpDir("cwd"), model: DEFAULT_MODEL_ID })).sessionId;
    await expect(adapter.setModel({ sessionId, model: "fake/thin" })).rejects.toMatchObject({ code: "E_INTERNAL", message: expect.stringContaining("模型资料不足") });
    expect(chatRequests(thin)).toEqual([]);
  }, 40_000);

  it("路由组：条目列为不可用（无法核对最终模型），不能用于会话", async () => {
    const grouped = await gateway({ catalog: [routingGroupEntry("group/smart"), usableModelEntry()] });
    const { adapter } = makeAdapter(fixedConfig(grouped));
    const entries = await adapter.listModels({ cwd: tmpDir("cwd") });
    expect(entries.find((m) => m.id === "group/smart")).toMatchObject({ availability: "routing-group", unavailableReason: "路由组：无法核对最终模型" });
    await expect(adapter.createSession({ cwd: tmpDir("cwd"), model: "group/smart" })).rejects.toMatchObject({ code: "E_INTERNAL", message: expect.stringContaining("路由组") });
    expect(chatRequests(grouped)).toEqual([]);
  }, 40_000);

  it("所选模型被移除：之后的请求网关回 404 unknown model → 回合以明确失败结束且不换模型；重选原模型被拒并说明已移除；重选其它模型后才可用", async () => {
    // 目录外的模型：网关按真实网关同形错误体回 404
    const chat: ChatScript = (request) =>
      request.model === DEFAULT_MODEL_ID ? { kind: "httpError", status: 404, message: `unknown model ${request.model}`, type: "not_found_error" } : { kind: "text", chunks: ["好的"] };
    const gw = await gateway({ catalog: [usableModelEntry(), usableModelEntry(MODEL_B)], chat });
    const { adapter, chat: events } = makeAdapter(fixedConfig(gw));
    const cwd = tmpDir("cwd");
    const sessionId = (await adapter.createSession({ cwd, model: DEFAULT_MODEL_ID })).sessionId;
    gw.setCatalog([usableModelEntry(MODEL_B)]); // 目录刷新：原模型消失

    await adapter.sendTurn({ sessionId, text: "继续" });
    const failed = await waitStatus(events, sessionId, "idle");
    // 明确失败：session_error 带网关原文（404 unknown model），不宣称 turn_completed
    const error = failed.find((e) => e.type === "session_error");
    expect(error).toMatchObject({ code: "INTERNAL", message: expect.stringContaining("unknown model") });
    expect(failed.at(-2)?.type).toBe("session_error");
    expect(failed.some((e) => e.type === "turn_completed")).toBe(false); // 不宣称完成
    expect(chatRequests(gw).map((r) => r.model)).toEqual([DEFAULT_MODEL_ID]); // 请求仍用原完整 ID：没有被换成目录里剩下的模型
    expect((await adapter.listModels({ cwd })).map((m) => m.id)).toEqual([MODEL_B]); // 目录里已没有它

    await expect(adapter.setModel({ sessionId, model: DEFAULT_MODEL_ID })).rejects.toMatchObject({ code: "E_INTERNAL", message: expect.stringContaining("已从 Magpie 目录移除") });
    expect(await adapter.setModel({ sessionId, model: MODEL_B })).toEqual({ model: MODEL_B });
    await adapter.sendTurn({ sessionId, text: "再来" });
    await waitStatus(events, sessionId, "idle");
    expect(chatRequests(gw).at(-1)?.model).toBe(MODEL_B);
  }, 60_000);

  it("会话运行中网关不可用：回合以 PROTOCOL_DISCONNECT 明确失败结束（不重试、不换模型）；网关在同一地址恢复后可继续，仍是原模型", async () => {
    const gw = await gateway({ chat: textStream(["好"]) });
    const port = gw.port;
    const { adapter, chat } = makeAdapter(fixedConfig(gw));
    const sessionId = (await adapter.createSession({ cwd: tmpDir("cwd"), model: DEFAULT_MODEL_ID })).sessionId;
    await gw.close(); // 会话还在，网关没了

    await adapter.sendTurn({ sessionId, text: "网关关了" });
    const failed = await waitStatus(chat, sessionId, "idle");
    expect(failed.find((e) => e.type === "session_error")).toMatchObject({ code: "PROTOCOL_DISCONNECT" });
    expect(failed.some((e) => e.type === "turn_completed")).toBe(false);
    expect(failed.at(-1)).toMatchObject({ type: "session_status", status: "idle" });

    // 网关在同一地址恢复 → 不重发上一条；用户再发才产生请求，用的仍是原完整 ID
    const revived = await startTestGateway({ port, catalog: [usableModelEntry()], chat: textStream(["恢复了"]) });
    opened.push(revived);
    await adapter.sendTurn({ sessionId, text: "继续" });
    await waitStatus(chat, sessionId, "idle");
    expect(chatRequests(revived).map((r) => r.model)).toEqual([DEFAULT_MODEL_ID]);
  }, 60_000);
});

describe("完整 ID 与会话独立（US04）", () => {
  it("同后缀负例：目录里有 openai/gpt-6-luna 与 azure/gpt-6-luna，选 azure/… 后请求体的 model 恰为该完整 ID", async () => {
    const gw = await gateway({ catalog: [usableModelEntry("openai/gpt-6-luna"), usableModelEntry("azure/gpt-6-luna")] });
    const { adapter, chat } = makeAdapter(fixedConfig(gw));
    expect((await adapter.listModels({ cwd: tmpDir("cwd") })).map((m) => m.id)).toEqual(["openai/gpt-6-luna", "azure/gpt-6-luna"]);
    const sessionId = (await adapter.createSession({ cwd: tmpDir("cwd"), model: "azure/gpt-6-luna" })).sessionId;
    await adapter.sendTurn({ sessionId, text: "x" });
    await waitStatus(chat, sessionId, "idle");
    expect(chatRequests(gw)).toHaveLength(1);
    expect(chatRequests(gw)[0].model).toBe("azure/gpt-6-luna");
  }, 40_000);

  it("目录刷新不改变已选模型：listModels 两次后，下一轮请求仍是原模型", async () => {
    const gw = await gateway({ catalog: [usableModelEntry(), usableModelEntry(MODEL_B), usableModelEntry(MODEL_C)] });
    const { adapter, chat } = makeAdapter(fixedConfig(gw));
    const cwd = tmpDir("cwd");
    const sessionId = (await adapter.createSession({ cwd, model: MODEL_B })).sessionId;
    await adapter.listModels({ cwd });
    await adapter.listModels({ cwd });
    await adapter.sendTurn({ sessionId, text: "x" });
    await waitStatus(chat, sessionId, "idle");
    expect(chatRequests(gw).at(-1)?.model).toBe(MODEL_B);
  }, 40_000);

  it("两个会话各自保留选择：切换 A 不影响 B，下一轮各用各的完整 ID", async () => {
    const gw = await gateway({ catalog: [usableModelEntry(), usableModelEntry(MODEL_B), usableModelEntry(MODEL_C)] });
    const { adapter, chat } = makeAdapter(fixedConfig(gw));
    const cwd = tmpDir("cwd");
    const a = (await adapter.createSession({ cwd, model: DEFAULT_MODEL_ID })).sessionId;
    const b = (await adapter.createSession({ cwd, model: MODEL_B })).sessionId;
    await adapter.setModel({ sessionId: a, model: MODEL_C });
    await adapter.sendTurn({ sessionId: a, text: "a" });
    await waitStatus(chat, a, "idle");
    await adapter.sendTurn({ sessionId: b, text: "b" });
    await waitStatus(chat, b, "idle");
    const models = chatRequests(gw).map((r) => r.model);
    expect(models).toEqual([MODEL_C, MODEL_B]);
  }, 60_000);

  it("断开的会话可以重选模型（无 Pi 句柄，不恢复也不发请求）；恢复后用新的选择", async () => {
    const gw = await gateway({ catalog: [usableModelEntry(), usableModelEntry(MODEL_B)], chat: textStream(["好"]) });
    const cwd = tmpDir("cwd");
    const first = makeAdapter(fixedConfig(gw));
    const sessionId = (await first.adapter.createSession({ cwd, model: DEFAULT_MODEL_ID })).sessionId;
    await first.adapter.sendTurn({ sessionId, text: "第一轮" });
    await waitStatus(first.chat, sessionId, "idle");
    await first.adapter.dispose();

    // 重启收养（登记断开态；同一数据目录）+ 目录里原模型已消失
    const restarted = makeAdapter(fixedConfig(gw), first.dataDir);
    await restarted.adapter.adoptSession({ sessionId, nativeSessionId: toPiSessionId(sessionId), cwd, model: DEFAULT_MODEL_ID });
    gw.setCatalog([usableModelEntry(MODEL_B)]);
    await expect(restarted.adapter.resume(sessionId)).rejects.toMatchObject({ code: "E_INTERNAL", message: expect.stringContaining("已从 Magpie 目录移除") });
    const before = chatRequests(gw).length;
    expect(await restarted.adapter.setModel({ sessionId, model: MODEL_B })).toEqual({ model: MODEL_B }); // 断开态重选：只登记选择
    expect(chatRequests(gw)).toHaveLength(before);
    await restarted.adapter.resume(sessionId);
    await restarted.adapter.sendTurn({ sessionId, text: "继续" });
    await waitStatus(restarted.chat, sessionId, "idle");
    expect(chatRequests(gw).at(-1)?.model).toBe(MODEL_B);
  }, 60_000);
});

describe("网关来源 = 真实发现流程（gateway.json 夹具 + /api/hello 校验）", () => {
  it("采用 gateway.json 指向的本机网关；网关关闭后按「未运行」明确失败", async () => {
    const gw = await gateway();
    const configDir = tmpDir("magpie");
    mkdirSync(configDir, { recursive: true });
    writeFileSync(join(configDir, "gateway.json"), JSON.stringify({ addr: gw.baseUrl.replace("http://", ""), pid: 1, serves: "app" }), "utf8");
    const { adapter } = makeAdapter(createGatewaySource({ env: {}, defaultAddr: "127.0.0.1:1", configDir }));
    expect((await adapter.listModels({ cwd: tmpDir("cwd") })).map((m) => m.id)).toEqual([DEFAULT_MODEL_ID]);
    expect(gw.requests()[0]).toMatchObject({ method: "GET", path: "/api/hello" });
    await gw.close();
    expect(await codeOf(() => adapter.listModels({ cwd: tmpDir("cwd") }))).toBe("E_GATEWAY_UNREACHABLE");
  }, 40_000);
});

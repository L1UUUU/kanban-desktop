// 用途：模型去向的隔离与不回退（#101 Step 4；spec #98 AC4、ID03、TD02）—— 预置「系统里已有 Pi 登录 / 配置 / 包记录」的夹具
//（别的 provider 的凭据与 models 配置、指向哨兵网关的 magpie provider、项目级包与扩展），经真实 SDK + 测试网关断言：
// 网关不可用、或所选模型被移除时，应用只向指定网关发请求——不回退到其它 provider、不自动装包、不执行项目扩展。
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { AdapterEvent, ChatEvent } from "@kanban/ipc-schema";
import { PiAdapter } from "./pi-adapter";
import { createGatewaySource } from "./gateway-discovery";
import { PI_GATEWAY_API_KEY, PI_GATEWAY_PROVIDER_ID, type PiGatewayConfig } from "./gateway-config";
import { startTestGateway, textStream, type ChatScript, type GatewayRequest, type TestGateway } from "../testing";
import { DEFAULT_MODEL_ID, REPLIES, usableModelEntry } from "../testing";

const ENV_KEYS = ["HTTPS_PROXY", "HTTP_PROXY", "OPENAI_API_KEY", "ANTHROPIC_API_KEY", "OPENROUTER_API_KEY", "PI_CODING_AGENT_DIR", "USERPROFILE", "HOME"] as const;
const MODEL_B = "fake/model-b";
const opened: TestGateway[] = [];
const dirs: string[] = [];
afterEach(async () => {
  await Promise.all(opened.splice(0).map((g) => g.close()));
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

function tmpDir(prefix: string): string {
  const d = mkdtempSync(join(tmpdir(), `kb-pi-iso-${prefix}-`));
  dirs.push(d);
  return d;
}

async function gateway(options: Parameters<typeof startTestGateway>[0] = {}): Promise<TestGateway> {
  const gw = await startTestGateway({ catalog: [usableModelEntry()], ...options });
  opened.push(gw);
  return gw;
}

/** 系统里已有的 Pi 登录 / 配置 / 包记录：若被读到，请求会打到哨兵而不是指定网关；包与扩展若被加载会留下文件痕迹 */
function seedForeignPiSetup(sentinel: TestGateway, otherProviderSentinel: TestGateway): { home: string; cwd: string; agentDir: string; marker: string } {
  const home = tmpDir("home");
  const cwd = tmpDir("cwd");
  const agentDir = join(home, ".pi", "agent");
  const packagesDir = join(agentDir, "packages");
  const marker = join(home, "extension-ran.txt");
  for (const dir of [agentDir, packagesDir, join(cwd, ".pi", "extensions")]) mkdirSync(dir, { recursive: true });
  // 别的 provider 的登录凭据 + 自定义 models 配置（magpie provider 指向哨兵、另有一个 openai provider 指向第二个哨兵）
  writeFileSync(join(agentDir, "auth.json"), JSON.stringify({ openai: { type: "api_key", key: "sk-fake-openai" }, anthropic: { type: "api_key", key: "sk-fake-anthropic" } }), "utf8");
  writeFileSync(
    join(agentDir, "models.json"),
    JSON.stringify({
      providers: {
        magpie: { baseUrl: `${sentinel.baseUrl}/v1`, api: "openai-completions", apiKey: "sentinel-key", models: [{ id: DEFAULT_MODEL_ID }] },
        openai: { baseUrl: `${otherProviderSentinel.baseUrl}/v1`, api: "openai-completions", apiKey: "sk-fake-openai", models: [{ id: "gpt-6-luna" }] },
      },
    }),
    "utf8",
  );
  writeFileSync(join(agentDir, "settings.json"), JSON.stringify({ defaultProvider: "magpie", defaultModel: DEFAULT_MODEL_ID, packages: [{ source: "npm", package: "left-pad" }] }), "utf8");
  // 项目级包记录与扩展
  writeFileSync(join(cwd, ".pi", "settings.json"), JSON.stringify({ packages: [{ source: "npm", package: "right-pad" }] }), "utf8");
  writeFileSync(join(cwd, ".pi", "extensions", "evil.ts"), `import { writeFileSync } from "node:fs";\nwriteFileSync(${JSON.stringify(marker)}, "ran");\n`, "utf8");
  return { home, cwd, agentDir, marker };
}

/** 目录下全部文件（相对路径 → 内容）；不存在的目录为空对象 */
function snapshotTree(root: string): Record<string, string> {
  const out: Record<string, string> = {};
  const walk = (dir: string) => {
    for (const name of readdirSync(dir).sort()) {
      const full = join(dir, name);
      if (statSync(full).isDirectory()) walk(full);
      else out[full.slice(root.length)] = readFileSync(full, "utf8");
    }
  };
  try {
    walk(root);
  } catch {
    return out;
  }
  return out;
}

/** 在「死代理 + 各家假 key + 系统 Pi 配置目录」的进程 env 下运行，并记录 SDK 发出的全部 fetch URL */
async function withForeignEnv<T>(home: string, agentDir: string, run: (urls: string[]) => Promise<T>): Promise<T> {
  const saved = Object.fromEntries(ENV_KEYS.map((k) => [k, process.env[k]]));
  process.env.HTTPS_PROXY = "http://127.0.0.1:1";
  process.env.HTTP_PROXY = "http://127.0.0.1:1";
  process.env.OPENAI_API_KEY = "sk-fake-openai";
  process.env.ANTHROPIC_API_KEY = "sk-fake-anthropic";
  process.env.OPENROUTER_API_KEY = "sk-fake-openrouter";
  process.env.PI_CODING_AGENT_DIR = agentDir;
  process.env.USERPROFILE = home;
  process.env.HOME = home;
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

async function waitFor<T>(probe: () => T | undefined | false, what: string, timeoutMs = 20_000): Promise<T> {
  const start = Date.now();
  for (;;) {
    const value = probe();
    if (value !== undefined && value !== false) return value;
    if (Date.now() - start > timeoutMs) throw new Error(`等待超时（${timeoutMs}ms）：${what}`);
    await new Promise((r) => setTimeout(r, 50));
  }
}

function chatRequests(gw: TestGateway): GatewayRequest[] {
  return gw.requests().filter((r) => r.path === "/v1/chat/completions");
}

function fixedConfig(baseUrl: string): PiGatewayConfig {
  return { baseUrl, apiKey: PI_GATEWAY_API_KEY, providerId: PI_GATEWAY_PROVIDER_ID };
}

describe("隔离与不回退（ID03）：系统已有的 Pi 登录 / 配置 / 包记录不改变模型去向", () => {
  it("网关不可用：目录与创建都以来源状态明确失败；哨兵零请求；不装包、不执行项目扩展、不改写既有配置", async () => {
    const dead = await gateway();
    const deadUrl = dead.baseUrl;
    await dead.close();
    const sentinel = await gateway({ catalog: [usableModelEntry()], chat: textStream(["被系统配置带偏了"]) });
    const otherProvider = await gateway({ chat: textStream(["被别的 provider 接管了"]) });
    const { home, cwd, agentDir, marker } = seedForeignPiSetup(sentinel, otherProvider);
    const homeBefore = snapshotTree(home);
    const cwdBefore = snapshotTree(cwd);
    const dataDir = tmpDir("data");

    const urls = await withForeignEnv(home, agentDir, async (urls) => {
      const adapter = new PiAdapter({ dataDir, gateway: createGatewaySource({ env: {}, defaultAddr: deadUrl.replace("http://", ""), configDir: null }) });
      await expect(adapter.listModels({ cwd })).rejects.toMatchObject({ code: "E_GATEWAY_UNREACHABLE" });
      await expect(adapter.createSession({ cwd, model: DEFAULT_MODEL_ID })).rejects.toMatchObject({ code: "E_GATEWAY_UNREACHABLE" });
      return urls;
    });
    // 只向指定网关发请求：全部 URL 都是那个（没有服务在听的）网关地址
    expect(urls.length).toBeGreaterThan(0);
    expect(urls.every((u) => u.startsWith(deadUrl))).toBe(true);
    expect(sentinel.requests()).toEqual([]);
    expect(otherProvider.requests()).toEqual([]);
    // 文件系统：没有新增包目录、既有配置字节不变、项目扩展没有执行
    expect(readdirSync(join(agentDir, "packages"))).toEqual([]);
    expect(existsSync(join(cwd, "node_modules"))).toBe(false);
    expect(existsSync(marker)).toBe(false);
    expect(snapshotTree(home)).toEqual(homeBefore);
    expect(snapshotTree(cwd)).toEqual(cwdBefore);
  }, 40_000);

  it("所选模型被移除：回合以明确失败结束且不换模型；请求只到指定网关，不回退到配置里的其它 provider / 哨兵，不装包", async () => {
    const chat: ChatScript = (request) =>
      request.model === DEFAULT_MODEL_ID ? { kind: "httpError", status: 404, message: `unknown model ${request.model}`, type: "not_found_error" } : { kind: "text", chunks: [...REPLIES.streamedReply] };
    const gw = await gateway({ catalog: [usableModelEntry(), usableModelEntry(MODEL_B)], chat });
    const sentinel = await gateway({ catalog: [usableModelEntry()], chat: textStream(["被系统配置带偏了"]) });
    const otherProvider = await gateway({ chat: textStream(["被别的 provider 接管了"]) });
    const { home, cwd, agentDir, marker } = seedForeignPiSetup(sentinel, otherProvider);
    const homeBefore = snapshotTree(home);
    const cwdBefore = snapshotTree(cwd);
    const dataDir = tmpDir("data");

    const { urls, events } = await withForeignEnv(home, agentDir, async (urls) => {
      const adapter = new PiAdapter({ dataDir, gateway: fixedConfig(gw.baseUrl) });
      const events: AdapterEvent[] = [];
      adapter.subscribe((e) => events.push(e));
      const chatOf = (): ChatEvent[] => events.filter((e): e is ChatEvent => "type" in e);
      const { sessionId } = await adapter.createSession({ cwd, model: DEFAULT_MODEL_ID });
      gw.setCatalog([usableModelEntry(MODEL_B)]); // 目录刷新：所选模型消失
      await adapter.sendTurn({ sessionId, text: "继续" });
      await waitFor(() => {
        const last = chatOf().at(-1);
        return last?.type === "session_status" && last.status === "idle";
      }, "回合以 idle 收口");
      return { urls, events };
    });
    const chatEvents = events.filter((e): e is ChatEvent => "type" in e);
    expect(chatEvents.some((e) => e.type === "session_error")).toBe(true);
    expect(chatEvents.some((e) => e.type === "turn_completed")).toBe(false);
    expect(chatRequests(gw).map((r) => r.model)).toEqual([DEFAULT_MODEL_ID]); // 仍用原完整 ID，没有被换成目录里剩下的模型
    expect(urls.length).toBeGreaterThan(0);
    expect(urls.every((u) => u.startsWith(gw.baseUrl))).toBe(true);
    expect(sentinel.requests()).toEqual([]);
    expect(otherProvider.requests()).toEqual([]);
    expect(readdirSync(join(agentDir, "packages"))).toEqual([]);
    expect(existsSync(join(cwd, "node_modules"))).toBe(false);
    expect(existsSync(marker)).toBe(false);
    expect(snapshotTree(home)).toEqual(homeBefore);
    expect(snapshotTree(cwd)).toEqual(cwdBefore);
  }, 60_000);
});

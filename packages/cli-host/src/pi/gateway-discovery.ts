// 用途：Magpie 本机网关发现（#101；DECISIONS D-05 第 6 条）—— 由候选地址得到经身份校验的网关配置对象：
// 候选 = 测试 env（设了即唯一候选：不读 gateway.json、不试默认地址，测试永不触碰真实 Magpie）｜ <配置目录>/gateway.json 的 addr → 回退配置的默认地址；
// 每个候选以 GET /api/hello 且 name === "magpie" 才采用；全部落空按来源状态区分（未运行 / 连到的不是 Magpie）。
// 只连本机回环（ID03）；不读取 settings.json（含敏感字段），不把任何 Magpie 配置内容写日志。
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import type { ErrorCode } from "@kanban/ipc-schema";
import { AdapterError } from "../adapter";
import { ENV_TEST_GATEWAY_URL, PI_GATEWAY_API_KEY, PI_GATEWAY_PROVIDER_ID, type GatewayCandidateSource, type PiGatewayConfig, type PiGatewaySource } from "./gateway-config";

/** 网关不可用的两种来源状态（US05 / 裁决 S）：未运行（候选地址都连不上）/ 连到的不是 Magpie（有服务应答但 /api/hello 不是 Magpie） */
export type GatewayUnavailableKind = "gateway-not-running" | "wrong-service";

/** 发现结果：成功 = 配置对象 + 地址来源；失败 = 来源状态 + 对应错误码与可定位消息 */
export type GatewayDiscovery =
  | { ok: true; source: GatewayCandidateSource; config: PiGatewayConfig }
  | { ok: false; kind: GatewayUnavailableKind; code: ErrorCode; message: string };

/** 单个候选的身份探测结论 */
type GatewayProbe = { verdict: "magpie" } | { verdict: "other"; detail: string } | { verdict: "unreachable" };

/** 身份探测超时（回环地址上连接被拒是即时的；超时只防「端口有监听但不应答」把发现流程挂死） */
const PROBE_TIMEOUT_MS = 3_000;

/** 运行中的 Magpie 写下的监听地址文件名（位于配置目录） */
const GATEWAY_JSON = "gateway.json";

/** 通配绑定地址：归一到回环（仍是本机） */
const WILDCARD_HOSTS = new Set(["0.0.0.0", "::", "[::]", "*"]);

export interface DiscoverGatewayOptions {
  env: NodeJS.ProcessEnv;
  /** 回退默认地址 host:port（config.magpie.defaultAddr） */
  defaultAddr: string;
  /** Magpie 配置目录（gateway.json 所在）；null = 不读（测试显式指定，避免读到本机真实配置） */
  configDir: string | null;
  fetchImpl?: typeof fetch;
  readFile?: (path: string) => Promise<string>;
}

/**
 * 候选地址（host:port，可带 http:// 前缀）→ 本机回环 base URL。
 * 回环地址原样采用；通配绑定地址（0.0.0.0 / ::）归一到 127.0.0.1；非本机地址、缺端口、带路径或凭据的地址一律不采用（返回 null）。
 */
export function toLoopbackBaseUrl(addr: string): string | null {
  const raw = addr.trim().replace(/^http:\/\//i, "").replace(/\/+$/, "");
  if (!raw) return null;
  let url: URL;
  try {
    url = new URL(`http://${raw}`);
  } catch {
    return null;
  }
  if (!url.port || url.pathname !== "/" || url.username || url.password || url.search || url.hash) return null;
  const host = url.hostname.toLowerCase().replace(/^\[|\]$/g, "");
  if (WILDCARD_HOSTS.has(host)) return `http://127.0.0.1:${url.port}`;
  const loopback = host === "localhost" || host === "::1" || /^127\.\d+\.\d+\.\d+$/.test(host);
  return loopback ? `http://${raw}` : null;
}

/** Magpie 配置目录：$XDG_CONFIG_HOME/magpie，否则 <home>/.config/magpie（Windows 同一路径） */
export function resolveMagpieConfigDir(env: NodeJS.ProcessEnv, home: string): string {
  const xdg = env.XDG_CONFIG_HOME;
  return xdg ? join(xdg, "magpie") : join(home, ".config", "magpie");
}

/** 读 gateway.json 的 addr：文件缺失 / 损坏 / 字段不是字符串一律按「没有」处理（回退默认地址），不抛错 */
async function readGatewayJsonAddr(configDir: string, readFileImpl: (path: string) => Promise<string>): Promise<string | null> {
  try {
    const parsed = JSON.parse(await readFileImpl(join(configDir, GATEWAY_JSON))) as { addr?: unknown };
    return typeof parsed?.addr === "string" ? parsed.addr : null;
  } catch {
    return null;
  }
}

/** 身份探测：GET <baseUrl>/api/hello 且 name === "magpie" 才是 Magpie；有 HTTP 应答但不是 → other；连不上 / 超时 → unreachable */
async function probeGateway(baseUrl: string, fetchImpl: typeof fetch): Promise<GatewayProbe> {
  try {
    const res = await fetchImpl(`${baseUrl}/api/hello`, { signal: AbortSignal.timeout(PROBE_TIMEOUT_MS) });
    if (!res.ok) return { verdict: "other", detail: `HTTP ${res.status}` };
    const body = (await res.json().catch(() => null)) as { name?: unknown } | null;
    if (body && typeof body === "object" && body.name === "magpie") return { verdict: "magpie" };
    return { verdict: "other", detail: `name=${typeof body?.name === "string" ? body.name : String(body?.name)}` };
  } catch {
    return { verdict: "unreachable" };
  }
}

/** 发现网关：按候选顺序逐个探测，第一个 Magpie 即采用；全部落空返回可区分的来源状态 */
export async function discoverGateway(options: DiscoverGatewayOptions): Promise<GatewayDiscovery> {
  const fetchImpl = options.fetchImpl ?? fetch;
  const readFileImpl = options.readFile ?? ((path: string) => readFile(path, "utf8"));
  const testUrl = options.env[ENV_TEST_GATEWAY_URL];
  let candidates: Array<{ baseUrl: string; source: GatewayCandidateSource }>;
  if (testUrl) {
    candidates = [{ baseUrl: testUrl.replace(/\/+$/, ""), source: "test-env" }];
  } else {
    const fromJson = options.configDir === null ? null : toLoopbackBaseUrl((await readGatewayJsonAddr(options.configDir, readFileImpl)) ?? "");
    const fallback = toLoopbackBaseUrl(options.defaultAddr);
    candidates = [
      ...(fromJson ? [{ baseUrl: fromJson, source: "gateway-json" as const }] : []),
      ...(fallback && fallback !== fromJson ? [{ baseUrl: fallback, source: "default" as const }] : []),
    ];
  }
  const others: string[] = [];
  for (const candidate of candidates) {
    const probe = await probeGateway(candidate.baseUrl, fetchImpl);
    if (probe.verdict === "magpie") {
      const config: PiGatewayConfig = { baseUrl: candidate.baseUrl, apiKey: PI_GATEWAY_API_KEY, providerId: PI_GATEWAY_PROVIDER_ID, source: candidate.source };
      return { ok: true, source: candidate.source, config };
    }
    if (probe.verdict === "other") others.push(`${candidate.baseUrl}（${probe.detail}）`);
  }
  // 有服务应答就不是「未运行」：优先按「连到的不是 Magpie」报告（用户可据此定位到占用了端口的程序）
  if (others.length > 0) {
    return { ok: false, kind: "wrong-service", code: "E_GATEWAY_MISMATCH", message: `连到的不是 Magpie：${others.join("；")}。请检查 Magpie 的监听地址后重试` };
  }
  const tried = candidates.map((c) => c.baseUrl).join("、") || "（没有可用的候选地址）";
  return { ok: false, kind: "gateway-not-running", code: "E_GATEWAY_UNREACHABLE", message: `Magpie 网关不可达（已尝试 ${tried}）：请启动 Magpie 后重试` };
}

/** createGatewaySource 入参（configDir 必须显式给出：生产 = resolveMagpieConfigDir(process.env, homedir())，测试 = 临时目录或 null） */
export type GatewaySourceOptions = Pick<DiscoverGatewayOptions, "env" | "defaultAddr" | "configDir">;

/** 建网关来源对象：每次 resolve 重新发现（Magpie 重启换端口后 gateway.json 会更新，不缓存地址）；失败抛 AdapterError（码与消息来自来源状态） */
export function createGatewaySource(options: GatewaySourceOptions): PiGatewaySource {
  return {
    resolve: async () => {
      const found = await discoverGateway(options);
      if (!found.ok) throw new AdapterError(found.code, found.message);
      return found.config;
    },
  };
}

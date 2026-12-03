// 用途：Pi 的 provider / 网关 / 模型配置（#99；DECISIONS D-05）—— 测试网关与真实 Magpie 共用同一个网关配置对象与同一套映射，
// 从假网关切到真实网关只差 baseUrl 与 key（网关地址的发现与身份校验见 gateway-discovery.ts，本模块只管配置对象与目录映射）。
// provider 块照 Magpie 官方 Pi 适配器写的形状以编程方式注入内存 ModelRuntime，不写 ~/.pi 的 models.json（ID03）；
// 模型条目的能力字段（上下文窗口、最大输出、是否支持工具）来自目录，缺必需资料即「不可用」，不沿用 Pi 的默认值（128K / 16384）。
import type { ModelEntry } from "@kanban/ipc-schema";
import { AdapterError } from "../adapter";
import type { ModelRuntime, ProviderModelConfig } from "@earendil-works/pi-coding-agent";
import type { PiSdk } from "./load-sdk";

/** Pi 侧 provider 名（与 Magpie 官方 Pi 适配器写入 models.json 的 provider 名一致） */
export const PI_GATEWAY_PROVIDER_ID = "magpie";

/** 应用 key：Magpie 约定 magpie-<应用名>，回环地址任意 key 可用，key 决定调用在 Magpie Usage 里的归属 */
export const PI_GATEWAY_API_KEY = "magpie-kanban-desktop";

/** 测试专用 env：本机测试网关根地址（设了即唯一候选，不读 gateway.json、不试默认地址——见 gateway-discovery；生产装配不设） */
export const ENV_TEST_GATEWAY_URL = "KANBAN_TEST_GATEWAY_URL";

/** 网关地址的来源（#101）：测试 env ｜ Magpie 写下的 gateway.json ｜ 配置的默认地址 */
export type GatewayCandidateSource = "test-env" | "gateway-json" | "default";

/** 网关配置对象：Pi 运行时的唯一模型来源 */
export interface PiGatewayConfig {
  /** 网关根地址（不含 /v1），如 http://127.0.0.1:3425 */
  baseUrl: string;
  /** 网关 key */
  apiKey: string;
  /** Pi 侧 provider 名 */
  providerId: string;
  /** 地址来源（诊断用；由发现流程填写） */
  source?: GatewayCandidateSource;
}

/**
 * 网关来源：解析出经身份校验的网关配置对象（发现流程见 gateway-discovery.ts）。
 * 失败抛 AdapterError（E_GATEWAY_UNREACHABLE 未运行 / E_GATEWAY_MISMATCH 连到的不是 Magpie），由调用方按来源状态呈现。
 */
export interface PiGatewaySource {
  resolve(): Promise<PiGatewayConfig>;
}

/** 目录条目（容错读取：真实网关含无契约保证的扩展字段，任何字段都可能缺失或类型不对） */
export type GatewayCatalogEntry = Record<string, unknown>;

/** 拉取目录：GET <baseUrl>/v1/models（OpenAI list 形态，data 为条目数组）；连不上按「网关未运行」（E_GATEWAY_UNREACHABLE）上报 */
export async function fetchGatewayCatalog(config: PiGatewayConfig, fetchImpl: typeof fetch = fetch): Promise<GatewayCatalogEntry[]> {
  let res: Response;
  try {
    res = await fetchImpl(`${config.baseUrl}/v1/models`, { headers: { Authorization: `Bearer ${config.apiKey}` } });
  } catch (err) {
    throw new AdapterError("E_GATEWAY_UNREACHABLE", `模型网关不可达（${config.baseUrl}）：${err instanceof Error ? err.message : String(err)}`);
  }
  if (!res.ok) throw new AdapterError("E_INTERNAL", `模型目录拉取失败：HTTP ${res.status}（${config.baseUrl}/v1/models）`);
  let body: unknown;
  try {
    body = await res.json();
  } catch {
    throw new AdapterError("E_INTERNAL", `模型目录响应不是 JSON（${config.baseUrl}/v1/models）`);
  }
  const data = (body as { data?: unknown }).data;
  if (!Array.isArray(data)) throw new AdapterError("E_INTERNAL", `模型目录形状不对：缺少 data 数组（${config.baseUrl}/v1/models）`);
  return data.filter((entry): entry is GatewayCatalogEntry => typeof entry === "object" && entry !== null);
}

/** Pi 的推理档位全集（顺序即 Pi 的 clamp 顺序） */
const PI_THINKING_LEVELS = ["off", "minimal", "low", "medium", "high", "xhigh", "max"] as const;

/** 模型条目的可用性判定结果：不可用时带可用性分类与可定位原因（缺哪项资料 / 路由组） */
export type PiModelUsability =
  | { usable: true; model: PiChatModelConfig }
  | { usable: false; availability: "insufficient-metadata" | "routing-group"; reason: string };

/** Pi 的 chat 模型条目（SDK 根入口再导出的 ProviderModelConfig 的对话模型分支） */
export type PiChatModelConfig = Extract<ProviderModelConfig, { type?: "chat" }>;

/** 正数判定（目录字段可能缺失或为字符串） */
function positiveNumber(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) && value > 0 ? value : null;
}

/** 目录 pricing（每 token 的字符串）→ Pi cost（每百万 token）；缺失按 0 */
function toCost(entry: GatewayCatalogEntry): { input: number; output: number; cacheRead: number; cacheWrite: number } {
  const pricing = (entry.pricing ?? {}) as Record<string, unknown>;
  const perMillion = (key: string): number => {
    const v = Number(pricing[key]);
    return Number.isFinite(v) ? v * 1_000_000 : 0;
  };
  return { input: perMillion("prompt"), output: perMillion("completion"), cacheRead: perMillion("input_cache_read"), cacheWrite: perMillion("input_cache_write") };
}

/** 目录推理档位 → Pi thinkingLevelMap（Pi 的 7 档逐一映射；off 对应线上名 none；模型没有的档为 null；非 Pi 档名丢弃） */
function toThinkingLevelMap(entry: GatewayCatalogEntry): Record<(typeof PI_THINKING_LEVELS)[number], string | null> {
  const levels = Array.isArray(entry.reasoning_levels) ? entry.reasoning_levels.filter((x): x is string => typeof x === "string") : [];
  const has = (level: string): boolean => levels.includes(level);
  const map = {} as Record<(typeof PI_THINKING_LEVELS)[number], string | null>;
  for (const level of PI_THINKING_LEVELS) map[level] = level === "off" ? (has("none") || has("off") ? "none" : null) : has(level) ? level : null;
  return map;
}

/**
 * 目录条目 → Pi 模型条目；不可用条件逐项列出（路由组 / 上下文窗口未知 / 最大输出未知 / 不支持工具调用）。
 * 图片输入本 spec 不启用（P7）：input 恒为 text。
 */
export function toPiModel(entry: GatewayCatalogEntry): PiModelUsability {
  const id = typeof entry.id === "string" ? entry.id : "";
  const contextWindow = positiveNumber(entry.context_window);
  const maxTokens = positiveNumber(entry.max_output_tokens);
  const reasons = [
    ...(id.startsWith("group/") ? ["路由组：无法核对最终模型"] : []),
    ...(contextWindow === null ? ["上下文窗口未知"] : []),
    ...(maxTokens === null ? ["最大输出未知"] : []),
    ...(entry.tool_call !== true ? ["不支持工具调用"] : []),
  ];
  // 早返回同时完成类型收窄：此后 contextWindow / maxTokens 必为正数
  if (contextWindow === null || maxTokens === null || reasons.length > 0) {
    return { usable: false, availability: id.startsWith("group/") ? "routing-group" : "insufficient-metadata", reason: reasons.join("；") };
  }

  const model: PiChatModelConfig = {
    id,
    name: typeof entry.display_name === "string" && entry.display_name ? entry.display_name : id,
    reasoning: entry.reasoning === true,
    input: ["text"],
    cost: toCost(entry),
    contextWindow,
    maxTokens,
  };
  if (model.reasoning) model.thinkingLevelMap = toThinkingLevelMap(entry);
  return { usable: true, model };
}

/**
 * 目录 → 统一 ModelEntry：可用模型照常列出；不可用条目（资料不足 / 路由组）一并列出并带可用性与可定位原因——
 * 在选择器里不可选、不隐藏（D-05 第 7–8 条）；不标记默认项：新草稿的模型由用户手选。无 id 的坏条目丢弃。
 */
export function toModelEntries(catalog: readonly GatewayCatalogEntry[]): ModelEntry[] {
  return mapGatewayCatalog(catalog).entries;
}

/** 目录一次遍历的两份产出（对同一目录一致）：entries = 选择器用的统一条目（含不可用）；models = 可注册进 Pi 运行时的可用模型 */
export function mapGatewayCatalog(catalog: readonly GatewayCatalogEntry[]): { entries: ModelEntry[]; models: PiChatModelConfig[] } {
  const entries: ModelEntry[] = [];
  const models: PiChatModelConfig[] = [];
  for (const entry of catalog) {
    const result = toPiModel(entry);
    const id = typeof entry.id === "string" ? entry.id : "";
    if (!id) continue;
    const name = typeof entry.display_name === "string" && entry.display_name ? entry.display_name : id;
    if (!result.usable) {
      entries.push({ id, displayName: name, description: "", isDefault: false, availability: result.availability, unavailableReason: result.reason });
      continue;
    }
    const owned = typeof entry.owned_by === "string" ? entry.owned_by : "";
    entries.push({
      id,
      displayName: name,
      description: `${owned} · 上下文 ${result.model.contextWindow} · 最大输出 ${result.model.maxTokens}`,
      isDefault: false,
    });
    models.push(result.model);
  }
  return { entries, models };
}

/**
 * 建隔离的 ModelRuntime 并注册网关 provider：内存凭据库、不读 ~/.pi 的 auth.json / models.json、创建时不做目录联网刷新（ID03、P4）。
 * 返回的运行时只含内置 provider 目录（无任何凭据）与本网关 provider；会话模型必须显式从 getProviderModel 取。
 */
export async function createPiModelRuntime(
  sdk: PiSdk,
  config: PiGatewayConfig,
  models: readonly PiChatModelConfig[],
): Promise<ModelRuntime> {
  const runtime = await sdk.ModelRuntime.create({
    credentials: {
      read: async () => undefined,
      list: async () => [],
      modify: async (_providerId, fn) => fn(undefined),
      delete: async () => undefined,
    },
    modelsPath: null,
    refreshOnCreate: false,
    allowModelNetwork: false,
  });
  registerGatewayProvider(runtime, config, models);
  return runtime;
}

/** （重新）注册网关 provider：目录刷新后整体替换模型列表；provider 块形状同 Magpie 官方 Pi 适配器 */
export function registerGatewayProvider(runtime: ModelRuntime, config: PiGatewayConfig, models: readonly PiChatModelConfig[]): void {
  runtime.registerProvider(config.providerId, {
    name: "Magpie",
    baseUrl: `${config.baseUrl}/v1`,
    api: "openai-completions",
    apiKey: config.apiKey,
    // 会话亲和头部是模型级 compat 字段（SDK 的 registerProvider 不接受 provider 级 compat）：让网关按会话记录用量
    models: models.map((model) => ({ ...model, compat: { ...model.compat, sendSessionAffinityHeaders: true } })),
  });
}

// 用途：真实运行门控 E2E（KANBAN_REAL_E2E=1；Pi + 真实本机 Magpie）的共用 helper —— Magpie 地址发现、TD05 白名单 → 目录完整 ID 解析、
// 生产装配应用启动（剥离本机失效代理与测试网关 / Fake 开关）、读回 session:list 模型列与 Pi 会话文件的 model_change 记录。
// 两个 real spec（kanban-real / memory-real）共用；**会向真实 Magpie 发起模型请求，须获用户授权后才可运行**。
import { _electron, type ElectronApplication, type Page } from "@playwright/test";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { CODEX_PROVIDER, parseModelWhitelist, resolveCodexWhitelistModel, type GatewayCatalogEntry } from "@kanban/cli-host/testing";

/** 本机可能失效的代理变量（启动被测应用时剥离，避免出网请求卡在死代理上） */
const PROXY_VARS = ["HTTPS_PROXY", "HTTP_PROXY", "ALL_PROXY", "https_proxy", "http_proxy", "all_proxy"];
/** 只在测试里才有意义的开关（真实门控验证生产装配，不带测试网关 / Fake / 草稿运行时覆盖） */
const TEST_ONLY_VARS = ["KANBAN_TEST_GATEWAY_URL", "KANBAN_TEST_FAKE_ADAPTER", "KANBAN_TEST_BOOT_DRAFT_CLI"];

/** 发现的本机 Magpie：根地址（无尾斜杠）与版本号 */
export interface LocalMagpie {
  baseUrl: string;
  version: string;
}

/** 按生产同口径发现本机真实 Magpie 地址（gateway.json → 默认 127.0.0.1:3425，经 /api/hello 校验身份） */
export async function discoverLocalMagpie(): Promise<LocalMagpie> {
  const candidates: string[] = [];
  const cfgDir = process.env.XDG_CONFIG_HOME ? join(process.env.XDG_CONFIG_HOME, "magpie") : join(homedir(), ".config", "magpie");
  const gwJson = join(cfgDir, "gateway.json");
  if (existsSync(gwJson)) {
    try {
      const parsed = JSON.parse(readFileSync(gwJson, "utf8")) as { addr?: unknown };
      if (typeof parsed.addr === "string" && parsed.addr.trim()) {
        candidates.push(`http://${parsed.addr.trim().replace(/^0\.0\.0\.0:/, "127.0.0.1:")}`);
      }
    } catch {
      /* 忽略损坏配置，回退默认地址 */
    }
  }
  candidates.push("http://127.0.0.1:3425");

  for (const baseUrl of new Set(candidates)) {
    try {
      const res = await fetch(`${baseUrl}/api/hello`, { signal: AbortSignal.timeout(3_000) });
      if (!res.ok) continue;
      const body = (await res.json()) as { name?: string; version?: string };
      if (body.name === "magpie") return { baseUrl, version: body.version ?? "unknown" };
    } catch {
      /* 尝试下一候选 */
    }
  }
  throw new Error(`未发现运行中的本机 Magpie 网关（已尝试：${candidates.join("、")}）`);
}

/**
 * 按 TD05 从真实 Magpie 目录解析 KANBAN_CODEX_MODEL 白名单的完整模型 ID：
 * 只认「明确来源 provider + / + 短名」这一个完整 ID，路由组与资料不足条目跳过；全不匹配抛错且不发起任何模型请求。
 */
export async function resolveRealModelId(baseUrl: string): Promise<string> {
  const res = await fetch(`${baseUrl}/v1/models`, {
    headers: { Authorization: "Bearer magpie-kanban-desktop" },
    signal: AbortSignal.timeout(5_000),
  });
  if (!res.ok) throw new Error(`拉取 Magpie 目录失败：HTTP ${res.status}`);
  const body = (await res.json()) as { data?: GatewayCatalogEntry[] };
  const catalog = Array.isArray(body.data) ? body.data : [];
  const whitelist = parseModelWhitelist(process.env.KANBAN_CODEX_MODEL);
  const resolved = resolveCodexWhitelistModel(catalog, whitelist, CODEX_PROVIDER);
  if (!resolved.ok) throw new Error(`TD05 模型白名单解析失败（零请求中止）：${resolved.error}`);
  return resolved.modelId;
}

/** Magpie 运行信息制品正文（地址 / 版本 / 解析出的完整 ID / 白名单） */
export function magpieRuntimeInfo(magpie: LocalMagpie, modelId: string): string {
  return `${new Date().toISOString()}\nmagpie=${magpie.baseUrl} version=${magpie.version}\nresolvedModelId=${modelId}\nwhitelist=${process.env.KANBAN_CODEX_MODEL ?? ""}\n`;
}

/** 启动生产装配应用（不设测试网关、不设 Fake 开关、剥离本机失效代理）；pickDirectory 指定项目目录选择器的缺省答案 */
export async function launchRealApp(input: { userData: string; emptySkillsHome: string; pickDirectory?: string }): Promise<{ app: ElectronApplication; win: Page }> {
  const env: Record<string, string> = {};
  for (const [k, v] of Object.entries(process.env)) {
    if (v === undefined) continue;
    if (PROXY_VARS.includes(k)) continue;
    if (TEST_ONLY_VARS.includes(k)) continue;
    env[k] = v;
  }
  const app = await _electron.launch({
    args: [resolve(__dirname, "../..")],
    env: {
      ...env,
      KANBAN_USER_DATA: input.userData,
      KANBAN_TEST_SKILLS_HOME: input.emptySkillsHome,
      ...(input.pickDirectory ? { KANBAN_TEST_PICK_DIRECTORY: input.pickDirectory } : {}),
    },
  });
  const win = await app.firstWindow();
  return { app, win };
}

/** 经 preload 桥读回 session:list 中所有 Pi 会话行的已登记模型（sessions.model v6 列） */
export async function listedPiSessionModels(win: Page): Promise<Array<{ id: string; model: string | null }>> {
  const result = await win.evaluate(() =>
    (window as unknown as { api: { invoke(req: unknown): Promise<{ ok: boolean; sessions?: Array<{ id: string; cli?: string; model?: string | null }> }> } }).api.invoke({
      channel: "session:list",
    }),
  );
  if (!result.ok || !Array.isArray(result.sessions)) {
    throw new Error(`session:list 读回失败：${JSON.stringify(result)}`);
  }
  return result.sessions.filter((s) => s.cli === "pi").map((s) => ({ id: s.id, model: s.model ?? null }));
}

/**
 * 读回 Pi 会话文件里记录的 model_change 条目（{ type: "model_change", provider, modelId }；
 * 会话文件在 <userData>/pi-sessions/*.jsonl，与 resolvePiPaths().sessionsDir 同路径约定）。
 */
export function piSessionModels(userData: string): Array<{ provider: string; modelId: string }> {
  const dir = join(userData, "pi-sessions");
  if (!existsSync(dir)) return [];
  const models: Array<{ provider: string; modelId: string }> = [];
  for (const name of readdirSync(dir).sort()) {
    if (!name.endsWith(".jsonl")) continue;
    for (const line of readFileSync(join(dir, name), "utf8").split("\n")) {
      if (!line.trim()) continue;
      let entry: Record<string, unknown>;
      try {
        entry = JSON.parse(line) as Record<string, unknown>;
      } catch {
        continue; // 半行（Pi 正在追加）跳过
      }
      if (entry.type === "model_change" && typeof entry.provider === "string" && typeof entry.modelId === "string") {
        models.push({ provider: entry.provider, modelId: entry.modelId });
      }
    }
  }
  return models;
}

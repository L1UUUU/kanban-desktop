// 用途：真实运行门控 E2E —— Pi + 真实本机 Magpie 的 Skill 驱动需求阶段最小集（#107 改写；env-gated：KANBAN_REAL_E2E=1；TD05）——
// 仅在获授权并显式设置 KANBAN_REAL_E2E=1 时运行；全程不依赖任何已退役原生 CLI，
// 经真实本机 Magpie 目录 + KANBAN_CODEX_MODEL 白名单解析明确来源的完整模型 ID（全不匹配直接失败且零请求），
// 验证项目级 .agents/skills/{design-feature,implement-spec} 经真实模型触发 verified 建卡、返回发起会话与阶段推进。
import { test, expect, _electron, type ElectronApplication, type Page } from "@playwright/test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join, resolve } from "node:path";
import {
  CODEX_PROVIDER,
  parseModelWhitelist,
  resolveCodexWhitelistModel,
  type GatewayCatalogEntry,
} from "@kanban/cli-host/testing";
import { shot, writeArtifact } from "./helpers/acceptance-artifacts";
import { closeApp } from "./helpers/close-app";
import { rmBestEffort } from "./helpers/rm-best-effort";

const REAL = process.env.KANBAN_REAL_E2E === "1";
test.skip(!REAL, "真实运行门控（TD05）：需获授权后设 KANBAN_REAL_E2E=1 且本机 Magpie 运行中");

const PROJECT_NAME = "kb-real-kanban-pi";
const EVIDENCE_DIR = resolve(__dirname, "../../../docs/acceptance/stage2/real-evidence");
const PROXY_VARS = ["HTTPS_PROXY", "HTTP_PROXY", "ALL_PROXY", "https_proxy", "http_proxy", "all_proxy"];

/** 探针 Skill：指示模型只回复固定标记、不执行额外工具动作，控成本 */
const PROBE_SKILL_MD = (name: string, marker: string): string =>
  `---\nname: ${name}\ndescription: 真实运行门控探针 skill——回复固定标记，不执行额外动作\n---\n\n请只回复这一行，不要执行任何工具：${marker}\n`;

/** 按生产同口径发现本机真实 Magpie 地址（gateway.json → 默认 127.0.0.1:3425，经 /api/hello 校验身份） */
async function discoverLocalMagpie(): Promise<{ baseUrl: string; version: string }> {
  const candidates: string[] = [];
  const cfgDir = process.env.XDG_CONFIG_HOME
    ? join(process.env.XDG_CONFIG_HOME, "magpie")
    : join(homedir(), ".config", "magpie");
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

/** 按 TD05 从真实 Magpie 目录解析 KANBAN_CODEX_MODEL 白名单的完整模型 ID（全不匹配抛错且不发起模型请求） */
async function resolveRealModelId(baseUrl: string): Promise<string> {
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

/** 建隔离夹具：独立 userData + 伪 git 主仓库（项目级 .agents/skills 探针）+ 空用户级 Skill 根 */
function makeFixture(): { userData: string; repoDir: string; repoRoot: string; emptySkillsHome: string } {
  const userData = mkdtempSync(join(tmpdir(), "kb-real-kanban-user-"));
  const repoRoot = mkdtempSync(join(tmpdir(), "kb-real-kanban-repo-"));
  const repoDir = join(repoRoot, PROJECT_NAME);
  const emptySkillsHome = join(repoRoot, "no-user-skills");
  mkdirSync(join(repoDir, ".git"), { recursive: true });
  for (const [skill, marker] of [
    ["design-feature", "KB-REAL-PI-DESIGN-OK"],
    ["implement-spec", "KB-REAL-PI-IMPL-OK"],
  ] as const) {
    const dir = join(repoDir, ".agents", "skills", skill);
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "SKILL.md"), PROBE_SKILL_MD(skill, marker), "utf8");
  }
  return { userData, repoDir, repoRoot, emptySkillsHome };
}

/** 启动生产装配应用（不设测试网关、不设 Fake 开关、剥离本机失效代理） */
async function launchApp(userData: string, repoDir: string, emptySkillsHome: string): Promise<{ app: ElectronApplication; win: Page }> {
  const env: Record<string, string> = {};
  for (const [k, v] of Object.entries(process.env)) {
    if (v === undefined) continue;
    if (PROXY_VARS.includes(k)) continue;
    if (k === "KANBAN_TEST_GATEWAY_URL" || k === "KANBAN_TEST_FAKE_ADAPTER" || k === "KANBAN_TEST_BOOT_DRAFT_CLI") continue;
    env[k] = v;
  }
  const app = await _electron.launch({
    args: [resolve(__dirname, "..")],
    env: {
      ...env,
      KANBAN_USER_DATA: userData,
      KANBAN_TEST_PICK_DIRECTORY: repoDir,
      KANBAN_TEST_SKILLS_HOME: emptySkillsHome,
    },
  });
  const win = await app.firstWindow();
  return { app, win };
}

test("真实最小集（Pi + Magpie，TD05）：/design-feature 自动建 verified 卡 → 返回发起会话 → /implement-spec 推进阶段", async () => {
  test.setTimeout(360_000);
  const magpie = await discoverLocalMagpie();
  const modelId = await resolveRealModelId(magpie.baseUrl);
  writeArtifact(
    EVIDENCE_DIR,
    "magpie-runtime-info.txt",
    `${new Date().toISOString()}\nmagpie=${magpie.baseUrl} version=${magpie.version}\nresolvedModelId=${modelId}\nwhitelist=${process.env.KANBAN_CODEX_MODEL ?? ""}\n`,
  );

  const { userData, repoDir, repoRoot, emptySkillsHome } = makeFixture();
  try {
    const { app, win } = await launchApp(userData, repoDir, emptySkillsHome);

    // 注册项目 → 点项目行「＋」打开默认 Pi 草稿 → 在选择器按完整 ID 选中解析出的模型
    await win.getByRole("button", { name: "＋ 注册", exact: true }).click();
    await expect(win.locator("aside").getByText(PROJECT_NAME, { exact: true })).toBeVisible({ timeout: 20_000 });
    await win.getByTestId("project-new-session").click();
    const chip = win.getByTestId("pi-model-chip");
    await expect(chip).toHaveText(/选择模型/, { timeout: 20_000 });
    await chip.click();
    await win.getByRole("option", { name: new RegExp(modelId.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")) }).click();

    // [A] 触发 /design-feature → 运行时确认回执 + 自动建 verified Design 卡
    const box = win.getByPlaceholder("输入消息，/ 开头触发 Skill…");
    await box.fill("/design-feature 真实门控探针");
    await win.getByRole("button", { name: "发送 ➤" }).click();
    await expect(win.getByText(/运行时已确认使用 design-feature/)).toBeVisible({ timeout: 120_000 });
    await expect(win.locator("aside").getByText("空闲", { exact: true }).first()).toBeVisible({ timeout: 120_000 });

    await win.getByTestId("kanban-entry").click();
    const designCol = win.getByTestId("kanban-col-Design");
    await expect(designCol.getByText("待命名需求")).toBeVisible({ timeout: 30_000 });
    await expect(designCol.getByTestId("verified-badge").first()).toBeVisible();
    await shot(win, EVIDENCE_DIR, "real-pi-01-design-verified.png");

    // [B] 从需求卡返回发起会话 → 触发 /implement-spec → 推进到 Implement verified
    await designCol.getByTestId("card-jump-origin").first().click();
    await expect(box).toBeVisible({ timeout: 15_000 });
    await box.fill("/implement-spec 推进阶段");
    await win.getByRole("button", { name: "发送 ➤" }).click();
    await expect(win.getByText(/运行时已确认使用 implement-spec/)).toBeVisible({ timeout: 120_000 });
    await expect(win.locator("aside").getByText("空闲", { exact: true }).first()).toBeVisible({ timeout: 120_000 });

    await win.getByTestId("kanban-entry").click();
    const implCol = win.getByTestId("kanban-col-Implement");
    await expect(implCol.getByText("待命名需求")).toBeVisible({ timeout: 30_000 });
    await expect(implCol.getByTestId("verified-badge").first()).toBeVisible();
    await shot(win, EVIDENCE_DIR, "real-pi-02-implement-verified.png");

    await closeApp(app, { requireCleanExit: true });
  } finally {
    await rmBestEffort(userData);
    await rmBestEffort(repoRoot);
  }
});

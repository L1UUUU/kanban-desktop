// 用途：真实运行门控 E2E —— Pi + 真实本机 Magpie 的需求经验提取与审核最小集（#107 改写；env-gated：KANBAN_REAL_E2E=1；TD05）——
// 仅在获授权并显式设置 KANBAN_REAL_E2E=1 时运行；全程不依赖任何已退役原生 CLI，
// 经真实本机 Magpie 目录 + KANBAN_CODEX_MODEL 白名单解析明确来源的完整模型 ID（全不匹配直接失败且零请求），
// 验证需求卡发起 Pi 会话 → 手动提取需求经验（Magpie 无工具一次性调用）→ 源历史与项目文件 sha256 前后不变 → 候选审核与重启读回。
import { test, expect, _electron, type ElectronApplication, type Page } from "@playwright/test";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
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

const PROJECT_NAME = "kb-real-memory-pi";
const REQ_TITLE = "真实提取验收需求（Pi）";
const EVIDENCE_DIR = resolve(__dirname, "../../../docs/acceptance/stage3/real-evidence");
const PROXY_VARS = ["HTTPS_PROXY", "HTTP_PROXY", "ALL_PROXY", "https_proxy", "http_proxy", "all_proxy"];

const NOTES_MD = [
  "# 项目约定（真实提取门控 fixture）",
  "",
  "- 构建必须走 pnpm --filter 精确子集构建，禁止全仓安装后全量构建",
  "- 所有文件一律 UTF-8 无 BOM，禁止 GBK",
  "- Windows 整机测试必须经隐藏桌面启动器运行，不抢前台焦点",
  "",
].join("\n");

function sha256(file: string): string {
  return createHash("sha256").update(readFileSync(file)).digest("hex");
}

function fingerprintPiAndNotes(userData: string, repoDir: string): Record<string, string> {
  const prints: Record<string, string> = {};
  const notes = join(repoDir, "NOTES.md");
  if (existsSync(notes)) prints[notes] = sha256(notes);
  const piDir = join(userData, "pi-sessions");
  if (existsSync(piDir)) {
    for (const name of readdirSync(piDir)) {
      if (!name.endsWith(".jsonl")) continue;
      const full = join(piDir, name);
      prints[full] = sha256(full);
    }
  }
  return prints;
}

/** 按生产同口径发现本机真实 Magpie 地址 */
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

/** 按 TD05 从真实 Magpie 目录解析完整模型 ID */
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

function makeFixture(): { userData: string; repoDir: string; repoRoot: string; emptySkillsHome: string } {
  const userData = mkdtempSync(join(tmpdir(), "kb-real-mem-user-"));
  const repoRoot = mkdtempSync(join(tmpdir(), "kb-real-mem-repo-"));
  const repoDir = join(repoRoot, PROJECT_NAME);
  const emptySkillsHome = join(repoRoot, "no-user-skills");
  mkdirSync(join(repoDir, ".git"), { recursive: true });
  writeFileSync(join(repoDir, "NOTES.md"), NOTES_MD, "utf8");
  return { userData, repoDir, repoRoot, emptySkillsHome };
}

async function launchApp(userData: string, emptySkillsHome: string, repoDir?: string): Promise<{ app: ElectronApplication; win: Page }> {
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
      KANBAN_TEST_SKILLS_HOME: emptySkillsHome,
      ...(repoDir ? { KANBAN_TEST_PICK_DIRECTORY: repoDir } : {}),
    },
  });
  const win = await app.firstWindow();
  return { app, win };
}

test("真实最小集（Pi + Magpie，TD05）：需求卡建 Pi 会话 → 手动提取经验 → 源历史与项目文件字节不变 → 审核入库与重启保持", async () => {
  test.setTimeout(600_000);
  const magpie = await discoverLocalMagpie();
  const modelId = await resolveRealModelId(magpie.baseUrl);
  writeArtifact(
    EVIDENCE_DIR,
    "magpie-memory-runtime-info.txt",
    `${new Date().toISOString()}\nmagpie=${magpie.baseUrl} version=${magpie.version}\nresolvedModelId=${modelId}\nwhitelist=${process.env.KANBAN_CODEX_MODEL ?? ""}\n`,
  );

  const { userData, repoDir, repoRoot, emptySkillsHome } = makeFixture();
  try {
    const first = await launchApp(userData, emptySkillsHome, repoDir);
    const win = first.win;

    // ① 注册项目 + 手动建卡 + 卡片「＋」打开 Pi 草稿
    await win.getByRole("button", { name: "＋ 注册", exact: true }).click();
    await expect(win.locator("aside").getByText(PROJECT_NAME, { exact: true })).toBeVisible({ timeout: 20_000 });
    await win.getByTestId("kanban-entry").click();
    const noneCol = win.getByTestId("kanban-col-none");
    await noneCol.getByTitle("手动新建需求（归属当前项目）").click();
    const titleInput = noneCol.getByTestId("card-title-input");
    await titleInput.fill(REQ_TITLE);
    await titleInput.press("Enter");
    await noneCol.getByText(REQ_TITLE).click();
    await expect(win.getByTestId("detail-panel")).toBeVisible();
    await win.getByTestId("card-new-session").click();

    // ② 选中解析出的完整模型 ID → 发一条读取 NOTES.md 的短回合（自动档放行项目内只读）
    const chip = win.getByTestId("pi-model-chip");
    await expect(chip).toHaveText(/选择模型/, { timeout: 20_000 });
    await chip.click();
    await win.getByRole("option", { name: new RegExp(modelId.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")) }).click();
    await win.getByPlaceholder("输入消息，/ 开头触发 Skill…").fill("请用 read 工具读取 NOTES.md，然后用两句话总结其中的构建和编码约定，不要做其他事。");
    await win.getByRole("button", { name: "发送 ➤" }).click();
    await expect(win.locator("aside").getByText("空闲", { exact: true }).first()).toBeVisible({ timeout: 180_000 });

    // ③ 提取前指纹基线（Pi 专用会话历史 + NOTES.md）
    const prePrints = fingerprintPiAndNotes(userData, repoDir);
    expect(Object.keys(prePrints).length).toBeGreaterThanOrEqual(2);

    // ④ 回到看板详情手动触发「提取需求经验」（经 Magpie 无工具一次性调用）
    await win.getByTestId("kanban-entry").click();
    await expect(win.getByTestId("detail-panel")).toBeVisible();
    await win.getByTestId("memory-extract-button").click();
    const completedBatch = win.locator('[data-testid="memory-batch-card"][data-status="completed"]').first();
    await expect(completedBatch).toBeVisible({ timeout: 240_000 });
    await shot(win, EVIDENCE_DIR, "real-pi-01-extract-completed.png");

    // ⑤ 隔离复核：提取前后 Pi 历史文件与 NOTES.md 字节完全一致
    const postPrints = fingerprintPiAndNotes(userData, repoDir);
    expect(postPrints).toEqual(prePrints);

    // ⑥ 审核首条候选 → 记忆视图检索 → 重启保持
    const pending = win.getByTestId("detail-panel").locator('[data-testid="memory-candidate"]');
    expect(await pending.count()).toBeGreaterThanOrEqual(1);
    const firstClaim = (await pending.first().getByTestId("memory-candidate-claim").textContent()) ?? "";
    expect(firstClaim.trim().length).toBeGreaterThan(0);
    await pending.first().getByTestId("memory-accept-candidate").click();
    await win.getByTestId("memory-entry").click();
    await expect(win.getByTestId("memory-workspace")).toContainText(`${PROJECT_NAME} · 项目记忆`);
    await expect(win.locator('[data-testid="memory-knowledge-card"]', { hasText: firstClaim.slice(0, 10) })).toBeVisible({ timeout: 15_000 });
    await shot(win, EVIDENCE_DIR, "real-pi-02-memory-accepted.png");

    await closeApp(first.app, { requireCleanExit: true });

    const second = await launchApp(userData, emptySkillsHome);
    await second.win.getByTestId("memory-entry").click();
    await expect(second.win.locator('[data-testid="memory-knowledge-card"]', { hasText: firstClaim.slice(0, 10) })).toBeVisible({ timeout: 20_000 });
    await closeApp(second.app, { requireCleanExit: true });
  } finally {
    await rmBestEffort(userData);
    await rmBestEffort(repoRoot);
  }
});

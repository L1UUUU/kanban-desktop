// 用途：真实运行门控 E2E —— Pi + 真实本机 Magpie 的需求经验提取与审核最小集（#107 改写；env-gated：KANBAN_REAL_E2E=1；TD05）——
// 仅在获授权并显式设置 KANBAN_REAL_E2E=1 时运行；全程不依赖任何已退役原生 CLI，
// 经真实本机 Magpie 目录 + KANBAN_CODEX_MODEL 白名单解析明确来源的完整模型 ID（全不匹配直接失败且零请求），
// 验证需求卡发起 Pi 会话 → 手动提取需求经验（Magpie 无工具一次性调用）→ 源历史与项目文件 sha256 前后不变 → 候选审核与重启读回。
import { test, expect } from "@playwright/test";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { shot, writeArtifact } from "./helpers/acceptance-artifacts";
import { closeApp } from "./helpers/close-app";
import { discoverLocalMagpie, launchRealApp, listedPiSessionModels, magpieRuntimeInfo, piSessionModels, resolveRealModelId } from "./helpers/real-magpie";
import { rmBestEffort } from "./helpers/rm-best-effort";

const REAL = process.env.KANBAN_REAL_E2E === "1";
test.skip(!REAL, "真实运行门控（TD05）：需获授权后设 KANBAN_REAL_E2E=1 且本机 Magpie 运行中");

const PROJECT_NAME = "kb-real-memory-pi";
const REQ_TITLE = "真实提取验收需求（Pi）";
const EVIDENCE_DIR = resolve(__dirname, "../../../docs/acceptance/stage3/real-evidence");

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

function makeFixture(): { userData: string; repoDir: string; repoRoot: string; emptySkillsHome: string } {
  const userData = mkdtempSync(join(tmpdir(), "kb-real-mem-user-"));
  const repoRoot = mkdtempSync(join(tmpdir(), "kb-real-mem-repo-"));
  const repoDir = join(repoRoot, PROJECT_NAME);
  const emptySkillsHome = join(repoRoot, "no-user-skills");
  mkdirSync(join(repoDir, ".git"), { recursive: true });
  writeFileSync(join(repoDir, "NOTES.md"), NOTES_MD, "utf8");
  return { userData, repoDir, repoRoot, emptySkillsHome };
}

test("真实最小集（Pi + Magpie，TD05）：需求卡建 Pi 会话 → 手动提取经验 → 源历史与项目文件字节不变 → 审核入库与重启保持", async () => {
  test.setTimeout(600_000);
  const magpie = await discoverLocalMagpie();
  const modelId = await resolveRealModelId(magpie.baseUrl);
  writeArtifact(EVIDENCE_DIR, "magpie-memory-runtime-info.txt", magpieRuntimeInfo(magpie, modelId));

  const { userData, repoDir, repoRoot, emptySkillsHome } = makeFixture();
  try {
    const first = await launchRealApp({ userData, emptySkillsHome, pickDirectory: repoDir });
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

    // TD05 核对：落库会话行与 Pi 专用历史文件的 model_change 均等于白名单解析出的完整 ID（不换模型、不走其它 provider）
    const listed = await listedPiSessionModels(win);
    expect(listed.length).toBeGreaterThanOrEqual(1);
    expect(listed.every((row) => row.model === modelId)).toBe(true);
    const persistedModels = piSessionModels(userData);
    expect(persistedModels.length).toBeGreaterThanOrEqual(1);
    expect(persistedModels.every((m) => m.provider === "magpie" && m.modelId === modelId)).toBe(true);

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

    const second = await launchRealApp({ userData, emptySkillsHome });
    await second.win.getByTestId("memory-entry").click();
    await expect(second.win.locator('[data-testid="memory-knowledge-card"]', { hasText: firstClaim.slice(0, 10) })).toBeVisible({ timeout: 20_000 });
    await closeApp(second.app, { requireCleanExit: true });
  } finally {
    await rmBestEffort(userData);
    await rmBestEffort(repoRoot);
  }
});

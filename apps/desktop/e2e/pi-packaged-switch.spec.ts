// 用途：Windows 打包产物上的 #105 生产装配与外部 CLI 隔离验收（gated C 类；AC1 / AC2 / AC3，TD04 / DECISIONS §3 & §8）——
// 仅在 KANBAN_PACKAGED_EXE 指向 pack:dir 产物时运行；全程使用 Electron 原生 `--user-data-dir=<临时目录>` 隔离数据（不设 KANBAN_USER_DATA、不设 KANBAN_DISABLE_*、不设 KANBAN_TEST_BOOT_DRAFT_CLI），
// 排除「KANBAN_USER_DATA 让残留扫描短路为空」的假绿，证明打包产物生产装配确实未接线残留扫描/顶部警告/清理入口，且同/异目录、启动前/运行中的外部 CLI 与应用会话严格隔离。
import { expect, test, type ElectronApplication, type Page } from "@playwright/test";
import { mkdirSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, normalize, resolve } from "node:path";
import { isTitleSummaryRequest, routeByPrompt, startTestGateway, textStream, titleSummaryUnavailable, usableModelEntry } from "@kanban/cli-host/testing";
import { shot, writeArtifact } from "./helpers/acceptance-artifacts";
import { closeApp } from "./helpers/close-app";
import { spawnExternalCli, type ExternalCliHandle } from "./helpers/external-cli";
import {
  PACKAGED_EXE,
  PACKAGED_SKIP_REASON,
  launchPackagedAppWithUserDataDir,
  packagedAppInfo,
  readUserLogs,
} from "./helpers/packaged-app";
import { rmBestEffort } from "./helpers/rm-best-effort";

test.skip(!PACKAGED_EXE, PACKAGED_SKIP_REASON);
test.setTimeout(240_000);

const PROJECT_NAME = "kb-pkg-switch";
const ARCHIVE_DIR = resolve(__dirname, "../../../docs/acceptance/pi-default-switch");
const LUNA_ID = "openai/gpt-6-luna";
const LUNA = { ...usableModelEntry(LUNA_ID), display_name: "GPT-6 Luna" };

type Bridge = {
  invoke: (req: unknown) => Promise<Record<string, unknown>>;
  getAppInfo: () => Promise<{ configPath: string; bootDraftCli?: string }>;
};

/** 经 preload 桥调用 kanban:ipc */
function invoke(win: Page, req: unknown): Promise<Record<string, unknown>> {
  return win.evaluate((r) => (window as unknown as { api?: Bridge }).api!.invoke(r), req);
}

/** 可选只读探测本机真实 Magpie /api/hello（若本机正在运行，用于补充证明退出 Kanban 后它不受影响；绝不发推理请求） */
async function probeRealMagpieHello(): Promise<{ running: boolean; version?: string }> {
  try {
    const res = await fetch("http://127.0.0.1:3425/api/hello", { signal: AbortSignal.timeout(1_500) });
    if (!res.ok) return { running: false };
    const body = (await res.json()) as { name?: string; version?: string };
    return body.name === "magpie" ? { running: true, version: body.version } : { running: false };
  } catch {
    return { running: false };
  }
}

test("打包产物（--user-data-dir、无 KANBAN_USER_DATA）：生产装配未接线残留扫描；同/异目录、启动前/运行中外部 CLI 严格隔离；默认「＋」开 Pi 与独立 PTY 正常", async () => {
  const userDataDir = mkdtempSync(join(tmpdir(), "kb-pkgsw-user-"));
  const repoRoot = mkdtempSync(join(tmpdir(), "kb-pkgsw-repo-"));
  const repoDir = join(repoRoot, PROJECT_NAME);
  const otherDir = mkdtempSync(join(tmpdir(), "kb-pkgsw-other-"));
  mkdirSync(join(repoDir, ".git"), { recursive: true });

  const gw = await startTestGateway({
    catalog: [LUNA],
    chat: routeByPrompt({ title: titleSummaryUnavailable(), chat: textStream(["打包产物默认 Pi 入口回复正常。"]) }),
  });
  const externals: ExternalCliHandle[] = [];
  let app: ElectronApplication | null = null;

  try {
    const realMagpieBefore = await probeRealMagpieHello();

    // 启动前：同目录 + 异目录各起一个外部 CLI（本机已装 codex.exe 时为真实 codex.exe，零提示、死代理、零模型请求）
    externals.push(await spawnExternalCli(repoDir, "pkg-before-same"));
    externals.push(await spawnExternalCli(otherDir, "pkg-before-other"));
    for (const h of externals) expect(h.isAlive()).toBe(true);

    // 关键：用 --user-data-dir 隔离、不设 KANBAN_USER_DATA（确保不走任何 e2eIsolated 残留短路，同时不碰用户真实数据）
    const launched = await launchPackagedAppWithUserDataDir(userDataDir, {
      KANBAN_TEST_PICK_DIRECTORY: repoDir,
      KANBAN_TEST_GATEWAY_URL: gw.baseUrl,
    });
    app = launched.app;
    const win = launched.win;

    // 核对 1：确实是打包态、未设 KANBAN_USER_DATA、Electron 实际 userData 严格等于 --user-data-dir 临时目录
    const info = await packagedAppInfo(app);
    expect(info.isPackaged).toBe(true);
    const isolation = await app.evaluate(({ app: electronApp }) => ({
      actualUserData: electronApp.getPath("userData"),
      envKanbanUserData: process.env.KANBAN_USER_DATA ?? null,
      envBootDraftCli: process.env.KANBAN_TEST_BOOT_DRAFT_CLI ?? null,
    }));
    expect(isolation.envKanbanUserData).toBeNull();
    expect(isolation.envBootDraftCli).toBeNull();
    expect(normalize(isolation.actualUserData).toLowerCase()).toBe(normalize(userDataDir).toLowerCase());
    const rendererInfo = await win.evaluate(() => (window as unknown as { api?: Bridge }).api!.getAppInfo());
    expect(normalize(rendererInfo.configPath).toLowerCase().startsWith(normalize(userDataDir).toLowerCase())).toBe(true);
    expect(rendererInfo.bootDraftCli).toBeUndefined();

    // 核对 2：preload 桥已彻底移除 invokeResidue / onAppEvent / invokeCliStatus，且无顶部残留警告
    const bridgeRemovedSurface = await win.evaluate(() => {
      const api = (window as unknown as { api?: Record<string, unknown> }).api ?? {};
      return {
        hasInvokeResidue: "invokeResidue" in api,
        hasOnAppEvent: "onAppEvent" in api,
        hasInvokeCliStatus: "invokeCliStatus" in api,
      };
    });
    expect(bridgeRemovedSurface).toEqual({
      hasInvokeResidue: false,
      hasOnAppEvent: false,
      hasInvokeCliStatus: false,
    });
    await expect(win.getByTestId("residue-banner")).toHaveCount(0);

    // 注册项目 → 启动前已有外部 CLI，核对无会话、无需求、无警告
    await win.getByRole("button", { name: "＋ 注册", exact: true }).click();
    await expect(win.locator("aside").getByText(PROJECT_NAME, { exact: true })).toBeVisible({ timeout: 20_000 });
    expect(((await invoke(win, { channel: "session:list" })).sessions as unknown[]).length).toBe(0);
    expect(((await invoke(win, { channel: "kanban:list" })).requirements as unknown[]).length).toBe(0);

    // 默认项目行「＋」→ Pi 草稿 → 选模型 → 发送 → 会话空闲
    await win.getByTestId("project-new-session").click();
    const chip = win.getByTestId("pi-model-chip");
    await expect(chip).toHaveText(/选择模型/, { timeout: 20_000 });
    await expect(chip).not.toHaveAttribute("aria-disabled", "true", { timeout: 20_000 });
    await chip.click();
    await win.getByRole("option", { name: /GPT-6 Luna/ }).click();
    await win.getByPlaceholder("输入消息，/ 开头触发 Skill…").fill("打包生产装配默认入口验证");
    await win.getByRole("button", { name: "发送 ➤" }).click();
    await expect(win.getByText("打包产物默认 Pi 入口回复正常。")).toBeVisible({ timeout: 30_000 });
    await expect(win.getByText("空闲", { exact: true }).first()).toBeVisible({ timeout: 20_000 });

    // 运行中：同目录 + 异目录再各起一个外部 CLI
    const duringSame = await spawnExternalCli(repoDir, "pkg-during-same");
    const duringOther = await spawnExternalCli(otherDir, "pkg-during-other");
    externals.push(duringSame, duringOther);
    await win.waitForTimeout(1_000);

    // 核对：无顶部残留警告、不增会话、已有会话仍为 idle、无需求事件
    await expect(win.getByTestId("residue-banner")).toHaveCount(0);
    const sessionsAfter = (await invoke(win, { channel: "session:list" })).sessions as Array<Record<string, unknown>>;
    expect(sessionsAfter).toHaveLength(1);
    expect(sessionsAfter[0]).toMatchObject({ cli: "pi", status: "idle", model: LUNA_ID });
    expect(((await invoke(win, { channel: "kanban:list" })).requirements as unknown[]).length).toBe(0);
    await shot(win, ARCHIVE_DIR, "16-packaged-external-cli-isolated.png");

    // 运行中停止同目录外部 CLI（#106 启停双向隔离）：不触发警告、不改变已有 Pi 会话状态
    duringSame.stop();
    await expect.poll(() => duringSame.isAlive(), { timeout: 10_000 }).toBe(false);
    await win.waitForTimeout(500);
    await expect(win.getByTestId("residue-banner")).toHaveCount(0);
    const sessionsAfterExtStop = (await invoke(win, { channel: "session:list" })).sessions as Array<Record<string, unknown>>;
    expect(sessionsAfterExtStop).toHaveLength(1);
    expect(sessionsAfterExtStop[0]).toMatchObject({ cli: "pi", status: "idle", model: LUNA_ID });

    // 需求卡入口直开 Pi 草稿（#106 AC2 / AC4：看板新建需求卡 → 详情点「＋ 新建会话（自动关联）」直开 Pi 草稿）
    await win.getByTestId("kanban-entry").click();
    const noneCol = win.getByTestId("kanban-col-none");
    await noneCol.getByTitle("手动新建需求（归属当前项目）").click();
    const cardTitleInput = noneCol.getByTestId("card-title-input");
    await cardTitleInput.fill("打包产物需求草稿核对");
    await cardTitleInput.press("Enter");
    const reqCard = noneCol.getByText("打包产物需求草稿核对");
    await expect(reqCard).toBeVisible({ timeout: 15_000 });
    await reqCard.click();
    await win.getByTestId("card-new-session").click();
    await expect(win.getByTestId("draft-pane")).toBeVisible({ timeout: 15_000 });
    await expect(win.getByTestId("pi-model-chip")).toHaveText(/选择模型/, { timeout: 20_000 });
    await expect(win.getByTestId("residue-banner")).toHaveCount(0);

    // 独立 PTY 入口在打包产物可正常打开、回显并显式停止退出（#106 AC2 / AC4）
    await win.getByTestId("open-pty-button").click();
    await expect(win.locator(".xterm").first()).toBeVisible({ timeout: 15_000 });
    await win.locator(".xterm").first().click();
    await win.keyboard.type("echo kb106-pkg-pty");
    await win.keyboard.press("Enter");
    await expect(win.getByText(/kb106-pkg-pty/).first()).toBeVisible({ timeout: 20_000 });
    await win.getByRole("button", { name: "⏹ 停止终端" }).click();
    await expect(win.getByText("已断开").first()).toBeVisible({ timeout: 15_000 });

    // 正常退出打包应用 → 核对未手动停止的 3 个外部 CLI 与网关均继续运行，日志无任何 residue 条目
    await closeApp(app, { requireCleanExit: true });
    app = null;
    const stillRunning = externals.filter((h) => h !== duringSame);
    for (const h of stillRunning) expect(h.isAlive(), `退出打包应用后外部 CLI ${h.label}（pid=${h.pid}）应继续运行`).toBe(true);
    const hello = await fetch(`${gw.baseUrl}/api/hello`);
    expect(hello.ok).toBe(true);
    const realMagpieAfter = realMagpieBefore.running ? await probeRealMagpieHello() : { running: false };
    if (realMagpieBefore.running) expect(realMagpieAfter.running).toBe(true);

    const logs = readUserLogs(userDataDir);
    const residueLogs = logs.filter((e) => e.scope === "residue");
    expect(residueLogs).toHaveLength(0);

    const chatReqs = gw.requests().filter((r) => r.path === "/v1/chat/completions" && !isTitleSummaryRequest(r));
    expect(chatReqs.map((r) => r.model)).toEqual([LUNA_ID]);

    writeArtifact(
      ARCHIVE_DIR,
      "ac2-ac3-packaged-evidence.json",
      JSON.stringify(
        {
          app: info,
          userDataIsolation: {
            flag: `--user-data-dir=${userDataDir}`,
            actualUserData: isolation.actualUserData,
            envKanbanUserData: isolation.envKanbanUserData,
            configPath: rendererInfo.configPath,
          },
          residueRemoved: {
            bridgeRemovedSurface,
            residueBannerCount: 0,
            residueLogCount: residueLogs.length,
          },
          externals: externals.map((h) => ({
            label: h.label,
            kind: h.kind,
            exePath: h.exePath,
            pid: h.pid,
            cwd: h.cwd,
            stoppedDuringRun: h === duringSame,
            aliveAfterKanbanExit: h.isAlive(),
          })),
          gatewayAliveAfterExit: true,
          realMagpieReadOnlyCheck: { before: realMagpieBefore, after: realMagpieAfter },
          piSession: { model: LUNA_ID, chatRequests: chatReqs.length, statusUnchanged: "idle" },
          requirementCardDraftVerified: true,
          ptyVerified: { opened: true, echoed: true, stoppedCleanly: true },
        },
        null,
        2,
      ),
    );
  } finally {
    if (app) await closeApp(app).catch(() => undefined);
    for (const h of externals) h.stop();
    await gw.close().catch(() => undefined);
    await rmBestEffort(repoRoot);
    await rmBestEffort(otherDir);
    await rmBestEffort(userDataDir);
  }
});

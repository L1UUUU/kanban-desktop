// 用途：Windows 打包产物上的 #105 生产装配与外部 CLI 隔离验收（gated C 类；AC1 / AC2 / AC3，TD04 / DECISIONS §3 & §8）——
// 仅在 KANBAN_PACKAGED_EXE 指向 pack:dir 产物时运行；全程使用 Electron 原生 `--user-data-dir=<临时目录>` 隔离数据（不设 KANBAN_USER_DATA、不设 KANBAN_DISABLE_*、不设 KANBAN_TEST_BOOT_DRAFT_CLI），
// 排除「KANBAN_USER_DATA 让残留扫描短路为空」的假绿，证明打包产物生产装配确实未接线残留扫描/顶部警告/清理入口，且同/异目录、启动前/运行中的外部 CLI 与应用会话严格隔离。
import { expect, test, type ElectronApplication, type Page } from "@playwright/test";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, normalize, resolve } from "node:path";
import { isTitleSummaryRequest, routeByPrompt, startTestGateway, textStream, titleSummaryUnavailable, usableModelEntry } from "@kanban/cli-host/testing";
import { MemoryStore, SummaryStore } from "@kanban/memory";
import { TrackerEngine, type NormalizedEvent } from "@kanban/tracker";
import { openDatabase } from "../electron/main/db";
import { ProjectStore } from "../electron/main/project-store";
import { SessionStore } from "../electron/main/session-store";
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

test("打包产物（#107 AC1 / AC4 / AC5）：生产装配拒绝退役 CLI 与 Fake、旧库会话不被收养不展示、既有业务数据与新 Pi 历史完整读回", async () => {
  const userDataDir = mkdtempSync(join(tmpdir(), "kb-pkg107-user-"));
  const repoRoot = mkdtempSync(join(tmpdir(), "kb-pkg107-repo-"));
  const repoDir = join(repoRoot, "kb-legacy-pkg-proj");
  mkdirSync(join(repoDir, ".git"), { recursive: true });

  // 预置旧版配置（含已退役的 cliExe 节）与旧库数据：既有项目 + 旧 claude/codex/opencode 会话 + 旧枚举值阶段依据 + 总结 + 已保存知识
  writeFileSync(
    join(userDataDir, "config.json"),
    JSON.stringify({ cliExe: { codex: "C:/retired/codex.exe", claude: "C:/retired/claude.exe" } }, null, 2),
    "utf8",
  );
  const dbPath = join(userDataDir, "kanban.db");
  const memoryRoot = join(userDataDir, "memory");
  const seedDb = openDatabase(dbPath);
  let projectId = "";
  let reqId = "";
  try {
    const project = new ProjectStore(seedDb).register(repoDir).project;
    projectId = project.id;
    const sess = new SessionStore(seedDb);
    sess.insert({
      id: "pkg-legacy-claude",
      kind: "structured",
      cli: "claude",
      nativeSessionId: "old-claude-1",
      projectId,
      title: "旧版 Claude 会话（不得展示）",
      cwd: repoDir,
      permMode: "auto",
      status: "idle",
      lastActiveAt: "2026-11-05T10:00:00.000Z",
      archivedAt: null,
    });
    sess.insert({
      id: "pkg-legacy-codex-arch",
      kind: "structured",
      cli: "codex",
      nativeSessionId: "old-codex-1",
      projectId,
      title: "旧版归档 Codex 会话（不得展示）",
      cwd: repoDir,
      permMode: "auto",
      status: "disconnected",
      lastActiveAt: "2026-11-05T10:00:00.000Z",
      archivedAt: "2026-11-06T00:00:00.000Z",
    });
    const engine = new TrackerEngine(seedDb);
    engine.restore();
    const legacySkillEv: NormalizedEvent = {
      eventId: "hook:pkg-legacy-claude:design-feature:2026-11-05T10:00:00.000Z",
      kind: "skill",
      sessionId: "pkg-legacy-claude",
      cli: "claude-code",
      skill: "design-feature",
      stage: null,
      requirementId: null,
      title: null,
      projectId,
      occurredAt: "2026-11-05T10:00:00.000Z",
      receivedAt: "2026-11-05T10:00:00.000Z",
      seq: null,
      evidenceLevel: "verified",
      source: "claude-hook",
    };
    engine.process(legacySkillEv);
    reqId = engine.snapshot()[0]!.id;
    const memStore = new MemoryStore(seedDb, memoryRoot);
    const sumStore = new SummaryStore(seedDb, memoryRoot);
    memStore.createBatch({ id: "B-pkg-legacy", requirementId: reqId, projectId, sourceSessionCount: 1 });
    const cands = memStore.appendCandidates("B-pkg-legacy", [
      { claim: "打包产物旧库知识读回锚点", scope: "打包验收", evidence: "旧库预置", sourceSessionIds: ["pkg-legacy-claude"] },
    ]);
    memStore.finishBatch("B-pkg-legacy", { status: "completed" });
    memStore.reviewCandidate(cands[0]!.id, "accept");
    sumStore.writeSummary({ requirementId: reqId, projectId, batchId: "B-pkg-legacy", content: "# 打包旧库总结\n\n无需旧 CLI 历史即可读回。" });
  } finally {
    seedDb.close();
  }

  const gw = await startTestGateway({
    catalog: [LUNA],
    chat: routeByPrompt({ title: titleSummaryUnavailable(), chat: textStream(["打包产物新建 Pi 会话历史可持久化读回。"]) }),
  });
  let app: ElectronApplication | null = null;
  try {
    // 第一次启动：验证旧库打开、旧会话隐藏不被收养、生产拒绝退役 CLI 与 Fake、旧业务数据完整读回、新建 Pi 会话落盘
    const first = await launchPackagedAppWithUserDataDir(userDataDir, { KANBAN_TEST_GATEWAY_URL: gw.baseUrl });
    app = first.app;
    const win = first.win;

    await expect(win.locator("aside").getByText("kb-legacy-pkg-proj", { exact: true })).toBeVisible({ timeout: 20_000 });
    await win.locator("aside").getByText("kb-legacy-pkg-proj", { exact: true }).click();
    // 1) 旧原生 CLI 会话不展示在侧栏与归档列表中，也不触发 Fake 演示草稿
    await expect(win.getByText("旧版 Claude 会话（不得展示）")).toHaveCount(0);
    await expect(win.getByText("演示会话 · Fake")).toHaveCount(0);
    expect(((await invoke(win, { channel: "session:list", projectId })).sessions as unknown[]).length).toBe(0);
    expect(((await invoke(win, { channel: "session:archivedList" })).sessions as unknown[]).length).toBe(0);

    // 2) 生产装配对已退役三 CLI 与 fake 的 session:create 一律拒绝（E_INTERNAL）
    for (const retired of ["claude", "codex", "opencode", "fake"] as const) {
      const res = await invoke(win, { channel: "session:create", cli: retired, cwd: repoDir, projectId });
      expect(res.ok, `打包生产装配对 cli=${retired} 应拒绝`).toBe(false);
    }

    // 3) 既有需求阶段、旧 claude-code 证据、总结与已保存知识均可在 UI 与业务存储读回
    await win.getByTestId("kanban-entry").click();
    const designCol = win.getByTestId("kanban-col-Design");
    await expect(designCol.getByText("待命名需求")).toBeVisible({ timeout: 15_000 });
    await expect(designCol.getByTestId("verified-badge").first()).toBeVisible();
    await win.getByTestId("memory-entry").click();
    await expect(win.getByText("打包产物旧库知识读回锚点")).toBeVisible({ timeout: 15_000 });
    await expect(win.getByTestId("memory-summary-row")).toBeVisible();

    // 4) 切回聊天，通过默认项目「＋」创建一条新 Pi 会话并完成一轮
    await win.getByTestId("project-new-session").click();
    const chip = win.getByTestId("pi-model-chip");
    await expect(chip).toHaveText(/选择模型/, { timeout: 20_000 });
    await chip.click();
    await win.getByRole("option", { name: /GPT-6 Luna/ }).click();
    await win.getByPlaceholder("输入消息，/ 开头触发 Skill…").fill("打包验收新 Pi 会话");
    await win.getByRole("button", { name: "发送 ➤" }).click();
    await expect(win.getByText("打包产物新建 Pi 会话历史可持久化读回。")).toBeVisible({ timeout: 30_000 });
    await expect(win.getByText("空闲", { exact: true }).first()).toBeVisible({ timeout: 20_000 });

    await closeApp(app, { requireCleanExit: true });
    app = null;

    // 启动横幅无退役三 CLI 覆盖字段
    const logs = readUserLogs(userDataDir);
    const banner = logs.find((e) => e.message === "启动横幅") as (Record<string, unknown> & { ctx?: Record<string, unknown> }) | undefined;
    expect(banner?.ctx).toBeTruthy();
    expect("cliCodex" in (banner?.ctx ?? {})).toBe(false);
    expect("cliClaude" in (banner?.ctx ?? {})).toBe(false);
    expect("cliOpencode" in (banner?.ctx ?? {})).toBe(false);

    // 5) 重启打包应用：旧库原行仍在数据库未被删除，侧栏只展示新 Pi 会话且只读历史可正常读回
    const reopened = await launchPackagedAppWithUserDataDir(userDataDir, { KANBAN_TEST_GATEWAY_URL: gw.baseUrl });
    app = reopened.app;
    const win2 = reopened.win;
    await expect(win2.locator("aside").getByText("打包验收新 Pi 会话")).toBeVisible({ timeout: 20_000 });
    await expect(win2.getByText("旧版 Claude 会话（不得展示）")).toHaveCount(0);
    await win2.locator("aside").getByText("打包验收新 Pi 会话").click();
    await expect(win2.getByText("打包产物新建 Pi 会话历史可持久化读回。")).toBeVisible({ timeout: 20_000 });

    await closeApp(app, { requireCleanExit: true });
    app = null;

    // 核对旧会话行在 SQLite 中原样保留（未被删除、未被改写）
    const checkDb = openDatabase(dbPath);
    try {
      const store = new SessionStore(checkDb);
      expect(store.get("pkg-legacy-claude")).toMatchObject({ cli: "claude", status: "idle", archivedAt: null });
      expect(store.get("pkg-legacy-codex-arch")).toMatchObject({ cli: "codex", archivedAt: "2026-11-06T00:00:00.000Z" });
    } finally {
      checkDb.close();
    }
  } finally {
    if (app) await closeApp(app).catch(() => undefined);
    await gw.close().catch(() => undefined);
    await rmBestEffort(repoRoot);
    await rmBestEffort(userDataDir);
  }
});

// 用途：Windows 打包产物上的 Pi 运行时冒烟（#99，gated C 类；TD01「先过真实打包入口」）—— 只在 KANBAN_PACKAGED_EXE 指向 pack:dir 产物时运行，
// 否则整文件 skip。被测对象是 electron-builder 打包应用（isPackaged=true）里的 utilityProcess Worker + 动态加载的真实 Pi SDK；
// 模型全部来自测试进程内启动的可控本机测试网关（KANBAN_TEST_GATEWAY_URL），不碰真实模型。驱动方式：真 UI 操作 + preload→main→worker IPC 断言；
// Pi 会话经现有聊天 IPC 的隔离入口（session:create cli="pi"）创建——「＋」菜单在分阶段启用前不出现 Pi。
import { expect, test, type ElectronApplication, type Page } from "@playwright/test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { startTestGateway, DEFAULT_MODEL_ID, REPLIES, isTitleSummaryRequest, routeByPrompt, textStream, titleSummaryUnavailable, usableModelEntry, type ChatScript, type TestGateway } from "@kanban/cli-host/testing";
import { shot, writeArtifact } from "./helpers/acceptance-artifacts";
import { descendantsOf, processesWithMarker, queryNamedJob, snapshotProcesses, waitForCondition } from "./helpers/job-object";
import { PACKAGED_EXE, PACKAGED_SKIP_REASON, launchPackagedApp, packagedAppInfo, waitForUserLog } from "./helpers/packaged-app";
import { closeApp } from "./helpers/close-app";
import { rmBestEffort } from "./helpers/rm-best-effort";

test.skip(!PACKAGED_EXE, PACKAGED_SKIP_REASON);
test.setTimeout(240_000);

const PROJECT_NAME = "kb-pi-packaged";
/** 验收归档目录（docs/acceptance/pi-packaged/；默认写 test-results/acceptance/，KANBAN_UPDATE_SCREENSHOTS=1 才写回） */
const ARCHIVE_DIR = resolve(__dirname, "../../../docs/acceptance/pi-packaged");
/** Pi SDK 版本（与 cli-host 依赖声明一致的精确版本） */
const PI_SDK_VERSION = "1.7.0";
/** JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE */
const KILL_ON_JOB_CLOSE = 0x2000;

type AppInfo = Awaited<ReturnType<typeof packagedAppInfo>>;

/** 一套整机夹具：隔离 userData + 伪 git 项目目录 + 测试网关 + 打包应用（网关地址经 env 交给 worker） */
async function setup(chat: ChatScript, options: { chunkDelayMs?: number } = {}): Promise<{
  app: ElectronApplication;
  win: Page;
  gw: TestGateway;
  userData: string;
  repoDir: string;
  appInfo: AppInfo;
  cleanup(): Promise<void>;
}> {
  const userData = mkdtempSync(join(tmpdir(), "kb-pipkg-user-"));
  const repoRoot = mkdtempSync(join(tmpdir(), "kb-pipkg-repo-"));
  const repoDir = join(repoRoot, PROJECT_NAME);
  mkdirSync(join(repoDir, ".git"), { recursive: true });
  // #104 起会话首轮后还会发一次标题摘要请求：本 spec 只验证打包产物上的 Pi 冒烟，标题请求一律回 500（标题保持派生），
  // 且不占用对话脚本的序号（routeByPrompt 按用途各自计数）
  const gw = await startTestGateway({
    catalog: [usableModelEntry()],
    chat: routeByPrompt({ title: titleSummaryUnavailable(), chat }),
    chunkDelayMs: options.chunkDelayMs ?? 0,
  });
  const { app, win } = await launchPackagedApp(userData, { KANBAN_TEST_PICK_DIRECTORY: repoDir, KANBAN_TEST_GATEWAY_URL: gw.baseUrl });
  const appInfo = await packagedAppInfo(app);
  // 注册项目（经真实对话框入口，KANBAN_TEST_PICK_DIRECTORY 固定选择结果）
  await win.getByRole("button", { name: "＋ 注册", exact: true }).click();
  await expect(win.locator("aside").getByText(PROJECT_NAME, { exact: true })).toBeVisible({ timeout: 20_000 });
  return {
    app,
    win,
    gw,
    userData,
    repoDir,
    appInfo,
    cleanup: async () => {
      await gw.close();
      await rmBestEffort(repoRoot);
      await rmBestEffort(userData);
    },
  };
}

/** 页面侧最小桥类型（只用到本文件触达的成员） */
type Bridge = {
  invoke: (req: unknown) => Promise<Record<string, unknown>>;
  invokeModels: (req: unknown) => Promise<unknown>;
  onChatEvent: (handler: (event: unknown) => void) => () => void;
};

/** 在页面里挂一个 chat:event 收集器（wire 级证据：终态事件顺序），返回读取函数 */
async function collectChatEvents(win: Page): Promise<() => Promise<Array<{ type: string; sessionId: string; status?: string }>>> {
  await win.evaluate(() => {
    const api = (window as unknown as { api?: Bridge }).api;
    if (!api?.onChatEvent) throw new Error("window.api 不可用");
    const sink = { events: [] as unknown[] };
    (window as unknown as { __chatEvents: unknown[] }).__chatEvents = sink.events;
    api.onChatEvent((event) => sink.events.push(event));
  });
  return () => win.evaluate(() => ((window as unknown as { __chatEvents?: Array<{ type: string; sessionId: string; status?: string }> }).__chatEvents ?? []));
}

/** 经隔离入口创建 Pi 会话（现有聊天 IPC；不带首条消息），随后重载页面让侧栏列出它并点开 */
async function createPiSessionAndOpen(win: Page, repoDir: string): Promise<string> {
  const sessionId = await win.evaluate(
    async ({ cwd, model }) => {
      const api = (window as unknown as { api?: Bridge }).api;
      if (!api) throw new Error("window.api 不可用");
      const list = await api.invoke({ channel: "project:list" });
      const project = (list.projects as Array<{ id: string }> | undefined)?.[0];
      const r = await api.invoke({ channel: "session:create", cli: "pi", cwd, projectId: project?.id, model, permMode: "ask" });
      if (!r.ok) throw new Error(`session:create 失败：${JSON.stringify(r.error)}`);
      return String(r.sessionId);
    },
    { cwd: repoDir, model: DEFAULT_MODEL_ID },
  );
  // 会话经 IPC 直接创建，渲染端要到下次自举才会列出：重载页面（按 DB 行登记）后点开该会话
  await win.reload();
  await win.locator("aside").getByText("新会话 · Pi", { exact: true }).click({ timeout: 20_000 });
  await expect(win.getByPlaceholder("输入消息，/ 开头触发 Skill…")).toBeVisible({ timeout: 10_000 });
  return sessionId;
}

/** 在 composer 输入并发送 */
async function send(win: Page, text: string): Promise<void> {
  await win.getByPlaceholder("输入消息，/ 开头触发 Skill…").fill(text);
  await win.getByRole("button", { name: "发送 ➤" }).click();
}

/** 等到会话状态徽标显示指定文本 */
async function waitBadge(win: Page, label: string, timeout = 30_000): Promise<void> {
  await expect(win.getByText(label, { exact: true }).first()).toBeVisible({ timeout });
}

/** Electron Main 进程的真实 pid（Job 名 kanban-clihost-<main pid> 由它派生）。不能用 app.process().pid：本机实测那是 Playwright 拉起的启动器 pid，不是 Main */
async function electronMainPid(app: ElectronApplication): Promise<number> {
  return app.evaluate(() => process.pid);
}

/** 已安装的构建工具版本（根 node_modules，hoisted 布局） */
function installedVersion(pkg: string): string {
  return (JSON.parse(readFileSync(resolve(__dirname, "../../../node_modules", pkg, "package.json"), "utf8")) as { version: string }).version;
}

/** 写一段验收证据 JSON（打包版本 / 网关环境 / 本项结果） */
function evidence(name: string, appInfo: AppInfo, gw: TestGateway, result: Record<string, unknown>): void {
  writeArtifact(
    ARCHIVE_DIR,
    name,
    JSON.stringify(
      {
        app: appInfo,
        electronBuilder: installedVersion("electron-builder"),
        piSdk: { package: "@earendil-works/pi-coding-agent", version: PI_SDK_VERSION, loadForm: "utilityProcess Worker 内 await import()；SDK 以 ESM 外置于 app.asar 的 node_modules" },
        gateway: { baseUrl: gw.baseUrl, protocol: "Magpie 协议子集：GET /api/hello、GET /v1/models、POST /v1/chat/completions（SSE）", requests: gw.requests().map((r) => `${r.method} ${r.path}`) },
        result,
      },
      null,
      2,
    ),
  );
}

test("打包产物的 utilityProcess Worker 内加载 Pi SDK 并经日志上报版本；模型目录来自测试网关（隔离入口 cli=pi）", async () => {
  const userData = mkdtempSync(join(tmpdir(), "kb-pipkg-user-"));
  const gw = await startTestGateway({ catalog: [usableModelEntry()] });
  const { app, win } = await launchPackagedApp(userData, { KANBAN_TEST_GATEWAY_URL: gw.baseUrl });
  try {
    const info = await packagedAppInfo(app);
    expect(info.isPackaged).toBe(true);
    // 经 preload→main→worker 的现有 IPC 链路触发 Pi 适配器构造（models:list cli=pi）→ Worker 内动态 import SDK → 目录来自网关
    const result = await win.evaluate(async () => {
      const api = (window as unknown as { api?: Bridge }).api;
      if (!api) throw new Error("window.api 不可用");
      return api.invokeModels({ channel: "models:list", cli: "pi", cwd: "C:\\" });
    });
    expect(result).toMatchObject({ ok: true, models: [{ id: DEFAULT_MODEL_ID, isDefault: false }] });
    // 证据：worker {log} → Main 日志落盘，kind=pi-runtime 的条目带包名与版本
    const entry = await waitForUserLog(userData, /Pi SDK 已加载/, 15_000);
    expect(entry.message).toContain(`@earendil-works/pi-coding-agent@${PI_SDK_VERSION}`);
    expect(entry.source).toBe("worker");
    expect(gw.requests().filter((r) => r.path === "/v1/models")).toHaveLength(1);
    evidence("pi-sdk-load.json", info, gw, { log: entry });
    console.log(`[pi-packaged] ${info.app} ${info.version} electron=${info.electron} node=${info.node} :: ${entry.message}`);
  } finally {
    await closeApp(app);
    await gw.close();
    await rmBestEffort(userData);
  }
});

test("隔离入口发送消息：时间线显示测试网关返回的完整流式回复（一次回合恰一次对话请求）", async () => {
  const t = await setup(textStream([...REPLIES.streamedReply]), { chunkDelayMs: 120 });
  const { app, win, gw } = t;
  try {
    const sessionId = await createPiSessionAndOpen(win, t.repoDir);
    const readEvents = await collectChatEvents(win); // 重载之后再挂（页面上下文随 reload 重置）
    await send(win, "你好");
    await expect(win.getByText(REPLIES.streamedReply.join(""))).toBeVisible({ timeout: 30_000 });
    await waitBadge(win, "空闲");
    await shot(win, ARCHIVE_DIR, "pi-streamed-reply.png");
    // wire 级：回合终态 [turn_completed, session_status idle]
    const events = (await readEvents()).filter((e) => e.sessionId === sessionId);
    expect(events.at(-2)?.type).toBe("turn_completed");
    expect(events.at(-1)).toMatchObject({ type: "session_status", status: "idle" });
    // 对话回合的请求（标题摘要请求是另一类，#104）：一次回合恰一次
    const chatRequests = gw.requests().filter((r) => r.path === "/v1/chat/completions" && !isTitleSummaryRequest(r));
    expect(chatRequests).toHaveLength(1);
    expect(chatRequests[0].model).toBe(DEFAULT_MODEL_ID);
    expect(chatRequests[0].headers.authorization).toBe("Bearer magpie-kanban-desktop");
    evidence("pi-streamed-reply.json", t.appInfo, gw, { reply: REPLIES.streamedReply.join(""), chatRequests: chatRequests.length, events: events.map((e) => e.type) });
  } finally {
    await closeApp(app);
    await t.cleanup();
  }
});

test("工具调用：批准前文件不存在 → 允许一次后存在；再来一次拒绝后文件不存在", async () => {
  const fileA = join(tmpdir(), `kb-pi-approved-${Date.now()}.txt`);
  const fileB = join(tmpdir(), `kb-pi-denied-${Date.now()}.txt`);
  // 对话脚本：第 1、3 个对话请求各发一次 write 工具调用；带工具结果的请求回一段收尾文本
  const chat: ChatScript = (_req, nth) =>
    nth % 2 === 1
      ? { kind: "toolCall", tool: { name: "write", arguments: { path: nth === 1 ? fileA : fileB, content: "kanban pi smoke" } }, chunks: ["我来写文件。"] }
      : { kind: "text", chunks: [...REPLIES.afterTool] };
  const t = await setup(chat);
  const { app, win } = t;
  try {
    await createPiSessionAndOpen(win, t.repoDir);
    // —— 批准：卡片出现时文件尚不存在；点「允许一次」后工具执行、文件存在
    await send(win, "写文件 A");
    await expect(win.getByText(`⚙ 需要审批：write ${fileA}`)).toBeVisible({ timeout: 30_000 });
    await waitBadge(win, "等待审批");
    expect(existsSync(fileA)).toBe(false);
    await shot(win, ARCHIVE_DIR, "pi-approval-card.png");
    await win.getByRole("button", { name: "允许一次" }).click();
    await expect(win.getByText(/^完成 · [\d.]+s$/).first()).toBeVisible({ timeout: 30_000 });
    await expect(win.getByText(REPLIES.afterTool.join(""))).toBeVisible({ timeout: 30_000 });
    await waitBadge(win, "空闲");
    expect(readFileSync(fileA, "utf8")).toBe("kanban pi smoke");
    // —— 拒绝：卡片出现时文件不存在；点「拒绝」后文件仍不存在，工具卡终态「已拒绝」
    await send(win, "写文件 B");
    await expect(win.getByText(`⚙ 需要审批：write ${fileB}`)).toBeVisible({ timeout: 30_000 });
    expect(existsSync(fileB)).toBe(false);
    await win.getByRole("button", { name: "拒绝" }).click();
    await expect(win.getByText("已拒绝").first()).toBeVisible({ timeout: 30_000 });
    await waitBadge(win, "空闲");
    expect(existsSync(fileB)).toBe(false);
    await shot(win, ARCHIVE_DIR, "pi-tool-denied.png");
    evidence("pi-tool-approval.json", t.appInfo, t.gw, {
      approved: { file: fileA, existsAfterAllow: true, existsBeforeDecision: false },
      denied: { file: fileB, existsAfterDeny: false, existsBeforeDecision: false },
      chatRequests: t.gw.requests().filter((r) => r.path === "/v1/chat/completions").length,
    });
  } finally {
    await closeApp(app);
    await t.cleanup();
    for (const f of [fileA, fileB]) await rmBestEffort(f);
  }
});

test("取消长跑命令有明确终态；退出应用后命令及其子进程已收尾（CIM 快照 + 我方命名 Job 查询）", async () => {
  const marker = `kb98-pi-smoke-${Date.now()}`;
  // 对话脚本：每个对话请求都发一次 bash 长跑命令（echo 打标记便于 CIM 按命令行定位；sleep 是它的子进程）
  const chat: ChatScript = () => ({ kind: "toolCall", tool: { name: "bash", arguments: { command: `echo ${marker} && sleep 300` } }, chunks: [] });
  const t = await setup(chat);
  const { app, win } = t;
  const mainPid = await electronMainPid(app);
  const jobName = `kanban-clihost-${mainPid}`;
  let closed = false;
  /** 批准并等到长命令及其子进程出现在进程清单里；返回 [bash 进程, ...子进程] */
  const approveAndWaitRunning = async (): Promise<number[]> => {
    await win.getByRole("button", { name: "允许一次" }).click({ timeout: 30_000 });
    await waitForCondition(() => {
      const procs = processesWithMarker(marker);
      return procs.length >= 1 && descendantsOf(snapshotProcesses(), procs[0].pid).length >= 1;
    }, 30_000, "长命令及其子进程出现在进程清单里");
    const root = processesWithMarker(marker)[0];
    return [root.pid, ...descendantsOf(snapshotProcesses(), root.pid).map((p) => p.pid)];
  };
  try {
    const sessionId = await createPiSessionAndOpen(win, t.repoDir);
    const readEvents = await collectChatEvents(win); // 重载之后再挂
    // —— 取消：命令在跑（命令与子进程都是我方命名 Job 的成员，KILL_ON_JOB_CLOSE 已布防）→ 停止 → 明确终态，命令树消失
    await send(win, "跑一个长命令");
    const runningPids = await approveAndWaitRunning();
    const jobWhileRunning = queryNamedJob(jobName);
    expect(jobWhileRunning).not.toBeNull();
    expect(jobWhileRunning!.flags & KILL_ON_JOB_CLOSE).toBe(KILL_ON_JOB_CLOSE);
    for (const pid of runningPids) expect(jobWhileRunning!.pids).toContain(pid);
    await win.getByRole("button", { name: "⏹ 停止输出" }).click();
    await expect(win.getByText("— 本轮已取消，会话保留，可继续发消息 —")).toBeVisible({ timeout: 30_000 });
    await expect(win.getByText("已中断").first()).toBeVisible({ timeout: 30_000 });
    await waitForCondition(() => processesWithMarker(marker).length === 0, 30_000, "取消后长命令进程消失");
    const events = (await readEvents()).filter((e) => e.sessionId === sessionId);
    expect(events.at(-2)?.type).toBe("turn_interrupted");
    expect(events.at(-1)).toMatchObject({ type: "session_status", status: "interrupted" });
    await shot(win, ARCHIVE_DIR, "pi-cancel-interrupted.png");
    // —— 退出应用：命令在跑时正常关闭应用 → 应用退出后命令及其子进程全部收尾，我方命名 Job 随之销毁
    await send(win, "再跑一个长命令");
    await approveAndWaitRunning();
    // 本用例断言的就是「正常退出路径下命令及其子进程收尾」：不允许被强杀兜底掩盖
    await closeApp(app, { requireCleanExit: true });
    closed = true;
    await waitForCondition(() => processesWithMarker(marker).length === 0, 30_000, "应用退出后长命令及其子进程已收尾");
    await waitForCondition(() => queryNamedJob(jobName) === null, 30_000, "我方命名 Job 随应用退出销毁");
    evidence("pi-cancel-and-cleanup.json", t.appInfo, t.gw, {
      cancel: { runningPidsInJob: runningPids, jobFlagsWhileRunning: `0x${jobWhileRunning!.flags.toString(16)}`, events: events.map((e) => e.type) },
      appExit: { markerProcessesAfter: 0, namedJobAfter: "destroyed" },
    });
  } finally {
    if (!closed) await closeApp(app);
    await t.cleanup();
  }
});

test("Worker 被硬杀后，它启动的长跑命令及子进程已收尾（Main 侧按名终止 Job 残留成员；应用仍存活）", async () => {
  const marker = `kb98-pi-wk-${Date.now()}`;
  const chat: ChatScript = () => ({ kind: "toolCall", tool: { name: "bash", arguments: { command: `echo ${marker} && sleep 300` } }, chunks: [] });
  const t = await setup(chat);
  const { app, win } = t;
  const mainPid = await electronMainPid(app);
  const jobName = `kanban-clihost-${mainPid}`;
  let hostExited = false;
  try {
    await createPiSessionAndOpen(win, t.repoDir);
    await send(win, "跑一个长命令");
    await win.getByRole("button", { name: "允许一次" }).click({ timeout: 30_000 });
    await waitForCondition(() => processesWithMarker(marker).length >= 1, 30_000, "长命令出现在进程清单里");
    // Worker = 最外层 marker 进程的父进程（utilityProcess，命令行含 --type=utility）
    const marked = processesWithMarker(marker);
    const root = marked.find((p) => !marked.some((q) => q.pid === p.ppid))!;
    const worker = snapshotProcesses().find((p) => p.pid === root.ppid)!;
    expect(worker.cmd).toContain("--type=utility");
    expect(queryNamedJob(jobName)).not.toBeNull(); // Job 由 guard 持有、宿主死亡才销毁——先确认它在
    // 硬杀 Worker（不带 /T：不靠树杀）→ Main 观察到意外退出后终止其 Job 残留成员；应用本身还活着
    spawnSync("taskkill", ["/F", "/PID", String(worker.pid)], { stdio: "ignore" });
    await waitForCondition(() => processesWithMarker(marker).length === 0, 30_000, "Worker 硬杀后长跑命令及其子进程已收尾");
    expect(await electronMainPid(app)).toBe(mainPid); // 应用仍在运行：收尾不是宿主死亡带来的
    expect(queryNamedJob(jobName)).not.toBeNull(); // Job 仍在（宿主未死）：成员被 Main 主动终止，不是 guard 关句柄
    // 收尾：让 Main 直接 app.exit——宿主死亡 → guard 关句柄 → Job 销毁。本用例只断言到「失联后 Main 主动终止 Job 残留成员、应用仍存活」，
    // 失联后的常规退出序列不在这里走（失联处置的整机验收——会话置断开、恢复入口、恢复后可继续——见 pi-session.spec.ts 用例 ②）
    await app.evaluate(({ app }) => app.exit(0)).catch(() => undefined);
    hostExited = true;
    await waitForCondition(() => queryNamedJob(jobName) === null, 30_000, "我方命名 Job 随宿主退出销毁");
    evidence("pi-worker-kill-cleanup.json", t.appInfo, t.gw, { mainPid, workerPid: worker.pid, markerProcessesAfterWorkerKill: 0, namedJobBeforeHostExit: "present", namedJobAfterHostExit: "destroyed" });
  } finally {
    if (!hostExited) await app.evaluate(({ app }) => app.exit(0)).catch(() => undefined);
    await closeApp(app);
    await t.cleanup();
  }
});

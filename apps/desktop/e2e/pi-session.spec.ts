// 用途：Pi 会话的重启恢复与 Worker 中断整机验收（#100，C 类；US08 / US09、ID01 / ID02）—— 开发态构建 + 测试进程内启动的可控本机测试网关：
// ① 会话跑一轮 → 正常退出 → 重开：选中即只读查看历史（网关关闭时也能看、历史文件字节不变），网关恢复后「恢复会话」可继续；
// ② 运行中硬杀 Worker：界面给出明确状态与恢复入口、不自动重发；恢复后可继续；
// ③ 首条发送时网关不可用：创建被明确拒绝，列表不留空记录。
// Pi 草稿在「＋」菜单隐藏（分阶段启用，#105 才切入口）：Pi 会话经现有聊天 IPC 的隔离入口创建，再重载页面后从侧栏打开。不碰真实模型。
import { _electron, expect, test, type ElectronApplication, type Page } from "@playwright/test";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { DEFAULT_MODEL_ID, REPLIES, hangUntilReleased, isTitleSummaryRequest, routeByPrompt, scriptSequence, startTestGateway, textStream, titleSummaryUnavailable, usableModelEntry, type ChatScript, type TestGateway } from "@kanban/cli-host/testing";
import { shot, writeArtifact } from "./helpers/acceptance-artifacts";
import { snapshotProcesses } from "./helpers/job-object";
import { closeApp } from "./helpers/close-app";
import { rmBestEffort } from "./helpers/rm-best-effort";

test.setTimeout(180_000);

const PROJECT_NAME = "kb-pi-session";
/** 验收归档目录（docs/acceptance/pi-session/；默认写 test-results/acceptance/，KANBAN_UPDATE_SCREENSHOTS=1 才写回） */
const ARCHIVE_DIR = resolve(__dirname, "../../../docs/acceptance/pi-session");
/** 本机代理可能失效；Pi 只连本机网关，整机用例一律去掉代理变量 */
const PROXY_VARS = ["HTTPS_PROXY", "HTTP_PROXY", "ALL_PROXY", "https_proxy", "http_proxy", "all_proxy"];

type Bridge = {
  invoke: (req: unknown) => Promise<Record<string, unknown>>;
  onChatEvent: (handler: (event: unknown) => void) => () => void;
};

/** 启动应用（开发态构建；userData 隔离；三原生 CLI 回落 Fake） */
async function launch(userData: string, env: Record<string, string>): Promise<{ app: ElectronApplication; win: Page }> {
  const base: Record<string, string> = {};
  for (const [name, value] of Object.entries(process.env)) {
    if (value !== undefined && !PROXY_VARS.includes(name)) base[name] = value;
  }
  const app = await _electron.launch({
    args: [join(__dirname, "..")],
    env: { ...base, KANBAN_USER_DATA: userData, KANBAN_DISABLE_CODEX: "1", KANBAN_DISABLE_CLAUDE: "1", KANBAN_DISABLE_OPENCODE: "1", ...env },
  });
  const win = await app.firstWindow();
  return { app, win };
}

/** 注册项目（经真实对话框入口，KANBAN_TEST_PICK_DIRECTORY 固定选择结果） */
async function registerProject(win: Page): Promise<void> {
  await win.getByRole("button", { name: "＋ 注册", exact: true }).click();
  await expect(win.locator("aside").getByText(PROJECT_NAME, { exact: true })).toBeVisible({ timeout: 20_000 });
}

/** 经隔离入口创建 Pi 会话（不带首条消息），随后重载页面让侧栏列出它 */
async function createPiSession(win: Page, repoDir: string): Promise<string> {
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

/** <userData>/pi-sessions 下的会话历史文件（Pi 是唯一写者） */
function sessionFiles(userData: string): string[] {
  const dir = join(userData, "pi-sessions");
  try {
    return readdirSync(dir).filter((n) => n.endsWith(".jsonl")).sort();
  } catch {
    return [];
  }
}

/** 网关收到的对话回合请求数（#104 起会话回到空闲后还会发标题摘要请求：那是另一类请求，本 spec 的脚本让它一律失败、不计入） */
function chatRequests(gw: TestGateway): number {
  return gw.requests().filter((r) => r.path === "/v1/chat/completions" && !isTitleSummaryRequest(r)).length;
}

/** 夹具：隔离 userData + 伪 git 项目目录 */
function makeFixture(): { userData: string; repoDir: string; repoRoot: string } {
  const userData = mkdtempSync(join(tmpdir(), "kb-pisess-user-"));
  const repoRoot = mkdtempSync(join(tmpdir(), "kb-pisess-repo-"));
  const repoDir = join(repoRoot, PROJECT_NAME);
  mkdirSync(join(repoDir, ".git"), { recursive: true });
  return { userData, repoDir, repoRoot };
}

test("① 会话跑一轮 → 正常退出 → 重开：选中即只读查看历史（网关关闭时也能看、历史字节不变）；网关恢复后「恢复会话」可继续", async () => {
  const { userData, repoDir, repoRoot } = makeFixture();
  // 标题摘要请求一律失败：本 spec 按首条消息派生的标题定位会话行，标题不被摘要改写（标题行为见 magpie-one-shot.spec.ts）
  const gw = await startTestGateway({ catalog: [usableModelEntry()], chat: routeByPrompt({ title: titleSummaryUnavailable(), chat: textStream([...REPLIES.streamedReply]) }) });
  let second: ElectronApplication | null = null;
  try {
    // 第一次运行：建会话、跑一轮、正常退出
    const first = await launch(userData, { KANBAN_TEST_PICK_DIRECTORY: repoDir, KANBAN_TEST_GATEWAY_URL: gw.baseUrl });
    await registerProject(first.win);
    await createPiSession(first.win, repoDir);
    await send(first.win, "你好");
    const reply = REPLIES.streamedReply.join("");
    await expect(first.win.getByText(reply)).toBeVisible({ timeout: 30_000 });
    await waitBadge(first.win, "空闲");
    await closeApp(first.app, { requireCleanExit: true });

    // 网关关闭后重开（同一 userData，网关地址不变但此刻没有服务）
    const historyFile = join(userData, "pi-sessions", sessionFiles(userData)[0]);
    const bytesBefore = readFileSync(historyFile);
    const baseUrl = gw.baseUrl;
    const port = gw.port;
    await gw.close();
    const reopened = await launch(userData, { KANBAN_TEST_GATEWAY_URL: baseUrl });
    second = reopened.app;
    const win = reopened.win;
    await win.locator("aside").getByText("你好", { exact: true }).click({ timeout: 20_000 }); // 首条消息派生的标题
    // 选中即只读查看：没有点任何恢复按钮，已保存的回复就在时间线上；会话是断开态 + 恢复入口
    await expect(win.getByText(reply)).toBeVisible({ timeout: 20_000 });
    await expect(win.getByText("已断开").first()).toBeVisible();
    await expect(win.getByRole("button", { name: "恢复会话" })).toBeVisible();
    await shot(win, ARCHIVE_DIR, "pi-session-history-offline.png");
    // 查看前后历史字节一致；网关关闭期间没有任何模型请求的可能（服务已不在）
    expect(readFileSync(historyFile).equals(bytesBefore)).toBe(true);
    expect(sessionFiles(userData)).toHaveLength(1);

    // 网关在同一地址恢复 → 「恢复会话」→ 空闲 → 续聊（只有用户发出的这一条产生对话请求；恢复后的空闲也会尝试一次标题摘要，同样让它失败）
    const gw2 = await startTestGateway({ port, catalog: [usableModelEntry()], chat: routeByPrompt({ title: titleSummaryUnavailable(), chat: textStream(["恢复后的回答"]) }) });
    try {
      await win.getByRole("button", { name: "恢复会话" }).click();
      await expect(win.getByRole("button", { name: "恢复会话" })).toHaveCount(0, { timeout: 60_000 });
      await waitBadge(win, "空闲", 30_000);
      expect(chatRequests(gw2)).toBe(0); // 恢复本身不发消息
      await send(win, "继续");
      await expect(win.getByText("恢复后的回答")).toBeVisible({ timeout: 30_000 });
      await waitBadge(win, "空闲");
      expect(chatRequests(gw2)).toBe(1); // 不自动重发：重启 + 恢复都没有产生额外请求
      expect(readFileSync(historyFile).toString("utf8")).toContain("继续"); // 续写在同一会话文件里
      await shot(win, ARCHIVE_DIR, "pi-session-resumed.png");
      writeArtifact(
        ARCHIVE_DIR,
        "pi-session-restart.json",
        JSON.stringify(
          {
            runtime: "开发态构建（electron-vite out/）+ 进程内可控本机测试网关",
            history: { file: sessionFiles(userData)[0], bytesUnchangedByViewing: true, visibleWithoutResume: true, gatewayDownWhileViewing: true },
            resume: { gatewayRestoredOnSameAddress: baseUrl, chatRequestsAfterResume: 0, chatRequestsAfterUserSend: 1 },
          },
          null,
          2,
        ),
      );
    } finally {
      await gw2.close();
    }
  } finally {
    if (second) await closeApp(second).catch(() => undefined);
    await gw.close().catch(() => undefined);
    await rmBestEffort(repoRoot);
    await rmBestEffort(userData);
  }
});

test("② 运行中硬杀 Worker：界面给出明确状态与恢复入口、不自动重发；恢复后可继续", async () => {
  const { userData, repoDir, repoRoot } = makeFixture();
  // 首个对话请求挂起不放（回合停在流式阶段）；之后的请求回正常文本。标题摘要请求（#104）一律失败且不占用对话序号
  const chat: ChatScript = routeByPrompt({
    title: titleSummaryUnavailable(),
    chat: scriptSequence([hangUntilReleased(["开始", "输出中"]), textStream(["恢复后的回答"])]),
  });
  const gw = await startTestGateway({ catalog: [usableModelEntry()], chat });
  const { app, win } = await launch(userData, { KANBAN_TEST_PICK_DIRECTORY: repoDir, KANBAN_TEST_GATEWAY_URL: gw.baseUrl });
  try {
    await registerProject(win);
    await createPiSession(win, repoDir);
    await send(win, "跑一个长回合");
    await waitBadge(win, "运行中");
    await expect(win.getByText("输出中")).toBeVisible({ timeout: 30_000 }); // 首批增量已到：回合确实在跑

    // Worker = Main（Electron 主进程）直接派生的 node 工具进程。主进程下还有另一个 --type=utility 子进程（网络服务
    // network.mojom.NetworkService），不能只按 --type=utility 找——按 node 服务子类型定位且必须唯一。硬杀它（不带 /T）
    const mainPid = await app.evaluate(() => process.pid);
    const workers = snapshotProcesses().filter((p) => p.ppid === mainPid && p.cmd.includes("--utility-sub-type=node.mojom.NodeService"));
    expect(workers, "Main 的 node 工具进程应恰有一个（cli-host Worker）").toHaveLength(1);
    const worker = workers[0];
    spawnSync("taskkill", ["/F", "/PID", String(worker.pid)], { stdio: "ignore" });

    // 界面：退出运行态 + 明确原因 + 恢复入口
    await expect(win.getByText("已断开").first()).toBeVisible({ timeout: 30_000 });
    await expect(win.getByTestId("error-card")).toContainText("会话运行时意外退出", { timeout: 15_000 });
    await expect(win.getByRole("button", { name: "恢复会话" })).toBeVisible();
    await expect(win.getByText("开始")).toBeVisible(); // 已产生的内容保留
    await shot(win, ARCHIVE_DIR, "pi-session-worker-lost.png");
    await new Promise((r) => setTimeout(r, 1500));
    expect(chatRequests(gw)).toBe(1); // 不自动重发

    // 恢复入口：按需重建 Worker → 会话以断开态重新收养 → 续接同一会话文件 → 空闲 → 可继续
    await win.getByRole("button", { name: "恢复会话" }).click();
    await expect(win.getByRole("button", { name: "恢复会话" })).toHaveCount(0, { timeout: 60_000 });
    await waitBadge(win, "空闲", 30_000);
    expect(chatRequests(gw)).toBe(1); // 恢复本身不发消息
    await send(win, "继续");
    await expect(win.getByText("恢复后的回答")).toBeVisible({ timeout: 30_000 });
    await waitBadge(win, "空闲");
    expect(chatRequests(gw)).toBe(2);
    expect(sessionFiles(userData)).toHaveLength(1); // 续写在同一会话文件里，没有新建
    writeArtifact(
      ARCHIVE_DIR,
      "pi-session-worker-lost.json",
      JSON.stringify({ mainPid, workerPid: worker.pid, chatRequestsAtLoss: 1, chatRequestsAfterRecovery: 1, chatRequestsAfterUserSend: 2, sessionFiles: sessionFiles(userData).length }, null, 2),
    );
  } finally {
    await closeApp(app).catch(() => undefined);
    await gw.close();
    await rmBestEffort(repoRoot);
    await rmBestEffort(userData);
  }
});

test("③ 首条发送时网关不可用：创建被明确拒绝（原因可定位），列表不留空记录、无会话文件", async () => {
  const { userData, repoDir, repoRoot } = makeFixture();
  // 先起再关：拿到一个确定没有服务在听的网关地址
  const gw = await startTestGateway({ catalog: [usableModelEntry()] });
  const baseUrl = gw.baseUrl;
  await gw.close();
  const { app, win } = await launch(userData, { KANBAN_TEST_PICK_DIRECTORY: repoDir, KANBAN_TEST_GATEWAY_URL: baseUrl });
  try {
    await registerProject(win);
    const r = await win.evaluate(
      async ({ cwd, model }) => {
        const api = (window as unknown as { api?: Bridge }).api;
        if (!api) throw new Error("window.api 不可用");
        const list = await api.invoke({ channel: "project:list" });
        const project = (list.projects as Array<{ id: string }> | undefined)?.[0];
        const created = await api.invoke({ channel: "session:create", cli: "pi", cwd, projectId: project?.id, model, permMode: "ask", firstMessage: "首条消息" });
        const rows = await api.invoke({ channel: "session:list" });
        return { created, rows: rows.sessions as unknown[] };
      },
      { cwd: repoDir, model: DEFAULT_MODEL_ID },
    );
    expect(r.created.ok).toBe(false);
    expect(JSON.stringify(r.created.error)).toContain("不可达");
    expect(r.rows).toEqual([]); // 列表无空记录
    expect(sessionFiles(userData)).toEqual([]); // 无会话文件
    await expect(win.locator("aside").getByText("新会话 · Pi", { exact: true })).toHaveCount(0);
    writeArtifact(ARCHIVE_DIR, "pi-session-first-send-offline.json", JSON.stringify({ createResult: r.created, sessionRows: r.rows.length, sessionFiles: 0 }, null, 2));
  } finally {
    await closeApp(app).catch(() => undefined);
    await rmBestEffort(repoRoot);
    await rmBestEffort(userData);
  }
});

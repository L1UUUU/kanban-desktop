// 用途：Pi 聊天的三档权限 / 审批 / 取消整机验收（#102，C 类；US06–08、ID01 / ID02 / ID05）—— 开发态构建 + 测试进程内启动的可控本机测试网关：
// ① 请求档：批准前文件不存在 → 允许一次后存在；「总是允许」只对同一操作生效；拒绝后文件不存在；
// ② 自动档（缺省）：项目内只读直接执行，写文件与范围外的读弹审批；
// ③ 运行中切到完全访问即生效；正常退出重开后档位保留；
// ④ 等待审批时取消：卡片收起、排队消息不自动发送、迟到批准被拒、可继续聊天；
// ⑤ 执行工具时取消：命令进程树收尾（CIM 快照 + 我方命名 Job 成员查询），另一会话与外部进程不受影响。
// Pi 会话经现有聊天 IPC 的隔离入口创建（「＋」菜单在分阶段启用前不出现 Pi），再重载页面后从侧栏打开。工具只在临时目录操作，不碰真实模型。
import { _electron, expect, test, type ElectronApplication, type Page } from "@playwright/test";
import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { DEFAULT_MODEL_ID, REPLIES, hasToolResult, isTitleSummaryRequest, routeByPrompt, startTestGateway, titleSummaryUnavailable, usableModelEntry, type ChatScript, type TestGateway } from "@kanban/cli-host/testing";
import { shot, writeArtifact } from "./helpers/acceptance-artifacts";
import { descendantsOf, processesWithMarker, queryNamedJob, snapshotProcesses, waitForCondition } from "./helpers/job-object";
import { closeApp } from "./helpers/close-app";
import { rmBestEffort } from "./helpers/rm-best-effort";

test.setTimeout(240_000);

const PROJECT_NAME = "kb-pi-approval";
/** 验收归档目录（docs/acceptance/pi-approval/；默认写 test-results/acceptance/，KANBAN_UPDATE_SCREENSHOTS=1 才写回） */
const ARCHIVE_DIR = resolve(__dirname, "../../../docs/acceptance/pi-approval");
/** 本机代理可能失效；Pi 只连本机网关，整机用例一律去掉代理变量 */
const PROXY_VARS = ["HTTPS_PROXY", "HTTP_PROXY", "ALL_PROXY", "https_proxy", "http_proxy", "all_proxy"];
/** JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE */
const KILL_ON_JOB_CLOSE = 0x2000;
const CANCELLED_NOTE = "— 本轮已取消，会话保留，可继续发消息 —";
const APPROVAL_TITLE = "⚙ 需要审批：";
const PLACEHOLDER = "输入消息，/ 开头触发 Skill…";

type Bridge = {
  invoke: (req: unknown) => Promise<Record<string, unknown>>;
  onChatEvent: (handler: (event: unknown) => void) => () => void;
};

/** 页面侧收集到的 chat:event（wire 级证据） */
interface WireEvent {
  type: string;
  sessionId: string;
  seq: number;
  requestId?: string;
  itemId?: string;
  status?: string;
  output?: string;
  command?: string;
}

type ToolCall = { name: string; arguments: Record<string, unknown> };
const write = (path: string, content: string): ToolCall => ({ name: "write", arguments: { path, content } });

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

/** 经隔离入口创建 Pi 会话并改成可区分的标题（不带首条消息） */
async function createPiSession(win: Page, repoDir: string, permMode: "ask" | "auto" | "full", title: string): Promise<string> {
  const sessionId = await win.evaluate(
    async ({ cwd, model, permMode: mode, title: name }) => {
      const api = (window as unknown as { api?: Bridge }).api;
      if (!api) throw new Error("window.api 不可用");
      const list = await api.invoke({ channel: "project:list" });
      const project = (list.projects as Array<{ id: string }> | undefined)?.[0];
      const r = await api.invoke({ channel: "session:create", cli: "pi", cwd, projectId: project?.id, model, permMode: mode });
      if (!r.ok) throw new Error(`session:create 失败：${JSON.stringify(r.error)}`);
      const renamed = await api.invoke({ channel: "session:rename", sessionId: r.sessionId, title: name });
      if (!renamed.ok) throw new Error(`session:rename 失败：${JSON.stringify(renamed.error)}`);
      return String(r.sessionId);
    },
    { cwd: repoDir, model: DEFAULT_MODEL_ID, permMode, title },
  );
  // 会话经 IPC 直接创建，渲染端要到下次自举才会列出：重载页面（按 DB 行登记）
  await win.reload();
  return sessionId;
}

/** 从侧栏打开指定标题的会话 */
async function openSession(win: Page, title: string): Promise<void> {
  await win.locator("aside").getByText(title, { exact: true }).click({ timeout: 20_000 });
  await expect(win.getByPlaceholder(PLACEHOLDER)).toBeVisible({ timeout: 10_000 });
}

/** 在 composer 输入并发送 */
async function send(win: Page, text: string): Promise<void> {
  await win.getByPlaceholder(PLACEHOLDER).fill(text);
  await win.getByRole("button", { name: "发送 ➤" }).click();
}

/** 等到会话状态徽标显示指定文本 */
async function waitBadge(win: Page, label: string, timeout = 30_000): Promise<void> {
  await expect(win.getByText(label, { exact: true }).first()).toBeVisible({ timeout });
}

/** 在页面里挂一个 chat:event 收集器（重载之后再挂），返回读取函数 */
async function collectChatEvents(win: Page): Promise<() => Promise<WireEvent[]>> {
  await win.evaluate(() => {
    const api = (window as unknown as { api?: Bridge }).api;
    if (!api?.onChatEvent) throw new Error("window.api 不可用");
    (window as unknown as { __chatEvents: unknown[] }).__chatEvents = [];
    api.onChatEvent((event) => (window as unknown as { __chatEvents: unknown[] }).__chatEvents.push(event));
  });
  return () => win.evaluate(() => ((window as unknown as { __chatEvents?: WireEvent[] }).__chatEvents ?? []) as WireEvent[]);
}

/** 请求里最后一条用户消息是否就是这段文本 */
function lastUserSays(request: Parameters<ChatScript>[0], text: string): boolean {
  const messages = (request.body as { messages?: Array<{ role: string; content: unknown }> } | null)?.messages ?? [];
  const last = [...messages].reverse().find((m) => m.role === "user");
  return last !== undefined && JSON.stringify(last.content).includes(text);
}

/** 对话脚本：不带工具结果的请求依次发 plan 里的下一个工具调用（用完重复最后一个）；带工具结果的请求回收尾文本 */
function toolCallsInOrder(plan: ToolCall[], finalChunks: readonly string[] = [...REPLIES.afterTool]): { chat: ChatScript; issued: () => number } {
  let issued = 0;
  return {
    issued: () => issued,
    chat: (request) => (hasToolResult(request) ? { kind: "text", chunks: finalChunks } : { kind: "toolCall", tool: plan[Math.min(issued++, plan.length - 1)], chunks: [] }),
  };
}

/** 网关收到的对话回合请求数（#104 起会话首轮后还会发标题摘要请求：本 spec 的对话脚本按请求推进工具计划，标题请求一律走失败脚本且不计入） */
function chatRequests(gw: TestGateway): number {
  return gw.requests().filter((r) => r.path === "/v1/chat/completions" && !isTitleSummaryRequest(r)).length;
}

/** 轮询等待文件内容变成指定文本（工具执行是异步流） */
async function waitForContent(file: string, content: string): Promise<void> {
  await waitForCondition(() => existsSync(file) && readFileSync(file, "utf8") === content, 30_000, `${file} 内容变为「${content}」`);
}

/** 夹具：隔离 userData + 伪 git 项目目录 */
function makeFixture(): { userData: string; repoDir: string; repoRoot: string } {
  const userData = mkdtempSync(join(tmpdir(), "kb-piappr-user-"));
  const repoRoot = mkdtempSync(join(tmpdir(), "kb-piappr-repo-"));
  const repoDir = join(repoRoot, PROJECT_NAME);
  mkdirSync(join(repoDir, ".git"), { recursive: true });
  return { userData, repoDir, repoRoot };
}

const approveButton = (win: Page, name: "允许一次" | "总是允许" | "拒绝") => win.getByRole("button", { name, exact: true });
const approvalCards = (win: Page) => win.getByText(APPROVAL_TITLE, { exact: false });

test("① 请求档：批准前文件不存在 → 允许一次后存在；总是允许只对同一操作生效；拒绝后文件不存在", async () => {
  const { userData, repoDir, repoRoot } = makeFixture();
  const fileA = join(repoDir, "a.txt");
  const fileB = join(repoDir, "b.txt");
  // 第 2 回合：写 a.txt 选「总是允许」；它执行完后的下一次请求紧接着再写 a.txt（内容不同）——同一操作应自动放行
  const plan = [write(fileA, "第一次"), write(fileA, "第二次"), write(fileA, "第三次"), write(fileB, "b")];
  let issued = 0;
  let thirdSent = false;
  const chat: ChatScript = (request) => {
    if (!hasToolResult(request)) return { kind: "toolCall", tool: plan[issued++], chunks: [] };
    if (issued === 2 && !thirdSent) {
      thirdSent = true;
      return { kind: "toolCall", tool: plan[issued++], chunks: [] };
    }
    return { kind: "text", chunks: [...REPLIES.afterTool] };
  };
  const gw = await startTestGateway({ catalog: [usableModelEntry()], chat: routeByPrompt({ title: titleSummaryUnavailable(), chat }) });
  const { app, win } = await launch(userData, { KANBAN_TEST_PICK_DIRECTORY: repoDir, KANBAN_TEST_GATEWAY_URL: gw.baseUrl });
  try {
    await registerProject(win);
    const sessionId = await createPiSession(win, repoDir, "ask", "审批会话");
    await openSession(win, "审批会话");
    await expect(win.getByText("🔒 权限：请求 ▾")).toBeVisible();
    const readEvents = await collectChatEvents(win);
    // —— 允许一次：卡片出现时文件尚不存在；点「允许一次」后工具执行、文件存在
    await send(win, "写 A");
    await expect(win.getByText(`${APPROVAL_TITLE}write ${fileA}`)).toBeVisible({ timeout: 30_000 });
    await waitBadge(win, "等待审批");
    expect(existsSync(fileA)).toBe(false);
    await shot(win, ARCHIVE_DIR, "pi-approval-ask-card.png");
    await approveButton(win, "允许一次").click();
    await waitForContent(fileA, "第一次");
    await waitBadge(win, "空闲");
    // —— 总是允许：同一会话里再次写 a.txt 选「总是允许」→ 执行；随后同目标的第三次写入（内容不同）不再弹卡
    await send(win, "再写 A");
    await expect(win.getByText(`${APPROVAL_TITLE}write ${fileA}`)).toBeVisible({ timeout: 30_000 });
    await approveButton(win, "总是允许").click();
    await waitForContent(fileA, "第二次");
    await waitForContent(fileA, "第三次");
    await waitBadge(win, "空闲");
    await expect(approvalCards(win)).toHaveCount(0);
    // —— 拒绝：写另一个文件 b.txt 是不同操作 → 仍弹卡；拒绝后文件不存在、工具卡「已拒绝」
    await send(win, "写 B");
    await expect(win.getByText(`${APPROVAL_TITLE}write ${fileB}`)).toBeVisible({ timeout: 30_000 });
    expect(existsSync(fileB)).toBe(false);
    await approveButton(win, "拒绝").click();
    await expect(win.getByText("已拒绝").first()).toBeVisible({ timeout: 30_000 });
    await waitBadge(win, "空闲");
    expect(existsSync(fileB)).toBe(false);
    await shot(win, ARCHIVE_DIR, "pi-approval-ask-denied.png");
    const events = (await readEvents()).filter((e) => e.sessionId === sessionId);
    const approvals = events.filter((e) => e.type === "approval_requested");
    const toolDone = events.filter((e) => e.type === "tool_completed");
    writeArtifact(
      ARCHIVE_DIR,
      "pi-approval-ask.json",
      JSON.stringify(
        {
          approved: { file: "a.txt", existsBeforeDecision: false, contentAfterAllowOnce: "第一次" },
          alwaysAllow: { sameTargetThirdWriteAskedAgain: false, approvalsForA: approvals.filter((e) => e.command?.includes("a.txt")).length },
          denied: { file: "b.txt", existsAfterDeny: false },
          toolCompleted: toolDone.map((e) => ({ itemId: e.itemId, status: e.status })),
          chatRequests: chatRequests(gw),
        },
        null,
        2,
      ),
    );
  } finally {
    await closeApp(app);
    await gw.close();
    await rmBestEffort(repoRoot);
    await rmBestEffort(userData);
  }
});

test("② 自动档（缺省）：项目内只读直接执行不弹卡；写文件与范围外的读弹审批", async () => {
  const { userData, repoDir, repoRoot } = makeFixture();
  const outsideRoot = mkdtempSync(join(tmpdir(), "kb-piappr-outside-"));
  const note = join(repoDir, "note.txt");
  const outsideFile = join(outsideRoot, "secret.txt");
  const out = join(repoDir, "out.txt");
  writeFileSync(note, "hello-from-project");
  writeFileSync(outsideFile, "outside-secret");
  const script = toolCallsInOrder([{ name: "read", arguments: { path: note } }, write(out, "x"), { name: "read", arguments: { path: outsideFile } }]);
  const gw = await startTestGateway({ catalog: [usableModelEntry()], chat: routeByPrompt({ title: titleSummaryUnavailable(), chat: script.chat }) });
  const { app, win } = await launch(userData, { KANBAN_TEST_PICK_DIRECTORY: repoDir, KANBAN_TEST_GATEWAY_URL: gw.baseUrl });
  try {
    await registerProject(win);
    const sessionId = await createPiSession(win, repoDir, "auto", "自动档会话");
    await openSession(win, "自动档会话");
    await expect(win.getByText("⚡ 权限：自动 ▾")).toBeVisible();
    const readEvents = await collectChatEvents(win);
    // —— 项目内只读：整回合结束，没有审批卡
    await send(win, "读笔记");
    await expect(win.getByText(REPLIES.afterTool.join("")).nth(0)).toBeVisible({ timeout: 30_000 });
    await waitBadge(win, "空闲");
    await expect(approvalCards(win)).toHaveCount(0);
    // —— 写文件：弹卡 → 允许后文件存在
    await send(win, "写文件");
    await expect(win.getByText(`${APPROVAL_TITLE}write ${out}`)).toBeVisible({ timeout: 30_000 });
    expect(existsSync(out)).toBe(false);
    await approveButton(win, "允许一次").click();
    await waitForContent(out, "x");
    await expect(win.getByText(REPLIES.afterTool.join("")).nth(1)).toBeVisible({ timeout: 30_000 });
    await waitBadge(win, "空闲");
    // —— 范围外的读：弹卡（卡片上看得见要读的是哪个文件）→ 拒绝
    await send(win, "读外面");
    await expect(win.getByText(`${APPROVAL_TITLE}read ${outsideFile}`)).toBeVisible({ timeout: 30_000 });
    await shot(win, ARCHIVE_DIR, "pi-approval-auto-outside-read.png");
    await approveButton(win, "拒绝").click();
    await expect(win.getByText("已拒绝").first()).toBeVisible({ timeout: 30_000 });
    await waitBadge(win, "空闲");
    const events = (await readEvents()).filter((e) => e.sessionId === sessionId);
    const approvals = events.filter((e) => e.type === "approval_requested").map((e) => e.command ?? "");
    const firstRead = events.find((e) => e.type === "tool_completed");
    expect(firstRead?.status).toBe("completed");
    expect(firstRead?.output ?? "").toContain("hello-from-project");
    writeArtifact(
      ARCHIVE_DIR,
      "pi-approval-auto.json",
      JSON.stringify(
        {
          readOnlyInProject: { asked: approvals.some((c) => c.includes("note.txt")), toolStatus: firstRead?.status, outputContainsFileContent: true },
          write: { asked: approvals.some((c) => c.includes("out.txt")), existsAfterAllow: true },
          readOutsideProject: { asked: approvals.some((c) => c.includes("secret.txt")), denied: true },
          approvals,
          chatRequests: chatRequests(gw),
        },
        null,
        2,
      ),
    );
  } finally {
    await closeApp(app);
    await gw.close();
    await rmBestEffort(repoRoot);
    await rmBestEffort(outsideRoot);
    await rmBestEffort(userData);
  }
});

test("③ 运行中切到完全访问：下一个工具动作直接执行并落库；正常退出重开后档位保留，恢复后续聊仍按新档位", async () => {
  const { userData, repoDir, repoRoot } = makeFixture();
  const fileD = join(repoDir, "d.txt");
  const fileE = join(repoDir, "e.txt");
  const script = toolCallsInOrder([write(fileD, "切档后"), write(fileE, "重启后")]);
  const gw = await startTestGateway({ catalog: [usableModelEntry()], chat: routeByPrompt({ title: titleSummaryUnavailable(), chat: script.chat }) });
  let second: ElectronApplication | null = null;
  try {
    const first = await launch(userData, { KANBAN_TEST_PICK_DIRECTORY: repoDir, KANBAN_TEST_GATEWAY_URL: gw.baseUrl });
    const { app, win } = first;
    await registerProject(win);
    const sessionId = await createPiSession(win, repoDir, "ask", "切档会话");
    await openSession(win, "切档会话");
    const readEvents = await collectChatEvents(win);
    // —— 在输入区把档位切到「完全访问」
    await win.getByText("🔒 权限：请求 ▾").click();
    await win.getByText("🔓 完全访问", { exact: true }).click();
    await expect(win.getByText("🔓 权限：完全访问 ▾")).toBeVisible();
    // —— 下一个工具动作不再弹卡，直接执行
    await send(win, "写 D");
    await waitForContent(fileD, "切档后");
    await expect(win.getByText(REPLIES.afterTool.join("")).first()).toBeVisible({ timeout: 30_000 });
    await waitBadge(win, "空闲");
    await expect(approvalCards(win)).toHaveCount(0);
    expect((await readEvents()).filter((e) => e.sessionId === sessionId && e.type === "approval_requested")).toHaveLength(0);
    const listed = await win.evaluate(async (id) => {
      const api = (window as unknown as { api?: Bridge }).api;
      const r = await api!.invoke({ channel: "session:list" });
      return ((r.sessions as Array<{ id: string; permMode: string | null }> | undefined) ?? []).find((s) => s.id === id)?.permMode ?? null;
    }, sessionId);
    expect(listed).toBe("full"); // 已落库（session:list 回带）
    // —— 正常退出 → 重开：会话是断开态，档位保留；恢复后继续聊仍按完全访问执行
    await closeApp(app, { requireCleanExit: true });
    const reopened = await launch(userData, { KANBAN_TEST_GATEWAY_URL: gw.baseUrl });
    second = reopened.app;
    const win2 = reopened.win;
    await openSession(win2, "切档会话");
    await expect(win2.getByText("🔓 权限：完全访问 ▾")).toBeVisible({ timeout: 20_000 });
    await win2.getByRole("button", { name: "恢复会话" }).click({ timeout: 20_000 });
    await waitBadge(win2, "空闲", 60_000);
    await send(win2, "写 E");
    await waitForContent(fileE, "重启后");
    await expect(win2.getByText(REPLIES.afterTool.join("")).first()).toBeVisible({ timeout: 30_000 });
    await waitBadge(win2, "空闲");
    await expect(approvalCards(win2)).toHaveCount(0);
    await shot(win2, ARCHIVE_DIR, "pi-approval-mode-persisted.png");
    writeArtifact(
      ARCHIVE_DIR,
      "pi-approval-mode.json",
      JSON.stringify(
        {
          switchedInComposer: { chip: "🔓 权限：完全访问 ▾", nextToolAsked: false, fileD: "切档后", listedPermMode: listed },
          afterRestart: { chip: "🔓 权限：完全访问 ▾", toolAfterResumeAsked: false, fileE: "重启后" },
          chatRequests: chatRequests(gw),
        },
        null,
        2,
      ),
    );
  } finally {
    if (second) await closeApp(second).catch(() => undefined);
    await gw.close();
    await rmBestEffort(repoRoot);
    await rmBestEffort(userData);
  }
});

test("④ 等待审批时取消：卡片收起、排队消息不自动发送、迟到批准被拒、文件不存在，可在同一会话继续聊天", async () => {
  const { userData, repoDir, repoRoot } = makeFixture();
  const file = join(repoDir, "late.txt");
  const chat: ChatScript = (request) =>
    hasToolResult(request) || lastUserSays(request, "继续")
      ? { kind: "text", chunks: ["继续后的回答"] }
      : { kind: "toolCall", tool: write(file, "x"), chunks: [] };
  const gw = await startTestGateway({ catalog: [usableModelEntry()], chat: routeByPrompt({ title: titleSummaryUnavailable(), chat }) });
  const { app, win } = await launch(userData, { KANBAN_TEST_PICK_DIRECTORY: repoDir, KANBAN_TEST_GATEWAY_URL: gw.baseUrl });
  try {
    await registerProject(win);
    const sessionId = await createPiSession(win, repoDir, "ask", "取消会话");
    await openSession(win, "取消会话");
    const readEvents = await collectChatEvents(win);
    // —— 等待审批：输入区既有「停止输出」也有「发送」
    await send(win, "写");
    await expect(win.getByText(`${APPROVAL_TITLE}write ${file}`)).toBeVisible({ timeout: 30_000 });
    await waitBadge(win, "等待审批");
    await expect(win.getByRole("button", { name: "⏹ 停止输出" })).toBeVisible();
    await expect(win.getByRole("button", { name: "发送 ➤" })).toBeVisible();
    expect(existsSync(file)).toBe(false);
    // —— 等待期间再发一条：进入排队（不发模型请求）
    await send(win, "排队的消息");
    await new Promise((r) => setTimeout(r, 800));
    expect(chatRequests(gw)).toBe(1);
    // —— 取消
    await win.getByRole("button", { name: "⏹ 停止输出" }).click();
    await expect(win.getByText(CANCELLED_NOTE)).toBeVisible({ timeout: 30_000 });
    await waitBadge(win, "已中断");
    await expect(approvalCards(win)).toHaveCount(0);
    await new Promise((r) => setTimeout(r, 800));
    expect(chatRequests(gw)).toBe(1); // 排队消息没有自动发送
    expect(existsSync(file)).toBe(false);
    const requestId = ((await readEvents()).find((e) => e.sessionId === sessionId && e.type === "approval_requested")?.requestId) ?? "";
    expect(requestId).not.toBe("");
    // —— 迟到的批准：明确拒绝，文件仍不存在
    const late = await win.evaluate(
      async ({ id, requestId: rid }) => {
        const api = (window as unknown as { api?: Bridge }).api;
        return api!.invoke({ channel: "session:resolveApproval", sessionId: id, requestId: rid, decision: "allow-once" });
      },
      { id: sessionId, requestId },
    );
    expect(late.ok).toBe(false);
    expect(JSON.stringify(late.error)).toContain("E_APPROVAL_EXPIRED");
    expect(existsSync(file)).toBe(false);
    await shot(win, ARCHIVE_DIR, "pi-approval-cancel-while-waiting.png");
    // —— 同一会话继续聊天
    await send(win, "继续");
    await expect(win.getByText("继续后的回答")).toBeVisible({ timeout: 30_000 });
    await waitBadge(win, "空闲");
    const events = (await readEvents()).filter((e) => e.sessionId === sessionId && e.seq > 0);
    const tail = events.filter((e) => e.type === "turn_interrupted" || (e.type === "session_status" && e.status === "interrupted"));
    expect(tail.map((e) => e.type)).toEqual(["turn_interrupted", "session_status"]);
    writeArtifact(
      ARCHIVE_DIR,
      "pi-approval-cancel-waiting.json",
      JSON.stringify(
        {
          queuedMessageNotSent: true,
          lateApproval: late,
          fileExists: false,
          terminalOrder: tail.map((e) => e.type + (e.status ? `:${e.status}` : "")),
          chatRequestsAfterContinue: chatRequests(gw),
        },
        null,
        2,
      ),
    );
  } finally {
    await closeApp(app);
    await gw.close();
    await rmBestEffort(repoRoot);
    await rmBestEffort(userData);
  }
});

test("⑤ 执行工具时取消：命令进程树收尾（CIM + 命名 Job）；另一会话照常运行，外部进程不受影响", async () => {
  const { userData, repoDir, repoRoot } = makeFixture();
  const marker = `kb98-pi-appr-${Date.now()}`;
  const extMarker = `kb98-pi-ext-${Date.now()}`;
  const chat: ChatScript = (request) =>
    hasToolResult(request)
      ? { kind: "text", chunks: ["命令已收尾"] }
      : lastUserSays(request, "B-聊")
        ? { kind: "hang", chunks: ["B 的回复"] }
        : { kind: "toolCall", tool: { name: "bash", arguments: { command: `echo ${marker} && sleep 300` } }, chunks: [] };
  const gw = await startTestGateway({ catalog: [usableModelEntry()], chat: routeByPrompt({ title: titleSummaryUnavailable(), chat }) });
  const { app, win } = await launch(userData, { KANBAN_TEST_PICK_DIRECTORY: repoDir, KANBAN_TEST_GATEWAY_URL: gw.baseUrl });
  // 外部进程：测试进程直接拉起的无关进程（不在应用的进程树与命名 Job 内）
  const external = spawn(process.execPath, ["-e", `/* ${extMarker} */ setTimeout(() => {}, 120000)`], { windowsHide: true, stdio: "ignore" });
  try {
    await waitForCondition(() => processesWithMarker(extMarker).length >= 1, 15_000, "外部进程启动");
    const mainPid = await app.evaluate(() => process.pid);
    const jobName = `kanban-clihost-${mainPid}`;
    await registerProject(win);
    const sessionA = await createPiSession(win, repoDir, "ask", "A 会话");
    const sessionB = await createPiSession(win, repoDir, "auto", "B 会话");
    await openSession(win, "A 会话");
    const readEvents = await collectChatEvents(win);
    // —— A：批准长跑命令，等它和子进程出现在进程清单里
    await send(win, "A-跑");
    await approveButton(win, "允许一次").click({ timeout: 30_000 });
    await waitForCondition(() => {
      const procs = processesWithMarker(marker);
      return procs.length >= 1 && descendantsOf(snapshotProcesses(), procs[0].pid).length >= 1;
    }, 30_000, "长跑命令及其子进程出现在进程清单里");
    const root = processesWithMarker(marker)[0];
    const commandPids = [root.pid, ...descendantsOf(snapshotProcesses(), root.pid).map((p) => p.pid)];
    const jobWhileRunning = queryNamedJob(jobName);
    expect(jobWhileRunning).not.toBeNull();
    expect(jobWhileRunning!.flags & KILL_ON_JOB_CLOSE).toBe(KILL_ON_JOB_CLOSE);
    for (const pid of commandPids) expect(jobWhileRunning!.pids).toContain(pid);
    expect(jobWhileRunning!.pids).not.toContain(external.pid); // 外部进程不在我方 Job 内
    // —— B：另一会话开始一轮流式回复（挂起直到网关 release）
    await openSession(win, "B 会话");
    await send(win, "B-聊");
    await expect(win.getByText("B 的回复")).toBeVisible({ timeout: 30_000 });
    // —— 回到 A 取消：明确终态；命令进程树消失；命名 Job 仍在（Worker 与 B 都还活着）且不再含命令进程
    await openSession(win, "A 会话");
    await win.getByRole("button", { name: "⏹ 停止输出" }).click();
    await expect(win.getByText(CANCELLED_NOTE)).toBeVisible({ timeout: 30_000 });
    await expect(win.getByText("已中断").first()).toBeVisible({ timeout: 30_000 });
    await waitForCondition(() => processesWithMarker(marker).length === 0, 30_000, "取消后命令进程树消失");
    const jobAfter = queryNamedJob(jobName);
    expect(jobAfter).not.toBeNull();
    for (const pid of commandPids) expect(jobAfter!.pids).not.toContain(pid);
    expect(processesWithMarker(extMarker).length).toBe(1); // 外部进程照常运行
    const eventsA = (await readEvents()).filter((e) => e.sessionId === sessionA);
    expect(eventsA.at(-2)?.type).toBe("turn_interrupted");
    expect(eventsA.at(-1)).toMatchObject({ type: "session_status", status: "interrupted" });
    const eventsB = (await readEvents()).filter((e) => e.sessionId === sessionB);
    expect(eventsB.filter((e) => e.type === "session_status").at(-1)).toMatchObject({ status: "running" }); // B 仍在运行（A 的取消没有波及）
    await shot(win, ARCHIVE_DIR, "pi-approval-cancel-while-running.png");
    // —— B 照常运行到完成
    gw.release();
    await openSession(win, "B 会话");
    await waitBadge(win, "空闲");
    await expect(win.getByRole("button", { name: "恢复会话" })).toHaveCount(0);
    writeArtifact(
      ARCHIVE_DIR,
      "pi-approval-cancel-running.json",
      JSON.stringify(
        {
          command: { pids: commandPids, inNamedJobWhileRunning: true, jobFlagsWhileRunning: `0x${jobWhileRunning!.flags.toString(16)}`, goneAfterCancel: true, pidsLeftInJobAfterCancel: 0 },
          namedJobAfterCancel: "present（Worker 与另一会话仍在）",
          externalProcess: { pid: external.pid, inNamedJob: false, aliveAfterCancel: true },
          sessionA: eventsA.slice(-2).map((e) => e.type + (e.status ? `:${e.status}` : "")),
          sessionB: { statusWhileACancelled: "running", completedAfterRelease: true },
        },
        null,
        2,
      ),
    );
  } finally {
    external.kill();
    spawnSync("taskkill", ["/F", "/T", "/PID", String(external.pid)], { stdio: "ignore" });
    await closeApp(app);
    await gw.close();
    await rmBestEffort(repoRoot);
    await rmBestEffort(userData);
  }
});

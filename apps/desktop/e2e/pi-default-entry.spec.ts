// 用途：#105 切换默认入口、外部 CLI 隔离、并行冲突、全链路串验与 UI 原型对照整机验收（C 类；spec #98 US01–05 / US08 / US10–13、TD04）——
// 不设 KANBAN_TEST_BOOT_DRAFT_CLI、不设 KANBAN_DISABLE_*：全程走生产默认入口（项目行「＋」/ 需求卡「＋」默认 Pi 草稿、侧栏「＋ 打开终端」独立 PTY）+ 进程内可控测试网关（不碰真实模型）：
// ① AC1 + AC6：项目行「＋」键盘可达直接打开 Pi 草稿（F1→F2 键盘 ArrowDown/Esc→F3 发送）、项目会话稍后手动关联、需求卡「＋」直接打开草稿且首条被接受后完成关联、独立 PTY「＋ 打开终端」运行与停止；
// ② AC6 原型状态帧：经真实项目「＋」打开 Pi 草稿 → 离线（F9）→ 空目录（F10）→ 模型移除（F11）→ 重试恢复（F12），草稿保留、模型不自换、零代发；
// ③ AC4：同一主仓库两条实际活跃 Pi 会话显示潜在文件冲突提示条、切换互不干扰、两会话模型选择完全独立；
// ④ AC5 + AC6：取消与重启恢复（不自动重发消息、不重做工具动作）+ 手动 Skill（/design-feature 键盘 F4→F5→F7→F8→F8b）建卡并返回发起会话 + 需求详情手动提取经验与候选审核读回；
// ⑤ AC3（开发态）：同目录与异目录、启动前与运行中开启外部 CLI（零提示、零模型请求）→ 不增会话、不改已有会话状态、无需求事件、无顶部残留警告，退出 Kanban 后外部 CLI 与网关继续运行。
import { _electron, expect, test, type ElectronApplication, type Page } from "@playwright/test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import {
  hangUntilReleased,
  isTitleSummaryRequest,
  lastUserText,
  routeByPrompt,
  startTestGateway,
  textStream,
  titleSummaryUnavailable,
  usableModelEntry,
  type ChatScript,
  type GatewayCatalogEntry,
  type GatewayRequest,
  type TestGateway,
} from "@kanban/cli-host/testing";
import { shot, writeArtifact } from "./helpers/acceptance-artifacts";
import { closeApp } from "./helpers/close-app";
import { spawnExternalCli, type ExternalCliHandle } from "./helpers/external-cli";
import { rmBestEffort } from "./helpers/rm-best-effort";

test.setTimeout(240_000);

const PROJECT_NAME = "kb-switch-repo";
/** 验收归档目录（docs/acceptance/pi-default-switch/；默认写 test-results/acceptance/，KANBAN_UPDATE_SCREENSHOTS=1 才写回） */
const ARCHIVE_DIR = resolve(__dirname, "../../../docs/acceptance/pi-default-switch");
const PLACEHOLDER = "输入消息，/ 开头触发 Skill…";
/** 本机代理可能失效；Pi 只连本机网关，整机用例一律去掉代理变量 */
const PROXY_VARS = ["HTTPS_PROXY", "HTTP_PROXY", "ALL_PROXY", "https_proxy", "http_proxy", "all_proxy"];

const LUNA_ID = "openai/gpt-6-luna";
const SONNET_ID = "anthropic/claude-sonnet-4-6";
const LUNA: GatewayCatalogEntry = { ...usableModelEntry(LUNA_ID), display_name: "GPT-6 Luna" };
const SONNET: GatewayCatalogEntry = { ...usableModelEntry(SONNET_ID), display_name: "Claude Sonnet" };
const EXTRACT_CLAIMS = [
  "项目行与需求卡新建入口默认使用 Pi 运行时",
  "外部 CLI 进程独立于 Kanban 生命周期不触发残留警告",
  "取消或恢复会话后不自动重发消息也不重做工具动作",
] as const;

type Bridge = {
  invoke: (req: unknown) => Promise<Record<string, unknown>>;
  invokeMemory: (req: unknown) => Promise<Record<string, unknown>>;
};

/** 建隔离夹具：独立 userData + 伪 git 主仓库项目目录 */
function makeFixture(prefix = "kb-sw"): { userData: string; repoDir: string; repoRoot: string } {
  const userData = mkdtempSync(join(tmpdir(), `${prefix}-user-`));
  const repoRoot = mkdtempSync(join(tmpdir(), `${prefix}-repo-`));
  const repoDir = join(repoRoot, PROJECT_NAME);
  mkdirSync(join(repoDir, ".git"), { recursive: true });
  return { userData, repoDir, repoRoot };
}

/** 启动开发态应用（绝不设 KANBAN_TEST_BOOT_DRAFT_CLI / KANBAN_TEST_FAKE_ADAPTER，验生产默认 Pi 入口与未接线残留扫描） */
async function launchDefaultApp(userData: string, extra: Record<string, string> = {}): Promise<{ app: ElectronApplication; win: Page }> {
  const base: Record<string, string> = {};
  for (const [name, value] of Object.entries(process.env)) {
    if (value === undefined) continue;
    if (PROXY_VARS.includes(name)) continue;
    if (name === "KANBAN_TEST_BOOT_DRAFT_CLI" || name === "KANBAN_TEST_FAKE_ADAPTER") continue;
    base[name] = value;
  }
  const app = await _electron.launch({
    args: [join(__dirname, "..")],
    env: { ...base, KANBAN_USER_DATA: userData, ...extra },
  });
  const win = await app.firstWindow();
  return { app, win };
}

/** 经 preload 桥发 kanban:ipc 请求（仅用于业务读回断言，不替代真 UI 操作） */
function invoke(win: Page, req: unknown): Promise<Record<string, unknown>> {
  return win.evaluate((r) => (window as unknown as { api?: Bridge }).api!.invoke(r), req);
}

/** 经 preload 桥发 memory:ipc 请求（用于审核结果读回断言） */
function invokeMemory(win: Page, req: unknown): Promise<Record<string, unknown>> {
  return win.evaluate((r) => (window as unknown as { api?: Bridge }).api!.invokeMemory(r), req);
}

/** 注册项目并等侧栏项目行出现 */
async function registerProject(win: Page): Promise<void> {
  await win.getByRole("button", { name: "＋ 注册", exact: true }).click();
  await expect(win.locator("aside").getByText(PROJECT_NAME, { exact: true })).toBeVisible({ timeout: 20_000 });
}

/** 写一份临时项目级 SKILL.md */
function writeSkill(dir: string, name: string): void {
  mkdirSync(dir, { recursive: true });
  writeFileSync(
    join(dir, "SKILL.md"),
    `---\nname: ${name}\ndescription: ${name} 的说明\n---\n\n# ${name}\n\n按 ${name} 的流程执行。\n`,
    "utf8",
  );
}

const chip = (win: Page) => win.getByTestId("pi-model-chip");
const statusRow = (win: Page) => win.getByTestId("pi-model-status");
const modelPanel = (win: Page) => win.getByRole("listbox", { name: "Magpie 模型" });
const textarea = (win: Page) => win.getByPlaceholder(PLACEHOLDER);
const sendButton = (win: Page) => win.getByRole("button", { name: "发送 ➤" });
const retryButton = (win: Page) => win.getByRole("button", { name: "重试", exact: true });

/** 当前焦点元素标识（键盘回焦断言） */
function focusMarker(win: Page): Promise<string | null> {
  return win.evaluate(() => {
    const el = document.activeElement;
    return el ? (el.getAttribute("data-testid") ?? el.getAttribute("aria-label") ?? el.textContent) : null;
  });
}

/** 过滤网关收到的普通对话回合请求（排除标题摘要与经验提取） */
function chatOnlyRequests(gw: TestGateway): GatewayRequest[] {
  return gw
    .requests()
    .filter((r) => r.path === "/v1/chat/completions" && !isTitleSummaryRequest(r) && !lastUserText(r).includes("需求经验提取器"));
}

/** 选中草稿模型（点击 chip → 点击模型名） */
async function pickModel(win: Page, displayName: string): Promise<void> {
  await expect(chip(win)).not.toHaveAttribute("aria-disabled", "true", { timeout: 20_000 });
  await chip(win).click();
  await win.getByRole("option", { name: new RegExp(displayName) }).click();
  await expect(chip(win)).toContainText(displayName);
}

test("① 默认入口切换（AC1 + AC6）：项目「＋」键盘直开 Pi 草稿（F1–F3）→ 稍后手动关联 → 需求卡「＋」首条后自动关联 → 独立 PTY「＋ 打开终端」", async () => {
  const { userData, repoDir, repoRoot } = makeFixture("kb-sw-ac1");
  const gw = await startTestGateway({
    catalog: [LUNA, SONNET],
    chat: routeByPrompt({ title: titleSummaryUnavailable(), chat: textStream(["默认 Pi 入口回复完成。"]) }),
  });
  const { app, win } = await launchDefaultApp(userData, {
    KANBAN_TEST_PICK_DIRECTORY: repoDir,
    KANBAN_TEST_GATEWAY_URL: gw.baseUrl,
  });
  try {
    await registerProject(win);

    // 键盘可达（AC6）：项目行常驻「＋」可聚焦并按 Enter 直接打开 Pi 草稿（不弹 CLI 菜单）
    const projectPlus = win.getByTestId("project-new-session");
    await expect(projectPlus).toBeVisible();
    await projectPlus.focus();
    await expect.poll(() => focusMarker(win)).toBe("project-new-session");
    await win.keyboard.press("Enter");

    // F1 草稿：无 CLI 菜单、chip「选择模型」、发送禁用
    await expect(win.getByTestId("draft-pane")).toBeVisible({ timeout: 15_000 });
    await expect(win.getByText("Codex", { exact: true })).toHaveCount(0);
    await expect(chip(win)).toHaveText(/选择模型/, { timeout: 20_000 });
    await expect(chip(win)).not.toHaveAttribute("aria-disabled", "true", { timeout: 20_000 });
    await textarea(win).fill("项目入口首条消息");
    await expect(sendButton(win)).toBeDisabled();
    await shot(win, ARCHIVE_DIR, "01-f1-project-plus-draft.png");

    // F2 模型面板键盘操作：ArrowDown 打开并聚焦首项，Esc 关闭并回焦 chip
    await chip(win).focus();
    await win.keyboard.press("ArrowDown");
    await expect(modelPanel(win)).toBeVisible();
    await expect(win.getByRole("option").first()).toContainText(LUNA_ID);
    await expect.poll(() => focusMarker(win)).toContain("GPT-6 Luna");
    await shot(win, ARCHIVE_DIR, "02-f2-model-panel-open.png");
    await win.keyboard.press("Escape");
    await expect(modelPanel(win)).toHaveCount(0);
    await expect.poll(() => focusMarker(win)).toBe("pi-model-chip");

    // F3 手选模型 → 可发送 → 发送完成（cli="pi"、完整模型 ID）
    await pickModel(win, "GPT-6 Luna");
    await expect(sendButton(win)).toBeEnabled();
    await shot(win, ARCHIVE_DIR, "03-f3-draft-ready.png");
    await sendButton(win).click();
    await expect(win.getByText("默认 Pi 入口回复完成。")).toBeVisible({ timeout: 30_000 });
    await expect(win.locator("aside").getByText("项目入口首条消息")).toBeVisible({ timeout: 10_000 });
    const list1 = await invoke(win, { channel: "session:list" });
    const projSession = (list1.sessions as Array<Record<string, unknown>>)[0];
    expect(projSession).toMatchObject({ cli: "pi", model: LUNA_ID });
    expect(chatOnlyRequests(gw).map((r) => r.model)).toEqual([LUNA_ID]);

    // 看板手动建一张需求卡 → 稍后手动关联项目入口会话（kanban:link）
    await win.getByTestId("kanban-entry").click();
    const noneCol = win.getByTestId("kanban-col-none");
    await noneCol.getByTitle("手动新建需求（归属当前项目）").click();
    const nameInput = noneCol.getByTestId("card-title-input");
    await nameInput.fill("入口切换验证卡");
    await nameInput.press("Enter");
    await noneCol.getByText("入口切换验证卡").click();
    const detail = win.getByTestId("detail-panel");
    await detail.getByTestId("link-existing-select").selectOption({ value: String(projSession.id) });
    await expect(detail.getByTestId("related-session")).toHaveCount(1, { timeout: 10_000 });

    // 需求卡「＋ 新建会话（自动关联）」：直接切回聊天并打开 Pi 草稿，不弹菜单；发首条消息前未落库、未关联
    await detail.getByTestId("card-new-session").click();
    await expect(win.getByTestId("kanban-board")).toBeHidden();
    await expect(win.getByTestId("draft-pane")).toBeVisible({ timeout: 10_000 });
    await expect(win.locator('aside [data-testid="session-row"]')).toHaveCount(1);
    const boardBeforeSend = await invoke(win, { channel: "kanban:list" });
    expect(((boardBeforeSend.requirements as Array<{ sessions: string[] }>)[0]).sessions).toHaveLength(1);

    // 选 Claude Sonnet 并发首条消息 → 被接受后自动完成关联
    await pickModel(win, "Claude Sonnet");
    await textarea(win).fill("需求卡入口首条消息");
    await sendButton(win).click();
    await expect(win.getByText("默认 Pi 入口回复完成。").first()).toBeVisible({ timeout: 30_000 });
    await expect(win.locator('aside [data-testid="session-row"]')).toHaveCount(2, { timeout: 10_000 });
    const list2 = await invoke(win, { channel: "session:list" });
    const cardSession = (list2.sessions as Array<Record<string, unknown>>).find((s) => s.title === "需求卡入口首条消息");
    expect(cardSession).toMatchObject({ cli: "pi", model: SONNET_ID });
    const boardAfterSend = await invoke(win, { channel: "kanban:list" });
    expect((boardAfterSend.requirements as Array<{ sessions: string[] }>)[0].sessions).toContain(cardSession?.id);
    expect(chatOnlyRequests(gw).map((r) => r.model)).toEqual([LUNA_ID, SONNET_ID]);

    // 独立 PTY 入口：侧栏「＋ 打开终端」打开终端草稿 → 首键入启动真实 ConPTY → 回显 → 停止
    await win.getByTestId("open-pty-button").click();
    await expect(win.getByText(/终端草稿 · 尚未启动进程/)).toBeVisible({ timeout: 10_000 });
    await expect(win.locator(".xterm").first()).toBeVisible({ timeout: 15_000 });
    await win.locator(".xterm").first().click();
    await win.keyboard.type("echo kb105-pty-ok");
    await win.keyboard.press("Enter");
    await expect(win.getByText(/kb105-pty-ok/).first()).toBeVisible({ timeout: 20_000 });
    await shot(win, ARCHIVE_DIR, "04-f15-independent-pty.png");
    await win.getByRole("button", { name: "⏹ 停止终端" }).click();
    await expect(win.getByText("已断开").first()).toBeVisible({ timeout: 15_000 });

    writeArtifact(
      ARCHIVE_DIR,
      "ac1-default-entries.json",
      JSON.stringify(
        {
          projectSession: { id: projSession.id, cli: projSession.cli, model: projSession.model },
          cardSession: { id: cardSession?.id, cli: cardSession?.cli, model: cardSession?.model },
          linkedSessionsCount: (boardAfterSend.requirements as Array<{ sessions: string[] }>)[0].sessions.length,
          chatModels: chatOnlyRequests(gw).map((r) => r.model),
          ptyVerified: true,
        },
        null,
        2,
      ),
    );
  } finally {
    await closeApp(app).catch(() => undefined);
    await gw.close().catch(() => undefined);
    await rmBestEffort(repoRoot);
    await rmBestEffort(userData);
  }
});

test("② 原型状态帧（AC6）：经项目「＋」开草稿 → 离线（F9）→ 空目录（F10）→ 模型移除（F11）→ 重试恢复（F12），草稿保留且零代发", async () => {
  const { userData, repoDir, repoRoot } = makeFixture("kb-sw-proto");
  const probe = await startTestGateway();
  const port = probe.port;
  const baseUrl = probe.baseUrl;
  await probe.close();
  const { app, win } = await launchDefaultApp(userData, {
    KANBAN_TEST_PICK_DIRECTORY: repoDir,
    KANBAN_TEST_GATEWAY_URL: baseUrl,
  });
  let gw: TestGateway | null = null;
  try {
    await registerProject(win);
    await win.getByTestId("project-new-session").click();

    // F9 网关未启动
    await expect(statusRow(win)).toContainText("无法连接 Magpie。请启动 Magpie 后重试。", { timeout: 20_000 });
    await textarea(win).fill("离线期间写下的草稿");
    await expect(sendButton(win)).toBeDisabled();
    await shot(win, ARCHIVE_DIR, "05-f9-offline.png");

    // F10 空目录
    gw = await startTestGateway({ port, catalog: [], chat: textStream(["不应发出"]) });
    await retryButton(win).click();
    await expect(statusRow(win)).toContainText("Magpie 暂无可用模型。请在 Magpie 配好模型后重试。", { timeout: 20_000 });
    await expect(textarea(win)).toHaveValue("离线期间写下的草稿");
    await expect(sendButton(win)).toBeDisabled();
    await shot(win, ARCHIVE_DIR, "06-f10-empty-catalog.png");

    // 恢复目录并选 GPT-6 Luna → 目录移除该模型 → F11
    gw.setCatalog([LUNA, SONNET]);
    await retryButton(win).click();
    await expect(statusRow(win)).toHaveCount(0, { timeout: 20_000 });
    await pickModel(win, "GPT-6 Luna");
    await expect(sendButton(win)).toBeEnabled();

    gw.setCatalog([SONNET]);
    await chip(win).click();
    await expect(chip(win)).toHaveText(/GPT-6 Luna（已移除）/, { timeout: 20_000 });
    await expect(statusRow(win)).toContainText("当前模型已从 Magpie 目录移除");
    await expect(sendButton(win)).toBeDisabled();
    await expect(textarea(win)).toHaveValue("离线期间写下的草稿");
    await win.keyboard.press("Escape");
    await shot(win, ARCHIVE_DIR, "07-f11-model-removed.png");

    // F12 原模型恢复后重试：状态行消失、模型未变、草稿未代发
    gw.setCatalog([LUNA, SONNET]);
    await retryButton(win).click();
    await expect(statusRow(win)).toHaveCount(0, { timeout: 20_000 });
    await expect(chip(win)).toHaveText(/GPT-6 Luna/);
    await expect(chip(win)).not.toContainText("已移除");
    await expect(textarea(win)).toHaveValue("离线期间写下的草稿");
    expect(chatOnlyRequests(gw)).toHaveLength(0);
    await expect(win.locator("aside").getByText("暂无会话")).toBeVisible();
    await shot(win, ARCHIVE_DIR, "08-f12-retry-recovered.png");
  } finally {
    await closeApp(app).catch(() => undefined);
    await gw?.close().catch(() => undefined);
    await rmBestEffort(repoRoot);
    await rmBestEffort(userData);
  }
});

test("③ 主仓库并行冲突与模型独立（AC4）：两条实际活跃 Pi 会话显示冲突条、切换互不干扰、模型选择各自独立", async () => {
  const { userData, repoDir, repoRoot } = makeFixture("kb-sw-ac4");
  const chat: ChatScript = routeByPrompt({
    title: titleSummaryUnavailable(),
    chat: (req) => {
      const text = lastUserText(req);
      if (text.includes("慢响应甲")) return { kind: "hang", chunks: ["甲完成回复。"] };
      if (text.includes("慢响应乙")) return { kind: "hang", chunks: ["乙完成回复。"] };
      return { kind: "text", chunks: [`收到：${text}`] };
    },
  });
  const gw = await startTestGateway({ catalog: [LUNA, SONNET], chat });
  const { app, win } = await launchDefaultApp(userData, {
    KANBAN_TEST_PICK_DIRECTORY: repoDir,
    KANBAN_TEST_GATEWAY_URL: gw.baseUrl,
  });
  try {
    await registerProject(win);

    // 经项目行「＋」建会话甲（GPT-6 Luna）
    await win.getByTestId("project-new-session").click();
    await pickModel(win, "GPT-6 Luna");
    await textarea(win).fill("会话甲慢响应甲");
    await sendButton(win).click();
    await expect(win.locator("aside").getByText("会话甲慢响应甲")).toBeVisible({ timeout: 15_000 });
    await expect(win.getByText("运行中").first()).toBeVisible({ timeout: 15_000 });

    // 切换开会话乙（Claude Sonnet），不中断会话甲
    await win.getByTestId("project-new-session").click();
    await pickModel(win, "Claude Sonnet");
    await textarea(win).fill("会话乙慢响应乙");
    await sendButton(win).click();
    await expect(win.locator("aside").getByText("会话乙慢响应乙")).toBeVisible({ timeout: 15_000 });

    // 两条同主仓库活跃会话同时运行 → 潜在文件冲突提示条可见（列两条会话名）
    const conflict = win.getByTestId("conflict-banner");
    await expect(conflict).toBeVisible({ timeout: 15_000 });
    await expect(conflict).toContainText("主仓库并行会话（2 个）");
    await expect(conflict).toContainText("会话甲慢响应甲");
    await expect(conflict).toContainText("会话乙慢响应乙");
    await shot(win, ARCHIVE_DIR, "09-ac4-conflict-banner.png");

    // 切回甲检查模型仍是 GPT-6 Luna，切回乙仍是 Claude Sonnet（切会话互不干扰）
    await win.locator("aside").getByText("会话甲慢响应甲").click();
    await expect(chip(win)).toContainText("GPT-6 Luna");
    await win.locator("aside").getByText("会话乙慢响应乙").click();
    await expect(chip(win)).toContainText("Claude Sonnet");

    // 放行全部挂起流 → 两条会话均完成且冲突条消失
    gw.release();
    await expect(win.getByText("乙完成回复。")).toBeVisible({ timeout: 20_000 });
    await expect(conflict).toHaveCount(0, { timeout: 20_000 });
    await win.locator("aside").getByText("会话甲慢响应甲").click();
    await expect(win.getByText("甲完成回复。")).toBeVisible({ timeout: 20_000 });

    // 核对网关请求模型：两条会话各自用自己的完整模型 ID
    const models = chatOnlyRequests(gw).map((r) => ({ model: r.model, prompt: lastUserText(r) }));
    expect(models).toEqual([
      { model: LUNA_ID, prompt: "会话甲慢响应甲" },
      { model: SONNET_ID, prompt: "会话乙慢响应乙" },
    ]);
    writeArtifact(ARCHIVE_DIR, "ac4-conflict-and-models.json", JSON.stringify({ requests: models, conflictShownAndCleared: true }, null, 2));
  } finally {
    await closeApp(app).catch(() => undefined);
    await gw.close().catch(() => undefined);
    await rmBestEffort(repoRoot);
    await rmBestEffort(userData);
  }
});

test("④ 整机串验（AC5 + AC6）：取消与重启恢复（不自动重发/不重做工具）+ 手动 Skill 建卡回跳（F4–F8b）+ 手动需求经验提取与审核读回", async () => {
  const { userData, repoDir, repoRoot } = makeFixture("kb-sw-ac5");
  const skillsHome = mkdtempSync(join(tmpdir(), "kb-sw-skills-"));
  writeSkill(join(repoDir, ".agents", "skills", "design-feature"), "design-feature");
  const toolOutputFile = join(repoDir, "tool-once-marker.txt");
  let sourceSessionIds: string[] = [];
  let toolTurnCalls = 0;
  let cancelHeldTurn = false;

  const chat: ChatScript = routeByPrompt({
    title: titleSummaryUnavailable(),
    extraction: () => ({
      kind: "text",
      chunks: [
        JSON.stringify({
          summary: "通过默认 Pi 入口完成 Skill 建卡、取消恢复与经验提取串验。",
          candidates: EXTRACT_CLAIMS.map((claim) => ({
            claim,
            evidence: "整机串验会话中记录的真实交互历史",
            scope: "运行时",
            sourceSessionIds,
          })),
        }),
      ],
    }),
    chat: (req) => {
      const user = lastUserText(req);
      if (user.includes("写标记文件")) {
        toolTurnCalls += 1;
        if (toolTurnCalls === 1) {
          return { kind: "toolCall", tool: { name: "write", arguments: { path: toolOutputFile, content: "written-once" } }, chunks: ["准备写文件。"] };
        }
        return { kind: "text", chunks: ["文件已写入完成。"] };
      }
      if (user.includes("待取消回合")) {
        cancelHeldTurn = true;
        return hangUntilReleased(["不该在取消或恢复后出现"])(req, 1);
      }
      if (user.includes("恢复后继续")) return { kind: "text", chunks: ["恢复后续聊正常。"] };
      if (user.includes("按 design-feature 的流程执行")) return { kind: "text", chunks: ["已按 design-feature 完成设计。"] };
      return { kind: "text", chunks: ["串验回复。"] };
    },
  });

  const gw = await startTestGateway({ catalog: [LUNA, SONNET], chat });
  let firstApp: ElectronApplication | null = null;
  let secondApp: ElectronApplication | null = null;
  try {
    // —— 第一段：默认「＋」→ Pi 会话：工具调用落盘 + 取消回合 → 重启
    const first = await launchDefaultApp(userData, {
      KANBAN_TEST_PICK_DIRECTORY: repoDir,
      KANBAN_TEST_GATEWAY_URL: gw.baseUrl,
      KANBAN_TEST_SKILLS_HOME: skillsHome,
    });
    firstApp = first.app;
    await registerProject(first.win);
    await first.win.getByTestId("project-new-session").click();
    await pickModel(first.win, "GPT-6 Luna");
    await textarea(first.win).fill("写标记文件");
    await sendButton(first.win).click();
    await expect(first.win.getByRole("button", { name: "允许一次" })).toBeVisible({ timeout: 30_000 });
    await first.win.getByRole("button", { name: "允许一次" }).click();
    await expect(first.win.getByText("文件已写入完成。")).toBeVisible({ timeout: 30_000 });
    expect(readFileSync(toolOutputFile, "utf8")).toBe("written-once");

    // 删掉标记文件以检验恢复后是否重做工具动作（若重做会重新建出文件）
    unlinkSync(toolOutputFile);
    expect(existsSync(toolOutputFile)).toBe(false);

    // 发一条挂起回合 → 点「⏹ 停止输出」取消
    await textarea(first.win).fill("待取消回合");
    await sendButton(first.win).click();
    await expect(first.win.getByRole("button", { name: "⏹ 停止输出" })).toBeVisible({ timeout: 15_000 });
    await expect.poll(() => cancelHeldTurn, { timeout: 15_000 }).toBe(true);
    await first.win.getByRole("button", { name: "⏹ 停止输出" }).click();
    await expect(first.win.getByText("— 本轮已取消，会话保留，可继续发消息 —")).toBeVisible({ timeout: 20_000 });
    const reqCountBeforeRestart = chatOnlyRequests(gw).length;
    await closeApp(first.app, { requireCleanExit: true });
    firstApp = null;

    // —— 第二段：重启恢复（不自动重发、不重做工具动作）+ 手动 Skill 建卡回跳 + 经验提取审核读回
    const second = await launchDefaultApp(userData, {
      KANBAN_TEST_GATEWAY_URL: gw.baseUrl,
      KANBAN_TEST_SKILLS_HOME: skillsHome,
    });
    secondApp = second.app;
    const win = second.win;
    await expect(win.locator("aside").getByText("写标记文件")).toBeVisible({ timeout: 20_000 });
    await win.locator("aside").getByText("写标记文件").click();
    await expect(win.getByText("文件已写入完成。")).toBeVisible({ timeout: 20_000 });
    await win.getByRole("button", { name: "恢复会话" }).click();
    await expect(win.getByRole("button", { name: "恢复会话" })).toHaveCount(0, { timeout: 30_000 });
    await expect(win.getByText("空闲", { exact: true }).first()).toBeVisible({ timeout: 20_000 });
    // 关键断言：重启与恢复期间零新增对话请求、工具文件未重新生成
    expect(chatOnlyRequests(gw)).toHaveLength(reqCountBeforeRestart);
    expect(existsSync(toolOutputFile)).toBe(false);

    // 恢复后可继续发消息
    await textarea(win).fill("恢复后继续");
    await sendButton(win).click();
    await expect(win.getByText("恢复后续聊正常。")).toBeVisible({ timeout: 30_000 });

    // 手动 Skill（F4→F5→F7→F8→F8b）：经项目「＋」开新 Pi 草稿 → / 斜杠菜单键盘选中 design-feature → 识别提示 → 发送 → 回执 → 建卡 → 返回发起会话
    await win.getByTestId("project-new-session").click();
    await pickModel(win, "Claude Sonnet");
    const box = textarea(win);
    await box.click();
    await box.pressSequentially("/");
    const menu = win.getByTestId("slash-menu");
    await expect(menu).toBeVisible({ timeout: 10_000 });
    await expect(menu.getByTestId("slash-menu-item").first()).toContainText("/design-feature");
    await expect(menu.getByTestId("slash-menu-item").first()).toContainText(".agents/skills/design-feature/SKILL.md");
    await shot(win, ARCHIVE_DIR, "10-f4-slash-menu.png");

    await box.press("ArrowDown");
    await box.press("Enter");
    await expect(box).toHaveValue("/design-feature ");
    await box.pressSequentially("串验需求主题");
    await expect(win.getByTestId("skill-recognition-note")).toHaveText("已识别 design-feature，发送后等待运行时确认。");
    await shot(win, ARCHIVE_DIR, "11-f5-skill-recognized.png");

    await sendButton(win).click();
    await expect(win.getByText("已按 design-feature 完成设计。")).toBeVisible({ timeout: 30_000 });
    const receipt = win.getByTestId("skill-receipt");
    await expect(receipt).toContainText("运行时已确认使用 design-feature");
    const openReqBtn = receipt.getByTestId("skill-receipt-open-requirement");
    await expect(openReqBtn).toBeVisible({ timeout: 15_000 });
    await shot(win, ARCHIVE_DIR, "12-f7-skill-receipt.png");

    // F8：跳看板查看已建需求卡与详情面板
    await openReqBtn.click();
    await expect(win.getByTestId("kanban-board")).toBeVisible();
    const designCol = win.getByTestId("kanban-col-Design");
    await expect(designCol.getByTestId("verified-badge")).toBeVisible();
    await expect(designCol.getByTestId("card-jump-origin")).toHaveText("↩ 返回发起会话");
    const detail = win.getByTestId("detail-panel");
    await expect(detail.getByTestId("related-origin-badge")).toHaveText("发起会话");
    await shot(win, ARCHIVE_DIR, "13-f8-kanban-card-jump.png");

    // F8b：点「返回发起会话」回到聊天并选中发起会话
    await detail.getByTestId("detail-jump-origin").click();
    await expect(win.getByTestId("kanban-board")).toBeHidden();
    const activeRow = win.locator('aside [data-testid="session-row"][data-active="true"]');
    await expect(activeRow).toContainText("design-feature");
    await shot(win, ARCHIVE_DIR, "14-f8b-back-to-origin.png");

    // 回看板（详情面板随 activeRequirementId 保持打开）→ 手动提取需求经验 → 审核候选（接受 / 编辑 / 忽略）→ 业务存储读回
    const board = await invoke(win, { channel: "kanban:list" });
    const reqRow = (board.requirements as Array<{ id: string; projectId: string; sessions: string[]; originSessionId: string }>)[0];
    sourceSessionIds = reqRow.sessions;
    await win.getByTestId("kanban-entry").click();
    await expect(detail).toBeVisible({ timeout: 10_000 });
    await expect(detail.getByTestId("memory-extract-button")).toBeEnabled({ timeout: 10_000 });
    await detail.getByTestId("memory-extract-button").click();

    // 等待 3 条待审候选落地
    await expect(detail.getByTestId("memory-candidate")).toHaveCount(3, { timeout: 30_000 });
    // 审核 ① 接受
    await detail.locator('[data-testid="memory-candidate"]', { hasText: EXTRACT_CLAIMS[0] }).getByTestId("memory-accept-candidate").click();
    // 审核 ② 编辑后接受
    await detail.locator('[data-testid="memory-candidate"]', { hasText: EXTRACT_CLAIMS[1] }).getByTestId("memory-edit-candidate").click();
    const editedClaim = `${EXTRACT_CLAIMS[1]}（串验修订）`;
    await detail.getByTestId("memory-edit-claim").fill(editedClaim);
    await detail.getByTestId("memory-edit-save").click();
    await expect(detail.getByText(/待审核 1/)).toBeVisible({ timeout: 10_000 });
    await detail.getByTestId("memory-edit-cancel").click();
    // 审核 ③ 忽略
    await detail.locator('[data-testid="memory-candidate"]', { hasText: EXTRACT_CLAIMS[2] }).getByTestId("memory-ignore-candidate").click();
    await expect(detail.getByText(/待审核 0/)).toBeVisible({ timeout: 10_000 });
    await shot(win, ARCHIVE_DIR, "15-ac5-memory-reviewed.png");

    // 业务存储读回断言（真实 memory:ipc 通道）
    const memDetail = await invokeMemory(win, { channel: "memory:requirementMemory", requirementId: reqRow.id });
    const candidates = (memDetail.candidates as Array<{ status: string; claim: string; editedClaim: string | null }>) ?? [];
    expect(candidates.map((c) => c.status).sort()).toEqual(["accepted", "edited", "ignored"]);
    expect(candidates.find((c) => c.status === "edited")?.editedClaim).toBe(editedClaim);
    const projMem = await invokeMemory(win, { channel: "memory:projectMemory", projectId: reqRow.projectId });
    const knowledge = (projMem.knowledge as Array<{ status: string; claim: string; editedClaim?: string | null }>) ?? [];
    expect(knowledge.map((k) => k.status).sort()).toEqual(["accepted", "edited"]);
    expect(knowledge.some((k) => k.claim === EXTRACT_CLAIMS[0])).toBe(true);
    expect(knowledge.some((k) => (k.editedClaim ?? k.claim) === editedClaim)).toBe(true);

    writeArtifact(
      ARCHIVE_DIR,
      "ac5-e2e-chain.json",
      JSON.stringify(
        {
          cancelAndRecovery: { requestsBeforeRestart: reqCountBeforeRestart, autoResent: false, toolRedone: false },
          skillCard: { requirementId: reqRow.id, originSessionId: reqRow.originSessionId },
          memoryReview: { statuses: candidates.map((c) => c.status), knowledgeCount: knowledge.length },
        },
        null,
        2,
      ),
    );
  } finally {
    if (secondApp) await closeApp(secondApp).catch(() => undefined);
    if (firstApp) await closeApp(firstApp).catch(() => undefined);
    await gw.close().catch(() => undefined);
    await rmBestEffort(repoRoot);
    await rmBestEffort(userData);
    await rmBestEffort(skillsHome);
  }
});

test("⑤ 外部 CLI 启停隔离（AC3 / #106，开发态）：同目录与异目录、启动前与运行中启停外部 CLI → 不增会话/不改状态/无需求事件/无残留警告；退出后其余外部 CLI 与网关继续运行", async () => {
  const { userData, repoDir, repoRoot } = makeFixture("kb-sw-ext");
  const otherDir = mkdtempSync(join(tmpdir(), "kb-sw-other-"));
  const gw = await startTestGateway({
    catalog: [LUNA],
    chat: routeByPrompt({ title: titleSummaryUnavailable(), chat: textStream(["外部 CLI 隔离期间回复正常。"]) }),
  });
  const externals: ExternalCliHandle[] = [];
  let app: ElectronApplication | null = null;
  try {
    // 启动前：同目录 + 异目录各起一个外部 CLI（零提示、零模型请求）
    externals.push(await spawnExternalCli(repoDir, "dev-before-same"));
    externals.push(await spawnExternalCli(otherDir, "dev-before-other"));
    for (const h of externals) expect(h.isAlive()).toBe(true);

    const launched = await launchDefaultApp(userData, {
      KANBAN_TEST_PICK_DIRECTORY: repoDir,
      KANBAN_TEST_GATEWAY_URL: gw.baseUrl,
    });
    app = launched.app;
    const win = launched.win;
    await registerProject(win);

    // 启动后立即检查：无顶部残留警告、无新增会话、无需求事件
    await expect(win.getByTestId("residue-banner")).toHaveCount(0);
    const sessionsBefore = await invoke(win, { channel: "session:list" });
    expect((sessionsBefore.sessions as unknown[]).length).toBe(0);
    const boardBefore = await invoke(win, { channel: "kanban:list" });
    expect((boardBefore.requirements as unknown[]).length).toBe(0);

    // 应用内建一条 Pi 会话并完成一轮 → 空闲
    await win.getByTestId("project-new-session").click();
    await pickModel(win, "GPT-6 Luna");
    await textarea(win).fill("隔离期正常会话");
    await sendButton(win).click();
    await expect(win.getByText("外部 CLI 隔离期间回复正常。")).toBeVisible({ timeout: 30_000 });
    await expect(win.getByText("空闲", { exact: true }).first()).toBeVisible({ timeout: 20_000 });

    // 运行中：同目录 + 异目录再各起一个外部 CLI
    const duringSame = await spawnExternalCli(repoDir, "dev-during-same");
    const duringOther = await spawnExternalCli(otherDir, "dev-during-other");
    externals.push(duringSame, duringOther);
    await win.waitForTimeout(1_000);

    // 核对启动期间：无残留警告、会话数仍为 1、已有会话状态仍为 idle、需求数仍为 0
    await expect(win.getByTestId("residue-banner")).toHaveCount(0);
    const sessionsAfterStart = await invoke(win, { channel: "session:list" });
    expect(sessionsAfterStart.sessions).toHaveLength(1);
    expect((sessionsAfterStart.sessions as Array<Record<string, unknown>>)[0]).toMatchObject({ cli: "pi", status: "idle" });
    const boardAfterStart = await invoke(win, { channel: "kanban:list" });
    expect((boardAfterStart.requirements as unknown[]).length).toBe(0);

    // 运行中停止同目录外部 CLI（验证启停双向隔离）：应用会话状态与数量不变、无警告、无需求事件
    duringSame.stop();
    await expect.poll(() => duringSame.isAlive(), { timeout: 10_000 }).toBe(false);
    await win.waitForTimeout(500);
    await expect(win.getByTestId("residue-banner")).toHaveCount(0);
    const sessionsAfterStop = await invoke(win, { channel: "session:list" });
    expect(sessionsAfterStop.sessions).toHaveLength(1);
    expect((sessionsAfterStop.sessions as Array<Record<string, unknown>>)[0]).toMatchObject({ cli: "pi", status: "idle" });
    const boardAfterStop = await invoke(win, { channel: "kanban:list" });
    expect((boardAfterStop.requirements as unknown[]).length).toBe(0);

    // 正常退出 Kanban → 其余 3 个外部 CLI 进程全部继续存活，测试网关继续应答 /api/hello
    await closeApp(app, { requireCleanExit: true });
    app = null;
    const stillRunning = externals.filter((h) => h !== duringSame);
    for (const h of stillRunning) expect(h.isAlive(), `退出 Kanban 后外部 CLI ${h.label}（pid=${h.pid}）应继续运行`).toBe(true);
    const hello = await fetch(`${gw.baseUrl}/api/hello`);
    expect(hello.ok).toBe(true);
    expect(((await hello.json()) as { name?: string }).name).toBe("magpie");

    writeArtifact(
      ARCHIVE_DIR,
      "ac3-external-cli-dev.json",
      JSON.stringify(
        {
          mode: "dev",
          externals: externals.map((h) => ({
            label: h.label,
            kind: h.kind,
            pid: h.pid,
            cwd: h.cwd,
            stoppedDuringRun: h === duringSame,
            aliveAfterKanbanExit: h.isAlive(),
          })),
          gatewayAliveAfterExit: true,
          residueBannerCount: 0,
          sessionsAfter: 1,
          requirementsAfter: 0,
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
    await rmBestEffort(userData);
  }
});

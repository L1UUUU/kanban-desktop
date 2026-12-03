// 用途：Pi 模型选择器与来源状态的整机验收（#101，C 类；spec #98 US04 / US05、ID03、TD04 与「UI 原型验收」）—— 开发态构建 + 测试进程内启动的可控本机测试网关：
// ① 草稿 → 模型面板（ArrowDown 打开并聚焦首项 / Esc 回焦）→ 手选后才能发送，首条请求用所选完整 ID；
// ② 网关未启动 → 目录为空 → 模型资料不足：三种状态行各一张截图，输入框保留已输入文本、发送禁用；重试恢复后状态行消失、不替用户选模型、草稿未发；
// ③ 所选模型被移除：chip「（已移除）」、原因行、禁发、面板不列该模型；目录恢复后重试 → 状态行消失、模型未变、草稿未发；
// ④ 两条会话各自模型独立、切换后下一轮请求用新的完整 ID；重启后选择原样恢复；所选模型重启后不在目录 → 断开的会话可重选并恢复。
// Pi 草稿的入口 = 测试开关 KANBAN_TEST_BOOT_DRAFT_CLI=pi（启动演示草稿改用 Pi；「＋」菜单的默认入口切换归 #105）。不碰真实模型。
import { _electron, expect, test, type ElectronApplication, type Page } from "@playwright/test";
import { mkdirSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { insufficientMetadataEntry, isTitleSummaryRequest, routeByPrompt, startTestGateway, textStream, titleSummaryUnavailable, usableModelEntry, type ChatScript, type GatewayCatalogEntry, type TestGateway } from "@kanban/cli-host/testing";
import { shot, writeArtifact } from "./helpers/acceptance-artifacts";
import { closeApp } from "./helpers/close-app";
import { rmBestEffort } from "./helpers/rm-best-effort";

test.setTimeout(240_000);

const PROJECT_NAME = "kb-pi-model";
/** 验收归档目录（docs/acceptance/pi-model/；默认写 test-results/acceptance/，KANBAN_UPDATE_SCREENSHOTS=1 才写回） */
const ARCHIVE_DIR = resolve(__dirname, "../../../docs/acceptance/pi-model");
/** 本机代理可能失效；Pi 只连本机网关，整机用例一律去掉代理变量 */
const PROXY_VARS = ["HTTPS_PROXY", "HTTP_PROXY", "ALL_PROXY", "https_proxy", "http_proxy", "all_proxy"];

/** 示例数据对齐原型（名称 + 完整 ID；值全为合成） */
const LUNA: GatewayCatalogEntry = { ...usableModelEntry("openai/gpt-6-luna"), display_name: "GPT-6 Luna" };
const SONNET: GatewayCatalogEntry = { ...usableModelEntry("anthropic/claude-sonnet-4-6"), display_name: "Claude Sonnet" };
const MODEL_C: GatewayCatalogEntry = { ...usableModelEntry("fake/model-c"), display_name: "Model C" };
const LUNA_ID = "openai/gpt-6-luna";
const SONNET_ID = "anthropic/claude-sonnet-4-6";
const MODEL_C_ID = "fake/model-c";

type Bridge = { invoke: (req: unknown) => Promise<Record<string, unknown>> };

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

/** 夹具：隔离 userData + 伪 git 项目目录（Pi 草稿与会话的 cwd） */
function makeFixture(): { userData: string; repoDir: string; repoRoot: string } {
  const userData = mkdtempSync(join(tmpdir(), "kb-pimodel-user-"));
  const repoRoot = mkdtempSync(join(tmpdir(), "kb-pimodel-repo-"));
  const repoDir = join(repoRoot, PROJECT_NAME);
  mkdirSync(join(repoDir, ".git"), { recursive: true });
  return { userData, repoDir, repoRoot };
}

const chip = (win: Page) => win.getByTestId("pi-model-chip");
const statusRow = (win: Page) => win.getByTestId("pi-model-status");
const panel = (win: Page) => win.getByRole("listbox", { name: "Magpie 模型" });
const textarea = (win: Page) => win.getByPlaceholder("输入消息，/ 开头触发 Skill…");
const sendButton = (win: Page) => win.getByRole("button", { name: "发送 ➤" });
const retryButton = (win: Page) => win.getByRole("button", { name: "重试", exact: true });

/** 当前焦点元素上的 data-testid 或文本（键盘回焦断言用） */
function focusMarker(win: Page): Promise<string | null> {
  return win.evaluate(() => {
    const el = document.activeElement;
    return el ? (el.getAttribute("data-testid") ?? el.textContent) : null;
  });
}

/** 网关收到的对话回合请求里的 model（按到达顺序；#104 起的标题摘要请求是另一类，本 spec 让它失败且不计入——标题保持派生标题供定位） */
function chatModels(gw: TestGateway): Array<string | null> {
  return gw.requests().filter((r) => r.path === "/v1/chat/completions" && !isTitleSummaryRequest(r)).map((r) => r.model);
}

/** 发送一条消息并等到回复出现 */
async function sendAndWaitReply(win: Page, text: string, reply: string): Promise<void> {
  await textarea(win).fill(text);
  await sendButton(win).click();
  await expect(win.getByText(reply)).toBeVisible({ timeout: 30_000 });
}

test("① 草稿 → 模型面板（ArrowDown 打开聚焦首项 / Esc 回焦）→ 手选后可发送；首条请求用所选完整 ID", async () => {
  const { userData, repoDir, repoRoot } = makeFixture();
  const chat: ChatScript = routeByPrompt({ title: titleSummaryUnavailable(), chat: textStream(["来自 ", "测试网关的回复。"]) });
  const gw = await startTestGateway({ catalog: [LUNA, SONNET], chat });
  const { app, win } = await launch(userData, { KANBAN_TEST_BOOT_DRAFT_CLI: "pi", KANBAN_FAKE_DEMO_CWD: repoDir, KANBAN_TEST_GATEWAY_URL: gw.baseUrl });
  try {
    // 草稿刚打开（原型 F1）：chip「选择模型」、没有状态行、发送禁用；输入文字后仍未选模型 → 仍禁发
    await expect(chip(win)).toHaveText(/选择模型/, { timeout: 20_000 });
    await expect(statusRow(win)).toHaveCount(0);
    await textarea(win).fill("你好");
    await expect(sendButton(win)).toBeDisabled();
    // 目录就绪前面板打不开（chip 标 aria-disabled）；等到目录就绪
    await expect(chip(win)).not.toHaveAttribute("aria-disabled", "true", { timeout: 30_000 });
    await shot(win, ARCHIVE_DIR, "pi-model-draft-new.png"); // 原型 F1：草稿未选模型

    // 键盘（原型 §6）：ArrowDown 打开面板并把焦点移到首个可用选项；面板内 Esc 关闭并把焦点还给 chip
    await chip(win).focus();
    await win.keyboard.press("ArrowDown");
    await expect(panel(win)).toBeVisible();
    const firstOption = win.getByRole("option").first();
    await expect(firstOption).toContainText("GPT-6 Luna");
    await expect(firstOption).toContainText(LUNA_ID); // 选项两行：名称 + 完整 ID
    await expect.poll(() => focusMarker(win)).toContain("GPT-6 Luna");
    await shot(win, ARCHIVE_DIR, "pi-model-panel-open.png"); // 原型 F2：面板向上弹出，首项聚焦
    await win.keyboard.press("Escape");
    await expect(panel(win)).toHaveCount(0);
    await expect.poll(() => focusMarker(win)).toBe("pi-model-chip");

    // 手选另一个模型 → chip 显示名称、可发送
    await chip(win).click();
    await win.getByRole("option", { name: /Claude Sonnet/ }).click();
    await expect(chip(win)).toHaveText(/Claude Sonnet/);
    await expect(sendButton(win)).toBeEnabled();
    await shot(win, ARCHIVE_DIR, "pi-model-draft-ready.png");

    // 发送：请求体里的 model 恰为所选完整 ID（不按斜杠或同名后缀猜测来源）
    await sendButton(win).click();
    await expect(win.getByText("来自 测试网关的回复。")).toBeVisible({ timeout: 30_000 });
    expect(chatModels(gw)).toEqual([SONNET_ID]);
    await expect(chip(win)).toHaveText(/Claude Sonnet/);
    writeArtifact(ARCHIVE_DIR, "pi-model-draft-send.json", JSON.stringify({ catalog: [LUNA_ID, SONNET_ID], selected: SONNET_ID, chatRequestModels: chatModels(gw) }, null, 2));
  } finally {
    await closeApp(app).catch(() => undefined);
    await gw.close().catch(() => undefined);
    await rmBestEffort(repoRoot);
    await rmBestEffort(userData);
  }
});

test("② 网关未启动 → 目录为空 → 模型资料不足：三种状态行各一张截图，输入框保留已输入文本；重试恢复后状态行消失、不替用户选模型、草稿未发", async () => {
  const { userData, repoDir, repoRoot } = makeFixture();
  // 先起再关：拿到一个确定没有服务在听的网关地址（之后在同一地址重启）
  const probe = await startTestGateway();
  const port = probe.port;
  const baseUrl = probe.baseUrl;
  await probe.close();
  const { app, win } = await launch(userData, { KANBAN_TEST_BOOT_DRAFT_CLI: "pi", KANBAN_FAKE_DEMO_CWD: repoDir, KANBAN_TEST_GATEWAY_URL: baseUrl });
  let gw: TestGateway | null = null;
  try {
    // F9 网关未启动：原因 + 重试；已输入的草稿保留；发送禁用
    await expect(statusRow(win)).toContainText("无法连接 Magpie。请启动 Magpie 后重试。", { timeout: 20_000 });
    await expect(chip(win)).toHaveText(/选择模型/);
    await textarea(win).fill("还没发出去的草稿");
    await expect(sendButton(win)).toBeDisabled();
    await shot(win, ARCHIVE_DIR, "pi-model-offline.png");

    // 网关在同一地址启动，但目录为空（F10）：点重试 → 原因换成「暂无可用模型」，草稿保留
    gw = await startTestGateway({ port, catalog: [], chat: textStream(["不应到达"]) });
    await retryButton(win).click();
    await expect(statusRow(win)).toContainText("Magpie 暂无可用模型。请在 Magpie 配好模型后重试。", { timeout: 20_000 });
    await expect(textarea(win)).toHaveValue("还没发出去的草稿");
    await expect(sendButton(win)).toBeDisabled();
    await shot(win, ARCHIVE_DIR, "pi-model-empty-catalog.png");

    // 目录里只有资料不足的条目：原因逐项可定位（缺哪项资料）；没有可选模型，面板打不开（chip 标记不可用，强制点击也不展开）
    gw.setCatalog([insufficientMetadataEntry("fake/thin")]);
    await retryButton(win).click();
    await expect(statusRow(win)).toContainText("fake/thin", { timeout: 20_000 });
    await expect(statusRow(win)).toContainText("上下文窗口未知");
    await expect(textarea(win)).toHaveValue("还没发出去的草稿");
    await expect(sendButton(win)).toBeDisabled();
    await expect(chip(win)).toHaveAttribute("aria-disabled", "true");
    await chip(win).click({ force: true });
    await expect(panel(win)).toHaveCount(0);
    await shot(win, ARCHIVE_DIR, "pi-model-insufficient-metadata.png");

    // F12 重试后恢复：状态行消失、不替用户选模型（chip 仍是「选择模型」）、草稿未发（网关零对话请求、侧栏无会话）
    gw.setCatalog([LUNA, SONNET]);
    await retryButton(win).click();
    await expect(statusRow(win)).toHaveCount(0, { timeout: 20_000 });
    await expect(chip(win)).toHaveText(/选择模型/);
    await expect(textarea(win)).toHaveValue("还没发出去的草稿");
    await expect(sendButton(win)).toBeDisabled(); // 没有自动选模型，所以仍不能发
    expect(chatModels(gw)).toEqual([]);
    await expect(win.locator("aside").getByText("暂无会话")).toBeVisible();
    await shot(win, ARCHIVE_DIR, "pi-model-retry-recovered.png");
    writeArtifact(ARCHIVE_DIR, "pi-model-states.json", JSON.stringify({ states: ["gateway-not-running", "catalog-empty", "insufficient-metadata", "recovered"], draftRetained: true, chatRequestModels: chatModels(gw) }, null, 2));
  } finally {
    await closeApp(app).catch(() => undefined);
    await gw?.close().catch(() => undefined);
    await rmBestEffort(repoRoot);
    await rmBestEffort(userData);
  }
});

test("③ 所选模型被移除：chip「（已移除）」、原因行、禁发、面板不列该模型；目录恢复后重试 → 状态行消失、模型未变、草稿未发", async () => {
  const { userData, repoDir, repoRoot } = makeFixture();
  const gw = await startTestGateway({ catalog: [LUNA, SONNET], chat: textStream(["不应到达"]) });
  const { app, win } = await launch(userData, { KANBAN_TEST_BOOT_DRAFT_CLI: "pi", KANBAN_FAKE_DEMO_CWD: repoDir, KANBAN_TEST_GATEWAY_URL: gw.baseUrl });
  try {
    await chip(win).click({ timeout: 20_000 });
    await win.getByRole("option", { name: /GPT-6 Luna/ }).click();
    await textarea(win).fill("写给 GPT-6 的话");
    await expect(sendButton(win)).toBeEnabled();

    // 目录刷新后原选择不在目录 = 已移除（裁决 E）：打开面板即刷新
    gw.setCatalog([SONNET]);
    await chip(win).click();
    await expect(chip(win)).toHaveText(/GPT-6 Luna（已移除）/, { timeout: 20_000 });
    await expect(statusRow(win)).toContainText("当前模型已从 Magpie 目录移除。请选择另一个模型，或恢复原模型后重试。");
    await expect(sendButton(win)).toBeDisabled();
    await expect(panel(win)).toBeVisible();
    await expect(win.getByRole("option")).toHaveCount(1); // 面板里不列被移除项
    await expect(win.getByRole("option").first()).toContainText("Claude Sonnet");
    await win.keyboard.press("Escape");
    await expect(textarea(win)).toHaveValue("写给 GPT-6 的话");
    await shot(win, ARCHIVE_DIR, "pi-model-removed.png");

    // 原模型恢复后重试：状态行消失、模型未变（没有换成别的模型）、草稿仍未发出
    gw.setCatalog([LUNA, SONNET]);
    await retryButton(win).click();
    await expect(statusRow(win)).toHaveCount(0, { timeout: 20_000 });
    await expect(chip(win)).toHaveText(/GPT-6 Luna/);
    await expect(chip(win)).not.toContainText("已移除");
    await expect(textarea(win)).toHaveValue("写给 GPT-6 的话");
    await expect(sendButton(win)).toBeEnabled();
    expect(chatModels(gw)).toEqual([]);
  } finally {
    await closeApp(app).catch(() => undefined);
    await gw.close().catch(() => undefined);
    await rmBestEffort(repoRoot);
    await rmBestEffort(userData);
  }
});

test("④ 两条会话各自模型独立，切换后下一轮请求用新的完整 ID；重启后选择原样恢复；所选模型不在目录时断开的会话可重选并恢复", async () => {
  const { userData, repoDir, repoRoot } = makeFixture();
  // 标题摘要请求一律失败：本 spec 按首条消息派生的标题（甲的第一条 / 乙的第一条）定位会话行，标题不被摘要改写
  const chat: ChatScript = routeByPrompt({ title: titleSummaryUnavailable(), chat: textStream(["收到。"]) });
  const gw = await startTestGateway({ catalog: [LUNA, SONNET, MODEL_C], chat });
  const first = await launch(userData, { KANBAN_TEST_PICK_DIRECTORY: repoDir, KANBAN_TEST_GATEWAY_URL: gw.baseUrl });
  let second: ElectronApplication | null = null;
  try {
    await first.win.getByRole("button", { name: "＋ 注册", exact: true }).click();
    await expect(first.win.locator("aside").getByText(PROJECT_NAME, { exact: true })).toBeVisible({ timeout: 20_000 });
    // 经现有聊天 IPC 的隔离入口创建两条 Pi 会话（各带显式标题；首条消息派生标题在发送后才覆盖）
    await first.win.evaluate(
      async ({ cwd, models }) => {
        const api = (window as unknown as { api?: Bridge }).api;
        if (!api) throw new Error("window.api 不可用");
        const list = await api.invoke({ channel: "project:list" });
        const project = (list.projects as Array<{ id: string }> | undefined)?.[0];
        for (const [title, model] of [["会话甲", models[0]], ["会话乙", models[1]]] as const) {
          const r = await api.invoke({ channel: "session:create", cli: "pi", cwd, projectId: project?.id, model, permMode: "ask", title });
          if (!r.ok) throw new Error(`session:create 失败：${JSON.stringify(r.error)}`);
        }
      },
      { cwd: repoDir, models: [LUNA_ID, SONNET_ID] },
    );
    await first.win.reload();
    const win = first.win;

    // 会话甲：chip 是自己的模型；切换到 Model C 后下一轮请求用新的完整 ID
    await win.locator("aside").getByText("会话甲", { exact: true }).click({ timeout: 20_000 });
    await expect(chip(win)).toHaveText(/GPT-6 Luna/, { timeout: 20_000 });
    await chip(win).click();
    await win.getByRole("option", { name: /Model C/ }).click();
    await expect(chip(win)).toHaveText(/Model C/);
    await sendAndWaitReply(win, "甲的第一条", "收到。");
    expect(chatModels(gw).at(-1)).toBe(MODEL_C_ID);

    // 会话乙：不受甲的切换影响，仍是自己的模型
    await win.locator("aside").getByText("会话乙", { exact: true }).click();
    await expect(chip(win)).toHaveText(/Claude Sonnet/);
    await sendAndWaitReply(win, "乙的第一条", "收到。");
    expect(chatModels(gw)).toEqual([MODEL_C_ID, SONNET_ID]);
    await closeApp(first.app, { requireCleanExit: true });

    // 重启：目录里甲所选的 Model C 已被移除；两条会话的选择都原样恢复（甲 → 标「已移除」并给出原因；乙 → 仍是自己的模型）
    gw.setCatalog([SONNET]);
    const reopened = await launch(userData, { KANBAN_TEST_GATEWAY_URL: gw.baseUrl });
    second = reopened.app;
    const win2 = reopened.win;
    await win2.locator("aside").getByText("甲的第一条", { exact: true }).click({ timeout: 20_000 });
    // 重启后本进程没见过该模型的名称：chip 用完整 ID 标「已移除」（名称只在进程内记忆），仍然可定位
    await expect(chip(win2)).toHaveText(new RegExp(`(${MODEL_C_ID.replace("/", "\\/")})（已移除）`), { timeout: 20_000 });
    await expect(statusRow(win2)).toContainText("当前模型已从 Magpie 目录移除");
    await shot(win2, ARCHIVE_DIR, "pi-model-restarted-removed.png");

    // 断开的会话重选 → 恢复 → 下一轮请求用新的选择
    await chip(win2).click();
    await win2.getByRole("option", { name: /Claude Sonnet/ }).click();
    await expect(chip(win2)).toHaveText(/^Claude Sonnet ▾$/);
    await expect(statusRow(win2)).toHaveCount(0);
    await win2.getByRole("button", { name: "恢复会话" }).click();
    await expect(win2.getByRole("button", { name: "恢复会话" })).toHaveCount(0, { timeout: 60_000 });
    await sendAndWaitReply(win2, "甲的第二条", "收到。");
    expect(chatModels(gw).at(-1)).toBe(SONNET_ID);

    await win2.locator("aside").getByText("乙的第一条", { exact: true }).click();
    await expect(chip(win2)).toHaveText(/Claude Sonnet/); // 乙的选择原样恢复，未被改动
    writeArtifact(
      ARCHIVE_DIR,
      "pi-model-sessions.json",
      JSON.stringify({ sessionA: { initial: LUNA_ID, switchedTo: MODEL_C_ID, afterRestart: "removed → re-selected " + SONNET_ID }, sessionB: SONNET_ID, chatRequestModels: chatModels(gw) }, null, 2),
    );
  } finally {
    if (second) await closeApp(second).catch(() => undefined);
    await closeApp(first.app).catch(() => undefined);
    await gw.close().catch(() => undefined);
    await rmBestEffort(repoRoot);
    await rmBestEffort(userData);
  }
});

// 用途：Pi 会话 Skill 驱动需求阶段的整机验收（#103，C 类；US10 / US11、ID04、TD04 与原型 F4–F8b）—— 开发态构建 + 测试进程内启动的可控本机测试网关：
// ① 菜单路径：输入区 / → Skill 菜单（F4）→ 键盘（Esc / 方向键 / Enter）选中 → 识别提示（F5）→ 发送 → 时间线回执（F7）→「查看已建需求」→
//    需求卡（F8）→「返回发起会话」回到发起会话（F8b）；网关侧核对 Pi 收到的是展开后的 skill 块；
// ② 手输等价（F6）：整句手输 /design-feature … → 同样的识别提示、同样的展开结果与回执，不重复建卡；未匹配的 /foo 原样送达且没有回执。
// Skill 夹具全部建在临时目录（项目 .agents/skills + 经 KANBAN_TEST_SKILLS_HOME 指向临时目录的用户级目录）；不读本机真实 ~/.agents/skills，不碰真实模型。
// Pi 草稿在「＋」菜单隐藏（#105 才切入口）：Pi 会话经现有聊天 IPC 的隔离入口创建，再重载页面后从侧栏打开。
import { _electron, expect, test, type ElectronApplication, type Page } from "@playwright/test";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { isTitleSummaryRequest, routeByPrompt, startTestGateway, textStream, titleSummaryUnavailable, usableModelEntry, type GatewayRequest, type TestGateway } from "@kanban/cli-host/testing";
import { shot, writeArtifact } from "./helpers/acceptance-artifacts";
import { closeApp } from "./helpers/close-app";
import { rmBestEffort } from "./helpers/rm-best-effort";

test.setTimeout(180_000);

const PROJECT_NAME = "kb-pi-skill";
/** 验收归档目录（docs/acceptance/pi-skill/；默认写 test-results/acceptance/，KANBAN_UPDATE_SCREENSHOTS=1 才写回） */
const ARCHIVE_DIR = resolve(__dirname, "../../../docs/acceptance/pi-skill");
/** 本机代理可能失效；Pi 只连本机网关，整机用例一律去掉代理变量 */
const PROXY_VARS = ["HTTPS_PROXY", "HTTP_PROXY", "ALL_PROXY", "https_proxy", "http_proxy", "all_proxy"];
const PLACEHOLDER = "输入消息，/ 开头触发 Skill…";
const REPLY = "已按 design-feature 的流程完成设计。";

type Bridge = {
  invoke: (req: unknown) => Promise<Record<string, unknown>>;
};

/** 写一份 SKILL.md */
function writeSkill(dir: string, name: string, extra = ""): void {
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "SKILL.md"), `---\nname: ${name}\ndescription: ${name} 的说明\n${extra}---\n\n# ${name}\n\n按 ${name} 的流程执行，引用文件相对本目录解析。\n`, "utf8");
}

/** 夹具：隔离 userData + 带 .git 与项目级 Skill 的仓库目录 + 作为用户级目录定位根的假 home */
function makeFixture(): { userData: string; repoDir: string; repoRoot: string; home: string } {
  const userData = mkdtempSync(join(tmpdir(), "kb-piskill-user-"));
  const repoRoot = mkdtempSync(join(tmpdir(), "kb-piskill-repo-"));
  const home = mkdtempSync(join(tmpdir(), "kb-piskill-home-"));
  const repoDir = join(repoRoot, PROJECT_NAME);
  mkdirSync(join(repoDir, ".git"), { recursive: true });
  writeSkill(join(repoDir, ".agents", "skills", "design-feature"), "design-feature");
  writeSkill(join(repoDir, ".agents", "skills", "pr"), "pr");
  // 用户级：与项目级同名的 design-feature（应被项目级压过）+ 只在用户级有的 retro
  writeSkill(join(home, ".agents", "skills", "design-feature"), "design-feature");
  writeSkill(join(home, ".agents", "skills", "retro"), "retro");
  return { userData, repoDir, repoRoot, home };
}

/** 启动应用（开发态构建；userData 隔离；三原生 CLI 回落 Fake） */
async function launch(userData: string, repoDir: string, home: string, gatewayUrl: string): Promise<{ app: ElectronApplication; win: Page }> {
  const base: Record<string, string> = {};
  for (const [name, value] of Object.entries(process.env)) {
    if (value !== undefined && !PROXY_VARS.includes(name)) base[name] = value;
  }
  const app = await _electron.launch({
    args: [join(__dirname, "..")],
    env: {
      ...base,
      KANBAN_USER_DATA: userData,
      KANBAN_DISABLE_CODEX: "1",
      KANBAN_DISABLE_CLAUDE: "1",
      KANBAN_DISABLE_OPENCODE: "1",
      KANBAN_TEST_PICK_DIRECTORY: repoDir,
      KANBAN_TEST_GATEWAY_URL: gatewayUrl,
      KANBAN_TEST_SKILLS_HOME: home,
    },
  });
  const win = await app.firstWindow();
  return { app, win };
}

/** 注册项目（经真实对话框入口，KANBAN_TEST_PICK_DIRECTORY 固定选择结果） */
async function registerProject(win: Page): Promise<void> {
  await win.getByRole("button", { name: "＋ 注册", exact: true }).click();
  await expect(win.locator("aside").getByText(PROJECT_NAME, { exact: true })).toBeVisible({ timeout: 20_000 });
}

/** 经隔离入口创建 Pi 会话（不带首条消息），随后重载页面让侧栏列出它并打开 */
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
    { cwd: repoDir, model: "fake/model-a" },
  );
  await win.reload();
  await win.locator("aside").getByText("新会话 · Pi", { exact: true }).click({ timeout: 20_000 });
  await expect(win.getByPlaceholder(PLACEHOLDER)).toBeVisible({ timeout: 10_000 });
  return sessionId;
}

/** 网关收到的对话回合请求（#104 起会话首轮后还会发标题摘要请求：本 spec 让它一律失败且不计入——标题保持派生标题） */
function chatRequests(gw: TestGateway): GatewayRequest[] {
  return gw.requests().filter((r) => r.path === "/v1/chat/completions" && !isTitleSummaryRequest(r));
}

/** 一次对话请求里最后一条 user 消息的文本 */
function lastUserText(request: GatewayRequest): string {
  const messages = (request.body as { messages?: Array<{ role: string; content: unknown }> }).messages ?? [];
  const user = [...messages].reverse().find((m) => m.role === "user");
  const content = user?.content;
  if (typeof content === "string") return content;
  return Array.isArray(content) ? content.map((b) => (b as { text?: string }).text ?? "").join("") : "";
}

/** 等到会话回到空闲（状态徽标） */
async function waitIdle(win: Page): Promise<void> {
  await expect(win.getByText("空闲", { exact: true }).first()).toBeVisible({ timeout: 30_000 });
}

test("① 菜单路径：/ → Skill 菜单 → 键盘选中 → 识别提示 → 发送 → 时间线回执 → 查看已建需求 → 需求卡 → 返回发起会话", async () => {
  const { userData, repoDir, repoRoot, home } = makeFixture();
  const gw = await startTestGateway({ catalog: [usableModelEntry()], chat: routeByPrompt({ title: titleSummaryUnavailable(), chat: textStream([REPLY]) }) });
  const { app, win } = await launch(userData, repoDir, home, gw.baseUrl);
  try {
    await registerProject(win);
    await createPiSession(win, repoDir);
    const box = win.getByPlaceholder(PLACEHOLDER);
    const menu = win.getByTestId("slash-menu");
    await box.click();

    // F4：输入 / → 菜单列出 Skill（Skill 分组、名称序、SKILL.md 相对路径副行）；同名的 design-feature 只出现一次且是项目那一份
    await box.pressSequentially("/");
    await expect(menu).toBeVisible({ timeout: 10_000 });
    await expect(menu.getByTestId("slash-menu-group")).toHaveText(["Skill"]);
    const items = menu.getByTestId("slash-menu-item");
    await expect(items).toHaveCount(3); // 项目级 design-feature 压过用户级同名；另有项目级 pr 与用户级 retro
    await expect(items.nth(0)).toContainText("/design-feature");
    await expect(items.nth(0)).toContainText(".agents/skills/design-feature/SKILL.md");
    await expect(items.nth(1)).toContainText("/pr");
    await expect(items.nth(2)).toContainText("/retro");
    await expect(items.nth(2)).toContainText(".agents/skills/retro/SKILL.md");
    await shot(win, ARCHIVE_DIR, "pi-skill-f4-slash-menu.png");

    // 键盘：Esc 关闭且同 token 不重弹；token 改变后复弹并过滤；方向键在高亮项上循环；Enter 接受
    await box.press("Escape");
    await expect(menu).toBeHidden();
    await box.press("ArrowDown");
    await expect(menu).toBeHidden();
    await box.fill("");
    await box.pressSequentially("/desi");
    await expect(menu).toBeVisible({ timeout: 10_000 });
    await expect(menu.getByTestId("slash-menu-item")).toHaveCount(1);
    await box.press("ArrowDown");
    await box.press("ArrowUp");
    await expect(menu.getByTestId("slash-menu-item").first()).toHaveAttribute("aria-selected", "true");
    await box.press("Enter");
    await expect(box).toHaveValue("/design-feature ");
    await expect(menu).toBeHidden();

    // F5：识别提示（菜单置入 /name␠ 即出现）
    const note = win.getByTestId("skill-recognition-note");
    await expect(note).toHaveText("已识别 design-feature，发送后等待运行时确认。");
    await box.pressSequentially("做登录页");
    await expect(note).toHaveText("已识别 design-feature，发送后等待运行时确认。");
    await shot(win, ARCHIVE_DIR, "pi-skill-f5-recognized.png");

    // 发送 → 回复 → 回合完成
    await win.getByRole("button", { name: "发送 ➤" }).click();
    await expect(win.getByText(REPLY)).toBeVisible({ timeout: 30_000 });
    await waitIdle(win);
    await expect(box).toHaveValue("");

    // Pi 侧收到的是展开后的 skill 块（项目目录的 SKILL.md）+ 实参；用户写的 /name 形态不出现在发给模型的文本里
    const requests = chatRequests(gw);
    expect(requests).toHaveLength(1);
    const skillFile = join(repoDir, ".agents", "skills", "design-feature", "SKILL.md");
    const sent = lastUserText(requests[0]);
    expect(sent.startsWith(`<skill name="design-feature" location="${skillFile}">\n`)).toBe(true);
    expect(sent).toContain("按 design-feature 的流程执行");
    expect(sent.endsWith("</skill>\n\n做登录页")).toBe(true);

    // F7：时间线回执 +「查看已建需求」（建卡后看板再水化即出现）
    const receipt = win.getByTestId("skill-receipt");
    await expect(receipt).toContainText("运行时已确认使用 design-feature");
    const open = receipt.getByTestId("skill-receipt-open-requirement");
    await expect(open).toBeVisible({ timeout: 10_000 });
    await shot(win, ARCHIVE_DIR, "pi-skill-f7-receipt.png");

    // F8：查看已建需求 → 看板 Design 列的 verified 卡，带「返回发起会话」；详情面板打开，关联区标出发起会话
    await open.click();
    await expect(win.getByTestId("kanban-board")).toBeVisible();
    const designCol = win.getByTestId("kanban-col-Design");
    const card = designCol.getByTestId("requirement-card");
    await expect(card).toHaveCount(1);
    await expect(card).toContainText("待命名需求");
    await expect(card.getByTestId("verified-badge")).toBeVisible();
    await expect(card).toContainText("design-feature · Pi");
    await expect(card.getByTestId("card-jump-origin")).toHaveText("↩ 返回发起会话");
    const detail = win.getByTestId("detail-panel");
    await expect(detail).toBeVisible();
    await expect(detail.getByTestId("detail-title-input")).toHaveValue("待命名需求");
    await expect(detail.getByTestId("related-origin-badge")).toHaveText("发起会话");
    await expect(detail).toContainText("当前依据：design-feature · Pi · verified ·");
    await shot(win, ARCHIVE_DIR, "pi-skill-f8-card.png");

    // 业务存储读回（经真实 IPC）：一条 verified 证据、发起会话 = 这条会话
    const board = await win.evaluate(async () => {
      const api = (window as unknown as { api?: Bridge }).api;
      const r = await api!.invoke({ channel: "kanban:list" });
      return r as { requirements?: Array<Record<string, unknown>>; sessionToReq?: Record<string, string> };
    });
    expect(board.requirements).toHaveLength(1);
    expect(board.requirements?.[0]).toMatchObject({ id: "REQ-001", stage: "Design", uncertain: false });
    expect((board.requirements?.[0].stageBasis as Record<string, unknown>) ?? {}).toMatchObject({ kind: "skill", skill: "design-feature", cli: "pi", evidenceLevel: "verified" });
    const originSessionId = String(board.requirements?.[0].originSessionId);
    expect(board.sessionToReq).toEqual({ [originSessionId]: "REQ-001" });

    // F8b：返回发起会话 → 回到聊天视图并选中发起会话
    await detail.getByTestId("detail-jump-origin").click();
    await expect(win.getByTestId("kanban-board")).toBeHidden();
    await expect(box).toBeVisible();
    const activeRow = win.locator("aside").locator('[data-testid="session-row"][data-active="true"]');
    await expect(activeRow).toHaveCount(1);
    await expect(activeRow).toContainText("design-feature"); // 标题 = 首条消息（/design-feature 做登录页）
    await shot(win, ARCHIVE_DIR, "pi-skill-f8b-back-to-session.png");
    writeArtifact(
      ARCHIVE_DIR,
      "pi-skill-menu-path.json",
      JSON.stringify(
        {
          runtime: "开发态构建（electron-vite out/）+ 进程内可控本机测试网关",
          skills: { project: [".agents/skills/design-feature", ".agents/skills/pr"], user: [".agents/skills/design-feature（同名，被项目级压过）", ".agents/skills/retro"] },
          chatRequests: chatRequests(gw).length,
          sentToModel: { skillBlockLocation: skillFile, args: "做登录页" },
          board: { requirements: board.requirements, sessionToReq: board.sessionToReq },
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
    await rmBestEffort(home);
  }
});

test("② 手输等价：整句手输 /design-feature … → 同样的识别提示、同样的展开结果与回执，不重复建卡；未匹配的 /foo 原样送达且没有回执", async () => {
  const { userData, repoDir, repoRoot, home } = makeFixture();
  const gw = await startTestGateway({ catalog: [usableModelEntry()], chat: routeByPrompt({ title: titleSummaryUnavailable(), chat: textStream([REPLY]) }) });
  const { app, win } = await launch(userData, repoDir, home, gw.baseUrl);
  try {
    await registerProject(win);
    await createPiSession(win, repoDir);
    const box = win.getByPlaceholder(PLACEHOLDER);

    // F6：手输整句 → 识别提示（与菜单选中同一条识别）
    await box.fill("/design-feature 手输路径");
    const note = win.getByTestId("skill-recognition-note");
    await expect(note).toHaveText("已识别 design-feature，发送后等待运行时确认。");
    await shot(win, ARCHIVE_DIR, "pi-skill-f6-typed.png");
    await win.getByRole("button", { name: "发送 ➤" }).click();
    await expect(win.getByText(REPLY)).toBeVisible({ timeout: 30_000 });
    await waitIdle(win);
    await expect(win.getByTestId("skill-receipt")).toContainText("运行时已确认使用 design-feature");
    // 展开结果与菜单路径同形：同一个 skill 块（项目目录的 SKILL.md）+ 实参
    const first = lastUserText(chatRequests(gw)[0]);
    expect(first.startsWith(`<skill name="design-feature" location="${join(repoDir, ".agents", "skills", "design-feature", "SKILL.md")}">\n`)).toBe(true);
    expect(first.endsWith("</skill>\n\n手输路径")).toBe(true);

    // 未匹配的 /foo：原样送达（不被改写、不拦截），没有回执、不建卡
    await box.fill("/foo 随便说说");
    await expect(note).toHaveCount(0);
    await win.getByRole("button", { name: "发送 ➤" }).click();
    await expect(win.getByText(REPLY).nth(1)).toBeVisible({ timeout: 30_000 });
    await waitIdle(win);
    expect(lastUserText(chatRequests(gw)[1])).toBe("/foo 随便说说");
    await expect(win.getByTestId("skill-receipt")).toHaveCount(1);

    // 再次调用 design-feature：同一会话已关联该需求 → 不重复建卡，依据更新为这次调用
    await box.fill("/design-feature 再做一次");
    await win.getByRole("button", { name: "发送 ➤" }).click();
    await expect(win.getByText(REPLY).nth(2)).toBeVisible({ timeout: 30_000 });
    await waitIdle(win);
    await expect(win.getByTestId("skill-receipt")).toHaveCount(2);
    const board = await win.evaluate(async () => {
      const api = (window as unknown as { api?: Bridge }).api;
      return (await api!.invoke({ channel: "kanban:list" })) as { requirements?: Array<Record<string, unknown>> };
    });
    expect(board.requirements).toHaveLength(1);
    expect(chatRequests(gw)).toHaveLength(3);
    writeArtifact(
      ARCHIVE_DIR,
      "pi-skill-typed-path.json",
      JSON.stringify(
        {
          runtime: "开发态构建（electron-vite out/）+ 进程内可控本机测试网关",
          chatRequests: chatRequests(gw).map((r) => ({ model: r.model, lastUserTextPrefix: lastUserText(r).slice(0, 40) })),
          requirementsAfterTypedAndUnmatched: board.requirements?.length,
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
    await rmBestEffort(home);
  }
});

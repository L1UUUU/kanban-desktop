// 用途：需求经验提取与标题摘要走 Magpie 的整机验收（#104，C 类；US12 / US13、ID06、ADR 0003）—— 开发态构建 + 测试进程内启动的可控本机测试网关：
// ① 需求详情手动「提取需求经验」→ 四步进度 → 候选出现 → 接受 / 编辑 / 忽略 → 业务存储读回；
// ② 新会话首轮后标题摘要生效（成功更新派生标题 / 摘要失败沿用派生标题 / 摘要进行中手动重命名 → 手动标题优先）；
// ③ 取消一批提取后的迟到结果被忽略（终态 cancelled、无候选与总结）。
// Pi 会话经现有聊天 IPC 的隔离入口创建（需求卡入口 = session:create + requirementId + firstMessage），界面沿用现有需求详情与审核入口。
// 网关脚本按用途分流（routeByPrompt）：标题摘要与经验提取各是一类无工具的一次性请求，与普通对话回合区分。不碰真实模型。
import { _electron, expect, test, type ElectronApplication, type Locator, type Page } from "@playwright/test";
import { mkdirSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { DEFAULT_MODEL_ID, hangUntilReleased, isTitleSummaryRequest, lastUserText, routeByPrompt, startTestGateway, textStream, usableModelEntry, type GatewayRequest, type TestGateway } from "@kanban/cli-host/testing";
import { shot, writeArtifact } from "./helpers/acceptance-artifacts";
import { closeApp } from "./helpers/close-app";
import { rmBestEffort } from "./helpers/rm-best-effort";

test.setTimeout(180_000);

const PROJECT_NAME = "kb-magpie-one-shot";
/** 验收归档目录（docs/acceptance/magpie-one-shot/；默认写 test-results/acceptance/，KANBAN_UPDATE_SCREENSHOTS=1 才写回） */
const ARCHIVE_DIR = resolve(__dirname, "../../../docs/acceptance/magpie-one-shot");
/** 本机代理可能失效；Pi 只连本机网关，整机用例一律去掉代理变量 */
const PROXY_VARS = ["HTTPS_PROXY", "HTTP_PROXY", "ALL_PROXY", "https_proxy", "http_proxy", "all_proxy"];

/** 测试网关回给 Pi 会话的助手文本（标题摘要的素材） */
const CHAT_REPLY = "已把构建脚本改为 pnpm --filter，并验证通过。";
/** 模型给经验提取的段输出里三条互不相似的候选（避免跨候选 0.75 去重合并） */
const CLAIMS = ["构建脚本必须走 pnpm 的 filter 过滤", "验证构建命令可用后再提交", "提交前先跑严格 lint"] as const;

type Bridge = {
  invoke: (req: unknown) => Promise<Record<string, unknown>>;
  invokeMemory: (req: unknown) => Promise<Record<string, unknown>>;
};

/** 启动应用（开发态构建；userData 隔离；三原生 CLI 回落 Fake；用户级 Skill 目录指向不存在的路径） */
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

/** 夹具：隔离 userData + 伪 git 项目目录（Pi 会话的 cwd）；noSkillsHome 是一个确定不存在的用户级 Skill 目录 */
function makeFixture(): { userData: string; repoDir: string; repoRoot: string; noSkillsHome: string } {
  const userData = mkdtempSync(join(tmpdir(), "kb-oneshot-user-"));
  const repoRoot = mkdtempSync(join(tmpdir(), "kb-oneshot-repo-"));
  const repoDir = join(repoRoot, PROJECT_NAME);
  mkdirSync(join(repoDir, ".git"), { recursive: true });
  return { userData, repoDir, repoRoot, noSkillsHome: join(repoRoot, "no-skills-home") };
}

/** 经 preload 桥调用 kanban:ipc */
function invoke(win: Page, req: unknown): Promise<Record<string, unknown>> {
  return win.evaluate((request) => (window as unknown as { api?: Bridge }).api!.invoke(request), req);
}

/** 经 preload 桥调用 memory:ipc（业务存储读回） */
function invokeMemory(win: Page, req: unknown): Promise<Record<string, unknown>> {
  return win.evaluate((request) => (window as unknown as { api?: Bridge }).api!.invokeMemory(request), req);
}

/** 注册项目（经真实对话框入口，KANBAN_TEST_PICK_DIRECTORY 固定选择结果） */
async function registerProject(win: Page): Promise<string> {
  await win.getByRole("button", { name: "＋ 注册", exact: true }).click();
  await expect(win.locator("aside").getByText(PROJECT_NAME, { exact: true })).toBeVisible({ timeout: 20_000 });
  const list = await invoke(win, { channel: "project:list" });
  return String((list.projects as Array<{ id: string }>)[0].id);
}

/** 建需求（真实 kanban:ipc 通道） */
async function createRequirement(win: Page, projectId: string, title: string): Promise<string> {
  const r = await invoke(win, { channel: "kanban:create", projectId, title });
  expect(r.ok).toBe(true);
  return String(r.requirementId);
}

/** 需求卡入口创建 Pi 会话（session:create + requirementId + firstMessage：创建后原子关联并发出首条消息） */
async function createPiSession(win: Page, input: { cwd: string; projectId: string; firstMessage: string; requirementId?: string }): Promise<string> {
  const r = await invoke(win, { channel: "session:create", cli: "pi", cwd: input.cwd, projectId: input.projectId, model: DEFAULT_MODEL_ID, permMode: "ask", firstMessage: input.firstMessage, ...(input.requirementId ? { requirementId: input.requirementId } : {}) });
  if (!r.ok) throw new Error(`session:create 失败：${JSON.stringify(r.error)}`);
  if (input.requirementId) expect(r.linked).toBe(true);
  return String(r.sessionId);
}

/** session:list 里的会话行（真实通道读回：标题 / 标题来源 / 状态 / 已选模型） */
async function sessionRow(win: Page, sessionId: string): Promise<Record<string, unknown>> {
  const list = await invoke(win, { channel: "session:list" });
  const row = (list.sessions as Array<Record<string, unknown>>).find((s) => s.id === sessionId);
  if (!row) throw new Error(`session:list 里没有会话 ${sessionId}`);
  return row;
}

/** 轮询到会话行满足条件（回合结束 / 标题摘要生效等经 DB 读回） */
async function waitSessionRow(win: Page, sessionId: string, predicate: (row: Record<string, unknown>) => boolean, what: string): Promise<Record<string, unknown>> {
  const deadline = Date.now() + 30_000;
  for (;;) {
    const row = await sessionRow(win, sessionId);
    if (predicate(row)) return row;
    if (Date.now() > deadline) throw new Error(`等待超时：${what}（最后一次读到 ${JSON.stringify(row)}）`);
    await new Promise((r) => setTimeout(r, 100));
  }
}

/** 看板 → 打开需求详情面板（需求卡在「未开始」列），返回面板定位器 */
async function openRequirementDetail(win: Page, title: string): Promise<Locator> {
  await win.locator("aside").getByText(PROJECT_NAME, { exact: true }).first().click();
  await win.getByTestId("kanban-entry").click();
  const noneCol = win.getByTestId("kanban-col-none");
  await noneCol.getByText(title).click();
  const panel = win.getByTestId("detail-panel");
  await expect(panel.getByTestId("memory-area")).toBeVisible({ timeout: 15_000 });
  return panel;
}

/** 网关收到的经验提取请求 */
function extractionRequests(gw: TestGateway): GatewayRequest[] {
  return gw.requests().filter((r) => r.path === "/v1/chat/completions" && lastUserText(r).includes("需求经验提取器"));
}

/** 网关收到的标题摘要请求 */
function titleRequests(gw: TestGateway): GatewayRequest[] {
  return gw.requests().filter((r) => isTitleSummaryRequest(r));
}

/** 模型给经验提取的段输出（候选来源指向这条会话） */
function segmentJson(sessionIds: string[]): string {
  return JSON.stringify({
    summary: "把构建脚本改为 pnpm --filter，并验证了构建命令可用。",
    candidates: CLAIMS.map((claim) => ({ claim, evidence: "历史中出现 pnpm --filter 与验证通过的助手回答", scope: "构建", sourceSessionIds: sessionIds })),
  });
}

test("① 需求详情手动提取 → 四步进度 → 候选出现 → 接受 / 编辑 / 忽略 → 业务存储读回；提取请求无 tools 且 model = 已选完整 ID", async () => {
  const fixture = makeFixture();
  let sourceIds: string[] = [];
  // 经验提取请求到达网关后挂起（观察「提取中」的进度态与取消入口），release 后回段输出
  const gw = await startTestGateway({
    catalog: [usableModelEntry()],
    chat: routeByPrompt({
      extraction: () => ({ kind: "hang", chunks: [segmentJson(sourceIds)] }),
      title: textStream(["构建脚本", "提速改造"]),
      chat: textStream([CHAT_REPLY]),
    }),
  });
  const { app, win } = await launch(fixture.userData, { KANBAN_TEST_PICK_DIRECTORY: fixture.repoDir, KANBAN_TEST_GATEWAY_URL: gw.baseUrl, KANBAN_TEST_SKILLS_HOME: fixture.noSkillsHome });
  try {
    const projectId = await registerProject(win);
    const requirementId = await createRequirement(win, projectId, "构建提速");
    const sessionId = await createPiSession(win, { cwd: fixture.repoDir, projectId, requirementId, firstMessage: "请优化构建脚本" });
    sourceIds = [sessionId];
    await waitSessionRow(win, sessionId, (row) => row.status === "idle", "首轮结束回到空闲");

    // 现有手动提取入口：需求详情「提取需求经验」
    const panel = await openRequirementDetail(win, "构建提速");
    const extractButton = panel.getByTestId("memory-extract-button");
    await expect(extractButton).toBeEnabled();
    await extractButton.click();

    // 四步进度：读取 / 分段已完成，提取进行中（这次提取请求挂在网关），合并待开始；取消入口在
    await expect(panel.getByTestId("memory-extract-progress")).toBeVisible();
    await expect(panel.getByTestId("memory-step-reading")).toHaveAttribute("data-state", "done");
    await expect(panel.getByTestId("memory-step-chunking")).toHaveAttribute("data-state", "done");
    await expect(panel.getByTestId("memory-step-extracting")).toHaveAttribute("data-state", "run");
    await expect(panel.getByTestId("memory-step-merging")).toHaveAttribute("data-state", "todo");
    await expect(panel.getByTestId("memory-cancel-button")).toBeVisible();
    await expect.poll(() => extractionRequests(gw).length, { timeout: 30_000 }).toBe(1);
    await shot(win, ARCHIVE_DIR, "one-shot-extract-progress.png");

    // 网关放行 → 批次完成卡 + 元信息如实
    gw.release();
    const card = panel.locator('[data-testid="memory-batch-card"][data-status="completed"]');
    await expect(card).toBeVisible({ timeout: 30_000 });
    await expect(card.getByTestId("memory-batch-meta")).toContainText("来源 1 会话 · 缺失 0 · 分段 1 · 模型调用 1 次");
    await expect(panel.getByTestId("memory-extract-progress")).toHaveCount(0);
    // 请求形状：一次无工具请求；model = 这条会话已选的完整 ID；prompt 的历史与来源标签来自 Pi 专用历史
    const request = extractionRequests(gw)[0];
    expect(request.model).toBe(DEFAULT_MODEL_ID);
    expect(request.body).not.toHaveProperty("tools");
    expect(lastUserText(request)).toContain("请优化构建脚本");
    expect(lastUserText(request)).toContain(CHAT_REPLY);
    expect(lastUserText(request)).toContain(`本段来源 Session：${sessionId}（pi）`);

    // 候选三条待审 → 接受 / 编辑后接受 / 忽略（现有审核入口，行为不变）
    const candidate = (claim: string) => panel.locator('[data-testid="memory-candidate"]', { hasText: claim });
    await expect(panel.getByTestId("memory-candidate")).toHaveCount(3);
    await shot(win, ARCHIVE_DIR, "one-shot-extract-candidates.png");
    await candidate(CLAIMS[0]).getByTestId("memory-accept-candidate").click();
    await expect(panel.getByText(/待审核 2（跨批次累计）/)).toBeVisible();
    await candidate(CLAIMS[1]).getByTestId("memory-edit-candidate").click();
    await expect(panel.getByTestId("memory-edit-dialog")).toBeVisible();
    await panel.getByTestId("memory-edit-scope").fill("构建脚本");
    await panel.getByTestId("memory-edit-save").click();
    await expect(panel.getByText(/待审核 1（跨批次累计）/)).toBeVisible(); // 保存成功弹层保持打开（#33 交互口径），以审核生效为成功信号
    await expect(panel.getByTestId("memory-edit-error")).toHaveCount(0);
    await panel.getByTestId("memory-edit-cancel").click();
    await expect(panel.getByTestId("memory-edit-dialog")).toHaveCount(0);
    await candidate(CLAIMS[2]).getByTestId("memory-ignore-candidate").click();
    await expect(panel.getByText(/待审核 0（跨批次累计）/)).toBeVisible();
    await shot(win, ARCHIVE_DIR, "one-shot-extract-reviewed.png");

    // 业务存储读回（真实 memory:ipc 通道）：三条候选各自的终态 + 项目知识 + 总结
    const detail = await invokeMemory(win, { channel: "memory:requirementMemory", requirementId });
    const byClaim = new Map((detail.candidates as Array<{ claim: string; status: string; editedScope: string | null; sourceSessionIds: string[] }>).map((c) => [c.claim, c]));
    expect(byClaim.get(CLAIMS[0])?.status).toBe("accepted");
    expect(byClaim.get(CLAIMS[1])).toMatchObject({ status: "edited", editedScope: "构建脚本" });
    expect(byClaim.get(CLAIMS[2])?.status).toBe("ignored");
    expect([...byClaim.values()].every((c) => JSON.stringify(c.sourceSessionIds) === JSON.stringify([sessionId]))).toBe(true);
    expect((detail.batches as Array<{ status: string; batchId?: string }>).map((b) => b.status)).toEqual(["completed"]);
    expect(String((detail.summary as { content?: string } | null | undefined)?.content)).toContain("把构建脚本改为 pnpm --filter");
    const knowledge = await invokeMemory(win, { channel: "memory:projectMemory", projectId });
    expect((knowledge.knowledge as Array<{ status: string }>).map((k) => k.status).sort()).toEqual(["accepted", "edited"]);

    // 标题摘要：这条会话首轮后标题已被摘要更新（成功 → summarized）
    const row = await waitSessionRow(win, sessionId, (r) => r.titleSource === "summarized", "标题摘要生效");
    expect(row.title).toBe("构建脚本提速改造");

    writeArtifact(
      ARCHIVE_DIR,
      "one-shot-extract.json",
      JSON.stringify(
        {
          runtime: "开发态构建（electron-vite out/）+ 进程内可控本机测试网关",
          extractionRequest: { model: request.model, tools: Object.hasOwn(request.body as object, "tools"), promptHasSourceLabel: true },
          batch: { status: "completed", sourceSessions: 1, missing: 0, chunks: 1, modelCalls: 1 },
          review: Object.fromEntries([...byClaim].map(([claim, c]) => [claim, c.status])),
          knowledge: (knowledge.knowledge as Array<{ status: string }>).map((k) => k.status),
          title: { title: row.title, titleSource: row.titleSource },
        },
        null,
        2,
      ),
    );
  } finally {
    await closeApp(app);
    await gw.close();
    await rmBestEffort(fixture.repoRoot);
    await rmBestEffort(fixture.userData);
  }
});

test("② 新会话首轮后标题摘要生效：成功 → 摘要标题；摘要失败 → 沿用派生标题；摘要进行中手动重命名 → 手动标题优先", async () => {
  const fixture = makeFixture();
  // 标题摘要请求按会话首条消息分流：成功用例回短标题；失败用例回 500；手动标题用例挂起（等用户先重命名再放行）
  const chat = routeByPrompt({
    chat: textStream([CHAT_REPLY]),
    title: (request) => {
      const text = lastUserText(request);
      if (text.includes("摘要成功用例")) return { kind: "text", chunks: ["构建脚本", "提速改造"] };
      if (text.includes("摘要失败用例")) return { kind: "httpError", status: 500, message: "title upstream down" };
      return { kind: "hang", chunks: ["不应生效的摘要标题"] };
    },
  });
  const gw = await startTestGateway({ catalog: [usableModelEntry()], chat });
  const { app, win } = await launch(fixture.userData, { KANBAN_TEST_PICK_DIRECTORY: fixture.repoDir, KANBAN_TEST_GATEWAY_URL: gw.baseUrl, KANBAN_TEST_SKILLS_HOME: fixture.noSkillsHome });
  try {
    const projectId = await registerProject(win);
    const ok = await createPiSession(win, { cwd: fixture.repoDir, projectId, firstMessage: "摘要成功用例" });
    const failed = await createPiSession(win, { cwd: fixture.repoDir, projectId, firstMessage: "摘要失败用例" });

    // 成功：派生标题被摘要标题更新（summarized）；失败：标题与来源都保持派生态
    const okRow = await waitSessionRow(win, ok, (row) => row.titleSource === "summarized", "摘要标题生效");
    expect(okRow.title).toBe("构建脚本提速改造");
    const failedRow = await waitSessionRow(win, failed, (row) => row.status === "idle", "失败用例首轮结束");
    // 标题摘要在 session_status idle 之后异步经 Worker 发往网关，须轮询等待第 2 次请求抵达（与下方第 3 次同类等待一致）
    await expect.poll(() => titleRequests(gw).length, { timeout: 30_000 }).toBe(2);
    expect(failedRow).toMatchObject({ title: "摘要失败用例", titleSource: "derived" });
    // 摘要请求本身：用的也是该会话已选的完整 ID，且不带工具
    expect(titleRequests(gw).map((r) => r.model)).toEqual([DEFAULT_MODEL_ID, DEFAULT_MODEL_ID]);
    expect(titleRequests(gw).every((r) => !Object.hasOwn(r.body as object, "tools"))).toBe(true);

    // 手动标题优先：第三条会话的摘要请求挂在网关；用户此刻重命名 → 放行后手动标题保持
    const manual = await createPiSession(win, { cwd: fixture.repoDir, projectId, firstMessage: "手动标题用例" });
    await expect.poll(() => titleRequests(gw).length, { timeout: 30_000 }).toBe(3);
    const renamed = await invoke(win, { channel: "session:rename", sessionId: manual, title: "手动标题优先" });
    expect(renamed.ok).toBe(true);
    gw.release(); // 迟到的摘要此刻才返回
    await new Promise((r) => setTimeout(r, 1500));
    expect(await sessionRow(win, manual)).toMatchObject({ title: "手动标题优先", titleSource: "manual" });

    // 侧栏读回三条会话各自的标题（重载后按 DB 行登记）
    await win.reload();
    const aside = win.locator("aside");
    await expect(aside.getByText("构建脚本提速改造", { exact: true })).toBeVisible({ timeout: 20_000 });
    await expect(aside.getByText("摘要失败用例", { exact: true })).toBeVisible();
    await expect(aside.getByText("手动标题优先", { exact: true })).toBeVisible();
    await expect(aside.getByText("不应生效的摘要标题", { exact: true })).toHaveCount(0);
    await shot(win, ARCHIVE_DIR, "one-shot-title-sidebar.png");
    writeArtifact(
      ARCHIVE_DIR,
      "one-shot-title.json",
      JSON.stringify(
        {
          summarized: { title: okRow.title, titleSource: okRow.titleSource },
          summaryFailed: { title: failedRow.title, titleSource: failedRow.titleSource },
          manualKept: { title: "手动标题优先", titleSource: "manual" },
          titleRequestModels: titleRequests(gw).map((r) => r.model),
        },
        null,
        2,
      ),
    );
  } finally {
    await closeApp(app);
    await gw.close();
    await rmBestEffort(fixture.repoRoot);
    await rmBestEffort(fixture.userData);
  }
});

test("③ 取消一批提取后的迟到结果被忽略：memory:cancel → 批次 cancelled、无候选与总结；网关放行的迟到应答不改写终态", async () => {
  const fixture = makeFixture();
  // 经验提取请求一律挂起到 release：取消在先，迟到应答在后
  const gw = await startTestGateway({
    catalog: [usableModelEntry()],
    chat: routeByPrompt({ extraction: hangUntilReleased(["{"]), title: textStream(["取消批次会话"]), chat: textStream([CHAT_REPLY]) }),
  });
  const { app, win } = await launch(fixture.userData, { KANBAN_TEST_PICK_DIRECTORY: fixture.repoDir, KANBAN_TEST_GATEWAY_URL: gw.baseUrl, KANBAN_TEST_SKILLS_HOME: fixture.noSkillsHome });
  try {
    const projectId = await registerProject(win);
    const requirementId = await createRequirement(win, projectId, "取消提取");
    const sessionId = await createPiSession(win, { cwd: fixture.repoDir, projectId, requirementId, firstMessage: "提取后取消" });
    await waitSessionRow(win, sessionId, (row) => row.status === "idle", "首轮结束回到空闲");

    const panel = await openRequirementDetail(win, "取消提取");
    await panel.getByTestId("memory-extract-button").click();
    await expect(panel.getByTestId("memory-step-extracting")).toHaveAttribute("data-state", "run");
    await expect.poll(() => extractionRequests(gw).length, { timeout: 30_000 }).toBe(1);

    // 用户取消（详情面板「取消」）：请求被中止，批次立即收敛 cancelled，进度区清空
    await panel.getByTestId("memory-cancel-button").click();
    const cancelledCard = panel.locator('[data-testid="memory-batch-card"][data-status="cancelled"]');
    await expect(cancelledCard).toBeVisible({ timeout: 15_000 });
    await expect(panel.getByTestId("memory-extract-progress")).toHaveCount(0);

    // 迟到的应答此刻才从网关发出：终态、候选、总结都不变
    gw.release();
    await new Promise((r) => setTimeout(r, 1500));
    await expect(cancelledCard).toBeVisible();
    const detail = await invokeMemory(win, { channel: "memory:requirementMemory", requirementId });
    expect((detail.batches as Array<{ status: string }>).map((b) => b.status)).toEqual(["cancelled"]);
    expect(detail.candidates).toEqual([]);
    expect(detail.summary).toBeNull();
    expect(extractionRequests(gw)).toHaveLength(1);
    await shot(win, ARCHIVE_DIR, "one-shot-extract-cancelled.png");
    writeArtifact(
      ARCHIVE_DIR,
      "one-shot-cancel.json",
      JSON.stringify({ batch: "cancelled", candidates: 0, summary: null, extractionRequests: extractionRequests(gw).length, lateReplyIgnored: true }, null, 2),
    );
  } finally {
    await closeApp(app);
    await gw.close();
    await rmBestEffort(fixture.repoRoot);
    await rmBestEffort(fixture.userData);
  }
});

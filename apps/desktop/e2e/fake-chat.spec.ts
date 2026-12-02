// 用途：Fake 链路 E2E（#6 验收第 3 条自动化）—— 多轮对话 + 审批三键真实改变后续输出 + 取消保留会话 + 权限切换，全部经真 preload/IPC 全链（#7 起：先注册项目再建会话，userData 按测试隔离）
import { test, expect, _electron, type ElectronApplication, type Page } from "@playwright/test";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { closeApp } from "./helpers/close-app";

const PROJECT_NAME = "fake-chat-repo";

/** 建隔离 fixture：独立 userData + 伪 git 主仓库（.git 目录形态即可） */
function makeFixture(): { userData: string; repoDir: string } {
  const userData = mkdtempSync(join(tmpdir(), "kb-fkchat-user-"));
  const repoRoot = mkdtempSync(join(tmpdir(), "kb-fkchat-repo-"));
  const repoDir = join(repoRoot, PROJECT_NAME);
  mkdirSync(join(repoDir, ".git"), { recursive: true });
  return { userData, repoDir };
}

/** 启动应用并完成：注册项目 → 新建首个会话（侧栏行标题=首条消息派生，#94） */
async function launchApp(): Promise<{ app: ElectronApplication; win: Page; cleanup(): Promise<void> }> {
  const { userData, repoDir } = makeFixture();
  const app = await _electron.launch({
    args: [resolve(__dirname, "..")],
    // KANBAN_DISABLE_CLAUDE/KANBAN_DISABLE_OPENCODE=1：真实 CLI 回落 Fake 演示模式——本套验证 UI 行为，真实链路由 cli-host e2e（KANBAN_E2E=1）覆盖
    env: {
      ...process.env,
      KANBAN_USER_DATA: userData,
      KANBAN_TEST_PICK_DIRECTORY: repoDir,
      KANBAN_DISABLE_CLAUDE: "1",
      KANBAN_DISABLE_OPENCODE: "1",
    },
  });
  const win = await app.firstWindow();
  // 空态引导 → 注册 → 项目行；再经「＋」菜单建首个会话（原型一致项 2；exact=项目行文本精确匹配，侧栏「看板」入口的项目指示不含项目名整串）
  await win.getByRole("button", { name: "＋ 注册", exact: true }).click();
  await expect(win.locator("aside").getByText(PROJECT_NAME, { exact: true })).toBeVisible({ timeout: 15_000 });
  return {
    app,
    win,
    // Windows 下 electron/Crashpad 子进程退出有延迟锁 userData：尽力清理，仍锁则告警放行（%TEMP% 由系统清理）
    cleanup: async () => {
      for (let i = 0; i < 20; i += 1) {
        try {
          rmSync(userData, { recursive: true, force: true });
          rmSync(join(repoDir, ".."), { recursive: true, force: true });
          return;
        } catch {
          await new Promise((r) => setTimeout(r, 500));
        }
      }
      console.warn(`[e2e] 临时目录仍被占用，跳过清理：${userData}`);
    },
  };
}

/** 在 composer 输入并发送 */
async function send(win: Page, text: string): Promise<void> {
  await win.getByPlaceholder("输入消息，/ 开头触发 Skill…").fill(text);
  await win.getByRole("button", { name: "发送 ➤" }).click();
}

/** 经项目行「＋」新建 Claude 会话（原型一致项 2；#59 草稿：点 CLI 只开草稿，发出首条消息才创建会话；#94：行标题=首条派生）
 *  #95：旧会话行在首轮 idle 后标题翻转为摘要固定值——新行断言取 .first() 之前的同文行已被摘要取代（不再按 nth 计数） */
async function createSession(win: Page, firstText = "首条消息（建立会话）"): Promise<void> {
  await win.locator("aside").getByText(PROJECT_NAME, { exact: true }).hover(); // 悬浮项目行显示「＋」
  await win.getByRole("button", { name: "＋", exact: true }).click();
  await win.getByRole("button", { name: "Claude", exact: true }).click();
  await expect(win.getByTestId("draft-hint")).toBeVisible({ timeout: 10_000 }); // 草稿面板出现（侧栏无新行）
  await send(win, firstText); // 首条消息 = 创建+落库+发送原子链（#94：行标题=首条派生，侧栏限定避开同文气泡）
  await expect(win.locator("aside").getByText(firstText).first()).toBeVisible({ timeout: 10_000 });
}

test("多轮对话：两轮流式 + 工具卡完成 + 权限 chip 三档切换", async () => {
  const t = await launchApp();
  const { app, win } = t;

  // 经「＋」建会话：首条消息即「把 ipc-schema…」（#59 草稿：发首条才创建）
  await createSession(win, "把 ipc-schema 的类型拆成独立文件");
  // 第一轮：流式助手文本 + 工具卡终态（时长/输出）
  await expect(win.getByText("把 ipc-schema 的类型拆成独立文件").first()).toBeVisible(); // 气泡（侧栏行同文，#94）
  await expect(win.getByText("好的，我先跑一遍现有测试确认基线，然后开始拆分。")).toBeVisible({ timeout: 20_000 });
  await expect(win.getByText("完成 · 3.6s")).toBeVisible({ timeout: 20_000 });
  await expect(win.getByText(/Tests\s+13 passed/)).toBeVisible();
  await expect(win.getByText("空闲")).toBeVisible({ timeout: 20_000 });

  // 第二轮：会话保留、可继续（多轮）
  await send(win, "第二轮：再确认一遍导出面");
  await expect(win.getByText("第二轮：再确认一遍导出面")).toBeVisible();
  await expect(win.getByText("基线全绿。现在把 chat 与 session 两个命名空间拆成独立文件，并在 index 里保持原导出面不变。")).toBeVisible({
    timeout: 20_000,
  });

  // 权限 chip：三档切换（菜单含说明文案）
  await win.getByText("⚡ 权限：自动 ▾").click();
  await expect(win.getByText("🔒 请求")).toBeVisible();
  await expect(win.getByText("所有工具调用前弹出审批卡片")).toBeVisible();
  await win.getByText("🔒 请求").click();
  await expect(win.getByText("🔒 权限：请求 ▾")).toBeVisible();

  await closeApp(app);
  await t.cleanup();
});

test("审批三键：拒绝 / 允许一次（二次仍问）/ 总是允许（二次跳过）", async () => {
  const t = await launchApp();
  const { app, win } = t;

  // —— 拒绝：工具被拒 + 道歉文本 + 回到空闲（首条「审批演示」随会话创建发出）
  await createSession(win, "审批演示");
  await expect(win.getByText(/⚙ 需要审批：Edit packages\/ipc-schema\/src\/index\.ts/)).toBeVisible({ timeout: 20_000 });
  await expect(win.getByText("等待审批")).toBeVisible();
  await win.getByRole("button", { name: "拒绝" }).click();
  await expect(win.getByText("已拒绝")).toBeVisible({ timeout: 20_000 });
  await expect(win.getByText("好的，我不改这个文件。需要我先列出计划再逐条确认吗？")).toBeVisible({ timeout: 20_000 });
  await expect(win.getByText("空闲").first()).toBeVisible({ timeout: 20_000 });

  // —— 允许一次：仅本次允许 + 第二个审批仍会询问 → 再允许后完成（第二个会话，首条「审批演示」）
  await createSession(win, "审批演示");
  await expect(win.getByText(/⚙ 需要审批：Edit packages\/ipc-schema\/src\/index\.ts/)).toBeVisible({ timeout: 20_000 });
  await win.getByRole("button", { name: "允许一次" }).click();
  await expect(win.getByText(/仅本次允许/)).toBeVisible({ timeout: 20_000 });
  await expect(win.getByText(/⚙ 需要审批：Edit packages\/ipc-schema\/src\/session\/create\.ts/)).toBeVisible({ timeout: 20_000 });
  await win.getByRole("button", { name: "允许一次" }).click();
  await expect(win.getByText("拆分完成，index.ts 的导出面保持不变，测试仍然全绿。")).toBeVisible({ timeout: 20_000 });

  // —— 总是允许：记住规则 + 第二个审批直接跳过
  // —— 总是允许（第三个会话，首条「审批演示」随建发）
  await createSession(win, "审批演示");
  // 第三个会话行就绪由 createSession 断言（#95：前两会话行已翻转为摘要固定值，同文行唯一）
  await expect(win.getByText(/⚙ 需要审批：Edit packages\/ipc-schema\/src\/index\.ts/)).toBeVisible({ timeout: 20_000 });
  await win.getByRole("button", { name: "总是允许" }).click();
  await expect(win.getByText(/记住规则，后续同类不再询问/).first()).toBeVisible({ timeout: 20_000 });
  await expect(win.getByText("拆分完成，index.ts 的导出面保持不变，测试仍然全绿。")).toBeVisible({ timeout: 20_000 });

  await closeApp(app);
  await t.cleanup();
});

test("取消 Turn：停止输出 → 「本轮已取消」+ 已中断，会话保留可继续", async () => {
  const t = await launchApp();
  const { app, win } = t;

  await createSession(win, "默认演示");
  // 流式中：停止按钮出现并点击
  await win.getByRole("button", { name: "⏹ 停止输出" }).click({ timeout: 10_000 });
  await expect(win.getByText("— 本轮已取消，会话保留，可继续发消息 —")).toBeVisible({ timeout: 10_000 });
  await expect(win.getByText("已中断").first()).toBeVisible();

  // 会话保留：可继续发消息并完成
  await send(win, "中断后继续");
  await expect(win.getByText("中断后继续")).toBeVisible();
  await expect(win.getByText("基线全绿。现在把 chat 与 session 两个命名空间拆成独立文件，并在 index 里保持原导出面不变。")).toBeVisible({
    timeout: 20_000,
  });

  await closeApp(app);
  await t.cleanup();
});

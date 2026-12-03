// 用途：Electron E2E 冒烟 —— 启动构建产物应用，断言三区布局可见与 preload→main IPC 链路连通（Fake 链路版；userData 隔离保证空项目 boot 态）
/// <reference lib="dom" /> <!-- evaluate 回调在页面上下文执行，需 DOM lib（仅本文件） -->
import { test, expect, _electron, type ElectronApplication, type Page } from "@playwright/test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { closeApp } from "./helpers/close-app";
import { rmBestEffort } from "./helpers/rm-best-effort";

let app: ElectronApplication;
let win: Page;
let userData = "";

test.beforeAll(async () => {
  userData = mkdtempSync(join(tmpdir(), "kb-window-e2e-"));
  app = await _electron.launch({
    args: [resolve(__dirname, "..")],
    env: { ...process.env, KANBAN_USER_DATA: userData },
  });
  win = await app.firstWindow();
});

test.afterAll(async () => {
  // 进程句柄要在关闭前取（关闭后 Playwright 连接已断）；删除交给 rmBestEffort：先等被测进程真正退出，再带重试地删——
  // Electron 在 app.close() 返回后仍会由残留子进程 / 内核待删句柄占用 userData 几百毫秒，裸 rmSync 会 ENOTEMPTY
  const proc = app.process();
  await closeApp(app);
  await rmBestEffort(userData, proc);
});

test("窗口打开显示三区布局（原型一致项 1）", async () => {
  // 顶栏：应用名 + 设置入口
  await expect(win.getByText("Kanban Desktop")).toBeVisible();
  await expect(win.getByText("设置")).toBeVisible();

  // 左侧栏：项目 / 会话（本应用创建）/ PTY 终端（本应用创建）三分组 + 生产空态（#107：不自动打开 Fake 演示草稿，保持原型 F0「暂无会话」）
  await expect(win.getByText("项目", { exact: true })).toBeVisible();
  await expect(win.getByText("会话（本应用创建）")).toBeVisible();
  await expect(win.getByText("PTY 终端（本应用创建）")).toBeVisible();
  await expect(win.getByText("尚无项目")).toBeVisible({ timeout: 15_000 });
  await expect(win.getByText("暂无会话").first()).toBeVisible({ timeout: 15_000 });
  await expect(win.getByText("演示会话 · Fake")).toHaveCount(0);
});

test("IPC 链路连通：运行信息经 preload 桥接到 renderer（侧栏底部）", async () => {
  await expect(win.getByText(/Electron \d+/)).toBeVisible({ timeout: 10_000 });
});

test("CSP 已收紧：页面携带 Content-Security-Policy 且渲染未被阻断", async () => {
  const csp = await win.evaluate(() =>
    document.querySelector('meta[http-equiv="Content-Security-Policy"]')?.getAttribute("content"),
  );
  expect(csp).toContain("default-src 'self'");
  expect(csp).toContain("script-src 'self'");
  // 渲染未被 CSP 阻断：注册项目按钮与主区引导文案存在
  await expect(win.getByRole("button", { name: "＋ 注册", exact: true })).toBeVisible();
  await expect(win.getByText("在左侧注册项目后，点项目旁的「＋」新建会话，或从会话列表选择已有会话")).toBeVisible();
});

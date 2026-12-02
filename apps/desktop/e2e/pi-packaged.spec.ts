// 用途：Windows 打包产物上的 Pi 运行时冒烟（#99，gated C 类）—— 只在 KANBAN_PACKAGED_EXE 指向 pack:dir 产物时运行，
// 否则整文件 skip；驱动方式与其它整机 spec 一致（真 UI 操作 + preload→main IPC 断言）。TD01：开发态能加载不算打包证据。
import { test, expect } from "@playwright/test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PACKAGED_EXE, PACKAGED_SKIP_REASON, launchPackagedApp, packagedAppInfo, waitForUserLog } from "./helpers/packaged-app";

test.skip(!PACKAGED_EXE, PACKAGED_SKIP_REASON);

/** 尽力删除临时目录（Windows 下 Electron/Crashpad 子进程退出有延迟锁） */
async function rmBestEffort(target: string): Promise<void> {
  for (let i = 0; i < 20; i += 1) {
    try {
      rmSync(target, { recursive: true, force: true });
      return;
    } catch {
      await new Promise((r) => setTimeout(r, 500));
    }
  }
}

test("打包产物的 utilityProcess Worker 内加载 Pi SDK 并经日志上报版本（隔离入口 cli=pi）", async () => {
  const userData = mkdtempSync(join(tmpdir(), "kb-pipkg-user-"));
  const { app, win } = await launchPackagedApp(userData);
  try {
    const info = await packagedAppInfo(app);
    expect(info.isPackaged).toBe(true);
    // 经 preload→main→worker 的现有 IPC 链路触发 Pi 适配器构造（models:list cli=pi）→ Worker 内动态 import SDK
    const result = await win.evaluate(async () => {
      const api = (window as unknown as { api?: { invokeModels: (req: unknown) => Promise<unknown> } }).api;
      if (!api) throw new Error("window.api 不可用");
      return api.invokeModels({ channel: "models:list", cli: "pi", cwd: "C:\\" });
    });
    expect(result).toMatchObject({ ok: true, models: [] });
    // 证据：worker {log} → Main 日志落盘，kind=pi-runtime 的条目带包名与版本
    const entry = await waitForUserLog(userData, /Pi SDK 已加载/, 15_000);
    expect(entry.message).toContain("@earendil-works/pi-coding-agent@1.7.0");
    expect(entry.source).toBe("worker");
    console.log(`[pi-packaged] ${info.app} ${info.version} electron=${info.electron} node=${info.node} :: ${entry.message}`);
  } finally {
    await app.close();
    await rmBestEffort(userData);
  }
});

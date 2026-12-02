// 用途：整机 e2e 共用 closeApp 辅助的 A 类单元测试 —— 正常关闭不强杀、关闭挂起超时后强杀真正的 Electron 主进程（不是 cmd.exe 包装层）、
// requireCleanExit 下强杀即抛错、app.close() 自身的错误照旧透出；用假的 ElectronApplication 与被替换的进程启动（系统边界）驱动，不起 Electron
import { spawnSync } from "node:child_process";
import { afterEach, describe, expect, it, vi, type Mock } from "vitest";
import type { ElectronApplication } from "@playwright/test";
import { closeApp } from "../e2e/helpers/close-app";

vi.mock("node:child_process", async (importOriginal) => ({
  ...(await importOriginal<typeof import("node:child_process")>()),
  spawnSync: vi.fn(),
}));

/** 假应用的三成员：evaluate（问主进程 pid）/ process（包装层 ChildProcess）/ close */
interface FakeApp {
  app: ElectronApplication;
  close: Mock<() => Promise<void>>;
}

/** 造一个只实现 closeApp 所用成员的 ElectronApplication；close 挂起时由 onKill 在「被强杀」的瞬间收口（模拟进程被杀后 Playwright 的 close 随之 settle） */
function fakeApp(init: {
  mainPid?: number | Error;
  wrapperPid?: number;
  hang?: boolean;
  onKill?: () => void;
  closeError?: Error;
  processThrows?: Error;
}): FakeApp {
  let settle: () => void = () => {};
  const close = vi.fn(
    init.closeError
      ? () => Promise.reject(init.closeError)
      : init.hang
        ? () => {
            return new Promise<void>((resolve) => {
              settle = resolve;
            });
          }
        : () => Promise.resolve(),
  );
  vi.mocked(spawnSync).mockImplementation(() => {
    init.onKill?.();
    settle();
    return { status: 0, stdout: "", stderr: "" } as ReturnType<typeof spawnSync>;
  });
  const app = {
    evaluate: vi.fn(() => (init.mainPid instanceof Error ? Promise.reject(init.mainPid) : Promise.resolve(init.mainPid ?? 0))),
    process: vi.fn(() => {
      if (init.processThrows) throw init.processThrows;
      return { pid: init.wrapperPid ?? 999 };
    }),
    close,
  } as unknown as ElectronApplication;
  return { app, close };
}

afterEach(() => {
  vi.mocked(spawnSync).mockReset();
  vi.restoreAllMocks();
});

describe("closeApp：关闭应用的超时兜底", () => {
  it("正常关闭：不强杀，返回主进程 pid 与耗时", async () => {
    const { app, close } = fakeApp({ mainPid: 4321 });
    const result = await closeApp(app);
    expect(close).toHaveBeenCalledTimes(1);
    expect(spawnSync).not.toHaveBeenCalled();
    expect(result).toEqual({ forced: false, ms: expect.any(Number), mainPid: 4321 });
  });

  it("关闭挂起超过超时：强杀真正的 Electron 主进程（整棵子进程树，不是 cmd.exe 包装层），打印一行并如实返回 forced", async () => {
    const warned = vi.spyOn(console, "warn").mockImplementation(() => {});
    const { app } = fakeApp({ mainPid: 4321, wrapperPid: 777, hang: true });
    const result = await closeApp(app, { timeoutMs: 20 });
    expect(spawnSync).toHaveBeenCalledTimes(1);
    expect(vi.mocked(spawnSync).mock.calls[0]?.[0]).toBe("taskkill");
    expect(vi.mocked(spawnSync).mock.calls[0]?.[1]).toEqual(["/F", "/T", "/PID", "4321"]);
    expect(result).toMatchObject({ forced: true, mainPid: 4321 });
    expect(warned).toHaveBeenCalledWith("[e2e] app.close() 超时，已强杀 Electron 主进程 pid=4321");
  });

  it("requireCleanExit：发生强杀即抛错（断言干净退出的用例不能被兜底掩盖）", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const { app } = fakeApp({ mainPid: 4321, hang: true });
    await expect(closeApp(app, { timeoutMs: 20, requireCleanExit: true })).rejects.toThrow(/强杀/);
  });

  it("app.close() 自身抛错：错误照旧透出，不强杀", async () => {
    const { app } = fakeApp({ mainPid: 4321, closeError: new Error("close boom") });
    await expect(closeApp(app)).rejects.toThrow("close boom");
    expect(spawnSync).not.toHaveBeenCalled();
  });

  it("应用已自行退出（Playwright 连接已断）：问 pid 与取句柄都抛错也不外泄，按已关闭收口", async () => {
    // 对应 pi-packaged 的收尾形态：finally 之前已让 Main 自己 app.exit，或同一应用第二次走 closeApp
    const gone = new TypeError("Cannot read properties of undefined (reading '_object')");
    const { app, close } = fakeApp({ mainPid: gone, processThrows: gone });
    await expect(closeApp(app)).resolves.toEqual({ forced: false, ms: expect.any(Number), mainPid: null });
    expect(close).toHaveBeenCalledTimes(1);
    expect(spawnSync).not.toHaveBeenCalled();
  });

  it("主进程 pid 问不到（连接已断）：退而强杀包装层 pid 的整棵子进程树", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const { app } = fakeApp({ mainPid: new Error("Cannot read properties of undefined"), wrapperPid: 777, hang: true });
    const result = await closeApp(app, { timeoutMs: 20 });
    expect(vi.mocked(spawnSync).mock.calls[0]?.[1]).toEqual(["/F", "/T", "/PID", "777"]);
    expect(result).toEqual({ forced: true, ms: expect.any(Number), mainPid: null });
  });
});

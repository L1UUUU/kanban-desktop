// 用途：e2e 临时目录清理 helper（rmBestEffort）的 A 类单元测试 —— 先等被测进程真正退出再删；删除遇到瞬时占用（ENOTEMPTY / EPERM）时重试而不是把用例判红；
//       重试耗尽仍被占用则告警放行。进程句柄用假的 ChildProcess、删除占用用注入失败的 rmSync（均为系统边界），目录用真实临时目录
import { type ChildProcess } from "node:child_process";
import { EventEmitter } from "node:events";
import { existsSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { rmBestEffort } from "../e2e/helpers/rm-best-effort";

// 默认转发到真实 rmSync；个别用例用 mockImplementationOnce 注入前几次失败
vi.mock("node:fs", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:fs")>();
  return { ...actual, rmSync: vi.fn(actual.rmSync) };
});

/** 本用例的临时目录（真实文件系统） */
let dir = "";
/** 假的被测进程：exitCode / signalCode 为 null 表示仍在运行，靠 emit("exit") 模拟退出 */
function fakeProcess(): ChildProcess {
  return Object.assign(new EventEmitter(), { exitCode: null, signalCode: null }) as unknown as ChildProcess;
}

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "kb-rmbest-"));
  mkdirSync(join(dir, "sub"));
});

afterEach(async () => {
  vi.useRealTimers();
  // 恢复为转发到真实 rmSync（个别用例用 mockImplementation 换成了持续失败），并清掉本用例故意留下的临时目录
  const actual = await vi.importActual<typeof import("node:fs")>("node:fs");
  vi.mocked(rmSync).mockReset();
  vi.mocked(rmSync).mockImplementation(actual.rmSync);
  actual.rmSync(dir, { recursive: true, force: true });
});

describe("rmBestEffort：e2e 临时目录清理", () => {
  it("没有进程要等、目录可删：直接删除", async () => {
    await rmBestEffort(dir);
    expect(existsSync(dir)).toBe(false);
  });

  it("被测进程尚未退出：先等它退出，退出前目录保留", async () => {
    const proc = fakeProcess();
    const pending = rmBestEffort(dir, proc);
    await new Promise((r) => setTimeout(r, 30));
    expect(existsSync(dir)).toBe(true);
    proc.emit("exit", 0, null);
    await pending;
    expect(existsSync(dir)).toBe(false);
  });

  it("已退出的进程句柄：不等待，直接删除", async () => {
    const proc = Object.assign(new EventEmitter(), { exitCode: 0, signalCode: null }) as unknown as ChildProcess;
    await rmBestEffort(dir, proc);
    expect(existsSync(dir)).toBe(false);
  });

  it("删除遇到瞬时占用（前两次 ENOTEMPTY）：重试到成功，不告警", async () => {
    vi.useFakeTimers();
    const warned = vi.spyOn(console, "warn").mockImplementation(() => {});
    const busy = () => {
      throw Object.assign(new Error("directory not empty"), { code: "ENOTEMPTY" });
    };
    vi.mocked(rmSync).mockImplementationOnce(busy).mockImplementationOnce(busy);
    const pending = rmBestEffort(dir);
    await vi.runAllTimersAsync();
    await pending;
    expect(vi.mocked(rmSync)).toHaveBeenCalledTimes(3);
    expect(existsSync(dir)).toBe(false);
    expect(warned).not.toHaveBeenCalled();
  });

  it("持续被占用：重试耗尽后告警放行，不向用例抛错", async () => {
    vi.useFakeTimers();
    const warned = vi.spyOn(console, "warn").mockImplementation(() => {});
    vi.mocked(rmSync).mockImplementation(() => {
      throw Object.assign(new Error("directory not empty"), { code: "ENOTEMPTY" });
    });
    const pending = rmBestEffort(dir);
    await vi.runAllTimersAsync();
    await expect(pending).resolves.toBeUndefined();
    expect(warned).toHaveBeenCalledWith(`[e2e] 临时目录仍被占用，跳过清理：${dir}`);
  });

  it("被测进程迟迟不退出：等到上限后照样尝试删除", async () => {
    vi.useFakeTimers();
    const pending = rmBestEffort(dir, fakeProcess());
    await vi.runAllTimersAsync();
    await pending;
    expect(existsSync(dir)).toBe(false);
  });
});

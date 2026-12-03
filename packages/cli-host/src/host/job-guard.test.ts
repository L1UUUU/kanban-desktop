// 用途：JOB_GUARD_PS 脚本常量守卫测试 —— ASCII-only（PS 5.1 对无 BOM 文件按 ANSI 解析）与 KILL_ON_JOB_CLOSE 标志在场（t0-01 T1 语义锚点）；
// 另含 terminateNamedJob 的行为测试（进程边界桩掉 spawn）：TERMINATED / NOTFOUND 区分、失败携带 stderr reject、不落盘临时脚本
import { EventEmitter } from "node:events";
import { existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";

const spawnMock = vi.fn();
vi.mock("node:child_process", () => ({
  spawn: (...args: unknown[]) => spawnMock(...args),
}));

import { JOB_GUARD_PS, terminateNamedJob } from "./job-guard";

/** 可驱动的假子进程（带 stdout / stderr 事件发射器） */
class FakeChild extends EventEmitter {
  readonly stdout = new EventEmitter();
  readonly stderr = new EventEmitter();
}

beforeEach(() => {
  spawnMock.mockReset();
});

describe("JOB_GUARD_PS（Job guard 脚本常量）", () => {
  it("全 ASCII（无 BOM 写入时 PS 5.1 ANSI/Latin-1 解析等价，防中文注释炸解析）", () => {
    for (const ch of JOB_GUARD_PS) {
      expect(ch.charCodeAt(0)).toBeLessThanOrEqual(0x7f);
    }
  });

  it("KILL_ON_JOB_CLOSE（0x2000）与成员指派调用在场（t0-01 语义锚点）", () => {
    expect(JOB_GUARD_PS).toContain("0x2000");
    expect(JOB_GUARD_PS).toContain("AssignProcessToJobObject");
    expect(JOB_GUARD_PS).toContain("WaitForSingleObject");
    // #45 实证回归锚点：嵌套 struct 赋值必须走「副本改完整体拷回」，直接 $info.B.LimitFlags 赋值在 PS 5.1 静默无效（KILL 标志从未布防）
    expect(JOB_GUARD_PS).toContain("$info.B = $__b");
    expect(JOB_GUARD_PS).not.toContain("$info.B.LimitFlags =");
  });
});

describe("terminateNamedJob（stderr 透出、失败与不存在区分、不落盘临时脚本）", () => {
  it("退出码 0 且 stdout 含 TERMINATED → 返回 true；使用 -EncodedCommand 且捕获 stderr，不写临时 .ps1", async () => {
    const child = new FakeChild();
    spawnMock.mockReturnValue(child);
    const pending = terminateNamedJob("kanban-clihost-42");

    expect(spawnMock).toHaveBeenCalledTimes(1);
    const [exe, args, opts] = spawnMock.mock.calls[0] as [string, string[], { stdio?: unknown }];
    expect(exe).toBe("powershell.exe");
    expect(args).toContain("-EncodedCommand");
    expect(args).not.toContain("-File");
    expect(opts.stdio).toEqual(["ignore", "pipe", "pipe"]);
    expect(existsSync(join(tmpdir(), `kanban-job-terminate-${process.pid}.ps1`))).toBe(false);

    child.stdout.emit("data", Buffer.from("TERMINATED\r\n", "utf8"));
    child.emit("exit", 0);
    await expect(pending).resolves.toBe(true);
  });

  it("退出码 0 且 stdout 含 NOTFOUND → 返回 false（Job 名已消失、无残留进程）", async () => {
    const child = new FakeChild();
    spawnMock.mockReturnValue(child);
    const pending = terminateNamedJob("kanban-clihost-gone");
    child.stdout.emit("data", Buffer.from("NOTFOUND\r\n", "utf8"));
    child.emit("exit", 0);
    await expect(pending).resolves.toBe(false);
  });

  it("非零退出码 → reject 且错误信息携带 stderr 细节（不误报为 false「无残留」）", async () => {
    const child = new FakeChild();
    spawnMock.mockReturnValue(child);
    const pending = terminateNamedJob("kanban-clihost-denied");
    child.stderr.emit("data", Buffer.from("Access is denied while terminating job\r\n", "utf8"));
    child.emit("exit", 1);
    await expect(pending).rejects.toThrow(/code=1.*Access is denied/);
  });

  it("spawn 启动失败（error 事件）→ reject 且携带错误原因（不误报为 false）", async () => {
    const child = new FakeChild();
    spawnMock.mockReturnValue(child);
    const pending = terminateNamedJob("kanban-clihost-err");
    child.emit("error", new Error("ENOENT powershell.exe"));
    await expect(pending).rejects.toThrow(/ENOENT powershell\.exe/);
  });

  it("退出码 0 但 stdout 既非 TERMINATED 也非 NOTFOUND → reject（防止静默吞错）", async () => {
    const child = new FakeChild();
    spawnMock.mockReturnValue(child);
    const pending = terminateNamedJob("kanban-clihost-weird");
    child.stderr.emit("data", Buffer.from("unexpected warning", "utf8"));
    child.emit("exit", 0);
    await expect(pending).rejects.toThrow(/unexpected warning|异常输出/);
  });

  it("stderr 里的 CLIXML 进度噪声不进错误信息，真实错误行保留", async () => {
    const child = new FakeChild();
    spawnMock.mockReturnValue(child);
    const pending = terminateNamedJob("kanban-clihost-noisy");
    child.stderr.emit(
      "data",
      Buffer.from(
        '#< CLIXML\r\n<Objs Version="1.1.0.1" xmlns="http://schemas.microsoft.com/powershell/2004/04"><Obj S="progress" RefId="0"><TN RefId="0">x</TN></Obj></Objs>\r\nTerminateJobObject : Access is denied.\r\n',
        "utf8",
      ),
    );
    child.emit("exit", 1);
    const err: unknown = await pending.catch((e: unknown) => e);
    expect(err).toBeInstanceOf(Error);
    expect((err as Error).message).toContain("Access is denied");
    expect((err as Error).message).not.toContain("CLIXML");
    expect((err as Error).message).not.toContain("<Objs");
  });
});

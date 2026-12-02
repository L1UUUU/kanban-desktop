// 用途：vitest 测试临时目录清理 helper（rmTmpDir）的 A 类单元测试 —— 瞬时占用（ENOTEMPTY / EPERM）不再把用例判红而是重试到成功；
//       持续被占用则告警放行；另用真实独占文件锁（PowerShell FileShare.None）见证「裸 rmSync 会立刻 EPERM、rmTmpDir 能等锁释放后删掉」
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { rmTmpDir } from "./rm-tmp-dir";

// 默认转发到真实 rmSync；个别用例用 mockImplementationOnce 注入前几次失败
vi.mock("node:fs", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:fs")>();
  return { ...actual, rmSync: vi.fn(actual.rmSync) };
});

/** 本文件建过的临时目录：afterEach 用真实 rmSync 清掉（「持续被占用」用例里 rmSync 被换成了恒失败） */
const created: string[] = [];

afterEach(async () => {
  const actual = await vi.importActual<typeof import("node:fs")>("node:fs");
  vi.mocked(rmSync).mockReset();
  vi.mocked(rmSync).mockImplementation(actual.rmSync);
  for (const dir of created.splice(0)) actual.rmSync(dir, { recursive: true, force: true });
});

/** 建一个带子目录的临时目录 */
function makeDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "kb-rmtmp-"));
  created.push(dir);
  mkdirSync(join(dir, "sub"));
  return dir;
}

const busy = (code: string) => () => {
  throw Object.assign(new Error("busy"), { code });
};

describe("rmTmpDir：vitest 测试临时目录清理", () => {
  it("目录可删：直接删除；目录已不存在：静默成功", () => {
    const dir = makeDir();
    rmTmpDir(dir);
    expect(existsSync(dir)).toBe(false);
    expect(() => rmTmpDir(dir)).not.toThrow();
  });

  it("删除遇到瞬时占用（前两次 ENOTEMPTY / EPERM）：重试到成功，不告警", () => {
    const warned = vi.spyOn(console, "warn").mockImplementation(() => {});
    const dir = makeDir();
    vi.mocked(rmSync).mockImplementationOnce(busy("ENOTEMPTY")).mockImplementationOnce(busy("EPERM"));
    rmTmpDir(dir);
    expect(existsSync(dir)).toBe(false);
    expect(vi.mocked(rmSync)).toHaveBeenCalledTimes(3);
    expect(warned).not.toHaveBeenCalled();
  });

  it("持续被占用：重试耗尽后告警放行，不向用例抛错", () => {
    const warned = vi.spyOn(console, "warn").mockImplementation(() => {});
    const dir = makeDir();
    vi.mocked(rmSync).mockImplementation(busy("ENOTEMPTY"));
    expect(() => rmTmpDir(dir)).not.toThrow();
    expect(warned).toHaveBeenCalledWith(expect.stringContaining(`[test] 临时目录仍被占用，跳过清理：${dir}`));
  });
});

describe.skipIf(process.platform !== "win32")("真实独占文件锁：等锁释放后删掉", () => {
  /** 在子 PowerShell 里独占打开 dir/held.txt（其它进程删除它会 EPERM），写 ready 标记后保持 lockMs 毫秒 */
  async function holdLock(dir: string, lockMs: number): Promise<void> {
    const quote = (s: string) => s.replace(/'/g, "''");
    const script =
      `$f = [IO.File]::Open('${quote(join(dir, "held.txt"))}', 'Open', 'Read', 'None'); ` +
      `[IO.File]::WriteAllText('${quote(join(dir, "ready"))}', ''); ` +
      `Start-Sleep -Milliseconds ${lockMs}; $f.Close()`;
    spawn("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", script], { stdio: "ignore" });
    for (let i = 0; i < 1_500 && !existsSync(join(dir, "ready")); i += 1) {
      await new Promise((r) => setTimeout(r, 20));
    }
    if (!existsSync(join(dir, "ready"))) throw new Error("独占锁未就绪（PowerShell 未写出 ready 标记）");
  }

  it("裸 rmSync 立刻 EPERM；rmTmpDir 在锁释放后删除成功，不告警", async () => {
    const warned = vi.spyOn(console, "warn").mockImplementation(() => {});
    const dir = makeDir();
    writeFileSync(join(dir, "held.txt"), "x");
    await holdLock(dir, 500);

    expect(() => rmSync(dir, { recursive: true, force: true })).toThrow();

    rmTmpDir(dir);
    expect(existsSync(dir)).toBe(false);
    expect(warned).not.toHaveBeenCalled();
  });
});

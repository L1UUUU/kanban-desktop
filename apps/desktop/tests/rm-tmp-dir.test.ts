// 用途：vitest 测试临时目录清理 helper（rmTmpDir）的 A 类单元测试 —— 瞬时占用（ENOTEMPTY / EPERM）不再把用例判红而是重试到成功；
//       持续被占用则告警放行；另用两类真实占用见证「裸 rmSync 会立刻失败、rmTmpDir 能等占用释放后删掉」：
//       PowerShell FileShare.None 独占文件锁、另一进程持有 SQLite 连接（afterEach 关库后句柄释放有延迟的真实场景）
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

  it("目标是文件（测试自建的 db / 种子文件）：同样删除，不告警", () => {
    const warned = vi.spyOn(console, "warn").mockImplementation(() => {});
    const file = join(makeDir(), "seed.json");
    writeFileSync(file, "{}");
    rmTmpDir(file);
    expect(existsSync(file)).toBe(false);
    expect(warned).not.toHaveBeenCalled();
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

describe.skipIf(process.platform !== "win32")("真实文件占用：另一进程持有 SQLite 连接", () => {
  /** 占用方看到「一次删除尝试已经撞上占用」之后继续持有的时长：保证对照臂抛错之后 rmTmpDir 的首次尝试仍撞得上 */
  const HOLD_AFTER_HIT_MS = 300;
  /** 占用方的寿命上限：探针迟迟不消失（删除序变了）时也要自行退出，不留孤儿进程 */
  const HOLDER_LIFETIME_MS = 15_000;

  /** 另一 node 进程打开 dir/held.db 的 SQLite 连接（占用期间删除该文件 EPERM），写出 ready 标记后盯着 dir/0-probe.txt：
   *  该文件在删除序上先于 held.db，只有一次删除尝试真的撞上占用之后它才会消失——消失后再持有 300ms 才关连接。
   *  这样「对照臂与 rmTmpDir 首次尝试必然撞上占用」由因果顺序保证，不依赖两个进程各自的调度快慢 */
  async function holdWithSqlite(dir: string): Promise<void> {
    const script = [
      `const { DatabaseSync } = require("node:sqlite");`,
      `const fs = require("node:fs");`,
      `const [dbPath, readyPath, probePath, holdMs, lifetimeMs] = process.argv.slice(1);`,
      `const db = new DatabaseSync(dbPath);`,
      `db.exec("CREATE TABLE t (x)");`,
      `fs.writeFileSync(readyPath, "");`,
      `const deadline = Date.now() + Number(lifetimeMs);`,
      `const release = () => setTimeout(() => db.close(), Number(holdMs));`,
      `const watch = () => {`,
      `  if (Date.now() > deadline) return db.close();`,
      `  if (fs.existsSync(probePath)) return setTimeout(watch, 5);`,
      `  release();`,
      `};`,
      `watch();`,
    ].join("\n");
    const args = ["-e", script, join(dir, "held.db"), join(dir, "ready"), join(dir, "0-probe.txt"), String(HOLD_AFTER_HIT_MS), String(HOLDER_LIFETIME_MS)];
    spawn(process.execPath, args, { stdio: "ignore" });
    for (let i = 0; i < 500 && !existsSync(join(dir, "ready")); i += 1) {
      await new Promise((r) => setTimeout(r, 20));
    }
    if (!existsSync(join(dir, "ready"))) throw new Error("占用未就绪（子进程未写出 ready 标记）");
  }

  it("文件被另一进程占用：带 maxRetries 的单次 rmSync 立即抛错；rmTmpDir 等占用释放后删除成功，不告警", async () => {
    const warned = vi.spyOn(console, "warn").mockImplementation(() => {});
    const dir = makeDir();
    writeFileSync(join(dir, "0-probe.txt"), "x");
    await holdWithSqlite(dir);

    // 对照臂：撞上被占用的文件立即抛错，Node 内置的 maxRetries 不会替外层重试——这正是 rmTmpDir 要有外层重试的理由
    expect(() => rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 })).toThrow();

    rmTmpDir(dir);
    expect(existsSync(dir)).toBe(false);
    expect(warned).not.toHaveBeenCalled();
  });
});

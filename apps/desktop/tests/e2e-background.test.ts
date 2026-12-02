// 用途：整机 e2e 隐藏桌面启动器（scripts/e2e-background.mjs）的 A 类单元测试 —— 判定规则（纯函数）、Windows 命令行转义（纯函数 + 经真实 cmd.exe 端到端回读 argv）、
// 前台直行路径（退出码透传 / 关闭原因行 / 用法错误）；隐藏桌面本身属 C 类集成行为，不在密封测试里起 Electron
import { spawnSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { buildCommandLine, cmdTail, decideBackgroundMode, quoteWindowsArg } from "../../../scripts/e2e-background.mjs";

/** 反斜杠与双引号：期望值用它们拼接，避免源码里多重转义难以肉眼核对 */
const BS = String.fromCharCode(92);
const Q = '"';

/** 判定规则的输入全集（逐项覆写） */
const facts = {
  isWindows: true,
  ci: false,
  disabled: false,
  desktop: "input" as "input" | "other" | "unknown",
};

describe("decideBackgroundMode：什么情况下直接前台运行", () => {
  it("非 Windows：直接运行并给出原因", () => {
    const mode = decideBackgroundMode({ ...facts, isWindows: false });
    expect(mode.background).toBe(false);
    expect(mode.reason).toBeTruthy();
  });

  it.each([
    ["CI 环境", { ci: true }],
    ["KANBAN_E2E_BACKGROUND=0 显式关闭", { disabled: true }],
    ["已处于非输入桌面（不嵌套）", { desktop: "other" as const }],
  ])("%s：直接运行并给出原因", (_name, override) => {
    const mode = decideBackgroundMode({ ...facts, ...override });
    expect(mode.background).toBe(false);
    expect(mode.reason).toBeTruthy();
  });

  it.each([
    ["就在输入桌面", "input"],
    ["桌面关系探测失败（按最安全处理：隐藏）", "unknown"],
  ])("%s：经隐藏桌面运行", (_name, desktop) => {
    const mode = decideBackgroundMode({ ...facts, desktop: desktop as "input" | "unknown" });
    expect(mode.background).toBe(true);
    expect(mode.reason).toBeNull();
  });
});

describe("quoteWindowsArg：按 Windows 命令行规则转义单个参数", () => {
  it.each([
    ["无需转义的普通参数原样保留", "playwright", "playwright"],
    ["空参数写成一对引号", "", `${Q}${Q}`],
    ["含空格的参数整体加引号（中文原样）", "原型 对照①②", `${Q}原型 对照①②${Q}`],
    ["含空格的路径：内部反斜杠不动", `C:${BS}Program Files${BS}x`, `${Q}C:${BS}Program Files${BS}x${Q}`],
    ["含双引号的参数整体加引号，双引号写成 \\\" 且其前的反斜杠加倍", `a${Q}b`, `${Q}a${BS}${Q}b${Q}`],
    ["双引号前的连续反斜杠逐个加倍", `a${BS}${BS}${Q}b`, `${Q}a${BS.repeat(4)}${BS}${Q}b${Q}`],
    ["收尾引号前的反斜杠加倍（否则会吃掉收尾引号）", `C:${BS}dir with space${BS}`, `${Q}C:${BS}dir with space${BS.repeat(2)}${Q}`],
    ["cmd 元字符即使不含空格也加引号（否则被 cmd 当语法字符）", "a&b", `${Q}a&b${Q}`],
    ["cmd 转义符 ^ 同理", "x^y", `${Q}x^y${Q}`],
  ])("%s", (_name, arg, expected) => {
    expect(quoteWindowsArg(arg)).toBe(expected);
  });
});

describe("buildCommandLine / cmdTail：拼出交给 cmd.exe 的命令行", () => {
  it("多个参数以单个空格连接", () => {
    expect(buildCommandLine(["playwright", "test", "window"])).toBe("playwright test window");
  });

  it("cmdTail 产出 /d /s /c 加整体一层引号（cmd /s 规则：只剥首尾两个引号）", () => {
    expect(cmdTail(`playwright test -g ${Q}中文 用例名${Q}`)).toBe(`/d /s /c ${Q}playwright test -g ${Q}中文 用例名${Q}${Q}`);
  });
});

/** 按启动器的拼法（逐参数转义 → cmdTail → 原样命令行）经真实 cmd.exe 执行，返回目标进程输出的文本 */
function runThroughCmd(command: string, args: string[]): string {
  const line = buildCommandLine([command, ...args]);
  const r = spawnSync(process.env.ComSpec ?? "cmd.exe", [cmdTail(line)], { encoding: "utf8", windowsVerbatimArguments: true });
  expect(r.status, r.stderr ?? "").toBe(0);
  return r.stdout;
}

/** 独立实现的对照解析器：按 Microsoft《Parsing C Command-Line Arguments》文档规则把命令行还原成 argv（与 quoteWindowsArg 的写法无关） */
function parseCommandLine(line: string): string[] {
  const out: string[] = [];
  let current = "";
  let inQuotes = false;
  let started = false;
  let i = 0;
  while (i < line.length) {
    const ch = line[i];
    if (ch === BS) {
      let count = 0;
      while (line[i] === BS) {
        count += 1;
        i += 1;
      }
      if (line[i] !== Q) {
        current += BS.repeat(count);
      } else {
        // 2n 个反斜杠 + 引号 = n 个反斜杠 + 引号切换；2n+1 个 = n 个反斜杠 + 字面双引号
        current += BS.repeat(Math.floor(count / 2));
        if (count % 2 === 1) current += Q;
        else inQuotes = !inQuotes;
        i += 1;
      }
      started = true;
    } else if (ch === Q) {
      inQuotes = !inQuotes;
      started = true;
      i += 1;
    } else if ((ch === " " || ch === "\t") && !inQuotes) {
      if (started) out.push(current);
      current = "";
      started = false;
      i += 1;
    } else {
      current += ch;
      started = true;
      i += 1;
    }
  }
  if (started) out.push(current);
  return out;
}

describe.skipIf(process.platform !== "win32")("经真实 cmd.exe 回读 argv：参数原样到达", () => {
  /** 既覆盖 .cmd 垫片解析（playwright 这类命令在 Windows 上的真实形态），又原样回传全部参数的替身命令 */
  const echoArgsCmd = (() => {
    const dir = mkdtempSync(join(tmpdir(), "kb-e2ebg-"));
    const file = join(dir, "echo-args.cmd");
    writeFileSync(file, `@echo off\r\nnode -e "process.stdout.write(JSON.stringify(process.argv.slice(1)))" %*\r\n`);
    return { dir, file };
  })();

  it("经 .cmd 垫片：中文、空格、空参数、收尾反斜杠、cmd 元字符全部原样到达", () => {
    const args = ["test", "window", "-g", "原型对照①②：草稿态 + 提交失败卡", "", `C:${BS}dir with space${BS}`, "a&b"];
    expect(JSON.parse(runThroughCmd(echoArgsCmd.file, args))).toEqual(args);
  });

  it("不经 cmd 解析的 CRT 层：内部双引号与其相邻反斜杠按 Microsoft 文档的解析规则还原无误", () => {
    // 参数含 ASCII 双引号时 cmd.exe 的引号奇偶会被打乱（cmd 固有限制，仓库命令不涉及），所以这一层用独立实现的解析器做对照
    const args = [`a${Q}b`, `a${BS}${BS}${Q}b`, `x y${Q}z`, `C:${BS}dir with space${BS}`, "", `C:${BS}`, `${BS}`];
    expect(parseCommandLine(buildCommandLine(args))).toEqual(args);
  });

  it.afterAll(async () => {
    // 目录里只有一个静态 .cmd 文件、没有并发写入方：直接删即可
    await rm(echoArgsCmd.dir, { recursive: true, force: true });
  });
});

/** 启动器脚本路径（由本文件的 URL 定位：apps/desktop/tests → 仓库根 scripts） */
const LAUNCHER = fileURLToPath(new URL("../../../scripts/e2e-background.mjs", import.meta.url));

/** 真实启动启动器进程并回传退出码与输出；默认关掉隐藏桌面，只考察直行路径 */
function runLauncher(args: string[], env: Record<string, string | undefined> = {}) {
  const r = spawnSync(process.execPath, [LAUNCHER, "--", ...args], {
    encoding: "utf8",
    env: { ...process.env, KANBAN_E2E_BACKGROUND: "0", CI: undefined, ...env },
  });
  return { status: r.status, stdout: r.stdout, stderr: r.stderr };
}

describe("启动器直行路径（命令就在当前终端运行）", () => {
  it("退出码原样透传", () => {
    expect(runLauncher([process.execPath, "-e", "process.exit(7)"]).status).toBe(7);
  });

  it("参数原样到达（含中文与空格）", () => {
    const r = runLauncher([process.execPath, "-e", "process.stdout.write(process.argv[1])", "中文 参数①"]);
    expect(r.stdout).toBe("中文 参数①");
  });

  it("KANBAN_E2E_BACKGROUND=0：前台运行并在 stderr 打印一行原因", () => {
    const r = runLauncher([process.execPath, "-e", "process.exit(0)"]);
    expect(r.status).toBe(0);
    expect(r.stderr.trim().split("\n")).toHaveLength(1);
    expect(r.stderr).toContain("KANBAN_E2E_BACKGROUND=0");
  });

  it("CI 环境变量非空：直接运行并打印原因", () => {
    const r = runLauncher([process.execPath, "-e", "process.exit(0)"], { CI: "true" });
    expect(r.status).toBe(0);
    expect(r.stderr).toContain("CI");
  });

  it("-- 后没有命令：打印用法并以 2 退出", () => {
    const r = runLauncher([]);
    expect(r.status).toBe(2);
    expect(r.stderr).toContain("用法");
  });
});

// 用途：三档权限策略的密封测试（#102；US07 / ID05）—— 表驱动：三档 × {只读范围内、只读范围外、写、执行命令、无法确认} 的判定；
// 路径越界（..、大小写 / 分隔符差异、符号链接 / junction 逃逸）；「总是允许」操作键的构成。范围与目标用真实临时目录，不打 SDK。
import { mkdirSync, mkdtempSync, realpathSync, rmSync, rmdirSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { PermMode } from "@kanban/ipc-schema";
import type { ToolCallRequest, ToolVerdict } from "./tool-gate";
import { classifyToolCall, confirmRealPath, decideToolCall, permissionKey, threeModePolicy, type ToolScope } from "./tool-policy";

const IS_WIN = process.platform === "win32";

let root = "";
let cwd = "";
let skillDir = "";
let outsideDir = "";
let junctionOk = false;

beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), "kb-pol-")));
  cwd = join(root, "project");
  skillDir = join(root, "skills");
  outsideDir = join(root, "outside");
  for (const dir of [cwd, skillDir, outsideDir]) mkdirSync(dir);
  writeFileSync(join(cwd, "readme.txt"), "project");
  mkdirSync(join(skillDir, "design-feature"), { recursive: true });
  writeFileSync(join(skillDir, "design-feature", "SKILL.md"), "skill");
  writeFileSync(join(outsideDir, "secret.txt"), "outside");
  mkdirSync(join(root, "project-sibling"));
  writeFileSync(join(root, "project-sibling", "secret.txt"), "sibling");
  // 项目目录里的 junction → 目录外（符号链接逃逸的 Windows 形态；无权限建链接时跳过该行）
  try {
    symlinkSync(outsideDir, join(cwd, "escape"), IS_WIN ? "junction" : "dir");
    junctionOk = true;
  } catch {
    junctionOk = false;
  }
});

afterEach(() => {
  if (!root) return;
  // junction 先单独摘掉（只删链接本身，不进目标目录）
  try {
    rmdirSync(join(cwd, "escape"));
  } catch {
    /* 没有 junction */
  }
  rmSync(root, { recursive: true, force: true });
});

const scope = (): ToolScope => ({ cwd, skillDirs: [skillDir] });

const read = (path: unknown): ToolCallRequest => ({ toolCallId: "c", toolName: "read", input: { path } });
const write = (path: string): ToolCallRequest => ({ toolCallId: "c", toolName: "write", input: { path, content: "x" } });
const edit = (path: string): ToolCallRequest => ({ toolCallId: "c", toolName: "edit", input: { path, edits: [{ oldText: "a", newText: "b" }] } });
const command = (toolName: string, cmd: string): ToolCallRequest => ({ toolCallId: "c", toolName, input: { command: cmd } });

/** 一行判定表：某动作在三档下的期望（call 惰性构造——临时目录在 beforeEach 才就绪） */
interface Row {
  name: string;
  call: () => ToolCallRequest;
  ask: ToolVerdict;
  auto: ToolVerdict;
  full: ToolVerdict;
  /** 只在 Windows 有意义的行（非 Windows 跳过） */
  windowsOnly?: boolean;
}

const MODES: PermMode[] = ["ask", "auto", "full"];

/** 判定表全集：三档 × {只读范围内、只读范围外、写、执行命令、无法确认} */
function table(): Row[] {
  const unknown = (toolName: string, input: Record<string, unknown>): ToolCallRequest => ({ toolCallId: "c", toolName, input });
  return [
    // —— 只读 · 范围内（自动档放行）
    { name: "只读 · 项目目录内", call: () => read(join(cwd, "readme.txt")), ask: "ask", auto: "allow", full: "allow" },
    { name: "只读 · 相对路径（按会话工作目录解析）", call: () => read("readme.txt"), ask: "ask", auto: "allow", full: "allow" },
    { name: "只读 · 带 ./ 与冗余 .. 的相对路径", call: () => read("./sub/../readme.txt"), ask: "ask", auto: "allow", full: "allow" },
    { name: "只读 · 已加载 Skill 目录内", call: () => read(join(skillDir, "design-feature", "SKILL.md")), ask: "ask", auto: "allow", full: "allow" },
    { name: "只读 · @ 前缀（SDK 同规则剥离）", call: () => read("@readme.txt"), ask: "ask", auto: "allow", full: "allow" },
    {
      name: "只读 · Git Bash 盘符路径（SDK 同规则转换）",
      call: () => read(cwd.replace(/^([A-Za-z]):\\/, (_m, drive: string) => `/${drive.toLowerCase()}/`).replace(/\\/g, "/") + "/readme.txt"),
      ask: "ask",
      auto: "allow",
      full: "allow",
      windowsOnly: true,
    },
    // —— 只读 · 范围外 / 越界（自动档进入审批）
    { name: "只读 · 项目与 Skill 目录之外", call: () => read(join(outsideDir, "secret.txt")), ask: "ask", auto: "ask", full: "allow" },
    { name: "只读 · 相对路径以 .. 越出项目", call: () => read("../outside/secret.txt"), ask: "ask", auto: "ask", full: "allow" },
    { name: "只读 · 与项目同前缀的兄弟目录", call: () => read(join(root, "project-sibling", "secret.txt")), ask: "ask", auto: "ask", full: "allow" },
    { name: "只读 · 字面上在项目内、经 junction 指向目录外", call: () => read(join(cwd, "escape", "secret.txt")), ask: "ask", auto: "ask", full: "allow" },
    { name: "只读 · 用户主目录（~ 展开）", call: () => read("~/.nothing-here"), ask: "ask", auto: "ask", full: "allow" },
    // —— 只读 · 无法确认（解析不了 → 进入审批，不放行）
    { name: "只读 · 目标不存在", call: () => read(join(cwd, "missing.txt")), ask: "ask", auto: "ask", full: "allow" },
    { name: "只读 · 路径不是字符串", call: () => read(42), ask: "ask", auto: "ask", full: "allow" },
    { name: "只读 · 路径缺失", call: () => unknown("read", {}), ask: "ask", auto: "ask", full: "allow" },
    { name: "只读 · 空路径", call: () => read(""), ask: "ask", auto: "ask", full: "allow" },
    // —— 写（一律进入审批）
    { name: "写 · 项目内新文件", call: () => write(join(cwd, "new.txt")), ask: "ask", auto: "ask", full: "allow" },
    { name: "写 · 项目外文件", call: () => write(join(outsideDir, "new.txt")), ask: "ask", auto: "ask", full: "allow" },
    { name: "编辑 · 项目内文件", call: () => edit(join(cwd, "readme.txt")), ask: "ask", auto: "ask", full: "allow" },
    // —— 执行命令（无害命令也进入审批）
    { name: "执行命令 · bash", call: () => command("bash", "echo hi"), ask: "ask", auto: "ask", full: "allow" },
    { name: "执行命令 · powershell", call: () => command("powershell", "Write-Output hi"), ask: "ask", auto: "ask", full: "allow" },
    // —— 性质不明
    { name: "未知工具", call: () => unknown("grep", { pattern: "x" }), ask: "ask", auto: "ask", full: "allow" },
  ];
}

describe("三档判定表（US07）：请求逐次确认；自动只放行范围内可确认的只读操作；完全访问直接执行", () => {
  const rows = table().filter((r) => (!r.windowsOnly || IS_WIN) && (junctionOk || !r.name.includes("junction")));
  for (const row of rows) {
    for (const mode of MODES) {
      it(`${row.name} × ${mode} → ${row[mode]}`, () => {
        expect(decideToolCall(row.call(), mode, scope(), confirmRealPath)).toBe(row[mode]);
      });
    }
  }

  it("项目目录本身是 junction：按真实路径比较，其内文件仍是范围内", () => {
    const linked = join(root, "project-link");
    symlinkSync(cwd, linked, IS_WIN ? "junction" : "dir");
    try {
      expect(decideToolCall(read(join(linked, "readme.txt")), "auto", { cwd: linked, skillDirs: [] }, confirmRealPath)).toBe("allow");
    } finally {
      rmdirSync(linked);
    }
  });

  it("~ 按用户主目录展开：主目录在范围外时进入审批，主目录就是会话范围时放行", () => {
    const key = IS_WIN ? "USERPROFILE" : "HOME";
    const saved = process.env[key];
    process.env[key] = outsideDir;
    try {
      expect(decideToolCall(read("~/secret.txt"), "auto", scope(), confirmRealPath)).toBe("ask");
      expect(decideToolCall(read("~/secret.txt"), "auto", { cwd: outsideDir, skillDirs: [] }, confirmRealPath)).toBe("allow");
    } finally {
      if (saved === undefined) delete process.env[key];
      else process.env[key] = saved;
    }
  });
});

describe("工具动作分类（P6）", () => {
  it("read = 只读；edit / write = 写；bash / powershell = 执行命令；其余性质不明", () => {
    expect(classifyToolCall(read("a"))).toBe("read");
    expect(classifyToolCall(write("a"))).toBe("write");
    expect(classifyToolCall(edit("a"))).toBe("write");
    expect(classifyToolCall(command("bash", "ls"))).toBe("command");
    expect(classifyToolCall(command("powershell", "dir"))).toBe("command");
    expect(classifyToolCall({ toolCallId: "c", toolName: "grep", input: { pattern: "x" } })).toBe("unknown");
  });
});

describe("按会话范围构造的策略（每会话一个实例）", () => {
  it("decide 每次读取调用方传入的当前档位；范围在构造时给定", () => {
    const policy = threeModePolicy(scope());
    expect(policy.decide(read(join(cwd, "readme.txt")), "ask")).toBe("ask");
    expect(policy.decide(read(join(cwd, "readme.txt")), "auto")).toBe("allow");
    expect(policy.decide(write(join(cwd, "a.txt")), "auto")).toBe("ask");
  });
});

describe("「总是允许」的操作键：工具名 + 规范化后的目标", () => {
  it("路径工具：同一实际路径的不同写法（分隔符 / 大小写 / 相对 / 符号链接）键相同；内容不同不算不同操作", () => {
    const keys = [
      permissionKey(read("readme.txt"), scope(), confirmRealPath),
      permissionKey(read("./readme.txt"), scope(), confirmRealPath),
      permissionKey(read(join(cwd, "readme.txt")), scope(), confirmRealPath),
    ];
    expect(new Set(keys).size).toBe(1);
    // 内容不同仍是同一实际操作（目标相同）
    expect(permissionKey(write(join(cwd, "a.txt")), scope(), confirmRealPath)).toBe(
      permissionKey({ ...write(join(cwd, "a.txt")), input: { path: join(cwd, "a.txt"), content: "别的" } }, scope(), confirmRealPath),
    );
  });

  it("命令：规范化空白后的命令行相同即同一操作；不同命令不同；与路径工具不同名不混", () => {
    expect(permissionKey(command("bash", "  echo   a   b  "), scope(), confirmRealPath)).toBe(permissionKey(command("bash", "echo a b"), scope(), confirmRealPath));
    expect(permissionKey(command("bash", "echo a"), scope(), confirmRealPath)).not.toBe(permissionKey(command("bash", "echo b"), scope(), confirmRealPath));
    expect(permissionKey(command("bash", "echo a"), scope(), confirmRealPath)).not.toBe(permissionKey(command("powershell", "echo a"), scope(), confirmRealPath));
    expect(permissionKey(read(join(cwd, "a.txt")), scope(), confirmRealPath)).not.toBe(permissionKey(write(join(cwd, "a.txt")), scope(), confirmRealPath));
  });

  it("目标尚不存在（无法解析）时键退回字面解析的绝对路径，同一目标的不同写法仍同键", () => {
    expect(permissionKey(write("new/out.txt"), scope(), confirmRealPath)).toBe(permissionKey(write(join(cwd, "new", "out.txt")), scope(), confirmRealPath));
  });
});

describe.skipIf(!IS_WIN)("Windows 路径写法差异", () => {
  it("大小写与正反斜杠差异不改变范围内判定与操作键", () => {
    const variant = join(cwd, "readme.txt").toUpperCase().replace(/\\/g, "/");
    expect(decideToolCall(read(variant), "auto", scope(), confirmRealPath)).toBe("allow");
    expect(permissionKey(read(variant), scope(), confirmRealPath)).toBe(permissionKey(read("readme.txt"), scope(), confirmRealPath));
  });
});

// 用途：三档权限策略（#102；US07 / ID05）—— 纯判定：按会话权限档位、工具动作与会话范围（工作目录 + 本会话已加载的 Skill 目录）给出 allow / ask / deny。
//   请求（ask）：每个工具动作逐次确认；
//   自动（auto，缺省）：只放行「项目目录或本会话已加载 Skill 目录内、可确认的只读操作」——写文件、执行命令、越出范围、无法确认（路径解析不了）一律进入审批；
//   完全访问（full）：用户显式选择后直接执行。
// 路径判定与 SDK 内置工具同规则解析（剥离 @ 前缀、Unicode 空白归一、Git Bash 盘符路径、~ 展开、file:// URL、相对路径按会话工作目录拼接并消解 ..），
// 再跟进符号链接 / junction 取真实路径后比较范围；解析失败按「无法确认」处理，进入审批而不放行。
// 「总是允许」的操作键也由本模块给出：工具名 + 规范化后的目标（路径工具 = 真实绝对路径，命令 = 规范化空白后的命令行）。
import { realpathSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type { PermMode } from "@kanban/ipc-schema";
import { operationKey, type ToolCallRequest, type ToolPolicy, type ToolVerdict } from "./tool-gate";

/** 工具动作分类（DECISIONS P6）：read = 只读；edit / write = 写；bash / powershell = 执行命令；其余性质不明 */
export type ToolAction = "read" | "write" | "command" | "unknown";

/** 会话范围：自动档放行只读操作的边界 */
export interface ToolScope {
  /** 会话工作目录（项目目录） */
  cwd: string;
  /** 本会话已加载的 Skill 目录 */
  skillDirs: readonly string[];
}

/** 路径确认器：把工具参数里的原始路径解析成真实绝对路径；解析不了返回 null（= 无法确认） */
export type PathConfirmer = (rawPath: unknown, cwd: string) => string | null;

/** SDK normalizePath 同款的 Unicode 空白字符集 */
const UNICODE_SPACES = /[\u00A0\u2000-\u200A\u202F\u205F\u3000]/g;

/** Git Bash / MSYS / Cygwin / WSL 的盘符路径（/c/... → C:\...），与 SDK normalizeWindowsShellPath 同规则 */
function windowsShellPath(filePath: string): string {
  if (!filePath.startsWith("/") || filePath.startsWith("//") || filePath.includes("\\")) return filePath;
  const match = filePath.match(/^\/(?:mnt\/|cygdrive\/)?([a-z])(?:\/(.*))?$/i);
  if (!match) return filePath;
  return `${match[1].toUpperCase()}:\\${match[2]?.replaceAll("/", "\\") ?? ""}`;
}

/**
 * 把工具参数里的原始路径做成绝对路径（只做字面解析，不碰文件系统）：规则与 SDK 内置工具的路径解析一致，
 * 这样「确认的路径」就是工具实际会读写的路径。原始值不是字符串或为空返回 null。
 */
export function lexicalAbsolutePath(rawPath: unknown, cwd: string): string | null {
  if (typeof rawPath !== "string") return null;
  let p = rawPath.replace(UNICODE_SPACES, " ");
  if (p.startsWith("@")) p = p.slice(1);
  if (process.platform === "win32") p = windowsShellPath(p);
  if (p === "~") return homedir();
  if (p.startsWith("~/") || (process.platform === "win32" && p.startsWith("~\\"))) return join(homedir(), p.slice(2));
  if (p.startsWith("file://")) {
    try {
      return fileURLToPath(p);
    } catch {
      return null;
    }
  }
  if (p === "") return null;
  return resolve(cwd, p);
}

/** 生产路径确认器：字面解析后跟进符号链接 / junction 取真实路径；目标不存在或不可解析返回 null */
export const confirmRealPath: PathConfirmer = (rawPath, cwd) => {
  const absolute = lexicalAbsolutePath(rawPath, cwd);
  if (absolute === null) return null;
  try {
    return realpathSync(absolute);
  } catch {
    return null;
  }
};

/** 工具动作分类 */
export function classifyToolCall(call: ToolCallRequest): ToolAction {
  if (call.toolName === "read") return "read";
  if (call.toolName === "edit" || call.toolName === "write") return "write";
  if (call.toolName === "bash" || call.toolName === "powershell") return "command";
  return "unknown";
}

/** 路径比较键：分隔符归一为 /、去尾分隔符；Windows 文件系统大小写不敏感故折叠大小写 */
function pathKey(p: string): string {
  const unified = p.replace(/\\/g, "/").replace(/\/+$/, "") || "/";
  return process.platform === "win32" ? unified.toLowerCase() : unified;
}

/** target 是否就是 root 或位于 root 之内（比较前两边都归一化分隔符） */
export function isPathWithin(root: string, target: string): boolean {
  const r = pathKey(root);
  const t = pathKey(target);
  return t === r || t.startsWith(r === "/" ? "/" : `${r}/`);
}

/** 只读操作且目标可确认落在会话范围内（项目目录或任一已加载 Skill 目录） */
function isReadOnlyWithinScope(call: ToolCallRequest, scope: ToolScope, confirmPath: PathConfirmer): boolean {
  if (classifyToolCall(call) !== "read") return false;
  const target = confirmPath(call.input.path, scope.cwd);
  if (target === null) return false;
  // 范围目录本身也取真实路径：项目目录可能是 junction，按字面比较会把范围内文件全部误判为范围外
  return [scope.cwd, ...scope.skillDirs].some((dir) => {
    const root = confirmPath(dir, scope.cwd);
    return root !== null && isPathWithin(root, target);
  });
}

/** 三档判定（纯函数）：full 直接放行；auto 只放行范围内可确认的只读操作；其余进入审批 */
export function decideToolCall(call: ToolCallRequest, mode: PermMode, scope: ToolScope, confirmPath: PathConfirmer = confirmRealPath): ToolVerdict {
  if (mode === "full") return "allow";
  if (mode === "auto" && isReadOnlyWithinScope(call, scope, confirmPath)) return "allow";
  return "ask";
}

/** 按会话范围构造策略（每会话一个实例：范围 = 该会话的工作目录与已加载 Skill 目录；档位由拦截点在每次调用时传入） */
export type ToolPolicyFactory = (scope: ToolScope) => ToolPolicy;

/** 三档策略工厂 */
export const threeModePolicy: ToolPolicyFactory = (scope) => ({
  decide: (call, mode) => decideToolCall(call, mode, scope),
});

/** 命令行规范化：全部空白序列折叠为单个空格并去首尾空白（同一命令的不同排版仍是同一操作） */
function collapseWhitespace(text: string): string {
  return text.trim().replace(/\s+/g, " ");
}

/**
 * 「总是允许」的操作键 = 工具名 + 规范化后的目标，与调用 id 无关：
 * 路径工具（read / edit / write）用真实绝对路径（目标尚不存在时退回字面解析的绝对路径）——写同一文件的不同内容仍是同一操作；
 * 命令（bash / powershell）用规范化空白后的命令行；其余工具退回「工具名 + 规范化参数」。
 */
export function permissionKey(call: ToolCallRequest, scope: ToolScope, confirmPath: PathConfirmer = confirmRealPath): string {
  const action = classifyToolCall(call);
  if (action === "read" || action === "write") {
    const target = confirmPath(call.input.path, scope.cwd) ?? lexicalAbsolutePath(call.input.path, scope.cwd);
    return target === null ? operationKey(call) : `${call.toolName}\npath ${pathKey(target)}`;
  }
  if (action === "command") {
    const line = typeof call.input.command === "string" ? collapseWhitespace(call.input.command) : operationKey(call);
    return `${call.toolName}\ncmd ${line}`;
  }
  return operationKey(call);
}

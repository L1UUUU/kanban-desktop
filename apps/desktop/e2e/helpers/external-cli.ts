// 用途：外部 CLI 隔离验收的进程辅助（#105 / #106 复用；US02）—— 在给定目录拉起外部 CLI 进程（只做「进程存在」层面使用：
// 本机已装 npm 全局 vendored codex.exe 时启动 `codex.exe app-server` 并配死代理与空 stdin，绝不发提示、绝不产生模型请求；
// 缺真实二进制时退回等价的长驻 PowerShell 进程），支持 OS 级存活核对与彻底清场。
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { existsSync } from "node:fs";
import { join } from "node:path";

/** 外部 CLI 进程句柄（存活断言与强制清理） */
export interface ExternalCliHandle {
  readonly pid: number;
  readonly kind: "real-codex" | "fallback-powershell";
  readonly exePath: string;
  readonly cwd: string;
  readonly label: string;
  /** OS 级存活检测（process.kill(pid, 0)） */
  isAlive(): boolean;
  /** 终止该进程树（Windows 用 taskkill /F /T 确保无孤儿） */
  stop(): void;
}

/** 查找本机 npm 全局 vendored codex.exe（与旧 residue-service 匹配的真实 exe 同路径，不导入含 import.meta 的主入口） */
export function findInstalledCodexExe(): string | null {
  if (process.platform !== "win32") return null;
  const appData = process.env.APPDATA;
  if (!appData) return null;
  const exe = join(
    appData,
    "npm",
    "node_modules",
    "@openai",
    "codex",
    "node_modules",
    "@openai",
    "codex-win32-x64",
    "vendor",
    "x86_64-pc-windows-msvc",
    "bin",
    "codex.exe",
  );
  return existsSync(exe) ? exe : null;
}

/** 判断 pid 当前是否存活（0 信号不发真实信号，只探测进程存在） */
export function isPidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

/** 强制清理指定进程树（幂等：已退出时忽略） */
function forceStopPid(pid: number, child: ChildProcess): void {
  if (process.platform === "win32") {
    spawnSync("taskkill", ["/F", "/T", "/PID", String(pid)], { stdio: "ignore" });
  } else {
    try {
      child.kill("SIGKILL");
    } catch {
      /* 已退出忽略 */
    }
  }
}

/**
 * 在指定 cwd 启动一个独立外部 CLI 进程（只做进程存在层面，绝不发提示、绝不发模型请求）。
 * 优先使用真实 codex.exe（app-server 模式等待 stdin + 死代理封锁出网），未装则回退长驻 PowerShell。
 */
export async function spawnExternalCli(cwd: string, label: string): Promise<ExternalCliHandle> {
  const realExe = findInstalledCodexExe();
  const kind: ExternalCliHandle["kind"] = realExe ? "real-codex" : "fallback-powershell";
  const exePath = realExe ?? "powershell.exe";
  const args = realExe
    ? ["app-server"]
    : ["-NoProfile", "-Command", `Write-Output "external-cli-${label}"; Start-Sleep -Seconds 300`];
  // 死代理封锁外部进程的一切潜在出网，且 stdin 不写任何字节（确保零模型请求）
  const env = {
    ...process.env,
    HTTP_PROXY: "http://127.0.0.1:1",
    HTTPS_PROXY: "http://127.0.0.1:1",
    ALL_PROXY: "http://127.0.0.1:1",
    http_proxy: "http://127.0.0.1:1",
    https_proxy: "http://127.0.0.1:1",
    all_proxy: "http://127.0.0.1:1",
  };
  const child = spawn(exePath, args, { cwd, env, stdio: ["pipe", "pipe", "pipe"], windowsHide: true });
  const pid = child.pid;
  if (!pid) {
    forceStopPid(0, child);
    throw new Error(`启动外部 CLI 失败（${label}，exe=${exePath}）`);
  }
  // 短等 300ms 确认进程稳定存活、不是启动即退
  await new Promise((r) => setTimeout(r, 300));
  if (child.exitCode !== null || !isPidAlive(pid)) {
    throw new Error(`外部 CLI 启动后即退出（${label}，exitCode=${String(child.exitCode)}）`);
  }
  return {
    pid,
    kind,
    exePath,
    cwd,
    label,
    isAlive: () => child.exitCode === null && isPidAlive(pid),
    stop: () => forceStopPid(pid, child),
  };
}

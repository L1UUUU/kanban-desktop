// 用途：整机 e2e 的 Windows 进程级查询 helper（#99 起）—— CIM 全量进程快照（PID/PPID/Name/CommandLine）、按后代求进程树、
// 按名查询我方 Job Object（LimitFlags 与成员 pid 清单）。校验工具子进程收尾时用它做机制级断言，而不是只数进程消失
// （开发机运行环境自身会把测试进程树放进另一个 job，会掩盖「归零」；依据见 docs/acceptance/stage4/job-object-kill-evidence.md）。
import { execFileSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { rmTmpDir } from "../../tests/rm-tmp-dir";

/** 进程记录（Win32_Process 投影） */
export interface ProcRecord {
  pid: number;
  ppid: number;
  name: string;
  cmd: string;
}

/** 按名查询到的 Job Object 信息 */
export interface NamedJobInfo {
  /** LimitFlags（0x2000 = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE） */
  flags: number;
  /** 成员 pid 清单 */
  pids: number[];
}

/** 同步执行 PowerShell 并返回 stdout（trim；失败返回空串） */
function psSync(command: string): string {
  try {
    return execFileSync("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", command], {
      encoding: "utf8",
      windowsHide: true,
      maxBuffer: 32 * 1024 * 1024,
    }).trim();
  } catch {
    return "";
  }
}

/** OS 句柄级进程快照：全量 Win32_Process（PID/PPID/Name/CommandLine） */
export function snapshotProcesses(): ProcRecord[] {
  const out = psSync("Get-CimInstance Win32_Process | Select-Object ProcessId,ParentProcessId,Name,CommandLine | ConvertTo-Json -Compress");
  if (!out) return [];
  const raw = JSON.parse(out) as Array<Record<string, unknown>> | Record<string, unknown>;
  const list = Array.isArray(raw) ? raw : [raw];
  return list.map((r) => ({
    pid: Number(r.ProcessId),
    ppid: Number(r.ParentProcessId),
    name: String(r.Name ?? ""),
    cmd: String(r.CommandLine ?? ""),
  }));
}

/** 快照中 rootPid 的全部严格后代（Windows 不重挂父：孤儿的 ParentProcessId 仍指向已死的父，可被抓获） */
export function descendantsOf(procs: ProcRecord[], rootPid: number): ProcRecord[] {
  const hit = new Set<number>();
  let changed = true;
  while (changed) {
    changed = false;
    for (const p of procs) {
      if (p.pid !== rootPid && !hit.has(p.pid) && (p.ppid === rootPid || hit.has(p.ppid))) {
        hit.add(p.pid);
        changed = true;
      }
    }
  }
  return procs.filter((p) => hit.has(p.pid));
}

/** 命令行含 marker 的存活进程（排除查询用的 powershell 自身——其命令行同样含 marker） */
export function processesWithMarker(marker: string): ProcRecord[] {
  return snapshotProcesses().filter((p) => p.cmd.includes(marker) && !/^powershell\.exe$/i.test(p.name));
}

/** 按名查询 Job Object 的 PS 脚本：LimitFlags（KILL_ON_JOB_CLOSE 是否布防）+ 成员 pid 清单；ASCII-only（PS 5.1 无 BOM 按 ANSI 解析） */
const JOB_QUERY_PS = [
  "param([string]$JobName_)",
  "$src = @'",
  "using System;",
  "using System.Runtime.InteropServices;",
  "public static class JobQueryNative {",
  '  [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)] public static extern IntPtr OpenJobObject(uint a, bool i, string n);',
  '  [DllImport("kernel32.dll", SetLastError = true)] public static extern bool QueryInformationJobObject(IntPtr h, int c, byte[] i, int cb, out uint rl);',
  "}",
  "'@",
  "Add-Type -TypeDefinition $src",
  "$job = [JobQueryNative]::OpenJobObject(4, $false, $JobName_)",
  "if ($job -eq [IntPtr]::Zero) { Write-Output 'NOTFOUND'; exit }",
  "$buf = New-Object byte[] 64",
  "$rl = [uint32]0",
  "if (-not [JobQueryNative]::QueryInformationJobObject($job, 2, $buf, 64, [ref]$rl)) { Write-Output 'QFAIL-LIMIT'; exit }",
  "$flags = [BitConverter]::ToUInt32($buf, 16)",
  "$buf2 = New-Object byte[] 8192",
  "if (-not [JobQueryNative]::QueryInformationJobObject($job, 3, $buf2, 8192, [ref]$rl)) { Write-Output 'QFAIL-PIDS'; exit }",
  "$n = [BitConverter]::ToUInt32($buf2, 4)",
  "$pids = @()",
  "for ($i = 0; $i -lt $n; $i++) { $pids += [BitConverter]::ToUInt64($buf2, 8 + $i * 8) }",
  "Write-Output ('FLAGS=0x{0:X} PIDS={1}' -f $flags, ($pids -join ','))",
].join("\n");

/** 按名查询我方 Job Object：null = 名字已消失（job 已销毁）；否则返回 LimitFlags 与成员 pid 清单 */
export function queryNamedJob(jobName: string): NamedJobInfo | null {
  const dir = mkdtempSync(join(tmpdir(), "kb-jobquery-"));
  try {
    const script = join(dir, "query.ps1");
    writeFileSync(script, `${JOB_QUERY_PS}\n`, "utf8");
    const out = psSync(`& '${script.replace(/'/g, "''")}' -JobName_ '${jobName.replace(/'/g, "''")}'`);
    if (!out || out.includes("NOTFOUND") || out.includes("QFAIL")) return null;
    const m = /^FLAGS=0x([0-9A-Fa-f]+) PIDS=([\d,]*)$/.exec(out);
    if (!m) return null;
    return { flags: parseInt(m[1], 16), pids: m[2] ? m[2].split(",").map(Number) : [] };
  } finally {
    // 临时脚本目录：PowerShell 刚退出时句柄释放有延迟，带重试删；删不掉由 helper 告警放行（queryNamedJob 保持同步）
    rmTmpDir(dir);
  }
}

/** 轮询等待条件成立（进程事件为异步流） */
export async function waitForCondition(cond: () => boolean, timeoutMs: number, what: string): Promise<void> {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    if (cond()) return;
    await new Promise((r) => setTimeout(r, 500));
  }
  throw new Error(`等待超时（${timeoutMs}ms）：${what}`);
}

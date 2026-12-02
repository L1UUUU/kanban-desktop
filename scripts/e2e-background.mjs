// 用途：整机 e2e 隐藏桌面启动器 —— 把命令及其整棵进程树放到一个隐藏的 Windows 桌面对象上运行，被测 Electron 窗口不出现在用户桌面、
//       不抢焦点，截图与断言不受影响；透传退出码。用法：node scripts/e2e-background.mjs -- <命令...>
// 说明：详见 docs/testing.md「整机 e2e 后台运行」。判定规则与命令行转义是纯函数并单独导出，供 apps/desktop/tests 的 A 类测试导入。
//       原生部分（Win32 桌面 / Job / CreateProcess）以 PowerShell + C# 源码字符串的形式装在本文件里，经 -EncodedCommand
//      （UTF-16LE 的 base64）传给 powershell.exe：不落盘 .ps1（PS 5.1 会把无 BOM 文件按 ANSI 解析）、不产生临时文件。
import { spawnSync } from "node:child_process";
import { pathToFileURL } from "node:url";

/** 判定命令以哪种方式运行（纯函数，不含任何系统调用）
 * @param {{ isWindows: boolean, ci: boolean, disabled: boolean, desktop: "input" | "other" | "unknown" }} facts
 *   isWindows：宿主是否 Windows；ci：CI 环境变量非空；disabled：KANBAN_E2E_BACKGROUND=0 显式关闭；
 *   desktop：当前线程桌面是否就是输入桌面（input=是；other=已在非输入桌面；unknown=尚未探测或探测失败）
 * @returns {{ background: boolean, reason: string | null }} background=是否经隐藏桌面运行；直接运行时 reason 给出原因 */
export function decideBackgroundMode(facts) {
  // 顺序即优先级：先判无需系统调用的廉价条件，桌面关系只在其余条件都放行后才需要探测
  if (!facts.isWindows) return { background: false, reason: "非 Windows 平台" };
  if (facts.ci) return { background: false, reason: "CI 环境" };
  if (facts.disabled) return { background: false, reason: "KANBAN_E2E_BACKGROUND=0 已显式关闭" };
  // 已在非输入桌面（例如被另一个隐藏桌面启动器包住）：直接运行，不嵌套。探测失败时按「就在输入桌面」处理——
  // 宁可多建一个隐藏桌面，也不能让被测窗口落到用户桌面上
  if (facts.desktop === "other") return { background: false, reason: "已处于非输入桌面（不嵌套）" };
  return { background: true, reason: null };
}

/** 含这些字符的参数必须加引号：空白与双引号是 MSVCRT 解析规则的要求，其余是 cmd.exe 会当作语法字符处理的元字符 */
const NEEDS_QUOTE = /[\s"&|<>()^]/;

/** 把单个参数按 Windows 命令行规则转义（CommandLineToArgvW / CRT argv 的逆运算）：加引号、内部双引号写成 \" 并加倍其前的反斜杠、
 *  加倍收尾引号前的反斜杠。命令行随后交给 cmd.exe 执行，所以 cmd 元字符也一并靠加引号保护。
 *  已知限制（cmd.exe 固有，本仓库命令不涉及）：参数里的 %VAR% 会被 cmd 展开；参数含 ASCII 双引号时 cmd 的引号奇偶会被打乱。 */
export function quoteWindowsArg(arg) {
  // 空参数没有可裸露的内容，必须写成一对引号
  const quoted = arg === "" || NEEDS_QUOTE.test(arg);
  let out = quoted ? '"' : "";
  let backslashes = 0;
  for (const ch of arg) {
    if (ch === "\\") {
      backslashes += 1;
      continue;
    }
    // 反斜杠只有在紧邻双引号时才有转义含义，所以攒到看见下一个字符再决定写几个
    if (ch === '"') out += "\\".repeat(backslashes * 2);
    else out += "\\".repeat(backslashes);
    backslashes = 0;
    out += ch === '"' ? '\\"' : ch;
  }
  // 收尾引号前的反斜杠要加倍，否则第一个反斜杠会转义掉收尾引号
  out += "\\".repeat(quoted ? backslashes * 2 : backslashes);
  if (quoted) out += '"';
  return out;
}

/** 把 argv 数组拼成一条命令行：逐参数转义后以单个空格连接 */
export function buildCommandLine(args) {
  return args.map(quoteWindowsArg).join(" ");
}

/** 给命令行套上 cmd.exe 的执行尾巴：/d 关闭 AutoRun，/s 配合 /c 只剥首尾两个引号、内部原样保留，
 *  使 playwright 这类 .cmd 垫片能被解析。完整命令行 = quoteWindowsArg(ComSpec) + 本函数结果 */
export function cmdTail(commandLine) {
  return `/d /s /c "${commandLine}"`;
}

/** 探测线程桌面与输入桌面关系的 PowerShell + C# 源码（stdout 只输出一个 token：input / other / unknown） */
const DESKTOP_PROBE_PS = String.raw`$ProgressPreference = 'SilentlyContinue'
try {
Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
using System.Text;
public static class KanbanDesktopProbe {
  [DllImport("user32.dll", SetLastError = true)] static extern IntPtr GetThreadDesktop(uint dwThreadId);
  [DllImport("kernel32.dll")] static extern uint GetCurrentThreadId();
  [DllImport("user32.dll", SetLastError = true)] static extern IntPtr OpenInputDesktop(uint dwFlags, bool fInherit, uint dwDesiredAccess);
  [DllImport("user32.dll", CharSet = CharSet.Unicode, SetLastError = true)] static extern bool GetUserObjectInformationW(IntPtr hObj, int nIndex, StringBuilder pvInfo, int nLength, out int lpnLengthNeeded);
  [DllImport("user32.dll")] static extern bool CloseDesktop(IntPtr h);
  const int UOI_NAME = 2;
  const uint DESKTOP_READOBJECTS = 0x0001;
  static string Name(IntPtr h) {
    StringBuilder sb = new StringBuilder(256);
    int needed;
    if (!GetUserObjectInformationW(h, UOI_NAME, sb, sb.Capacity * 2, out needed)) return null;
    return sb.ToString();
  }
  public static string Probe() {
    IntPtr input = OpenInputDesktop(0, false, DESKTOP_READOBJECTS);
    if (input == IntPtr.Zero) return "unknown";
    try {
      string thread = Name(GetThreadDesktop(GetCurrentThreadId()));
      string current = Name(input);
      if (thread == null || current == null) return "unknown";
      return thread == current ? "input" : "other";
    } finally { CloseDesktop(input); }
  }
}
'@
[Console]::Out.Write([KanbanDesktopProbe]::Probe())
} catch {
[Console]::Out.Write('unknown')
}
`;

/** 隐藏桌面启动器的 PowerShell + C# 源码。命令行、工作目录、要监视的父进程 pid 经环境变量传入（KANBAN_E2E_BG_*），
 *  读出后立即从进程环境移除，不泄漏给被测进程树。提示行由 C# 侧 Say 写 stderr。 */
const HIDDEN_DESKTOP_LAUNCH_PS = String.raw`$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
$cmdLine = $env:KANBAN_E2E_BG_CMDLINE
$workDir = $env:KANBAN_E2E_BG_CWD
$parentPid = 0
[int]::TryParse($env:KANBAN_E2E_BG_PARENT_PID, [ref]$parentPid) | Out-Null
[Environment]::SetEnvironmentVariable('KANBAN_E2E_BG_CMDLINE', $null)
[Environment]::SetEnvironmentVariable('KANBAN_E2E_BG_CWD', $null)
[Environment]::SetEnvironmentVariable('KANBAN_E2E_BG_PARENT_PID', $null)
try {
Add-Type -TypeDefinition @'
using System;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;
public static class KanbanE2eLauncher {
  [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
  public struct STARTUPINFO {
    public int cb;
    public string lpReserved, lpDesktop, lpTitle;
    public int dwX, dwY, dwXSize, dwYSize, dwXCountChars, dwYCountChars, dwFillAttribute, dwFlags;
    public short wShowWindow, cbReserved2;
    public IntPtr lpReserved2, hStdInput, hStdOutput, hStdError;
  }
  [StructLayout(LayoutKind.Sequential)]
  public struct PROCESS_INFORMATION { public IntPtr hProcess, hThread; public int dwProcessId, dwThreadId; }
  [StructLayout(LayoutKind.Sequential)]
  public struct JOBOBJECT_BASIC_LIMIT_INFORMATION {
    public long PerProcessUserTimeLimit, PerJobUserTimeLimit;
    public uint LimitFlags;
    public UIntPtr MinimumWorkingSetSize, MaximumWorkingSetSize;
    public uint ActiveProcessLimit;
    public UIntPtr Affinity;
    public uint PriorityClass, SchedulingClass;
  }
  [StructLayout(LayoutKind.Sequential)]
  public struct IO_COUNTERS { public ulong ReadOperationCount, WriteOperationCount, OtherOperationCount, ReadTransferCount, WriteTransferCount, OtherTransferCount; }
  [StructLayout(LayoutKind.Sequential)]
  public struct JOBOBJECT_EXTENDED_LIMIT_INFORMATION {
    public JOBOBJECT_BASIC_LIMIT_INFORMATION BasicLimitInformation;
    public IO_COUNTERS IoInfo;
    public UIntPtr ProcessMemoryLimit, JobMemoryLimit, PeakProcessMemoryUsed, PeakJobMemoryUsed;
  }
  [DllImport("user32.dll", CharSet = CharSet.Unicode, SetLastError = true)] static extern IntPtr CreateDesktopW(string lpszDesktop, IntPtr lpszDevice, IntPtr pDevmode, uint dwFlags, uint dwDesiredAccess, IntPtr lpsa);
  [DllImport("user32.dll")] static extern bool CloseDesktop(IntPtr h);
  [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)] static extern bool CreateProcessW(string lpApplicationName, string lpCommandLine, IntPtr lpProcessAttributes, IntPtr lpThreadAttributes, bool bInheritHandles, uint dwCreationFlags, IntPtr lpEnvironment, string lpCurrentDirectory, ref STARTUPINFO lpStartupInfo, out PROCESS_INFORMATION lpProcessInformation);
  [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)] static extern IntPtr CreateJobObjectW(IntPtr lpJobAttributes, string lpName);
  [DllImport("kernel32.dll", SetLastError = true)] static extern bool SetInformationJobObject(IntPtr hJob, int infoClass, ref JOBOBJECT_EXTENDED_LIMIT_INFORMATION info, int cb);
  [DllImport("kernel32.dll", SetLastError = true)] static extern bool AssignProcessToJobObject(IntPtr hJob, IntPtr hProcess);
  [DllImport("kernel32.dll", SetLastError = true)] static extern uint ResumeThread(IntPtr hThread);
  [DllImport("kernel32.dll", SetLastError = true)] static extern IntPtr OpenProcess(uint dwDesiredAccess, bool bInheritHandle, uint dwProcessId);
  [DllImport("kernel32.dll", SetLastError = true)] static extern bool TerminateJobObject(IntPtr hJob, uint uExitCode);
  [DllImport("kernel32.dll", SetLastError = true)] static extern bool TerminateProcess(IntPtr hProcess, uint uExitCode);
  [DllImport("kernel32.dll", SetLastError = true)] static extern uint WaitForSingleObject(IntPtr hHandle, uint dwMilliseconds);
  [DllImport("kernel32.dll", SetLastError = true)] static extern bool GetExitCodeProcess(IntPtr hProcess, out uint lpExitCode);
  [DllImport("kernel32.dll")] static extern bool CloseHandle(IntPtr h);
  [DllImport("kernel32.dll")] static extern IntPtr GetStdHandle(int nStdHandle);
  [DllImport("kernel32.dll")] static extern bool GetConsoleMode(IntPtr hConsoleHandle, out uint lpMode);

  // 启动器自己的提示行：stderr 是控制台时交给 .NET 按控制台代码页编码，否则直接写 UTF-8 字节（管道/文件消费方一律按 UTF-8 读）
  static void Say(string text) {
    uint mode;
    if (GetConsoleMode(GetStdHandle(-12), out mode)) { Console.Error.WriteLine(text); return; }
    byte[] bytes = new UTF8Encoding(false).GetBytes(text + Environment.NewLine);
    Stream err = Console.OpenStandardError();
    err.Write(bytes, 0, bytes.Length);
    err.Flush();
  }

  // 返回子进程退出码；子进程无法创建时返回 126；启动器父进程消失导致清场时返回 130
  public static int Run(string desktop, string commandLine, string workDir, int parentPid) {
    const uint GENERIC_ALL = 0x10000000;
    const int STARTF_USESTDHANDLES = 0x100;
    const uint CREATE_SUSPENDED = 0x4;
    const uint CREATE_NO_WINDOW = 0x08000000;
    const uint JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE = 0x2000;
    const int JobObjectExtendedLimitInformation = 9;
    const uint SYNCHRONIZE = 0x100000;
    const uint WAIT_OBJECT_0 = 0;
    const int PARENT_GONE = 130;

    // 用句柄（而非 pid）监视启动器进程：监视期间 pid 不会被复用
    IntPtr parent = parentPid > 0 ? OpenProcess(SYNCHRONIZE, false, (uint)parentPid) : IntPtr.Zero;

    IntPtr hdesk = CreateDesktopW(desktop, IntPtr.Zero, IntPtr.Zero, 0, GENERIC_ALL, IntPtr.Zero);
    // 隐藏桌面建不出来不能让 e2e 不可用：如实提示后改在当前桌面前台运行（Job 与父进程监视照常生效）
    if (hdesk == IntPtr.Zero)
      Say("[e2e-background] 隐藏桌面创建失败（CreateDesktopW Win32 错误 " + Marshal.GetLastWin32Error() + "），改为前台运行");
    IntPtr hjob = IntPtr.Zero;
    try {
      if (hdesk != IntPtr.Zero) {
        hjob = CreateJobObjectW(IntPtr.Zero, null);
        if (hjob != IntPtr.Zero) {
          JOBOBJECT_EXTENDED_LIMIT_INFORMATION info = new JOBOBJECT_EXTENDED_LIMIT_INFORMATION();
          info.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
          SetInformationJobObject(hjob, JobObjectExtendedLimitInformation, ref info, Marshal.SizeOf(typeof(JOBOBJECT_EXTENDED_LIMIT_INFORMATION)));
        }
      }
      STARTUPINFO si = new STARTUPINFO();
      si.cb = Marshal.SizeOf(typeof(STARTUPINFO));
      si.lpDesktop = hdesk != IntPtr.Zero ? desktop : null;
      uint flags = CREATE_SUSPENDED;
      uint mode;
      // 输出是管道 / 文件（自动化）时把标准句柄交给子进程且不带控制台；交互控制台下按默认继承
      if (!GetConsoleMode(GetStdHandle(-11), out mode)) {
        si.dwFlags = STARTF_USESTDHANDLES;
        flags |= CREATE_NO_WINDOW;
        si.hStdInput = GetStdHandle(-10);
        si.hStdOutput = GetStdHandle(-11);
        si.hStdError = GetStdHandle(-12);
      }
      PROCESS_INFORMATION pi;
      if (!CreateProcessW(null, commandLine, IntPtr.Zero, IntPtr.Zero, true, flags, IntPtr.Zero, workDir, ref si, out pi)) {
        Say("[e2e-background] 子进程创建失败（CreateProcessW Win32 错误 " + Marshal.GetLastWin32Error() + "）");
        return 126;
      }
      // 放行前先进 Job：子进程及其之后拉起的全部子孙都在 Job 内，启动器一死整棵树随之退出
      if (hjob != IntPtr.Zero && !AssignProcessToJobObject(hjob, pi.hProcess))
        Say("[e2e-background] 警告：子进程未能加入 Job（Win32 错误 " + Marshal.GetLastWin32Error() + "），启动器被杀时不会自动清场");
      ResumeThread(pi.hThread);
      Say(hdesk != IntPtr.Zero
        ? "[e2e-background] 已在隐藏桌面上运行（不显示窗口）"
        : "[e2e-background] 已在前台运行");

      bool tornDown = false;
      for (;;) {
        if (WaitForSingleObject(pi.hProcess, 1000) == WAIT_OBJECT_0) break;
        // 启动器进程已退出（调用方被杀 / Ctrl+C）：清场整棵树，不留看不见的残留
        if (parent != IntPtr.Zero && WaitForSingleObject(parent, 0) == WAIT_OBJECT_0) {
          tornDown = true;
          if (hjob != IntPtr.Zero) TerminateJobObject(hjob, (uint)PARENT_GONE); else TerminateProcess(pi.hProcess, (uint)PARENT_GONE);
          WaitForSingleObject(pi.hProcess, 5000);
          break;
        }
      }
      uint code = (uint)PARENT_GONE;
      GetExitCodeProcess(pi.hProcess, out code);
      CloseHandle(pi.hThread);
      CloseHandle(pi.hProcess);
      return tornDown ? PARENT_GONE : (int)code;
    } finally {
      // 关闭 Job 句柄即终止仍在里面的残留进程
      if (hjob != IntPtr.Zero) CloseHandle(hjob);
      if (parent != IntPtr.Zero) CloseHandle(parent);
      if (hdesk != IntPtr.Zero) CloseDesktop(hdesk);
    }
  }
}
'@
} catch {
  [Console]::Error.WriteLine('[e2e-background] launcher failed: ' + $_.Exception.Message)
  exit 1
}
$desktop = 'kanban-e2e-' + $PID + '-' + [DateTime]::UtcNow.Ticks
$code = [KanbanE2eLauncher]::Run($desktop, $cmdLine, $workDir, $parentPid)
exit $code
`;

/** 把 PowerShell 脚本编成 -EncodedCommand 参数（UTF-16LE 的 base64）：脚本里的任何字符都不会经过命令行转义 */
function encodedCommand(script) {
  return Buffer.from(script, "utf16le").toString("base64");
}

/** 探测当前线程桌面与输入桌面的关系：input / other / unknown（探测失败按 unknown） */
function probeDesktop() {
  const r = spawnSync("powershell.exe", ["-NoProfile", "-NonInteractive", "-EncodedCommand", encodedCommand(DESKTOP_PROBE_PS)], {
    encoding: "utf8",
    windowsHide: true,
    timeout: 30_000,
  });
  const token = (r.stdout ?? "").trim();
  return token === "input" || token === "other" ? token : "unknown";
}

/** 在隐藏桌面上运行命令行（整棵进程树进 KILL_ON_JOB_CLOSE 的 Job，并监视本启动器进程），返回退出码 */
function runOnHiddenDesktop(commandLine) {
  const r = spawnSync(
    "powershell.exe",
    ["-NoProfile", "-NonInteractive", "-EncodedCommand", encodedCommand(HIDDEN_DESKTOP_LAUNCH_PS)],
    {
      stdio: "inherit",
      windowsHide: true,
      env: { ...process.env, KANBAN_E2E_BG_CMDLINE: commandLine, KANBAN_E2E_BG_CWD: process.cwd(), KANBAN_E2E_BG_PARENT_PID: String(process.pid) },
    },
  );
  if (r.error) throw r.error;
  return r.status ?? 1;
}

/** 在当前终端前台运行命令行，返回退出码；Windows 上一律经 cmd.exe（playwright 这类 .cmd 垫片才能被解析） */
function runInForeground(command) {
  const r =
    process.platform === "win32"
      ? spawnSync(process.env.ComSpec ?? "cmd.exe", [cmdTail(buildCommandLine(command))], { stdio: "inherit", windowsVerbatimArguments: true })
      : spawnSync(command[0], command.slice(1), { stdio: "inherit" });
  if (r.error) throw r.error;
  return r.status ?? 1;
}

/** 启动器入口：argv 为 process.argv.slice(2)，`--` 之后是要执行的命令；返回本进程的退出码 */
function main(argv) {
  const sep = argv.indexOf("--");
  const command = sep === -1 ? [] : argv.slice(sep + 1);
  if (command.length === 0) {
    console.error("用法：node scripts/e2e-background.mjs -- <命令...>（整机 e2e 经隐藏桌面运行；见 docs/testing.md「整机 e2e 后台运行」）");
    return 2;
  }
  const facts = { isWindows: process.platform === "win32", ci: Boolean(process.env.CI), disabled: process.env.KANBAN_E2E_BACKGROUND === "0" };
  // 先以 desktop=unknown 判廉价条件：已经确定要直接运行就不必花一次 PowerShell 启动去探测桌面关系
  let mode = decideBackgroundMode({ ...facts, desktop: "unknown" });
  if (mode.background) mode = decideBackgroundMode({ ...facts, desktop: probeDesktop() });
  if (!mode.background) {
    console.error(`[e2e-background] 前台运行：${mode.reason}`);
    return runInForeground(command);
  }
  // 完整命令行由三段拼成、不再经任何转义层：带引号的 cmd.exe 路径 + 执行尾巴 + 逐参数转义后的原命令
  const commandLine = `${quoteWindowsArg(process.env.ComSpec ?? "cmd.exe")} ${cmdTail(buildCommandLine(command))}`;
  return runOnHiddenDesktop(commandLine);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) process.exit(main(process.argv.slice(2)));

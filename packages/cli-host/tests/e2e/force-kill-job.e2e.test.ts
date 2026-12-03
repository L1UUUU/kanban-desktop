// 用途：强杀实证门控 B 类 e2e（#45 / #107 改写为 Pi 工具进程版，ID02「可受控退出的工具进程沿用 Worker 的 Windows 生命周期保护」；KANBAN_E2E=1 + win32 门控，零 token）——
// 编排：进程内可控测试网关（@kanban/cli-host/testing）+ node「宿主」+ 生产 JOB_GUARD_PS 命名 Job + 真实 CliHost Worker（vite 打包生产 createDesktopAdapterFactory → PiAdapter）
// → 驱动 Pi 执行 powershell 工具拉起带唯一 marker 的长活孙进程 → taskkill /F 只杀宿主（无 /T，树杀会掩盖 Job 语义）
// → 断言我方命名 Job（KILL_ON_JOB_CLOSE）随 guard 退出销毁，Worker 与 Pi 工具子/孙进程被 OS 全灭无孤儿（CIM 清单归零）。
import { execFileSync, spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { build } from "vite";
import { JOB_GUARD_PS } from "../../src/index";
import { DEFAULT_MODEL_ID, startTestGateway, usableModelEntry, type TestGateway } from "../../src/testing";

const E2E = process.env.KANBAN_E2E === "1";
const IS_WIN = process.platform === "win32";

/** worker 自查是否已入 job 的 PS 探针（IsProcessInJob；worker 等 guard 完成成员登记后才驱动 Pi 工具进程，消除入 job 竞态） */
const JOB_PROBE_PS = [
  "param([int]$TargetPid_)",
  "$src = @'",
  "using System;",
  "using System.Runtime.InteropServices;",
  "public static class JobProbe {",
  "  [DllImport(\"kernel32.dll\", SetLastError = true)] public static extern IntPtr OpenProcess(uint a, bool i, int p);",
  "  [DllImport(\"kernel32.dll\", SetLastError = true)] public static extern bool IsProcessInJob(IntPtr p, IntPtr j, out bool r);",
  "}",
  "'@",
  "Add-Type -TypeDefinition $src",
  "$p = [JobProbe]::OpenProcess(0x1000, $false, $TargetPid_)",
  "$r = $false",
  "if ($p -ne [IntPtr]::Zero) { [void][JobProbe]::IsProcessInJob($p, [IntPtr]::Zero, [ref]$r) }",
  "if ($r) { 'INJOB' } else { 'NOJOB' }",
].join("\n");

/** 按名查询 Job Object 的 PS 探针：LimitFlags（KILL_ON_JOB_CLOSE 是否布防）+ 成员 pid 清单（JobObjectBasicProcessIdList） */
const JOB_QUERY_PS = [
  "param([string]$JobName_)",
  "$src = @'",
  "using System;",
  "using System.Runtime.InteropServices;",
  "public static class JobQueryNative {",
  "  [DllImport(\"kernel32.dll\", CharSet = CharSet.Unicode, SetLastError = true)] public static extern IntPtr OpenJobObject(uint a, bool i, string n);",
  "  [DllImport(\"kernel32.dll\", SetLastError = true)] public static extern bool QueryInformationJobObject(IntPtr h, int c, byte[] i, int cb, out uint rl);",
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

/** 「宿主」harness：fork worker（node）→ 起 JobGuard（生产 JOB_GUARD_PS，等宿主死亡后退出）→ 落 info 文件 → 保活 */
const HOST_MJS = `
import { spawn } from "node:child_process";
import { writeFileSync } from "node:fs";
const [workerScript, bundleHref, specPath, infoPath, guardScript, probeScript, jobName] = process.argv.slice(2);
const worker = spawn(process.execPath, [workerScript, bundleHref, specPath, probeScript], { stdio: "ignore", windowsHide: true, shell: false, env: { ...process.env } });
const guard = spawn("powershell.exe", ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", guardScript, "-MemberPid", String(worker.pid), "-TargetPid", String(process.pid), "-JobName", jobName], { stdio: "ignore", windowsHide: true, shell: false });
writeFileSync(infoPath, JSON.stringify({ hostPid: process.pid, workerPid: worker.pid, guardPid: guard.pid }), "utf8");
setInterval(() => {}, 60000);
`;

/** 「worker」harness：确认自身已入 job → 加载打包的生产 CliHost + PiAdapter → 发起 Pi 回合触发长活工具子/孙进程 → 保活 */
const WORKER_MJS = `
import { execFileSync } from "node:child_process";
import { appendFileSync, readFileSync, writeFileSync } from "node:fs";
const [bundleHref, specPath, probeScript] = process.argv.slice(2);
const log = (m) => { try { appendFileSync(specPath + ".log", new Date().toISOString() + " " + m + "\\n", "utf8"); } catch {} };
const fail = (msg) => { try { writeFileSync(specPath + ".error", String(msg), "utf8"); } catch {} process.exit(1); };
process.on("uncaughtException", fail);
process.on("unhandledRejection", fail);
try {
  log("worker start pid=" + process.pid);
  const inJob = () => {
    try {
      const out = execFileSync("powershell.exe", ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", probeScript, "-TargetPid_", String(process.pid)], { encoding: "utf8", windowsHide: true });
      return out.includes("INJOB");
    } catch { return false; }
  };
  const deadline = Date.now() + 45000;
  while (!inJob()) {
    if (Date.now() > deadline) fail("not in job after 45s");
    await new Promise((r) => setTimeout(r, 1000));
  }
  log("in job confirmed");
  const spec = JSON.parse(readFileSync(specPath, "utf8"));
  process.env.KANBAN_TEST_GATEWAY_URL = spec.gatewayUrl;
  process.env.KANBAN_TEST_SKILLS_HOME = spec.noSkillsHome;
  const { CliHost, createDesktopAdapterFactory } = await import(bundleHref);
  log("bundle imported");
  const host = new CliHost(createDesktopAdapterFactory({ cacheDir: spec.dataDir }));
  const created = await host.command({
    kind: "createSession",
    cli: "pi",
    payload: { cwd: spec.cwd, model: spec.model, permMode: "full" },
  });
  log("pi session " + created.sessionId);
  await host.command({ kind: "sendTurn", payload: { sessionId: created.sessionId, text: "启动带标记的受控工具进程" } });
  writeFileSync(specPath + ".ready", JSON.stringify({ workerPid: process.pid, sessionId: created.sessionId }), "utf8");
  setInterval(() => {}, 60000);
} catch (e) { fail(e && e.stack ? e.stack : String(e)); }
`;

interface ProcRecord {
  pid: number;
  ppid: number;
  name: string;
  cmd: string;
}

function spawnSyncText(ps: string): string {
  try {
    return execFileSync("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", ps], {
      encoding: "utf8",
      windowsHide: true,
      maxBuffer: 32 * 1024 * 1024,
    }).trim();
  } catch {
    return "";
  }
}

function snapshotProcesses(): ProcRecord[] {
  const out = spawnSyncText(
    "Get-CimInstance Win32_Process | Select-Object ProcessId,ParentProcessId,Name,CommandLine | ConvertTo-Json -Compress",
  );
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

function descendantsOf(procs: ProcRecord[], rootPid: number): ProcRecord[] {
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

describe.skipIf(!E2E || !IS_WIN)("强杀实证（Pi 工具进程版）：taskkill /F 宿主 → Job Object 兜底全灭 Worker 与 Pi 工具子/孙进程（无孤儿，ID02）", () => {
  let dir = "";
  let nodeModulesLink = "";
  let jobName = "";
  let queryScript = "";
  let marker = "";
  let gw: TestGateway | null = null;
  let pids = { hostPid: 0, workerPid: 0, guardPid: 0 };
  let toolPid = 0;
  let cleanupPids: number[] = [];

  async function waitFor(cond: () => boolean, timeoutMs: number, what: string): Promise<void> {
    const start = Date.now();
    while (Date.now() - start < timeoutMs) {
      if (cond()) return;
      await new Promise((r) => setTimeout(r, 300));
    }
    throw new Error(`等待超时（${timeoutMs}ms）：${what}`);
  }

  const alive = (pid: number): boolean => {
    if (!pid) return false;
    try {
      process.kill(pid, 0);
      return true;
    } catch {
      return false;
    }
  };

  const countMarkerProcesses = (): number => snapshotProcesses().filter((p) => p.cmd.includes(marker)).length;

  const queryJob = (): { flags: number; pids: number[] } | null => {
    const out = spawnSyncText(
      `& '${queryScript.replace(/'/g, "''")}' -JobName_ '${jobName.replace(/'/g, "''")}'`,
    );
    if (!out || out.includes("NOTFOUND") || out.includes("QFAIL")) return null;
    const m = /^FLAGS=0x([0-9A-Fa-f]+) PIDS=([\d,]*)$/.exec(out.trim());
    if (!m) return null;
    return {
      flags: parseInt(m[1], 16),
      pids: m[2] ? m[2].split(",").map(Number) : [],
    };
  };

  beforeAll(async () => {
    dir = mkdtempSync(path.join(tmpdir(), "kb-pi-fkjob-"));
    marker = `KB_PI_JOB_${path.basename(dir)}`;
    const dataDir = path.join(dir, "userData");
    const cwd = path.join(dir, "repo");
    const noSkillsHome = path.join(dir, "no-skills");
    mkdirSync(dataDir, { recursive: true });
    mkdirSync(path.join(cwd, ".git"), { recursive: true });
    const toolPidFile = path.join(dir, "tool.pid");
    // 独立的受控工具脚本：写自身 pid 后长睡 120s（经 Pi powershell 工具执行，形成 Worker → powershell → node 孙进程树）
    const toolScript = path.join(dir, "sleep-tool.cjs");
    writeFileSync(
      toolScript,
      `const fs = require("node:fs");\nfs.writeFileSync(${JSON.stringify(toolPidFile)}, String(process.pid), "utf8");\nsetInterval(() => {}, 60000);\n`,
      "utf8",
    );

    // 1) 打包生产 cli-host（外置纯 ESM Pi SDK，经目录 junction 复用仓库 node_modules，与打包后 app.asar/node_modules 等价）
    await build({
      configFile: false,
      logLevel: "warn",
      build: {
        lib: { entry: path.join(import.meta.dirname, "../../src/index.ts"), formats: ["es"], fileName: () => "cli-host.mjs" },
        outDir: dir,
        rollupOptions: { external: [/^node:/, "@earendil-works/pi-coding-agent"] },
        minify: false,
        emptyOutDir: false,
      },
    });
    const repoNodeModules = path.resolve(import.meta.dirname, "../../../../node_modules");
    nodeModulesLink = path.join(dir, "node_modules");
    symlinkSync(repoNodeModules, nodeModulesLink, "junction");

    // 2) 可控本机测试网关（零 token）：首轮返回一个 powershell 工具调用启动带唯一 marker 的长活进程
    const psCmd = `& '${process.execPath.replace(/'/g, "''")}' '${toolScript.replace(/'/g, "''")}' ${marker}`;
    gw = await startTestGateway({
      catalog: [usableModelEntry()],
      chat: (_req, nth) =>
        nth === 1
          ? { kind: "toolCall", tool: { name: "powershell", arguments: { command: psCmd } } }
          : { kind: "text", chunks: ["完成"] },
    });

    // 3) 落盘 harness 与 guard/probe/query 脚本
    const hostScript = path.join(dir, "host.mjs");
    const workerScript = path.join(dir, "worker.mjs");
    const guardScript = path.join(dir, "guard.ps1");
    const probeScript = path.join(dir, "probe.ps1");
    queryScript = path.join(dir, "query.ps1");
    const bundleHref = pathToFileURL(path.join(dir, "cli-host.mjs")).href;
    writeFileSync(hostScript, HOST_MJS, "utf8");
    writeFileSync(workerScript, WORKER_MJS, "utf8");
    writeFileSync(guardScript, `${JOB_GUARD_PS}\n`, "utf8");
    writeFileSync(probeScript, `${JOB_PROBE_PS}\n`, "utf8");
    writeFileSync(queryScript, `${JOB_QUERY_PS}\n`, "utf8");

    const specPath = path.join(dir, "spec.json");
    writeFileSync(
      specPath,
      JSON.stringify({ dataDir, cwd, noSkillsHome, gatewayUrl: gw.baseUrl, model: DEFAULT_MODEL_ID }),
      "utf8",
    );

    // 4) 起 detached 宿主（去掉本机死代理，确保 worker 访问 127.0.0.1 网关）
    const cleanEnv: NodeJS.ProcessEnv = {};
    for (const [k, v] of Object.entries(process.env)) {
      if (v !== undefined && !["http_proxy", "https_proxy", "all_proxy"].includes(k.toLowerCase())) cleanEnv[k] = v;
    }
    const infoPath = path.join(dir, "info.json");
    jobName = `kanban-pi-fkjob-e2e-${Date.now()}`;
    const host = spawn(
      process.execPath,
      [hostScript, workerScript, bundleHref, specPath, infoPath, guardScript, probeScript, jobName],
      { stdio: "ignore", detached: true, windowsHide: true, shell: false, env: cleanEnv },
    );
    host.unref();

    // 5) 等待四方就绪：宿主 info → worker ready → Pi 工具孙进程落 pid 文件
    await waitFor(() => existsSync(infoPath), 30_000, "宿主 info 文件");
    pids = JSON.parse(readFileSync(infoPath, "utf8")) as typeof pids;
    await waitFor(() => existsSync(`${specPath}.ready`) || existsSync(`${specPath}.error`), 90_000, "worker 就绪并启动 Pi 回合");
    if (existsSync(`${specPath}.error`)) {
      throw new Error(`worker 编排失败：${readFileSync(`${specPath}.error`, "utf8")}`);
    }
    await waitFor(() => existsSync(toolPidFile) || existsSync(`${specPath}.error`), 60_000, "Pi 工具孙进程 pid 文件");
    if (existsSync(`${specPath}.error`)) {
      throw new Error(`worker 执行失败：${readFileSync(`${specPath}.error`, "utf8")}`);
    }
    toolPid = Number(readFileSync(toolPidFile, "utf8").trim());
    expect(toolPid).toBeGreaterThan(0);

    // 6) 强杀前核对：宿主/guard/worker/工具孙进程全存活，且 worker 与工具孙进程均在我方 KILL_ON_JOB_CLOSE 命名 Job 内
    const beforeShot = snapshotProcesses();
    const beforeDesc = descendantsOf(beforeShot, pids.workerPid);
    cleanupPids = beforeDesc.map((p) => p.pid);
    expect(alive(pids.hostPid)).toBe(true);
    expect(alive(pids.workerPid)).toBe(true);
    expect(alive(pids.guardPid)).toBe(true);
    expect(alive(toolPid)).toBe(true);
    expect(beforeDesc.some((p) => p.pid === toolPid)).toBe(true);
    expect(countMarkerProcesses()).toBeGreaterThanOrEqual(1);

    const jobInfo = queryJob();
    expect(jobInfo, `命名 job ${jobName} 应存在`).not.toBeNull();
    expect(jobInfo!.flags & 0x2000, `KILL_ON_JOB_CLOSE 应已布防（实际 LimitFlags=0x${jobInfo!.flags.toString(16)}）`).toBe(0x2000);
    expect(jobInfo!.pids, `worker pid=${pids.workerPid} 应为我方 job 成员`).toContain(pids.workerPid);
    expect(jobInfo!.pids, `Pi 工具孙进程 pid=${toolPid} 应为我方 job 成员`).toContain(toolPid);
    console.log(`[pi-fkjob] 命名 job ${jobName}：LimitFlags=0x${jobInfo!.flags.toString(16)}，成员 ${jobInfo!.pids.length} 个（含 worker=${pids.workerPid} 与工具孙进程=${toolPid}）`);
  }, 240_000);

  afterAll(async () => {
    if (gw) await gw.close().catch(() => undefined);
    if (!dir) return;
    const targets = new Set<number>([pids.hostPid, pids.workerPid, pids.guardPid, toolPid, ...cleanupPids]);
    for (const p of snapshotProcesses()) {
      if (marker && p.cmd.includes(marker)) targets.add(p.pid);
    }
    for (const pid of targets) {
      if (!pid || !alive(pid)) continue;
      try {
        execFileSync("taskkill", ["/F", "/T", "/PID", String(pid)], { stdio: "ignore", windowsHide: true });
      } catch {
        /* 尽力 */
      }
    }
    // 先移除目录 junction，再清理临时目录（绝不递归触碰仓库 node_modules）
    if (nodeModulesLink && existsSync(nodeModulesLink)) {
      try {
        unlinkSync(nodeModulesLink);
      } catch {
        /* 尽力 */
      }
    }
    for (let i = 0; i < 10; i += 1) {
      try {
        rmSync(dir, { recursive: true, force: true });
        break;
      } catch {
        /* Windows 句柄延迟重试 */
      }
    }
  });

  it("taskkill /F 宿主（无 /T）→ guard 退出 → Job Object 兜底全灭 Worker 与 Pi 工具子/孙进程（CIM 清单归零）", { timeout: 120_000 }, async () => {
    const kill = spawn("taskkill", ["/F", "/PID", String(pids.hostPid)], { stdio: "ignore", windowsHide: true, shell: false });
    await new Promise<void>((resolve, reject) => {
      kill.on("exit", () => resolve());
      kill.on("error", (e) => reject(new Error(`taskkill 失败：${e.message}`)));
    });
    await waitFor(() => !alive(pids.guardPid), 30_000, "guard 观察宿主死亡后退出");
    await waitFor(() => queryJob() === null, 30_000, "命名 job 随 guard 退出销毁（名字消失）");
    await waitFor(() => !alive(pids.workerPid), 30_000, "worker（job 成员）被 OS 终止");
    await waitFor(() => !alive(toolPid), 30_000, `Pi 工具孙进程 pid=${toolPid} 被 OS 终止`);
    await expect.poll(() => descendantsOf(snapshotProcesses(), pids.workerPid).length, { timeout: 60_000, interval: 1000 }).toBe(0);
    await expect.poll(() => countMarkerProcesses(), { timeout: 30_000, interval: 1000 }).toBe(0);
    expect(alive(pids.hostPid)).toBe(false);
    expect(alive(pids.workerPid)).toBe(false);
    expect(alive(toolPid)).toBe(false);
    console.log(`[pi-fkjob] 强杀后进程清单归零：worker=${pids.workerPid} 与工具孙进程=${toolPid} 均已由 Job Object 全灭`);
  });
});

// 用途：整机 e2e 共用的应用关闭兜底 —— app.close() 与超时竞速，超时则强杀 Electron 主进程（连带它的子进程树），
//       让 Electron 退出阶段的偶发挂起不再把用例拖到 whole-test 超时；返回是否发生了强杀，需要断言「干净退出」的用例显式拒绝被兜底
import { spawnSync } from "node:child_process";
import type { ElectronApplication } from "@playwright/test";

/** 关闭选项 */
export interface CloseAppOptions {
  /** 等待 app.close() 的上限毫秒数，超时即强杀。默认 10s（正常关闭约 200-400ms） */
  timeoutMs?: number;
  /** 置 true 时要求干净退出：发生强杀即抛错 */
  requireCleanExit?: boolean;
}

/** 关闭结果 */
export interface CloseAppResult {
  /** 是否发生了强杀 */
  forced: boolean;
  /** 从发起到收口的耗时毫秒 */
  ms: number;
  /** Electron 主进程 pid；关闭前问不到时为 null */
  mainPid: number | null;
}

/** 向主进程询问 pid 的上限：主进程已无响应时不在这里挂死，退而用包装层 pid */
const PID_PROBE_MS = 5_000;
/** 强杀后等 app.close() 自行 settle 的上限（进程被杀后 Playwright 的 close 随之 resolve） */
const KILL_SETTLE_MS = 5_000;
/** 延时竞速的落败标记 */
const TIMEOUT = "timeout" as const;

/** 可取消的延时竞速：输掉竞速的一方由调用方取消，不留悬挂 timer */
function timer(ms: number): { promise: Promise<typeof TIMEOUT>; cancel: () => void } {
  let handle: ReturnType<typeof setTimeout> | undefined;
  const promise = new Promise<typeof TIMEOUT>((resolve) => {
    handle = setTimeout(() => resolve(TIMEOUT), ms);
  });
  return { promise, cancel: () => clearTimeout(handle) };
}

/** 强杀 pid 及其整棵子进程树：Windows 用 taskkill /T /F，其它平台 SIGKILL */
function killTree(pid: number): void {
  if (process.platform === "win32") {
    const r = spawnSync("taskkill", ["/F", "/T", "/PID", String(pid)], { encoding: "utf8", windowsHide: true });
    if (r.status !== 0) console.warn(`[e2e] taskkill pid=${pid} 未成功：${(r.stderr || r.error?.message || "").trim()}`);
    return;
  }
  try {
    process.kill(pid, "SIGKILL");
  } catch (error) {
    console.warn(`[e2e] kill pid=${pid} 未成功：${String(error)}`);
  }
}

/** 取 Playwright 包装层进程（Windows 上是 cmd.exe 垫片）的 pid：连接已断、取不到或抛错时返回 null */
function safeWrapperPid(app: ElectronApplication): number | null {
  try {
    return app.process()?.pid ?? null;
  } catch {
    return null;
  }
}

/** 关闭应用：app.close() 在 timeoutMs 内完成即干净关闭；否则强杀 Electron 主进程并等 close 随之 settle。
 *  顺序上必须先问主进程 pid 再 close：Playwright 在 Windows 上经 cmd.exe 垫片启动，app.process().pid 是垫片而非 Electron，
 *  只杀垫片会把挂起的主进程留成看不见的残留；而关闭后连接已断，再问任何东西都会抛错。 */
export async function closeApp(app: ElectronApplication, options: CloseAppOptions = {}): Promise<CloseAppResult> {
  const timeoutMs = options.timeoutMs ?? 10_000;
  const started = Date.now();
  const probe = timer(PID_PROBE_MS);
  const mainPid = await Promise.race([app.evaluate(() => process.pid), probe.promise.then(() => null)]).catch(() => null);
  probe.cancel();
  // 包装层 pid（app.close() 之后 app.process() 可能取不到）作兜底：/T 同样覆盖整棵树。
  // 应用已自行退出时连接已断，取句柄本身会抛「reading '_object'」——那时也没有可杀的对象，按无句柄处理
  const wrapperPid = safeWrapperPid(app);
  const target = mainPid ?? wrapperPid;

  const closing = app.close().then(
    () => ({ settled: true as const, error: undefined }),
    (error: unknown) => ({ settled: true as const, error }),
  );
  const closeTimer = timer(timeoutMs);
  const first = await Promise.race([closing, closeTimer.promise]);
  closeTimer.cancel();
  // app.close() 自己的失败照旧抛给用例，不被兜底吞掉
  if (first !== TIMEOUT) {
    if (first.error !== undefined) throw first.error;
    return { forced: false, ms: Date.now() - started, mainPid };
  }

  console.warn(`[e2e] app.close() 超时，已强杀 Electron 主进程 pid=${target}`);
  if (target !== null) killTree(target);
  // 等被杀进程带动的 close settle（不再无限等：Playwright 侧的收口不影响用例继续）
  const settleTimer = timer(KILL_SETTLE_MS);
  await Promise.race([closing, settleTimer.promise]);
  settleTimer.cancel();
  if (options.requireCleanExit) throw new Error(`app.close() 超时并被强杀（Electron 主进程 pid=${target}）：该用例要求干净退出`);
  return { forced: true, ms: Date.now() - started, mainPid };
}

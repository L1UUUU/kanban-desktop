// 用途：e2e 临时目录尽力删除共享 helper —— 先等被测进程真正退出再删，删除带重试；Windows 下 electron/Crashpad 子进程退出有延迟、
//       退出后内核还要几百毫秒才释放句柄，重试后仍被占用则告警放行（不判测试失败）；Playwright C 类 spec 与 B 类 e2e.test 共用
import type { ChildProcess } from "node:child_process";
import { rmSync } from "node:fs";

/** 删除重试次数与间隔：合计约 10s，覆盖 Electron 退出后残留句柄的释放窗口 */
const RETRY_LIMIT = 20;
const RETRY_DELAY_MS = 500;
/** 等被测进程退出的上限：超时不再等，交给重试循环 */
const EXIT_WAIT_MS = 10_000;

/** 等被测进程真正退出：传入的句柄仍在运行时等它的 exit 事件（有上限）；已退出或未传则立即返回 */
function waitForExit(proc: ChildProcess | null | undefined): Promise<void> {
  if (!proc || proc.exitCode !== null || proc.signalCode !== null) return Promise.resolve();
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, EXIT_WAIT_MS);
    proc.once("exit", () => {
      clearTimeout(timer);
      resolve();
    });
  });
}

/** 尽力删除目录：先等被测进程退出，再重试删除——重试期间占用方（残留子进程、内核待删句柄）释放即成功；重试耗尽仍被占用则告警放行 */
export async function rmBestEffort(target: string, proc?: ChildProcess | null): Promise<void> {
  await waitForExit(proc);
  for (let i = 0; i < RETRY_LIMIT; i += 1) {
    try {
      rmSync(target, { recursive: true, force: true });
      return;
    } catch {
      await new Promise((r) => setTimeout(r, RETRY_DELAY_MS));
    }
  }
  console.warn(`[e2e] 临时目录仍被占用，跳过清理：${target}`);
}

// 用途：测试自建临时目录 / 文件的稳健清理（vitest 单测与 Playwright 侧的同步 helper 共用）—— 带重试的同步删除，替代 afterEach 里的裸 rmSync：并行负载下被测代码的尾随写入、尚未释放的文件句柄
//       会与删除相撞（ENOTEMPTY / EPERM），裸 rmSync 把它判成用例失败；这里瞬时占用等它过去，重试耗尽仍被占用则告警放行（不判测试失败）。
//       重试必须在 Node 之外做：rmSync 内置的 maxRetries 不覆盖文件占用（撞上被占用的文件立即 EPERM）。
//       保持同步：调用它的 afterEach 无需改成 async，也不受用例遗留的 fake timers 影响
import { rmSync } from "node:fs";

/** 重试次数与间隔：合计约 1.5s（瞬时占用通常一两轮即过） */
const RETRY_LIMIT = 10;
const RETRY_DELAY_MS = 150;

/** 同步等待：阻塞当前线程，不占事件循环，也不走 setTimeout（fake timers 下 setTimeout 可能永不触发） */
function sleepSync(ms: number): void {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

/** 同步删除测试自建的临时目录或文件（目标不存在视为成功）：瞬时占用自动重试，重试耗尽仍被占用则告警放行 */
export function rmTmpDir(target: string): void {
  for (let attempt = 0; ; attempt += 1) {
    try {
      rmSync(target, { recursive: true, force: true });
      return;
    } catch (error) {
      if (attempt >= RETRY_LIMIT) {
        console.warn(`[test] 临时目录仍被占用，跳过清理：${target}（${(error as Error).message}）`);
        return;
      }
      sleepSync(RETRY_DELAY_MS);
    }
  }
}

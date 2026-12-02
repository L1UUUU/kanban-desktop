// 用途：Pi SDK 加载单点（#99）——@earendil-works/pi-coding-agent 是纯 ESM 包（exports 只有 import 条件），
// 在 CJS 形态的 utilityProcess Worker 里只能 `await import()`；静态 import 会被编译成 require()，启动即抛
// ERR_PACKAGE_PATH_NOT_EXPORTED。模块级缓存：重复调用共享同一命名空间，加载失败不缓存（下次重试）。
// 类型面只经 `typeof import()` 取用（编译期擦除，不产生静态依赖）；本文件是仓内唯一允许出现该包动态 import 的位置。

/** Pi SDK 包名（依赖声明在 packages/cli-host/package.json，版本精确锁定；electron-vite 按该声明外置、随生产依赖入包） */
export const PI_SDK_PACKAGE = "@earendil-works/pi-coding-agent";

/** Pi SDK 根入口命名空间（类型查询，不产生运行时依赖） */
export type PiSdk = typeof import("@earendil-works/pi-coding-agent");

let pending: Promise<PiSdk> | null = null;

/** 加载 Pi SDK（首次调用触发动态 import，之后返回同一 Promise；失败时清除缓存以便重试） */
export function loadPiSdk(): Promise<PiSdk> {
  if (!pending) {
    // 字面量说明符 + 构建期外置 ⇒ 产物里保持为运行时 import()（P8：禁止改成静态 import）
    pending = import("@earendil-works/pi-coding-agent").catch((err: unknown) => {
      pending = null;
      throw err;
    });
  }
  return pending;
}

// 用途：Worker 进程 Pi 专属环境变量兜底（#99 引入；DECISIONS §5 P4 最终口径）——
// 启动时只在 Worker 进程 env 里覆写 PI_CODING_AGENT_DIR / PI_OFFLINE=1，不在进程级剥离代理与各家模型 provider 凭据变量：
// Pi 工具子进程（bash / powershell）继承 Worker 完整环境，获批命令等同用户在自己终端执行（US07），必须拿得到宿主的代理与 API 密钥；
// 模型去向的隔离由构造保证（显式 model、内存凭据库、modelsPath: null、不调 cycleModel / getAvailable），由 pi-model-isolation 与 pi-adapter.wiring 证明。
// shortcut: 模型隔离依赖构造级保证而非环境清理；复查触发条件：SDK 新增从环境读取凭据并绕过显式 model 的路径
import type { PiPaths } from "./session-store";

/** Pi 专属环境变量名（SDK 读取点：config.js getAgentDir / model-runtime.js modelNetworkEnabled） */
export const PI_ENV_AGENT_DIR = "PI_CODING_AGENT_DIR";
export const PI_ENV_OFFLINE = "PI_OFFLINE";

/** 覆写两个 Pi 专属环境变量（就地修改传入的 env 对象；保留代理与其它全部环境变量；幂等） */
export function applyPiProcessEnv(env: NodeJS.ProcessEnv, paths: PiPaths): void {
  env[PI_ENV_AGENT_DIR] = paths.agentDir;
  env[PI_ENV_OFFLINE] = "1";
}

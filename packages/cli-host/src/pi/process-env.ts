// 用途：Pi 专属进程环境兜底（#99，DECISIONS P4 修正 1）——Worker 进程 env 里覆盖两个 Pi 专属变量：
// PI_CODING_AGENT_DIR 指向 Kanban 专用目录（防止用户装过 Pi CLI 时其环境里的该变量把 SDK 未覆盖路径带回 ~/.pi）、
// PI_OFFLINE=1（禁止 SDK 模型目录联网刷新）。只动这两个变量；代理与各家凭据变量原样保留给现有三 CLI 路径（#107 前依赖它们）。
import type { PiPaths } from "./session-store";

/** Pi 专属环境变量名（SDK 读取点：config.js getAgentDir / model-runtime.js modelNetworkEnabled） */
export const PI_ENV_AGENT_DIR = "PI_CODING_AGENT_DIR";
export const PI_ENV_OFFLINE = "PI_OFFLINE";

/** 覆写 Pi 专属环境变量（就地修改传入的 env 对象；幂等） */
export function applyPiProcessEnv(env: NodeJS.ProcessEnv, paths: PiPaths): void {
  env[PI_ENV_AGENT_DIR] = paths.agentDir;
  env[PI_ENV_OFFLINE] = "1";
}

// 用途：Worker 进程级环境清理与 Pi 专属变量兜底（#99 引入，#107 升级为进程级清理，DECISIONS §5 P4）——
// 原生 CLI 适配退役后 Worker 内只运行 Pi：启动时在 Worker 进程 env 里覆写 PI_CODING_AGENT_DIR / PI_OFFLINE=1，
// 同时按大小写不敏感剥离代理与各家模型 provider 凭据变量，确保 Worker 内绝不走环境代理或直连外部 provider（只连同机 Magpie 网关）。
// PTY 宿主运行在 Electron Main 进程，不受此处影响；测试（pi-model-isolation）在进程内直接调 PiAdapter，仍继续验证构造级隔离。
import type { PiPaths } from "./session-store";

/** Pi 专属环境变量名（SDK 读取点：config.js getAgentDir / model-runtime.js modelNetworkEnabled） */
export const PI_ENV_AGENT_DIR = "PI_CODING_AGENT_DIR";
export const PI_ENV_OFFLINE = "PI_OFFLINE";

/** 代理环境变量名（小写归一后匹配，兼容 Windows 大小写不敏感 env） */
const PROXY_ENV_LOWER = new Set(["http_proxy", "https_proxy", "all_proxy", "no_proxy"]);

/**
 * 各家模型 provider 环境变量名（对齐 @earendil-works/pi-ai env-api-keys.js 全部内置 provider 凭据键，小写归一）：
 * Worker 进程级剥离后，即便未来 SDK 新增读取路径也拿不到环境中的外部 provider 密钥。
 */
const PROVIDER_CREDENTIAL_ENV_LOWER = new Set([
  "openai_api_key",
  "azure_openai_api_key",
  "anthropic_api_key",
  "anthropic_auth_token",
  "anthropic_oauth_token",
  "gemini_api_key",
  "google_api_key",
  "google_cloud_api_key",
  "openrouter_api_key",
  "deepseek_api_key",
  "nvidia_api_key",
  "groq_api_key",
  "cerebras_api_key",
  "xai_api_key",
  "mistral_api_key",
  "moonshot_api_key",
  "minimax_api_key",
  "minimax_cn_api_key",
  "hf_token",
  "fireworks_api_key",
  "together_api_key",
  "baseten_api_key",
  "opencode_api_key",
  "kimi_api_key",
  "meta_api_key",
  "cloudflare_api_key",
  "ai_gateway_api_key",
  "copilot_github_token",
  "zai_api_key",
  "zai_coding_cn_api_key",
  "ant_ling_api_key",
  "typesafe_api_key",
  "radius_api_key",
  "qwen_token_plan_api_key",
  "qwen_token_plan_team_api_key",
  "qwen_token_plan_cn_api_key",
  "qwen_token_plan_team_cn_api_key",
  "qwen_token_plan_individual_api_key",
  "qwen_token_plan_individual_cn_api_key",
  "xiaomi_api_key",
  "xiaomi_token_plan_cn_api_key",
  "xiaomi_token_plan_ams_api_key",
  "xiaomi_token_plan_sgp_api_key",
]);

/** 覆写 Pi 专属环境变量并剥离代理与模型 provider 凭据变量（就地修改传入的 env 对象；幂等） */
export function applyPiProcessEnv(env: NodeJS.ProcessEnv, paths: PiPaths): void {
  for (const key of Object.keys(env)) {
    const lower = key.toLowerCase();
    if (PROXY_ENV_LOWER.has(lower) || PROVIDER_CREDENTIAL_ENV_LOWER.has(lower)) {
      delete env[key];
    }
  }
  env[PI_ENV_AGENT_DIR] = paths.agentDir;
  env[PI_ENV_OFFLINE] = "1";
}

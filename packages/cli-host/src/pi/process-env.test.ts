// 用途：Worker 进程级环境清理单测（#107 / DECISIONS §5 P4 升级）——
// 验证 applyPiProcessEnv 覆写 PI_CODING_AGENT_DIR / PI_OFFLINE=1，同时按大小写不敏感剥离代理变量与各家 LLM provider 凭据变量，
// 并原样保留 PATH / USERPROFILE / HOME / KANBAN_* 等非凭据变量。
import { describe, expect, it } from "vitest";
import { applyPiProcessEnv, PI_ENV_AGENT_DIR, PI_ENV_OFFLINE } from "./process-env";
import { resolvePiPaths } from "./session-store";

describe("applyPiProcessEnv（P4 Worker 进程级清理）", () => {
  it("覆写 PI 专属变量，剥离代理与各家模型 provider 凭据（含 Windows 大小写变体），保留系统与 KANBAN_* 变量", () => {
    const paths = resolvePiPaths("C:\\kanban-data");
    const env: NodeJS.ProcessEnv = {
      PATH: "C:\\Windows\\System32",
      USERPROFILE: "C:\\Users\\dev",
      HOME: "C:\\Users\\dev",
      KANBAN_DATA_DIR: "C:\\kanban-data",
      KANBAN_TEST_GATEWAY_URL: "http://127.0.0.1:4321",
      PI_CODING_AGENT_DIR: "C:\\Users\\dev\\.pi\\agent",
      PI_OFFLINE: "0",
      HTTP_PROXY: "http://127.0.0.1:7897",
      https_proxy: "http://127.0.0.1:7897",
      All_Proxy: "socks5://127.0.0.1:7897",
      NO_PROXY: "localhost",
      OPENAI_API_KEY: "sk-openai",
      openai_api_key: "sk-openai-lower",
      ANTHROPIC_API_KEY: "sk-anthropic",
      ANTHROPIC_AUTH_TOKEN: "tok-anthropic",
      ANTHROPIC_OAUTH_TOKEN: "oauth-anthropic",
      GEMINI_API_KEY: "gm-key",
      GOOGLE_CLOUD_API_KEY: "gcp-key",
      OPENROUTER_API_KEY: "or-key",
      DEEPSEEK_API_KEY: "ds-key",
      AZURE_OPENAI_API_KEY: "az-key",
      XAI_API_KEY: "xai-key",
      GROQ_API_KEY: "groq-key",
      MISTRAL_API_KEY: "ms-key",
      MOONSHOT_API_KEY: "moon-key",
      OPENCODE_API_KEY: "oc-key",
      COPILOT_GITHUB_TOKEN: "ghu-key",
    };

    applyPiProcessEnv(env, paths);

    expect(env[PI_ENV_AGENT_DIR]).toBe(paths.agentDir);
    expect(env[PI_ENV_OFFLINE]).toBe("1");
    // 代理与各家凭据均已移除
    for (const removed of [
      "HTTP_PROXY",
      "https_proxy",
      "All_Proxy",
      "NO_PROXY",
      "OPENAI_API_KEY",
      "openai_api_key",
      "ANTHROPIC_API_KEY",
      "ANTHROPIC_AUTH_TOKEN",
      "ANTHROPIC_OAUTH_TOKEN",
      "GEMINI_API_KEY",
      "GOOGLE_CLOUD_API_KEY",
      "OPENROUTER_API_KEY",
      "DEEPSEEK_API_KEY",
      "AZURE_OPENAI_API_KEY",
      "XAI_API_KEY",
      "GROQ_API_KEY",
      "MISTRAL_API_KEY",
      "MOONSHOT_API_KEY",
      "OPENCODE_API_KEY",
      "COPILOT_GITHUB_TOKEN",
    ]) {
      expect(env[removed], `${removed} 应已被进程级清理`).toBeUndefined();
    }
    // 系统与 Kanban 专属变量原样保留
    expect(env.PATH).toBe("C:\\Windows\\System32");
    expect(env.USERPROFILE).toBe("C:\\Users\\dev");
    expect(env.HOME).toBe("C:\\Users\\dev");
    expect(env.KANBAN_DATA_DIR).toBe("C:\\kanban-data");
    expect(env.KANBAN_TEST_GATEWAY_URL).toBe("http://127.0.0.1:4321");
  });
});

// 用途：Worker 进程环境兜底单测（#99 引入；DECISIONS §5 P4 2026-12-04 更正后的最终口径）——
// applyPiProcessEnv 只覆写 PI_CODING_AGENT_DIR / PI_OFFLINE=1：代理与各家模型 provider 凭据变量必须原样保留，
// 因为 Pi 的工具子进程（bash / powershell）继承 Worker 环境，获批命令要拿得到宿主的代理与 API 密钥（等同用户在自己终端执行）；
// 模型去向的隔离由构造保证（显式 model + 内存凭据库），证据在 pi-model-isolation / pi-adapter.wiring 的接线测试。
import { describe, expect, it } from "vitest";
import { applyPiProcessEnv, PI_ENV_AGENT_DIR, PI_ENV_OFFLINE } from "./process-env";
import { resolvePiPaths } from "./session-store";

describe("applyPiProcessEnv（P4：只兜底 Pi 专属变量，不剥离代理与凭据）", () => {
  it("覆写 PI_CODING_AGENT_DIR / PI_OFFLINE=1；代理与各家模型 provider 凭据（含 Windows 大小写变体）与系统、KANBAN_* 变量原样保留", () => {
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
      GEMINI_API_KEY: "gm-key",
      OPENROUTER_API_KEY: "or-key",
      COPILOT_GITHUB_TOKEN: "ghu-key",
    };

    applyPiProcessEnv(env, paths);

    // 两个 Pi 专属变量被覆写为 Kanban 自有目录与离线
    expect(env[PI_ENV_AGENT_DIR]).toBe(paths.agentDir);
    expect(env[PI_ENV_OFFLINE]).toBe("1");
    // 代理与凭据全部保留：获批的工具子进程继承 Worker 环境，需要宿主的代理与密钥
    const preserved: Record<string, string | undefined> = {
      HTTP_PROXY: "http://127.0.0.1:7897",
      https_proxy: "http://127.0.0.1:7897",
      All_Proxy: "socks5://127.0.0.1:7897",
      NO_PROXY: "localhost",
      OPENAI_API_KEY: "sk-openai",
      openai_api_key: "sk-openai-lower",
      ANTHROPIC_API_KEY: "sk-anthropic",
      ANTHROPIC_AUTH_TOKEN: "tok-anthropic",
      GEMINI_API_KEY: "gm-key",
      OPENROUTER_API_KEY: "or-key",
      COPILOT_GITHUB_TOKEN: "ghu-key",
    };
    for (const [key, value] of Object.entries(preserved)) expect(env[key], `${key} 应被保留`).toBe(value);
    // 系统与 Kanban 专属变量原样保留
    expect(env.PATH).toBe("C:\\Windows\\System32");
    expect(env.USERPROFILE).toBe("C:\\Users\\dev");
    expect(env.HOME).toBe("C:\\Users\\dev");
    expect(env.KANBAN_DATA_DIR).toBe("C:\\kanban-data");
    expect(env.KANBAN_TEST_GATEWAY_URL).toBe("http://127.0.0.1:4321");
    // 除两个 Pi 变量外没有任何键被增删
    expect(Object.keys(env).sort()).toEqual(
      [
        "PATH",
        "USERPROFILE",
        "HOME",
        "KANBAN_DATA_DIR",
        "KANBAN_TEST_GATEWAY_URL",
        PI_ENV_AGENT_DIR,
        PI_ENV_OFFLINE,
        "HTTP_PROXY",
        "https_proxy",
        "All_Proxy",
        "NO_PROXY",
        "OPENAI_API_KEY",
        "openai_api_key",
        "ANTHROPIC_API_KEY",
        "ANTHROPIC_AUTH_TOKEN",
        "GEMINI_API_KEY",
        "OPENROUTER_API_KEY",
        "COPILOT_GITHUB_TOKEN",
      ].sort(),
    );
  });
});

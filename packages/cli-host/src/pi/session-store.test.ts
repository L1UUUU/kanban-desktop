// 用途：Pi 专属目录与会话标识、Pi 专属环境兜底的密封测试（#99；D-04 / P5 / P4 修正 1）—— 全部是纯函数行为
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { resolvePiPaths, toPiSessionId } from "./session-store";
import { PI_ENV_AGENT_DIR, PI_ENV_OFFLINE, applyPiProcessEnv } from "./process-env";

/** SDK assertValidSessionId 的规则（session-manager.js：字母数字开头结尾，中间允许 . _ -） */
const PI_SESSION_ID_RE = /^[A-Za-z0-9](?:[A-Za-z0-9._-]*[A-Za-z0-9])?$/;

describe("resolvePiPaths（Kanban 自有目录，不碰 ~/.pi）", () => {
  it("会话历史在 <dataDir>/pi-sessions，agentDir 在 <dataDir>/pi/agent", () => {
    const paths = resolvePiPaths(join("X:", "userData"));
    expect(paths).toEqual({
      root: join("X:", "userData", "pi"),
      agentDir: join("X:", "userData", "pi", "agent"),
      sessionsDir: join("X:", "userData", "pi-sessions"),
    });
  });

  it("不读取也不落在用户主目录（结果只由传入的 dataDir 决定）", () => {
    const a = resolvePiPaths(join("X:", "a"));
    const b = resolvePiPaths(join("X:", "b"));
    expect(a.sessionsDir).not.toBe(b.sessionsDir);
    expect(a.sessionsDir.startsWith(join("X:", "a"))).toBe(true);
  });
});

describe("toPiSessionId（P5：Pi 会话 ID 合规性）", () => {
  it("应用侧会话 id（s-xxxxxxxx）已满足 Pi 规则时原样使用——Pi 会话身份即 Kanban 登记身份", () => {
    expect(toPiSessionId("s-1a2b3c4d")).toBe("s-1a2b3c4d");
  });

  it("不合规的 id 确定性派生合规 ID（同一输入恒得同一输出，不同输入不同输出）", () => {
    const odd = "会话/with space#1";
    const piId = toPiSessionId(odd);
    expect(piId).toMatch(PI_SESSION_ID_RE);
    expect(toPiSessionId(odd)).toBe(piId);
    expect(toPiSessionId("另一个 id")).not.toBe(piId);
  });
});

describe("applyPiProcessEnv（P4 修正 1：只覆盖两个 Pi 专属变量）", () => {
  it("覆盖 PI_CODING_AGENT_DIR / PI_OFFLINE，其余 env（代理、各家 key）原样保留", () => {
    const env: NodeJS.ProcessEnv = { HTTPS_PROXY: "http://127.0.0.1:7897", ANTHROPIC_API_KEY: "k", PI_CODING_AGENT_DIR: "C:/Users/x/.pi/agent" };
    applyPiProcessEnv(env, resolvePiPaths(join("X:", "userData")));
    expect(env[PI_ENV_AGENT_DIR]).toBe(join("X:", "userData", "pi", "agent"));
    expect(env[PI_ENV_OFFLINE]).toBe("1");
    expect(env.HTTPS_PROXY).toBe("http://127.0.0.1:7897");
    expect(env.ANTHROPIC_API_KEY).toBe("k");
  });
});

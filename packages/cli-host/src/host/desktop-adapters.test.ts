// 用途：desktop 工厂密封测试（arch D5）—— 注册表完备性钉住：CLI_REGISTRY 每个 cli 在工厂均有真实实现（名单漂移——注册表多出的 cli 落 Fake 兜底——即败）；Fake 回切开关名单与可见行为对齐（开关名取自注册表 disableEnv，快照于工厂创建时）
import { afterEach, describe, expect, it } from "vitest";
import { ClaudeAdapter } from "../claude-adapter";
import { CodexAdapter } from "../codex-adapter";
import { FakeAdapter } from "../fake-adapter";
import { OpenCodeAdapter } from "../opencode-adapter";
import { PiAdapter } from "../pi/pi-adapter";
import { CLI_REGISTRY } from "../exe-registry";
import { createDesktopAdapterFactory } from "./desktop-adapters";

// 本用例动过的环境开关统一还原（避免泄漏给同进程其它密封测试）
const touched: string[] = [];
afterEach(() => {
  for (const key of touched.splice(0)) delete process.env[key];
});

describe("createDesktopAdapterFactory 注册表完备性（arch D5）", () => {
  it("CLI_REGISTRY 每个 cli 均构造真实 adapter（adapter 构造惰性，不触本机 npm/PATH）", () => {
    const factory = createDesktopAdapterFactory();
    // 测试内钉住映射：注册表新增 cli 而工厂未接分支时，该 cli 落 Fake 兜底、instanceof 即败
    const expected = { codex: CodexAdapter, claude: ClaudeAdapter, opencode: OpenCodeAdapter };
    for (const [cli, entry] of Object.entries(CLI_REGISTRY)) {
      expect(entry.chain.cli).toBe(cli); // 注册表自洽前提
      expect(factory(cli)).toBeInstanceOf(expected[cli as keyof typeof expected]);
    }
  });

  it("KANBAN_DISABLE_*=1（开关名取自注册表 disableEnv）时该 CLI 回落 Fake，其余 CLI 不受影响", () => {
    const key = CLI_REGISTRY.codex.disableEnv;
    process.env[key] = "1";
    touched.push(key);
    const factory = createDesktopAdapterFactory();
    expect(factory("codex")).toBeInstanceOf(FakeAdapter);
    expect(factory("claude")).toBeInstanceOf(ClaudeAdapter); // 开关逐 CLI 独立
    expect(factory("opencode")).toBeInstanceOf(OpenCodeAdapter);
  });
});

describe("pi（#99 隔离入口）在工厂里的可达性", () => {
  it("cli=pi 构造 PiAdapter（数据目录 = 应用数据目录；构造惰性，不加载 SDK）；无数据目录即拒绝", () => {
    const factory = createDesktopAdapterFactory({ cacheDir: "C:\\fake-user-data" });
    const adapter = factory("pi");
    expect(adapter).toBeInstanceOf(PiAdapter);
    expect(adapter.capabilities.approval).toBe(true);
    expect(adapter.capabilities.summarizeTitle).toBe(true); // #104 起接通（一次性无工具模型调用；#99 交付时为占位 false）
    expect(() => createDesktopAdapterFactory()("pi")).toThrow(expect.objectContaining({ code: "E_INTERNAL" }));
  });

  it("未知 cli（含 pi 之外的任意名字）仍落 Fake 兜底，Fake 回切开关不影响 pi", () => {
    process.env[CLI_REGISTRY.codex.disableEnv] = "1";
    touched.push(CLI_REGISTRY.codex.disableEnv);
    const factory = createDesktopAdapterFactory({ cacheDir: "C:\\fake-user-data" });
    expect(factory("pi")).toBeInstanceOf(PiAdapter);
    expect(factory("unknown-cli")).toBeInstanceOf(FakeAdapter);
  });
});

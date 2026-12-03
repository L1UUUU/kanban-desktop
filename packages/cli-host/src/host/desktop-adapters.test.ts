// 用途：desktop 工厂密封测试（#107 Pi-only 生产装配 + DECISIONS §7 Fake 仅测试开关可达）——
// 生产装配（未设 KANBAN_TEST_FAKE_ADAPTER）只允许 cli="pi" 产出 PiAdapter，已退役三 CLI（codex/claude/opencode）、fake 与未知 cli 一律拒绝（即使设了旧 KANBAN_DISABLE_* 也不放行）；
// 测试专用开关 KANBAN_TEST_FAKE_ADAPTER=1 时才允许 fake 与 KANBAN_TEST_BOOT_DRAFT_CLI 指定的运行时产出 FakeAdapter。
import { afterEach, describe, expect, it } from "vitest";
import { FakeAdapter } from "../fake-adapter";
import { PiAdapter } from "../pi/pi-adapter";
import {
  createDesktopAdapterFactory,
  ENV_TEST_BOOT_DRAFT_CLI,
  ENV_TEST_FAKE_ADAPTER,
  isActiveStructuredCli,
} from "./desktop-adapters";

// 本用例动过的环境开关统一还原（避免泄漏给同进程其它密封测试）
const touched = new Map<string, string | undefined>();
function setEnv(key: string, value: string | undefined): void {
  if (!touched.has(key)) touched.set(key, process.env[key]);
  if (value === undefined) delete process.env[key];
  else process.env[key] = value;
}

afterEach(() => {
  for (const [key, prev] of touched) {
    if (prev === undefined) delete process.env[key];
    else process.env[key] = prev;
  }
  touched.clear();
});

describe("createDesktopAdapterFactory：生产装配 Pi-only（#107 AC1 / DECISIONS §7）", () => {
  it("生产装配（未设 KANBAN_TEST_FAKE_ADAPTER）：只允许 cli=pi 构造 PiAdapter；无数据目录即拒绝", () => {
    setEnv(ENV_TEST_FAKE_ADAPTER, undefined);
    setEnv(ENV_TEST_BOOT_DRAFT_CLI, undefined);
    const factory = createDesktopAdapterFactory({ cacheDir: "C:\\fake-user-data" });
    const adapter = factory("pi");
    expect(adapter).toBeInstanceOf(PiAdapter);
    expect(adapter.capabilities.approval).toBe(true);
    expect(adapter.capabilities.summarizeTitle).toBe(true);
    expect(() => createDesktopAdapterFactory()("pi")).toThrow(expect.objectContaining({ code: "E_INTERNAL" }));
  });

  it("生产装配对已退役三 CLI（codex/claude/opencode）、fake 与未知 cli 全部抛 E_INTERNAL，绝不回落 Fake", () => {
    setEnv(ENV_TEST_FAKE_ADAPTER, undefined);
    setEnv(ENV_TEST_BOOT_DRAFT_CLI, undefined);
    setEnv("KANBAN_DISABLE_CODEX", "1");
    setEnv("KANBAN_DISABLE_CLAUDE", "1");
    setEnv("KANBAN_DISABLE_OPENCODE", "1");
    const factory = createDesktopAdapterFactory({ cacheDir: "C:\\fake-user-data" });
    for (const cli of ["codex", "claude", "opencode", "fake", "unknown-cli"]) {
      expect(isActiveStructuredCli(cli), `生产装配不得启用 ${cli}`).toBe(false);
      expect(() => factory(cli), `生产装配对 ${cli} 应明确拒绝`).toThrow(expect.objectContaining({ code: "E_INTERNAL" }));
    }
    expect(isActiveStructuredCli("pi")).toBe(true);
  });

  it("仅设 KANBAN_TEST_BOOT_DRAFT_CLI=claude 但未设 KANBAN_TEST_FAKE_ADAPTER=1 时，仍不放行 Fake", () => {
    setEnv(ENV_TEST_FAKE_ADAPTER, undefined);
    setEnv(ENV_TEST_BOOT_DRAFT_CLI, "claude");
    const factory = createDesktopAdapterFactory({ cacheDir: "C:\\fake-user-data" });
    expect(isActiveStructuredCli("claude")).toBe(false);
    expect(isActiveStructuredCli("fake")).toBe(false);
    expect(() => factory("claude")).toThrow(expect.objectContaining({ code: "E_INTERNAL" }));
    expect(() => factory("fake")).toThrow(expect.objectContaining({ code: "E_INTERNAL" }));
  });
});

describe("createDesktopAdapterFactory：测试专用 Fake 开关（DECISIONS §7）", () => {
  it("KANBAN_TEST_FAKE_ADAPTER=1：pi 仍走 PiAdapter，fake 与 KANBAN_TEST_BOOT_DRAFT_CLI 产出 FakeAdapter，其余退役 CLI 仍拒绝", () => {
    setEnv(ENV_TEST_FAKE_ADAPTER, "1");
    setEnv(ENV_TEST_BOOT_DRAFT_CLI, "claude");
    const factory = createDesktopAdapterFactory({ cacheDir: "C:\\fake-user-data" });
    expect(factory("pi")).toBeInstanceOf(PiAdapter);
    expect(factory("fake")).toBeInstanceOf(FakeAdapter);
    expect(factory("claude")).toBeInstanceOf(FakeAdapter);
    expect(isActiveStructuredCli("pi")).toBe(true);
    expect(isActiveStructuredCli("fake")).toBe(true);
    expect(isActiveStructuredCli("claude")).toBe(true);
    expect(isActiveStructuredCli("codex")).toBe(false);
    expect(isActiveStructuredCli("opencode")).toBe(false);
    expect(() => factory("codex")).toThrow(expect.objectContaining({ code: "E_INTERNAL" }));
    expect(() => factory("opencode")).toThrow(expect.objectContaining({ code: "E_INTERNAL" }));
  });
});

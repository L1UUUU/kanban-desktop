// 用途：生产装配与旧入口清理回归测试（#105 / #106 / spec #98 ID02、TD04、DECISIONS §8）—— 断言残留扫描/清理模块、通道、preload 桥与横幅已彻底移除，同时守住 turn-kernel 的同名 onResidue 回合收口钩子不被误删
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { IPC_CHANNELS } from "@kanban/ipc-schema";

const REPO_ROOT = resolve(import.meta.dirname, "../../../..");
const MAIN_INDEX = resolve(import.meta.dirname, "index.ts");
const MAIN_IPC = resolve(import.meta.dirname, "ipc.ts");
const PRELOAD_INDEX = resolve(import.meta.dirname, "../../preload/index.ts");
const RENDERER_APP = resolve(import.meta.dirname, "../../src/App.tsx");
const RENDERER_API = resolve(import.meta.dirname, "../../src/lib/kanban-api.ts");
const SCHEMA_INDEX = resolve(REPO_ROOT, "packages/ipc-schema/src/index.ts");
const SCHEMA_APP_INFO = resolve(REPO_ROOT, "packages/ipc-schema/src/app-info.ts");
const CLI_HOST_INDEX = resolve(REPO_ROOT, "packages/cli-host/src/index.ts");
const TURN_KERNEL = resolve(REPO_ROOT, "packages/cli-host/src/turn-kernel.ts");

/** 剥离单行与块级注释后的有效代码（防止注释中说明「不再接线」造成误报，同时确保任何真实代码引用必被拦截） */
function stripComments(source: string): string {
  return source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:\\])\/\/.*$/gm, "$1");
}

describe("生产装配与旧残留治理清理（#105 / #106 / DECISIONS §8）", () => {
  it("主进程入口 index.ts 不再引用残留控制器、检测/清理函数、residue:ipc 或三 CLI 候选枚举", () => {
    const code = stripComments(readFileSync(MAIN_INDEX, "utf8"));
    const forbidden = [
      "createResidueController",
      "detectResidue",
      "killResidue",
      "handleResidueIpc",
      "IPC_CHANNELS.residue",
      "KANBAN_TEST_RESIDUE_JSON",
      "residue-detected",
      "listCodexExeCandidates",
      "listClaudeExeCandidates",
      "listOpenCodeExeCandidates",
    ];
    for (const token of forbidden) {
      expect(code, `main/index.ts 不得再接线 ${token}`).not.toContain(token);
    }
  });

  it("renderer 根组件 App.tsx 不再渲染 ResidueBanner，也不订阅 app:event 或拉取 residue:detect", () => {
    const code = stripComments(readFileSync(RENDERER_APP, "utf8"));
    const forbidden = ["ResidueBanner", "invokeResidue", "onAppEvent", "residue-detected"];
    for (const token of forbidden) {
      expect(code, `src/App.tsx 不得再接线 ${token}`).not.toContain(token);
    }
  });

  it("已停用的残留治理模块与专用测试文件均已删除（#106）", () => {
    const removed = [
      "apps/desktop/electron/main/residue-service.ts",
      "apps/desktop/electron/main/residue-service.test.ts",
      "apps/desktop/electron/main/residue-controller.ts",
      "apps/desktop/electron/main/residue-controller.test.ts",
      "apps/desktop/src/features/residue/ResidueBanner.tsx",
      "apps/desktop/src/features/residue/ResidueBanner.test.tsx",
      "packages/ipc-schema/src/residue.ts",
      "packages/ipc-schema/src/residue.test.ts",
      "packages/cli-host/src/exe-candidates.test.ts",
      "apps/desktop/e2e/residue.spec.ts",
    ];
    for (const rel of removed) {
      expect(existsSync(resolve(REPO_ROOT, rel)), `已停用文件应已删除：${rel}`).toBe(false);
    }
  });

  it("IPC 通道表、ipc-schema、Main IPC、preload 与 cli-host 出口不再登记残留扫描与清理面（#106）", () => {
    expect("residue" in IPC_CHANNELS).toBe(false);
    expect(stripComments(readFileSync(SCHEMA_INDEX, "utf8"))).not.toContain("./residue");
    const appInfoCode = stripComments(readFileSync(SCHEMA_APP_INFO, "utf8"));
    expect(appInfoCode).not.toContain("appEventSchema");
    expect(appInfoCode).not.toContain("residue-detected");

    const mainIpcCode = stripComments(readFileSync(MAIN_IPC, "utf8"));
    expect(mainIpcCode).not.toContain("handleResidueIpc");
    expect(mainIpcCode).not.toContain("ResidueIpcDeps");

    const preloadCode = stripComments(readFileSync(PRELOAD_INDEX, "utf8"));
    expect(preloadCode).not.toContain("invokeResidue");
    expect(preloadCode).not.toContain("onAppEvent");
    expect(preloadCode).not.toContain("app:event");

    const cliHostCode = stripComments(readFileSync(CLI_HOST_INDEX, "utf8"));
    expect(cliHostCode).not.toContain("listCodexExeCandidates");
    expect(cliHostCode).not.toContain("listClaudeExeCandidates");
    expect(cliHostCode).not.toContain("listOpenCodeExeCandidates");
  });

  it("反面护栏：turn-kernel.ts 的 onResidue 回合终态收口钩子保持不变（同名不同义，DECISIONS §3）", () => {
    const code = stripComments(readFileSync(TURN_KERNEL, "utf8"));
    expect(code).toContain("onResidue");
    expect(code).toContain("onApprovalResidue");
  });
});

describe("旧原生 CLI 安装探测入口清理（#106）", () => {
  it("已停用的安装探测服务、UI 状态与旧菜单组件文件均已删除", () => {
    const removed = [
      "apps/desktop/electron/main/cli-status-service.ts",
      "apps/desktop/electron/main/cli-status-service.test.ts",
      "apps/desktop/src/lib/use-cli-status.ts",
      "apps/desktop/src/lib/use-cli-status.test.ts",
      "apps/desktop/src/components/NewSessionCliMenu.tsx",
      "apps/desktop/src/components/NewSessionCliMenu.test.tsx",
      "packages/ipc-schema/src/cli-status.ts",
      "packages/ipc-schema/src/cli-status.test.ts",
      "apps/desktop/e2e/cli-status.spec.ts",
    ];
    for (const rel of removed) {
      expect(existsSync(resolve(REPO_ROOT, rel)), `已停用文件应已删除：${rel}`).toBe(false);
    }
  });

  it("IPC 通道表、Main、preload 与 renderer transport 不再登记 cli:status 探测面", () => {
    expect("cliStatus" in IPC_CHANNELS).toBe(false);
    expect(stripComments(readFileSync(SCHEMA_INDEX, "utf8"))).not.toContain("./cli-status");

    const mainIndexCode = stripComments(readFileSync(MAIN_INDEX, "utf8"));
    for (const token of ["createCliStatusService", "createRealCliProbes", "createSeededCliProbes", "handleCliStatusIpc", "IPC_CHANNELS.cliStatus", "KANBAN_TEST_CLI_STATUS_JSON"]) {
      expect(mainIndexCode, `main/index.ts 不得再接线 ${token}`).not.toContain(token);
    }

    const mainIpcCode = stripComments(readFileSync(MAIN_IPC, "utf8"));
    expect(mainIpcCode).not.toContain("handleCliStatusIpc");
    expect(mainIpcCode).not.toContain("CliStatusIpcDeps");

    expect(stripComments(readFileSync(PRELOAD_INDEX, "utf8"))).not.toContain("invokeCliStatus");
    expect(stripComments(readFileSync(RENDERER_API, "utf8"))).not.toContain("invokeCliStatus");
  });
});

describe("已退出原生 CLI 适配与一次性进程载体清理（#107）", () => {
  it("三原生 CLI 适配、exe 探测链、skill-conflicts、run-once / one-shot 与退役 B 类文件均已删除", () => {
    const removed = [
      "packages/cli-host/src/codex-adapter.ts",
      "packages/cli-host/src/claude-adapter.ts",
      "packages/cli-host/src/opencode-adapter.ts",
      "packages/cli-host/src/codex",
      "packages/cli-host/src/claude",
      "packages/cli-host/src/opencode",
      "packages/cli-host/src/exe-registry.ts",
      "packages/cli-host/src/exe-probes.ts",
      "packages/cli-host/src/exe-chain.ts",
      "packages/cli-host/src/skill-conflicts.ts",
      "packages/cli-host/src/frontmatter.ts",
      "packages/cli-host/src/tool-path-extract.ts",
      "packages/cli-host/src/host/run-once.ts",
      "packages/cli-host/src/one-shot.ts",
      "packages/cli-host/tests/e2e/claude-adapter.e2e.test.ts",
      "packages/cli-host/tests/e2e/codex-adapter.e2e.test.ts",
      "packages/cli-host/tests/e2e/opencode-adapter.e2e.test.ts",
      "packages/cli-host/tests/e2e/lifecycle.e2e.test.ts",
      "packages/cli-host/tests/e2e/models-list.e2e.test.ts",
      "packages/cli-host/tests/e2e/run-once-claude.e2e.test.ts",
      "packages/cli-host/tests/e2e/run-once-job.e2e.test.ts",
      "packages/cli-host/tests/e2e/session-clue-probe.e2e.test.ts",
      "apps/desktop/tests/e2e/slash-command-trigger.e2e.test.ts",
    ];
    for (const rel of removed) {
      expect(existsSync(resolve(REPO_ROOT, rel)), `已退役文件应已删除：${rel}`).toBe(false);
    }
  });

  it("cli-host / tracker / Main IPC 不再暴露退役适配器、listChildPids、runOnce、transformHookEvents、skillConflicts 与 composer:expandCommand", () => {
    const cliHostIndex = stripComments(readFileSync(CLI_HOST_INDEX, "utf8"));
    for (const token of [
      "CodexAdapter",
      "ClaudeAdapter",
      "OpenCodeAdapter",
      "RunOnceRunner",
      "CLI_REGISTRY",
      "detectSkillConflicts",
      "listClaudeSkillCommands",
      "listCodexPromptCommands",
      "expandCodexPromptCommand",
    ]) {
      expect(cliHostIndex, `cli-host/src/index.ts 不得再导出 ${token}`).not.toContain(token);
    }
    const adapterCode = stripComments(readFileSync(resolve(REPO_ROOT, "packages/cli-host/src/adapter.ts"), "utf8"));
    for (const token of ["listChildPids", "runOnce", "cancelRunOnce", "ExeNotFoundError"]) {
      expect(adapterCode, `adapter.ts 不得再含 ${token}`).not.toContain(token);
    }
    const trackerIndex = stripComments(readFileSync(resolve(REPO_ROOT, "packages/tracker/src/index.ts"), "utf8"));
    expect(trackerIndex).not.toContain("transformHookEvents");

    const composerCode = stripComments(readFileSync(resolve(import.meta.dirname, "ipc/composer.ts"), "utf8"));
    expect(composerCode).not.toContain("composer:expandCommand");
    expect(composerCode).not.toContain("expandCodexPromptCommand");

    const sessionsCode = stripComments(readFileSync(resolve(import.meta.dirname, "ipc/sessions.ts"), "utf8"));
    expect(sessionsCode).not.toContain("detectSkillConflicts");
    expect(sessionsCode).not.toContain("skillConflicts");

    // #107 配置节 / 横幅 / 旧菜单常量 / #110 packaged-smoke.cjs 退役护栏
    expect(existsSync(resolve(REPO_ROOT, "apps/desktop/scripts/packaged-smoke.cjs"))).toBe(false);
    expect(stripComments(readFileSync(resolve(REPO_ROOT, "packages/ipc-schema/src/config.ts"), "utf8"))).not.toContain("cliExe");
    const loggerCode = stripComments(readFileSync(resolve(import.meta.dirname, "logger.ts"), "utf8"));
    for (const token of ["cliExeOverridden", "cliCodex", "cliClaude", "cliOpencode"]) {
      expect(loggerCode, `logger.ts 不得再含 ${token}`).not.toContain(token);
    }
    const cliCatalogCode = stripComments(readFileSync(resolve(REPO_ROOT, "apps/desktop/src/lib/cli-catalog.ts"), "utf8"));
    expect(cliCatalogCode).not.toContain("inNewMenu");
    expect(cliCatalogCode).not.toContain("NEW_MENU_CLIS");
  });

  it("反面护栏：Pi 共用底层模块与 Job Object 保护保持不变", () => {
    const kept = [
      "packages/cli-host/src/session-error.ts",
      "packages/cli-host/src/turn-kernel.ts",
      "packages/cli-host/src/title-summarize.ts",
      "packages/cli-host/src/host/job-guard.ts",
      "packages/cli-host/src/pi/codex-model-resolve.ts",
      "packages/cli-host/tests/e2e/force-kill-job.e2e.test.ts",
      "apps/desktop/tests/e2e/conpty.e2e.test.ts",
      "apps/desktop/tests/e2e/git-diff.e2e.test.ts",
    ];
    for (const rel of kept) {
      expect(existsSync(resolve(REPO_ROOT, rel)), `共用/保留文件不得误删：${rel}`).toBe(true);
    }
  });
});

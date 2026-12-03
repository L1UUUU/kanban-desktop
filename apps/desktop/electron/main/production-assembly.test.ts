// 用途：生产装配断链回归测试（#105 / spec #98 ID02、TD04、DECISIONS §8）—— 断言主进程入口与 renderer 根组件不再接线整机 CLI 残留扫描、顶部警告横幅或清理入口（相关模块与 IPC 保留至 #106 清理，但生产不可达）
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const MAIN_INDEX = resolve(import.meta.dirname, "index.ts");
const RENDERER_APP = resolve(import.meta.dirname, "../../src/App.tsx");

/** 剥离单行与块级注释后的有效代码（防止注释中说明「不再接线」造成误报，同时确保任何真实代码引用必被拦截） */
function stripComments(source: string): string {
  return source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:\\])\/\/.*$/gm, "$1");
}

describe("生产装配停止整机 CLI 残留扫描（#105 / DECISIONS §8）", () => {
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
});

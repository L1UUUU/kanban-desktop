// 用途：CLI 展示目录密封测试 —— 显示名/色点/默认新建运行时由单一目录表派生（#67 / #105）
import { describe, expect, it } from "vitest";
import { CLI_DOT_CLS, CLI_LABELS, DEFAULT_NEW_SESSION_CLI, NEW_MENU_CLIS, sessionCliLabel } from "./cli-catalog";

describe("CLI 显示名（卡面标题用）", () => {
  it("五种 CLI 均有显示名", () => {
    expect(CLI_LABELS.codex).toBe("Codex");
    expect(CLI_LABELS.claude).toBe("Claude");
    expect(CLI_LABELS.opencode).toBe("OpenCode");
    expect(CLI_LABELS.fake).toBe("Fake");
    expect(CLI_LABELS.pi).toBe("Pi");
  });
});

describe("会话 cli 显示名（sessionCliLabel）", () => {
  it("pty 终端与 tracker 词表 claude-code 有显示名（MemoryArea 原词表并入）", () => {
    expect(sessionCliLabel("pty")).toBe("PTY");
    expect(sessionCliLabel("claude-code")).toBe("Claude");
  });

  it("未知 cli 原样返回（不吞不编造）", () => {
    expect(sessionCliLabel("nonsense")).toBe("nonsense");
  });
});

describe("新建会话默认运行时与旧菜单清单（#105）", () => {
  it("默认新建会话运行时为 pi（项目行与需求卡「＋」直接打开 Pi 草稿）", () => {
    expect(DEFAULT_NEW_SESSION_CLI).toBe("pi");
  });

  it("旧菜单常量仍保留至 #106 清理（三原生 CLI，不含 fake/pi）", () => {
    expect(NEW_MENU_CLIS.map((e) => e.cli)).toEqual(["codex", "claude", "opencode"]);
  });

  it("色点表覆盖全部 CliKind 并含 pty", () => {
    expect(CLI_DOT_CLS).toMatchObject({
      codex: "bg-codex",
      claude: "bg-claude",
      opencode: "bg-opencode",
      fake: "bg-accent2",
      pi: "bg-primary",
      pty: "bg-pty",
    });
  });
});

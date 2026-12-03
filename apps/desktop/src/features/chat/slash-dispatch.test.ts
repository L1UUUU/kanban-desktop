// 用途：斜杠派发判定纯函数密封测试（ADR 0004 零内置；#107 移除已退役的 codex 客户端展开分支）——
// 首词切分（parseSlashInvocation）与全运行时透传原文（不拦截、无内置命令）
import { describe, expect, it } from "vitest";
import type { CommandEntry } from "@kanban/ipc-schema";
import { parseSlashInvocation, resolveSlashDispatch } from "./slash-dispatch";

const SKILL_ENTRY: CommandEntry = {
  name: "design-feature",
  description: "需求设计",
  argsHint: null,
  source: "project",
  cli: "pi",
  sourcePath: "C:\\repo\\.agents\\skills\\design-feature\\SKILL.md",
  sourceRelPath: ".agents/skills/design-feature/SKILL.md",
  userOnly: false,
};

describe("parseSlashInvocation（首 token 切分）", () => {
  it("斜杠开头切首词与余文；非斜杠/仅 / 返回 null", () => {
    expect(parseSlashInvocation("/design-feature 做登录页")).toEqual({ name: "design-feature", args: "做登录页" });
    expect(parseSlashInvocation("/design-feature")).toEqual({ name: "design-feature", args: "" });
    expect(parseSlashInvocation("/a\nb")).toEqual({ name: "a", args: "b" });
    expect(parseSlashInvocation("普通文本 /x")).toBeNull();
    expect(parseSlashInvocation(" /design-feature")).toBeNull();
    expect(parseSlashInvocation("/")).toBeNull();
  });
});

describe("resolveSlashDispatch（全透传 + ADR 0004 零内置）", () => {
  it("普通文本、已匹配 Skill、未匹配 /foo、/pty /kanban 均原样透传（目录不可用亦不拦截）", () => {
    for (const cli of ["pi", "fake", "claude", "codex", "opencode"] as const) {
      expect(resolveSlashDispatch({ text: "普通消息", cli, commands: [SKILL_ENTRY] })).toEqual({ action: "send-text", text: "普通消息" });
      expect(resolveSlashDispatch({ text: "/design-feature 做登录页", cli, commands: [SKILL_ENTRY] })).toEqual({ action: "send-text", text: "/design-feature 做登录页" });
      expect(resolveSlashDispatch({ text: "/nope hi", cli, commands: [SKILL_ENTRY] })).toEqual({ action: "send-text", text: "/nope hi" });
      expect(resolveSlashDispatch({ text: "/pty foo", cli, commands: null })).toEqual({ action: "send-text", text: "/pty foo" });
      expect(resolveSlashDispatch({ text: "/kanban", cli, commands: null })).toEqual({ action: "send-text", text: "/kanban" });
    }
  });
});

// 用途：斜杠命令首词解析的密封测试（#103；US10）—— 首个 token 命中目录里的 Skill 名 → /skill:<name> [args]；未命中原样；
// 名称匹配区分大小写（与运行时一致）；实参首尾空白归一。首词切分规则单源在 @kanban/ipc-schema 的 parseCommandInvocation（与 renderer 识别提示共用）。
import { describe, expect, it } from "vitest";
import { parseCommandInvocation } from "@kanban/ipc-schema";
import type { SkillEntry } from "./skill-catalog";
import { resolveSkillCommand } from "./skill-command";

const design: SkillEntry = { name: "design-feature", description: "d", filePath: "C:\\p\\design-feature\\SKILL.md", baseDir: "C:\\p\\design-feature", userOnly: false, source: "project", relPath: ".agents/skills/design-feature/SKILL.md" };
const catalog = [design, { ...design, name: "pr", filePath: "C:\\p\\pr\\SKILL.md" }];

describe("parseCommandInvocation：/ 之后首个非空白串为命令名，其余为实参", () => {
  it("常见形态", () => {
    expect(parseCommandInvocation("/design-feature 做登录页")).toEqual({ name: "design-feature", args: "做登录页" });
    expect(parseCommandInvocation("/design-feature")).toEqual({ name: "design-feature", args: "" });
    expect(parseCommandInvocation("/design-feature\n第二行")).toEqual({ name: "design-feature", args: "第二行" });
    expect(parseCommandInvocation("/a/b c")).toEqual({ name: "a/b", args: "c" });
  });
  it("非斜杠开头、只有 /、/ 后面直接是空白 → null", () => {
    expect(parseCommandInvocation("design-feature")).toBeNull();
    expect(parseCommandInvocation("/")).toBeNull();
    expect(parseCommandInvocation("/ 带前导空格")).toBeNull();
    expect(parseCommandInvocation("")).toBeNull();
  });
});

describe("resolveSkillCommand：命中目录 → Pi 命令形态；未命中原样", () => {
  it("命中：/skill:<name> + 实参（首尾空白归一）；无实参只有命令", () => {
    expect(resolveSkillCommand("/design-feature 做登录页", catalog)).toEqual({ skill: design, command: "/skill:design-feature 做登录页" });
    expect(resolveSkillCommand("/design-feature   做登录页  ", catalog)?.command).toBe("/skill:design-feature 做登录页");
    expect(resolveSkillCommand("/pr", catalog)?.command).toBe("/skill:pr");
  });
  it("未命中：目录里没有的名字、大小写不一致、只有 /、非斜杠、空目录 → null（调用方原样发送）", () => {
    expect(resolveSkillCommand("/foo x", catalog)).toBeNull();
    expect(resolveSkillCommand("/Design-Feature x", catalog)).toBeNull(); // 区分大小写，与运行时 /skill:<name> 一致
    expect(resolveSkillCommand("/design-feature-extra x", catalog)).toBeNull(); // 整个首词是名称，不做前缀匹配
    expect(resolveSkillCommand("/", catalog)).toBeNull();
    expect(resolveSkillCommand("design-feature", catalog)).toBeNull();
    expect(resolveSkillCommand("/design-feature x", [])).toBeNull();
  });
  it("Pi 原生命令形态不是菜单里的命令：/skill:design-feature 原样交给运行时（不命中 → 不计证据）", () => {
    expect(resolveSkillCommand("/skill:design-feature x", catalog)).toBeNull();
  });
});

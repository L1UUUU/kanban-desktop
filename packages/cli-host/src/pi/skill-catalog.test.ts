// 用途：Skill 目录表的密封测试（#103；US10 / ID04）—— 经 Pi SDK 的公开读取能力（loadSkills）读同一组 Skill 根：
// 同名先到先得（最近的项目来源优先）、只认声明式且名称合规的条目、来源与菜单副行相对路径按文件所属的 Skill 根判定。
// 夹具全部建在临时目录；SDK 经动态 import 真实加载。
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { CommandEntry } from "@kanban/ipc-schema";
import { loadPiSdk, type PiSdk } from "./load-sdk";
import { catalogFromSkills, listSkillEntries, toSkillCommandEntries, type SkillEntry } from "./skill-catalog";
import { resolveSkillDirs } from "./skill-dirs";

/** 写一份 SKILL.md（frontmatter + 正文） */
function skill(dir: string, frontmatter: Record<string, string | boolean>, body = "做这件事。"): string {
  mkdirSync(dir, { recursive: true });
  const lines = Object.entries(frontmatter).map(([k, v]) => (typeof v === "boolean" ? `${k}: ${v}` : `${k}: ${v}`));
  const file = join(dir, "SKILL.md");
  writeFileSync(file, `---\n${lines.join("\n")}\n---\n\n${body}\n`, "utf8");
  return file;
}

const roots: string[] = [];
afterAll(() => {
  for (const r of roots.splice(0)) rmSync(r, { recursive: true, force: true });
});
function tmp(prefix: string): string {
  const d = mkdtempSync(join(tmpdir(), `kb-skillcat-${prefix}-`));
  roots.push(d);
  return d;
}
/** 夹具：仓库（.git）+ 可选的多级 .agents/skills + 独立 home（用户级 .agents/skills） */
function fixture() {
  const base = tmp("fx");
  const repo = join(base, "repo");
  mkdirSync(join(repo, ".git"), { recursive: true });
  const home = join(base, "home");
  mkdirSync(home);
  return { base, repo, home, user: (...p: string[]) => join(home, ".agents", "skills", ...p), project: (...p: string[]) => join(repo, ".agents", "skills", ...p) };
}

let sdk: PiSdk;
beforeAll(async () => {
  sdk = await loadPiSdk();
}, 60_000);

describe("listSkillEntries：同一组 Skill 根经 SDK 公开读取能力得到宿主可信的目录表", () => {
  it("项目与用户同名：取项目那一份（最近的项目来源优先）", () => {
    const f = fixture();
    const projectFile = skill(f.project("design-feature"), { name: "design-feature", description: "项目版：从需求到设计" });
    skill(f.user("design-feature"), { name: "design-feature", description: "用户版" });
    const entries = listSkillEntries(sdk, resolveSkillDirs(f.repo, f.home));
    expect(entries.map((e) => [e.name, e.description, e.source])).toEqual([["design-feature", "项目版：从需求到设计", "project"]]);
    expect(entries[0].filePath).toBe(projectFile);
  });

  it("多级祖先目录同名：离 cwd 最近的一级优先", () => {
    const f = fixture();
    skill(f.project("a"), { name: "a", description: "仓库根版" });
    skill(join(f.repo, "packages", ".agents", "skills", "a"), { name: "a", description: "packages 版" });
    const cwd = join(f.repo, "packages", "app");
    const entries = listSkillEntries(sdk, resolveSkillDirs(cwd, f.home));
    expect(entries.map((e) => e.description)).toEqual(["packages 版"]);
    expect(entries[0].relPath).toBe(".agents/skills/a/SKILL.md");
  });

  it("只在一处存在：取到；字段齐全（文件 / 目录 / 来源 / 相对路径 / 仅用户标记）", () => {
    const f = fixture();
    const nested = skill(f.project("group", "pdf-tools"), { name: "pdf-tools", description: "处理 PDF", "disable-model-invocation": true });
    const userFile = skill(f.user("retro"), { name: "retro", description: "复盘" });
    const entries = listSkillEntries(sdk, resolveSkillDirs(f.repo, f.home));
    expect(entries).toHaveLength(2);
    const pdf = entries.find((e) => e.name === "pdf-tools")!;
    expect(pdf).toMatchObject({ filePath: nested, baseDir: join(f.repo, ".agents", "skills", "group", "pdf-tools"), userOnly: true, source: "project", relPath: ".agents/skills/group/pdf-tools/SKILL.md" });
    const retro = entries.find((e) => e.name === "retro")!;
    expect(retro).toMatchObject({ filePath: userFile, source: "user", relPath: ".agents/skills/retro/SKILL.md", userOnly: false });
    expect(retro.description).toBe("复盘");
  });

  it("只认声明式且名称合规的 Skill：根目录散落的 .md、名称不合规的 SKILL.md、缺 description 的不进目录表", () => {
    const f = fixture();
    skill(f.project("good"), { name: "good", description: "正常" });
    writeFileSync(f.project("loose.md"), "---\nname: loose\ndescription: 散落的 md\n---\n正文\n", "utf8");
    skill(f.project("bad_name"), { name: "bad_name", description: "下划线不合规" });
    skill(f.project("Upper"), { name: "Upper", description: "大写不合规" });
    skill(f.project("nodesc"), { name: "nodesc" } as Record<string, string>);
    const entries = listSkillEntries(sdk, resolveSkillDirs(f.repo, null));
    expect(entries.map((e) => e.name)).toEqual(["good"]);
  });

  it("名称取 frontmatter，缺省回落目录名；项目根先于用户根扫描，同名只留先到的那一份", () => {
    const f = fixture();
    skill(f.project("dir-name"), { description: "没有 name 字段" });
    skill(f.project("z-first"), { name: "same", description: "项目版先到" });
    skill(f.user("same"), { name: "same", description: "用户版后到" });
    const entries = listSkillEntries(sdk, resolveSkillDirs(f.repo, f.home));
    expect(Object.fromEntries(entries.map((e) => [e.name, e.description]))).toEqual({
      "dir-name": "没有 name 字段",
      same: "项目版先到",
    });
  });

  it("catalogFromSkills 与 listSkillEntries 对同一组目录给出同一张表（菜单与运行时同源）", () => {
    const f = fixture();
    skill(f.project("design-feature"), { name: "design-feature", description: "项目版" });
    skill(f.user("design-feature"), { name: "design-feature", description: "用户版" });
    skill(f.user("pr"), { name: "pr", description: "提 PR" });
    const dirs = resolveSkillDirs(f.repo, f.home);
    const viaLoad = listSkillEntries(sdk, dirs);
    // 会话资源加载器也是经 loadSkills 读同一组路径（noSkills + additionalSkillPaths）
    const loaded = sdk.loadSkills({ cwd: f.repo, agentDir: join(f.base, "no-agent-dir"), skillPaths: [f.project(), f.user()], includeDefaults: false });
    expect(catalogFromSkills(loaded.skills, dirs)).toEqual(viaLoad);
    expect(viaLoad.map((e) => e.name).sort()).toEqual(["design-feature", "pr"]);
  });
});

describe("toSkillCommandEntries：Skill 目录表 → 斜杠命令目录条目", () => {
  it("名称 / 描述 / 来源 / 所属 CLI / 来源文件 / 相对路径 / 仅用户标记逐一对应；无参数提示", () => {
    const entry: SkillEntry = { name: "design-feature", description: "从需求到设计", filePath: "C:\\p\\.agents\\skills\\design-feature\\SKILL.md", baseDir: "C:\\p\\.agents\\skills\\design-feature", userOnly: true, source: "project", relPath: ".agents/skills/design-feature/SKILL.md" };
    const [row]: CommandEntry[] = toSkillCommandEntries([entry]);
    expect(row).toEqual({
      name: "design-feature",
      description: "从需求到设计",
      argsHint: null,
      source: "project",
      cli: "pi",
      sourcePath: "C:\\p\\.agents\\skills\\design-feature\\SKILL.md",
      sourceRelPath: ".agents/skills/design-feature/SKILL.md",
      userOnly: true,
    });
    expect(basename(row.sourcePath!)).toBe("SKILL.md");
  });
});

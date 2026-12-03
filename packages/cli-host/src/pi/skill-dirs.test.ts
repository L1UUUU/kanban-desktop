// 用途：Skill 目录发现的密封测试（#103；US10 / ID04）—— 以会话实际工作目录定位项目各级 .agents/skills 与用户级目录：
// 祖先遍历到 git 仓库根为止、近者在前、用户级排最后（= 同名先到先得下的「最近的项目来源优先」）；夹具全部建在临时目录里。
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { ENV_TEST_SKILLS_HOME, collectProjectSkillRoots, orderedSkillRoots, resolveSkillDirs, skillHomeFromEnv } from "./skill-dirs";

const roots: string[] = [];
afterEach(() => {
  for (const r of roots.splice(0)) rmSync(r, { recursive: true, force: true });
});

/** 临时目录（用例结束后清理） */
function tmp(prefix: string): string {
  const d = mkdtempSync(join(tmpdir(), `kb-skilldirs-${prefix}-`));
  roots.push(d);
  return d;
}

/** 建一个目录并返回其路径 */
function dir(...parts: string[]): string {
  const d = join(...parts);
  mkdirSync(d, { recursive: true });
  return d;
}

/** 用户级 Skill 根（<home>/.agents/skills） */
function userSkills(home: string): string {
  return dir(home, ".agents", "skills");
}

describe("resolveSkillDirs：项目各级 .agents/skills + 用户级，近者在前", () => {
  it("项目与用户各有一份 .agents/skills：项目在前、用户在后（同名先到先得 ⇒ 项目来源优先）", () => {
    const base = tmp("both");
    const repo = dir(base, "repo");
    dir(repo, ".git");
    const projectSkills = dir(repo, ".agents", "skills");
    const home = dir(base, "home");
    const userDir = userSkills(home);

    const dirs = resolveSkillDirs(repo, home);
    expect(orderedSkillRoots(dirs).map((r) => r.dir)).toEqual([projectSkills, userDir]);
    expect(dirs.user).toEqual({ dir: userDir, root: home, source: "user" });
    expect(dirs.project).toEqual([{ dir: projectSkills, root: repo, source: "project" }]);
  });

  it("多级祖先目录都有 .agents/skills：最近的一级排在最前，依次到仓库根", () => {
    const base = tmp("nested");
    const repo = dir(base, "repo");
    dir(repo, ".git");
    const top = dir(repo, ".agents", "skills");
    const mid = dir(repo, "packages", ".agents", "skills");
    const near = dir(repo, "packages", "app", ".agents", "skills");
    const cwd = join(repo, "packages", "app", "src"); // cwd 自身没有 .agents/skills

    const dirs = resolveSkillDirs(cwd, null);
    expect(orderedSkillRoots(dirs).map((r) => r.dir)).toEqual([near, mid, top]);
    // 每个根目录 = 该级 .agents 的上级（菜单副行的相对路径以它为基准）
    expect(dirs.project.map((r) => r.root)).toEqual([join(repo, "packages", "app"), join(repo, "packages"), repo]);
    expect(dirs.user).toBeNull();
  });

  it("只在用户级存在 / 只在项目某一级存在：取到那一份", () => {
    const base = tmp("single");
    const repo = dir(base, "repo");
    dir(repo, ".git");
    const home = dir(base, "home");
    const userDir = userSkills(home);
    expect(orderedSkillRoots(resolveSkillDirs(repo, home)).map((r) => r.dir)).toEqual([userDir]);

    const onlyMid = dir(base, "repo2", "sub", ".agents", "skills");
    dir(base, "repo2", ".git");
    // cwd 在更深一级：只有它的祖先 repo2/sub 有 .agents/skills
    expect(orderedSkillRoots(resolveSkillDirs(join(base, "repo2", "sub", "deep"), home)).map((r) => r.dir)).toEqual([onlyMid, userDir]);
  });

  it("仓库根之上不再向上：仓库外的祖先目录有 .agents/skills 也不取", () => {
    const base = tmp("stop");
    const outside = dir(base, ".agents", "skills");
    const repo = dir(base, "repo");
    dir(repo, ".git");
    const inside = dir(repo, ".agents", "skills");

    expect(orderedSkillRoots(resolveSkillDirs(repo, null)).map((r) => r.dir)).toEqual([inside]);
    expect(orderedSkillRoots(resolveSkillDirs(repo, null)).map((r) => r.dir)).not.toContain(outside);
  });

  it(".git 是文件（linked worktree 形态）也算仓库根；没有 .git 时一直收到文件系统根（与 Pi 的祖先遍历一致）", () => {
    const base = tmp("gitfile");
    const worktree = dir(base, "wt");
    writeFileSync(join(worktree, ".git"), "gitdir: ../repo/.git/worktrees/wt\n", "utf8");
    const inside = dir(worktree, ".agents", "skills");
    dir(base, ".agents", "skills"); // 仓库外（不应取）
    expect(orderedSkillRoots(resolveSkillDirs(worktree, null)).map((r) => r.dir)).toEqual([inside]);

    // 无 .git：cwd 的每一级祖先都在候选里（存在的才保留）——这里 base 没有 .git，base/.agents/skills 会被取到
    const nogit = dir(base, "nogit", "deep");
    expect(collectProjectSkillRoots(nogit).map((r) => r.dir)).toContain(join(base, ".agents", "skills"));
  });

  it("不存在的目录不进结果：用户目录缺失 → user 为 null；homeDir 未给 → 不加载用户级", () => {
    const base = tmp("missing");
    const repo = dir(base, "repo");
    dir(repo, ".git");
    const home = dir(base, "home"); // 没有 .agents/skills
    expect(resolveSkillDirs(repo, home)).toEqual({ project: [], user: null });
    expect(resolveSkillDirs(repo, null).user).toBeNull();
  });

  it("会话目录在家目录之下、它与家目录之间没有仓库根：<home>/.agents/skills 落在祖先链上，只按用户级计、不进项目链（与 Pi 剔除用户目录一致）", () => {
    const base = tmp("dedupe");
    dir(base, ".git"); // 仓库根在 base：cwd 到家目录之间没有 .git，遍历又不会越出夹具
    const home = dir(base, "home");
    const skills = userSkills(home);
    const cwd = dir(home, "scratch", "note");
    const dirs = resolveSkillDirs(cwd, home, home);
    expect(dirs.project).toEqual([]);
    expect(orderedSkillRoots(dirs)).toEqual([{ dir: skills, root: home, source: "user" }]);
  });

  it("注入的 home 与 osHome 不同（测试隔离）：真实家目录那份 .agents/skills 既不当项目级也不当用户级，不会被读到", () => {
    const base = tmp("isolate");
    dir(base, ".git"); // 仓库根 = base：遍历不越出夹具
    const osHome = dir(base, "os-home");
    const realLooking = userSkills(osHome); // 落在祖先链上
    const fakeHome = dir(base, "fake-home");
    const fake = userSkills(fakeHome);
    const cwd = dir(osHome, "work", "proj");
    const dirs = resolveSkillDirs(cwd, fakeHome, osHome);
    expect(orderedSkillRoots(dirs).map((r) => r.dir)).toEqual([fake]);
    expect(orderedSkillRoots(dirs).map((r) => r.dir)).not.toContain(realLooking);
  });

  it("skillHomeFromEnv：测试专用 env 覆盖优先，未设回落当前用户主目录", () => {
    const override = join(tmp("env"), "h");
    expect(skillHomeFromEnv({ [ENV_TEST_SKILLS_HOME]: override }, () => "fallback")).toBe(override);
    expect(skillHomeFromEnv({ [ENV_TEST_SKILLS_HOME]: "   " }, () => "fallback")).toBe("fallback");
    expect(skillHomeFromEnv({}, () => "fallback")).toBe("fallback");
  });
});

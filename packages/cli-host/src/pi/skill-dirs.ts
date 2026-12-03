// 用途：Skill 目录发现（#103；US10 / ID04）—— 以会话实际工作目录定位项目各级 .agents/skills 与用户级 <home>/.agents/skills，
// 给出「同名先到先得」意义下的加载顺序：最近的项目目录在前，依次向上，用户级排最后（⇒ 同名时最近的项目来源优先）。
// 祖先遍历规则与 Pi 一致（SDK 的 collectAncestorAgentsSkillDirs 未导出，这里按同一规则实现）：从 cwd 向上逐级取
// <dir>/.agents/skills，到 git 仓库根（.git 所在目录，含）为止；没有仓库根则一直收到文件系统根。
// 用户级目录即使落在祖先链上（会话目录位于家目录之下且没有仓库根）也只按用户级计、不计入项目链——与 Pi 默认流程剔除用户目录的做法一致。
// 本模块只发现目录，不读文件内容。
import { existsSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";

/** Agent Skills 约定的目录名（<root>/.agents/skills） */
export const AGENTS_DIR_NAME = ".agents";
export const SKILLS_DIR_NAME = "skills";

/** 测试专用：用户级 Skill 目录的定位 home（替代当前用户主目录，整机 / 集成测试用它把 ~/.agents/skills 指向临时目录） */
export const ENV_TEST_SKILLS_HOME = "KANBAN_TEST_SKILLS_HOME";

/** 用户级 Skill 目录的定位 home：测试专用 env 优先，缺省当前用户主目录 */
export function skillHomeFromEnv(env: NodeJS.ProcessEnv, fallback: () => string = homedir): string {
  const override = env[ENV_TEST_SKILLS_HOME]?.trim();
  return override ? resolve(override) : fallback();
}

/** 一个 Skill 根目录：dir = 扫描目录；root = 它所属的那一级（.agents 的上级，菜单副行相对路径的基准）；source = 用户 / 项目 */
export interface SkillRoot {
  dir: string;
  root: string;
  source: "project" | "user";
}

/** 会话可加载的全部 Skill 根：项目各级（近 → 远）+ 用户级（homeDir 未给定为 null） */
export interface SkillDirs {
  project: SkillRoot[];
  user: SkillRoot | null;
}

/** 路径比较键（Windows 不分大小写） */
function pathKey(path: string): string {
  return process.platform === "win32" ? resolve(path).toLowerCase() : resolve(path);
}

/** git 仓库根（.git 文件或目录所在的最近祖先）；没有则 null */
export function findGitRepoRoot(startDir: string): string | null {
  let dir = resolve(startDir);
  for (;;) {
    if (existsSync(join(dir, ".git"))) return dir;
    const parent = dirname(dir);
    if (parent === dir) return null;
    dir = parent;
  }
}

/** 目录存在且确实是目录 */
function isDirectory(path: string): boolean {
  if (!existsSync(path)) return false;
  try {
    return statSync(path).isDirectory();
  } catch {
    return false;
  }
}

/** <home>/.agents/skills */
export function userSkillsDir(homeDir: string): string {
  return join(resolve(homeDir), AGENTS_DIR_NAME, SKILLS_DIR_NAME);
}

/**
 * 项目各级 Skill 根（近 → 远）：从 cwd 向上到仓库根（含；无仓库根则到文件系统根），只保留实际存在的目录，
 * 并剔除 excludeDirs（用户级目录不按项目级计）。顺序即同名优先级——越靠近会话工作目录越先被加载。
 */
export function collectProjectSkillRoots(cwd: string, excludeDirs: readonly string[] = []): SkillRoot[] {
  const start = resolve(cwd);
  const gitRoot = findGitRepoRoot(start);
  const excluded = new Set(excludeDirs.map(pathKey));
  const out: SkillRoot[] = [];
  const seen = new Set<string>();
  for (let dir = start; ; dir = dirname(dir)) {
    const skills = join(dir, AGENTS_DIR_NAME, SKILLS_DIR_NAME);
    const key = pathKey(skills);
    if (!seen.has(key) && !excluded.has(key) && isDirectory(skills)) {
      seen.add(key);
      out.push({ dir: skills, root: dir, source: "project" });
    }
    if (dir === gitRoot) break;
    if (dirname(dir) === dir) break;
  }
  return out;
}

/**
 * 解析会话的 Skill 根集合：项目各级 + 用户级 <homeDir>/.agents/skills（不存在或 homeDir 为 null 时没有用户级）。
 * osHome（缺省当前用户主目录）只用于把家目录的 .agents/skills 从项目链里剔除——注入的 homeDir 与真实家目录不同时
 *（测试隔离）真实家目录那份既不当项目级、也不当用户级，不会被读到。
 */
export function resolveSkillDirs(cwd: string, homeDir: string | null, osHome: string = homedir()): SkillDirs {
  const excluded = [homeDir, osHome].filter((h): h is string => typeof h === "string" && h.length > 0).map(userSkillsDir);
  const project = collectProjectSkillRoots(cwd, excluded);
  if (!homeDir) return { project, user: null };
  const userDir = userSkillsDir(homeDir);
  return { project, user: isDirectory(userDir) ? { dir: userDir, root: resolve(homeDir), source: "user" } : null };
}

/** 加载顺序（项目近 → 远，最后用户级）：交给 Pi 的 additionalSkillPaths / skillPaths 用这个顺序，同名先到先得 */
export function orderedSkillRoots(dirs: SkillDirs): SkillRoot[] {
  return dirs.user ? [...dirs.project, dirs.user] : [...dirs.project];
}

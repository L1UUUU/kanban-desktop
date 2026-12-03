// 用途：Skill 目录表（#103；US10 / ID04）—— 用 Pi SDK 的公开读取能力（loadSkills，与会话资源加载器同一条读取路径）读出
// 宿主可信的 Skill 目录：只认声明式 Skill（目录内 SKILL.md）且名称符合 Agent Skills 规则的条目；来源（项目 / 用户）与菜单副行的
// 相对路径按「文件属于哪个自有 Skill 根」判定（经 additionalSkillPaths 加载时 SDK 的 sourceInfo.scope 不可靠）。
// 斜杠菜单 / 命令列举（CommandEntry）与运行时首词解析（可信观察的「匹配」依据）共用同一张表。
import { basename, isAbsolute, relative, resolve, sep } from "node:path";
import type { Skill } from "@earendil-works/pi-coding-agent";
import type { CommandEntry } from "@kanban/ipc-schema";
import { orderedSkillRoots, type SkillDirs, type SkillRoot } from "./skill-dirs";
import type { PiSdk } from "./load-sdk";

/** 声明式 Skill 的文件名（Agent Skills 规范的可移植形态） */
export const SKILL_FILE_NAME = "SKILL.md";

/** Skill 名称上限（Agent Skills 规范） */
export const SKILL_NAME_MAX_LENGTH = 64;

/** 目录表里的一条 Skill */
export interface SkillEntry {
  name: string;
  description: string;
  /** SKILL.md 绝对路径（= Pi 展开后 skill 块的 location，核对「加载成功」的依据） */
  filePath: string;
  /** Skill 目录（Skill 引用文件的解析基准） */
  baseDir: string;
  /** 仅用户可显式调用（frontmatter disable-model-invocation；模型侧不可自主调用，/name 仍可显式触发） */
  userOnly: boolean;
  source: "project" | "user";
  /** 相对所属 Skill 根的路径（菜单副行，如 .agents/skills/design-feature/SKILL.md） */
  relPath: string;
}

/**
 * Skill 名称是否合规（Agent Skills 规范，与 SDK validateName 同规则）：小写字母 / 数字 / 连字符，
 * 不以连字符开头结尾、不含连续连字符，≤ 64 字符。SDK 对不合规名称只告警仍加载；名称是命令键，宿主目录表只收合规的。
 */
export function isValidSkillName(name: string): boolean {
  return name.length <= SKILL_NAME_MAX_LENGTH && /^[a-z0-9-]+$/.test(name) && !name.startsWith("-") && !name.endsWith("-") && !name.includes("--");
}

/** path 是否位于 dir 之下（含相等）；比较用系统 path 语义（Windows 不分大小写） */
function isUnder(dir: string, path: string): boolean {
  const rel = relative(resolve(dir), resolve(path));
  return rel === "" || (!rel.startsWith("..") && !isAbsolute(rel));
}

/** 文件所属的 Skill 根（按加载顺序找第一个包含它的根） */
function rootOf(filePath: string, roots: readonly SkillRoot[]): SkillRoot | undefined {
  return roots.find((r) => isUnder(r.dir, filePath));
}

/** SDK 已读出的 Skill → 宿主目录表（过滤规则见文件头）；不属于任何自有根的条目丢弃 */
export function catalogFromSkills(skills: readonly Skill[], dirs: SkillDirs): SkillEntry[] {
  const roots = orderedSkillRoots(dirs);
  const out: SkillEntry[] = [];
  for (const s of skills) {
    // 名称是命令键：与目录表外的名称重复时以先到者为准（SDK 已按加载顺序先到先得，这里只是防御）
    if (!isValidSkillName(s.name) || out.some((e) => e.name === s.name)) continue;
    if (basename(s.filePath) !== SKILL_FILE_NAME) continue;
    const root = rootOf(s.filePath, roots);
    if (!root) continue;
    out.push({
      name: s.name,
      description: s.description,
      filePath: s.filePath,
      baseDir: s.baseDir,
      userOnly: s.disableModelInvocation,
      source: root.source,
      relPath: relative(root.root, s.filePath).split(sep).join("/"),
    });
  }
  return out;
}

/** 经 SDK 公开读取能力扫描一组 Skill 根（includeDefaults=false：不从 ~/.pi、<cwd>/.pi 等默认位置发现）；
 *  cwd / agentDir 只参与默认位置的来源标注，这里不取默认位置，传当前工作目录即可 */
export function listSkillEntries(sdk: PiSdk, dirs: SkillDirs): SkillEntry[] {
  const roots = orderedSkillRoots(dirs);
  if (roots.length === 0) return [];
  const { skills } = sdk.loadSkills({ cwd: process.cwd(), agentDir: process.cwd(), skillPaths: roots.map((r) => r.dir), includeDefaults: false });
  return catalogFromSkills(skills, dirs);
}

/** 目录表 → 斜杠命令目录条目（composer:listCommands 的 Pi 形态） */
export function toSkillCommandEntries(entries: readonly SkillEntry[]): CommandEntry[] {
  return entries.map((e) => ({
    name: e.name,
    description: e.description,
    argsHint: null,
    source: e.source,
    cli: "pi",
    sourcePath: e.filePath,
    sourceRelPath: e.relPath,
    userOnly: e.userOnly,
  }));
}

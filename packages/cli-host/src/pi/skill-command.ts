// 用途：斜杠命令的首词解析（#103；US10「菜单与手输同一目录、同一调用入口」）—— 发送链上由宿主解析首个 token：命中会话运行时目录里的 Skill 名
// → 以 Pi 的命令形态 /skill:<name> [args] 交给运行时展开（展开只在 prompt() 内部发生，没有独立的公开展开函数）；未命中 → 原样文本
//（ADR 0004 未知输入降级）。名称匹配区分大小写，与运行时 /skill:<name> 的匹配规则一致；菜单接受只是把 /name 置入输入框，随后走的就是这里。
import { parseCommandInvocation } from "@kanban/ipc-schema";
import type { SkillEntry } from "./skill-catalog";

/** Pi 的 Skill 命令前缀 */
export const SKILL_COMMAND_PREFIX = "/skill:";

/** 一次命中的 Skill 调用：命中的目录条目 + 交给运行时的命令文本 */
export interface SkillInvocation {
  skill: SkillEntry;
  command: string;
}

/** 首词命中目录 → 调用；非斜杠 / 只有 / / 名称不在目录里 → null（调用方原样发送） */
export function resolveSkillCommand(text: string, catalog: readonly SkillEntry[]): SkillInvocation | null {
  const invocation = parseCommandInvocation(text);
  if (!invocation) return null;
  const skill = catalog.find((s) => s.name === invocation.name);
  if (!skill) return null;
  return { skill, command: invocation.args ? `${SKILL_COMMAND_PREFIX}${skill.name} ${invocation.args}` : `${SKILL_COMMAND_PREFIX}${skill.name}` };
}

// 用途：Skill 命令的识别（#103；DECISIONS G / 原型 F5、F6）—— 首词命中当前 (cli, cwd) 命令目录里的条目即视为已识别：与运行时的首词解析
// （packages/cli-host/src/pi/skill-command）用同一条切分规则（parseCommandInvocation 单源）和同一份目录（composer:listCommands），
// 名称区分大小写。只驱动输入框下方的识别提示，不改变发送形态——发送链把原文原样交给运行时解析（菜单与手输同一入口）。
import { parseCommandInvocation, type CommandEntry } from "@kanban/ipc-schema";

/** 首词命中的目录条目；非斜杠 / 只有 / / 名称不在目录里 → null */
export function recognizeSkillCommand(text: string, commands: readonly CommandEntry[]): CommandEntry | null {
  const invocation = parseCommandInvocation(text);
  if (!invocation) return null;
  return commands.find((c) => c.name === invocation.name) ?? null;
}

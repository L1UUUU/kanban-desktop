// 用途：斜杠派发判定纯函数（ADR 0004 零内置；#107 移除已退役的 codex 客户端展开分支）——
// Pi 运行时在 Worker 侧自行解析 Skill 首词，未匹配按普通文本原样发送（ADR 0004 降级判据）；渲染端所有斜杠/普通文本均透传原样发送。
import { parseCommandInvocation, type CliKind, type CommandEntry } from "@kanban/ipc-schema";

/** 派发动作：原文透传发送（Pi 的 Skill 解析在 Worker 侧执行，未知斜杠输入按普通文本发送） */
export type SlashDispatch = { action: "send-text"; text: string };

/** 切分斜杠调用：首 token 为命令名（/ 后至首个空白），余文为实参；非斜杠开头或仅 / 返回 null（#103 起切分规则单源在 ipc-schema，与 Pi 会话的 Skill 首词解析共用） */
export const parseSlashInvocation = parseCommandInvocation;

export interface SlashDispatchInput {
  /** 完整输入文本（发送期判定，菜单接受只负责置入文本） */
  text: string;
  /** 目标会话 CLI */
  cli: CliKind;
  /** 命令目录快照（保留入参形状供调用方透传） */
  commands: CommandEntry[] | null;
}

/** 派发判定（ADR 0004 零内置 + #103/#107 Pi 统一透传）：所有输入一律按原文透传给运行时解析 */
export function resolveSlashDispatch(input: SlashDispatchInput): SlashDispatch {
  return { action: "send-text", text: input.text };
}

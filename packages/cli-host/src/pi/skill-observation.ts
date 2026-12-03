// 用途：可信 Skill 观察的生产逻辑（#103；US11 / ID04 / TD03）—— 应用自己持有三项依据，全部成立才合成一条 verified 观察，不依赖模型自述：
//   ① 匹配：本条消息的首词命中会话运行时目录里的 Skill，由应用自己改写成 /skill:<name> 命令交给运行时（skill-command）；
//   ② 加载成功：运行时接受了这条 user 消息，且消息正文是 Pi 展开的 skill 块，其 name 与 location 与 ① 命中的目录条目一致
//      —— 即 SKILL.md 在发送时确实被读到。正文里伪造的 skill 块（没有 ①）、模型自述、模型自己 read SKILL.md（没有运行时展开的 user 消息）都不满足；
//   ③ 回合接受：该回合以完成态结束（未取消、助手消息未出错、消息已被接受落盘）。
// eventId 确定性合成（应用会话 ID + 回合标识 + Skill + 加载成功时刻），重复投递靠 Tracker 的幂等集与 INSERT OR IGNORE 去重。
import type { SkillObservation } from "@kanban/ipc-schema";
import type { SkillEntry } from "./skill-catalog";

/** Pi 运行时确认的 Skill 观察来源值（stage_events.source / payload；词表只增不删） */
export const PI_SKILL_SOURCE = "pi-skill";

/** eventId 前缀（与 Claude hook 的 `hook:`、流内的 `claude-stream:` 同构） */
export const SKILL_OBSERVATION_ID_PREFIX = "pi-skill";

/** 一个回合的 Skill 证据（每回合开启时复位） */
export interface SkillTurnEvidence {
  /** ① 本回合命中的目录条目；未命中为 null */
  match: SkillEntry | null;
  /** ② 加载成功时刻（运行时落盘的那条 user 消息的时间戳，ISO）；尚未加载为 null */
  loadedAt: string | null;
  /** 本回合标识（turn_started 的 turnId；eventId 的组成） */
  turnId: string | null;
  /** ③ 本回合已合成过观察（一个回合至多一条） */
  emitted: boolean;
}

/** 回合终态（与 TurnKernel 的三分支一致） */
export type SkillTurnStatus = "completed" | "interrupted" | "failed";

/** 新回合的空证据 */
export function emptySkillEvidence(): SkillTurnEvidence {
  return { match: null, loadedAt: null, turnId: null, emitted: false };
}

/** 路径比较键：先把反斜杠归一成 / 再小写化（跨平台一致，避免 Windows 分隔符混比静默失配） */
function pathKey(path: string): string {
  return path.replace(/\\/g, "/").toLowerCase();
}

/** eventId：会话 + 回合 + Skill + 加载时刻（同一回合的同一次加载恒得同一 id；不同回合 / 不同 Skill 各自不同） */
export function skillObservationId(sessionId: string, turnId: string, skill: string, loadedAt: string): string {
  return `${SKILL_OBSERVATION_ID_PREFIX}:${sessionId}:${turnId}:${skill}:${loadedAt}`;
}

/** 运行时接受的 user 消息正文（字符串内容，或 text 块拼接；图片块不计） */
export function skillBlockText(content: string | readonly unknown[]): string {
  if (typeof content === "string") return content;
  return content
    .map((block) => (block && typeof block === "object" && (block as { type?: string }).type === "text" ? ((block as { text?: string }).text ?? "") : ""))
    .join("");
}

/** Pi 的 parseSkillBlock 的形状（测试注入替身；生产传 SDK 的公开函数） */
export type SkillBlockParser = (text: string) => { name: string; location: string } | null;

/**
 * ② 加载成功判定：本回合有匹配（①），运行时接受的 user 消息正文整篇是 Pi 展开的 skill 块，且块的 name / location
 * 与命中的目录条目一致 → 记下加载时刻。块在正文中间、名字或路径对不上、没有匹配（伪造）→ 不记。
 */
export function noteLoadedSkill(evidence: SkillTurnEvidence, userText: string, loadedAt: string, parseSkillBlock: SkillBlockParser): void {
  if (!evidence.match) return;
  const block = parseSkillBlock(userText);
  if (!block || block.name !== evidence.match.name || pathKey(block.location) !== pathKey(evidence.match.filePath)) return;
  evidence.loadedAt = loadedAt;
}

/** ③ 回合接受：回合以完成态结束且 ① ② 已成立 → 合成观察（每回合至多一条）；取消 / 失败 / 证据不全 → null */
export function settleSkillObservation(
  evidence: SkillTurnEvidence,
  context: { sessionId: string; status: SkillTurnStatus; receivedAt: string },
): SkillObservation | null {
  if (context.status !== "completed" || evidence.emitted || !evidence.match || !evidence.loadedAt || !evidence.turnId) return null;
  evidence.emitted = true;
  return {
    eventId: skillObservationId(context.sessionId, evidence.turnId, evidence.match.name, evidence.loadedAt),
    kind: "skill",
    sessionId: context.sessionId,
    cli: "pi",
    skill: evidence.match.name,
    stage: null,
    requirementId: null,
    occurredAt: evidence.loadedAt,
    receivedAt: context.receivedAt,
    seq: null,
    evidenceLevel: "verified",
    source: PI_SKILL_SOURCE,
  };
}

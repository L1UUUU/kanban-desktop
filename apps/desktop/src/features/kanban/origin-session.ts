// 用途：需求「发起会话」的回跳判定（#103；DECISIONS H / 原型 F8、F8b）—— 卡片带发起会话标识、且该会话仍在关联列表里并属于当前可见会话集合，
// 才是可回跳的目标；手动建的卡（无标识）、旧行数据（不带该字段）、发起会话已被解除关联或因退役 CLI / 归档而不可见的情形都返回 null，
// 界面不渲染无反应的回跳按钮。
import type { RequirementCardRow } from "@kanban/ipc-schema";

/** 可回跳的发起会话 id；不在关联列表或不在当前可见会话集合里时返回 null */
export function originSessionOf(
  card: Pick<RequirementCardRow, "originSessionId" | "sessions">,
  visibleSessionIds: ReadonlySet<string>,
): string | null {
  const origin = card.originSessionId ?? null;
  return origin !== null && card.sessions.includes(origin) && visibleSessionIds.has(origin) ? origin : null;
}

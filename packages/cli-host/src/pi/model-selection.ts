// 用途：所选模型相对最新目录的校验（#101）—— Pi 会话创建 / 恢复 / 切换前的单一判定点：已移除 / 模型资料不足 / 路由组
// 各自给出可定位的原因并明确拒绝，不换模型、不回退到其它模型或 provider（ID03、US05）。判定本身是 ipc-schema 的
// judgeModelSelection（与渲染端状态行同一口径），本模块只负责 Main 侧的错误呈现。
import { judgeModelSelection, type ModelEntry } from "@kanban/ipc-schema";
import { AdapterError } from "../adapter";

/** 所选完整 ID 不在最新目录 = 已移除（裁决 E）；文案给出两条出路：重选或恢复原模型后重试 */
export const MODEL_REMOVED_HINT = "请重新选择模型，或恢复原模型后重试";

/**
 * 断言所选模型在最新目录里可用，否则抛 AdapterError(E_INTERNAL)：
 * context 给出调用场景前缀（如「无法恢复会话」），缺省只报模型本身的问题。
 */
export function requireUsableModel(catalog: readonly ModelEntry[], id: string, context = ""): void {
  const verdict = judgeModelSelection(catalog, id);
  if (verdict.kind === "usable") return;
  let detail: string;
  if (verdict.kind === "removed") detail = `所选模型已从 Magpie 目录移除：${id}（目录里没有这个完整 ID）。${MODEL_REMOVED_HINT}`;
  else if (verdict.kind === "routing-group") detail = `所选模型是路由组，无法核对最终模型：${id}。请选择一个具体模型`;
  else detail = `模型资料不足：${id} 缺 ${verdict.reason}。请在 Magpie 补全模型资料后重试`;
  throw new AdapterError("E_INTERNAL", context ? `${context}，${detail}` : detail);
}

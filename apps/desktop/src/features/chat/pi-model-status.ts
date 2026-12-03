// 用途：Pi 会话 / 草稿的模型来源状态（#101；spec #98 US05，裁决 B / C / D / E / O / S）—— 由目录状态与所选完整 ID 派生输入区状态行的原因
//（网关未启动 / 连到的不是 Magpie / 目录读取失败 / 目录为空 / 全部不可用 / 所选已移除 / 所选不可用）、是否禁发、chip 文案、面板能否打开。
// 纯函数：PiModelChip / PiModelStatusBar / 发送门控共用同一口径；判定主体是 ipc-schema 的 judgeModelSelection（与 Main 侧校验一致）。
import { judgeModelSelection, type ModelAvailability, type ModelEntry } from "@kanban/ipc-schema";
import type { ModelsState } from "./model-catalog";

/** 不可用的两种可用性分类 */
export type PiUnavailableAvailability = Exclude<ModelAvailability, "usable">;

/** 状态行原因：kind 决定文案与处置，detail / reasons / modelId 让原因可定位 */
export type PiModelIssue =
  | { kind: "gateway-not-running"; message: string; detail: string }
  | { kind: "wrong-service"; message: string; detail: string }
  | { kind: "catalog-failed"; message: string; detail: string }
  | { kind: "catalog-empty"; message: string }
  | { kind: "all-unavailable"; message: string; reasons: Array<{ id: string; availability: PiUnavailableAvailability; reason: string }> }
  | { kind: "selected-removed"; message: string; modelId: string }
  | { kind: "selected-unavailable"; message: string; modelId: string; availability: PiUnavailableAvailability };

/** 六种原因的固定文案：离线 / 空目录 / 已移除三种取原型字面措辞，资料不足 / 错误服务 / 路由组三种按同一风格补齐 */
export const PI_STATUS_MESSAGES = {
  "gateway-not-running": "无法连接 Magpie。请启动 Magpie 后重试。",
  "wrong-service": "连到的不是 Magpie：本机端口上有别的服务在应答。请检查 Magpie 的监听地址后重试。",
  "catalog-failed": "无法读取 Magpie 的模型目录。请重试。",
  "catalog-empty": "Magpie 暂无可用模型。请在 Magpie 配好模型后重试。",
  "all-unavailable": "Magpie 目录里的模型都不可用，请处理后重试：",
  "selected-removed": "当前模型已从 Magpie 目录移除。请选择另一个模型，或恢复原模型后重试。",
  "selected-unavailable": "当前模型不可用，请选择另一个模型，或处理后重试：",
  "selected-routing-group": "当前模型是路由组：网关会在成员之间自动回退，无法核对最终模型。请选择一个具体模型。",
} as const;

/** 派生结果：issue = 状态行原因（null = 不显示状态行）；blocked = 发送禁用；chipLabel = 选择器 chip 文案；canOpen = 模型面板能否打开 */
export interface PiModelView {
  issue: PiModelIssue | null;
  blocked: boolean;
  chipLabel: string;
  canOpen: boolean;
}

/** 未选模型时 chip 的固定文案（原型 F1） */
export const PI_CHOOSE_MODEL_LABEL = "选择模型";

/** 条目是否可选可用（缺省 availability = usable） */
function isUsable(entry: ModelEntry): boolean {
  return entry.availability === undefined || entry.availability === "usable";
}

/** 条目名：优先目录里的 displayName，其次本进程见过的名称，最后完整 ID */
function displayName(state: ModelsState & { status: "ready" }, id: string, knownName: (id: string) => string | undefined): string {
  return state.models.find((m) => m.id === id)?.displayName ?? knownName(id) ?? id;
}

/**
 * 派生 Pi 的模型来源状态。目录未就绪时不下结论（无状态行）；目录取不到一律禁发（无法确认所选模型仍可用）；
 * 目录就绪后按「所选完整 ID 是否仍在目录且可用」判定——刷新只重新判定，不替用户换模型。
 */
export function derivePiModelView(state: ModelsState, selectedId: string | undefined, knownName: (id: string) => string | undefined): PiModelView {
  if (state.status === "idle" || state.status === "loading") {
    const chipLabel = selectedId ? (knownName(selectedId) ?? selectedId) : PI_CHOOSE_MODEL_LABEL;
    return { issue: null, blocked: selectedId === undefined, chipLabel, canOpen: false };
  }
  if (state.status === "error") {
    const kind = state.code === "E_GATEWAY_UNREACHABLE" ? "gateway-not-running" : state.code === "E_GATEWAY_MISMATCH" ? "wrong-service" : "catalog-failed";
    return {
      issue: { kind, message: PI_STATUS_MESSAGES[kind], detail: state.message },
      blocked: true,
      chipLabel: selectedId ? (knownName(selectedId) ?? selectedId) : PI_CHOOSE_MODEL_LABEL,
      canOpen: false,
    };
  }
  const usable = state.models.filter(isUsable);
  const canOpen = usable.length > 0;
  if (selectedId === undefined) {
    if (state.models.length === 0) {
      return { issue: { kind: "catalog-empty", message: PI_STATUS_MESSAGES["catalog-empty"] }, blocked: true, chipLabel: PI_CHOOSE_MODEL_LABEL, canOpen };
    }
    if (usable.length === 0) {
      const reasons = state.models.map((m) => ({ id: m.id, availability: (m.availability ?? "usable") as PiUnavailableAvailability, reason: m.unavailableReason ?? "" }));
      return {
        issue: { kind: "all-unavailable", message: `${PI_STATUS_MESSAGES["all-unavailable"]}${reasons.map((r) => `${r.id}（${r.reason}）`).join("；")}`, reasons },
        blocked: true,
        chipLabel: PI_CHOOSE_MODEL_LABEL,
        canOpen,
      };
    }
    return { issue: null, blocked: true, chipLabel: PI_CHOOSE_MODEL_LABEL, canOpen };
  }
  const verdict = judgeModelSelection(state.models, selectedId);
  if (verdict.kind === "usable") return { issue: null, blocked: false, chipLabel: displayName(state, selectedId, knownName), canOpen };
  if (verdict.kind === "removed") {
    return {
      issue: { kind: "selected-removed", message: PI_STATUS_MESSAGES["selected-removed"], modelId: selectedId },
      blocked: true,
      chipLabel: `${displayName(state, selectedId, knownName)}（已移除）`,
      canOpen,
    };
  }
  const message =
    verdict.kind === "routing-group"
      ? PI_STATUS_MESSAGES["selected-routing-group"]
      : `${PI_STATUS_MESSAGES["selected-unavailable"]}${selectedId}（${verdict.reason}）`;
  return {
    issue: { kind: "selected-unavailable", message, modelId: selectedId, availability: verdict.kind },
    blocked: true,
    chipLabel: `${displayName(state, selectedId, knownName)}（不可用）`,
    canOpen,
  };
}

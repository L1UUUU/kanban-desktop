// 用途：模型目录通道契约（issue #76，spec #75）—— models:ipc 独立单通道（单请求 models:list：按 CLI 拉取真实模型目录）；目录条目四字段形状单源（cli-host ModelEntry 与 renderer 消费方共用）；默认项由 isDefault 派生，不设独立 defaultModel 字段（单一事实源）
import { z } from "zod";
import { cliKindSchema, errorCodeSchema } from "./ipc";

/**
 * 条目可用性（#101 / spec #98 US04–05、ID03）：usable = 可选可用；
 * insufficient-metadata = 模型资料不足（缺上下文窗口 / 最大输出 / 工具调用支持等必需资料——不假定支持、不沿用 Pi 的默认能力值）；
 * routing-group = 路由组（网关会在成员之间自动回退，最终模型无法核对）。不可用条目在选择器里列为不可选并给出原因，不隐藏。
 */
export const modelAvailabilitySchema = z.enum(["usable", "insufficient-metadata", "routing-group"]);
export type ModelAvailability = z.infer<typeof modelAvailabilitySchema>;

/** 模型目录条目（三 CLI 摊平/映射后的统一形状）：displayName 主行 + 完整 id 副行（opencode 为 providerID/modelID 完整串）；isDefault 为默认项唯一标记；availability 缺省 = usable（其它 CLI 目录不带不可用条目） */
export const modelEntrySchema = z.object({
  id: z.string().min(1),
  displayName: z.string(),
  description: z.string(),
  isDefault: z.boolean(),
  availability: modelAvailabilitySchema.optional(),
  /** 不可用原因（可定位：缺哪项能力资料 / 路由组）；仅不可用条目携带 */
  unavailableReason: z.string().optional(),
});
export type ModelEntry = z.infer<typeof modelEntrySchema>;

/** 所选模型相对最新目录的判定（#101 / US05）：可用 / 已移除（完整 ID 不在目录）/ 资料不足 / 路由组；Main 侧校验与渲染端状态行共用同一口径 */
export type ModelSelectionVerdict =
  | { kind: "usable" }
  | { kind: "removed" }
  | { kind: "insufficient-metadata"; reason: string }
  | { kind: "routing-group"; reason: string };

/** 判定所选完整 ID 在目录里的状态：不在目录 = 已移除；在目录但不可用 = 按条目可用性分类并带原因；其余可用。纯函数，不发起请求、不换模型 */
export function judgeModelSelection(models: readonly ModelEntry[], id: string): ModelSelectionVerdict {
  const entry = models.find((m) => m.id === id);
  if (!entry) return { kind: "removed" };
  if (entry.availability === "routing-group") return { kind: "routing-group", reason: entry.unavailableReason ?? "路由组：无法核对最终模型" };
  if (entry.availability === "insufficient-metadata") return { kind: "insufficient-metadata", reason: entry.unavailableReason ?? "模型资料不足" };
  return { kind: "usable" };
}

// models:ipc 请求单通道联合（对齐 config:ipc 先例；cwd 供 server-per-project CLI（opencode）按项目拉起 server）
export const modelsRequestSchema = z.discriminatedUnion("channel", [
  z.object({
    channel: z.literal("models:list"),
    cli: cliKindSchema,
    cwd: z.string().min(1),
  }),
]);
export type ModelsRequest = z.infer<typeof modelsRequestSchema>;

// IPC 错误信封（复用全局错误码形状：入站 E_SCHEMA；adapter 侧 AdapterError 原码透传，如 claude 暂未支持 E_INTERNAL、exe 未装 E_SPAWN_NOT_FOUND）
const modelsIpcErrorSchema = z.object({
  ok: z.literal(false),
  error: z.object({ code: errorCodeSchema, message: z.string() }),
});

// models:ipc 结果：成功（models 目录数组；默认项由 isDefault 派生，无独立 defaultModel 字段）∪ IPC 错误信封
export const modelsResultSchema = z.union([
  z.object({ ok: z.literal(true), models: z.array(modelEntrySchema) }),
  modelsIpcErrorSchema,
]);
export type ModelsResult = z.infer<typeof modelsResultSchema>;

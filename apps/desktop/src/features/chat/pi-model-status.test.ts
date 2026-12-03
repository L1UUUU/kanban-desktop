// 用途：Pi 会话 / 草稿的模型来源状态派生的密封测试（#101；US05、裁决 B / C / D / E / O / S）—— 由目录状态与所选完整 ID 派生
// 状态行原因（六种各自可区分、文案可定位）、是否禁发、chip 文案、面板能否打开；纯函数，不经 IPC
import { describe, expect, it } from "vitest";
import type { ModelEntry } from "@kanban/ipc-schema";
import { MODELS_IDLE, type ModelsState } from "./model-catalog";
import { derivePiModelView, PI_STATUS_MESSAGES } from "./pi-model-status";

const A: ModelEntry = { id: "openai/gpt-6-luna", displayName: "GPT-6 Luna", description: "", isDefault: false };
const B: ModelEntry = { id: "anthropic/claude-sonnet-4-6", displayName: "Claude Sonnet", description: "", isDefault: false };
const THIN: ModelEntry = { id: "fake/thin", displayName: "Thin", description: "", isDefault: false, availability: "insufficient-metadata", unavailableReason: "上下文窗口未知；最大输出未知" };
const GROUP: ModelEntry = { id: "group/smart", displayName: "Smart", description: "", isDefault: false, availability: "routing-group", unavailableReason: "路由组：无法核对最终模型" };

const ready = (models: ModelEntry[]): ModelsState => ({ status: "ready", models });
const names: Record<string, string> = { [A.id]: A.displayName, [B.id]: B.displayName };
const knownName = (id: string): string | undefined => names[id];

describe("目录未就绪（idle / loading）：没有状态行", () => {
  it.each([MODELS_IDLE, { status: "loading" } as ModelsState])("未选模型 → 禁发、chip「选择模型」；已选 → 不禁发、chip 显示名称", (state) => {
    expect(derivePiModelView(state, undefined, knownName)).toMatchObject({ issue: null, blocked: true, chipLabel: "选择模型", canOpen: false });
    expect(derivePiModelView(state, A.id, knownName)).toMatchObject({ issue: null, blocked: false, chipLabel: "GPT-6 Luna", canOpen: false });
  });
});

describe("目录取不到：三种来源状态各自可区分，均禁发且面板打不开，chip 保留已选名称", () => {
  it("网关未启动（E_GATEWAY_UNREACHABLE）→ 原型 F9 文案 + 可定位的原始信息", () => {
    const state: ModelsState = { status: "error", code: "E_GATEWAY_UNREACHABLE", message: "Magpie 网关不可达（已尝试 http://127.0.0.1:3425）：请启动 Magpie 后重试" };
    const v = derivePiModelView(state, A.id, knownName);
    expect(v.issue).toEqual({ kind: "gateway-not-running", message: PI_STATUS_MESSAGES["gateway-not-running"], detail: state.message });
    expect(v).toMatchObject({ blocked: true, chipLabel: "GPT-6 Luna", canOpen: false });
    expect(v.issue?.message).toBe("无法连接 Magpie。请启动 Magpie 后重试。");
  });

  it("连到的不是 Magpie（E_GATEWAY_MISMATCH）→ 错误服务文案，带上网关给的原因", () => {
    const state: ModelsState = { status: "error", code: "E_GATEWAY_MISMATCH", message: "连到的不是 Magpie：http://127.0.0.1:3425（name=ollama）。" };
    const v = derivePiModelView(state, undefined, knownName);
    expect(v.issue).toMatchObject({ kind: "wrong-service", detail: state.message });
    expect(v.issue?.message).toContain("不是 Magpie");
    expect(v).toMatchObject({ blocked: true, chipLabel: "选择模型", canOpen: false });
  });

  it("其它目录错误（HTTP 500 / 形状不对 / 运行时未配置）→ 目录读取失败文案，保留原始信息", () => {
    const state: ModelsState = { status: "error", code: "E_INTERNAL", message: "模型目录拉取失败：HTTP 500" };
    const v = derivePiModelView(state, A.id, knownName);
    expect(v.issue).toMatchObject({ kind: "catalog-failed", detail: "模型目录拉取失败：HTTP 500" });
    expect(v.blocked).toBe(true);
  });
});

describe("目录就绪但没有可选模型", () => {
  it("目录为空 → 原型 F10 文案；禁发；面板打不开", () => {
    const v = derivePiModelView(ready([]), undefined, knownName);
    expect(v.issue).toMatchObject({ kind: "catalog-empty", message: "Magpie 暂无可用模型。请在 Magpie 配好模型后重试。" });
    expect(v).toMatchObject({ blocked: true, chipLabel: "选择模型", canOpen: false });
  });

  it("目录里的模型都不可用 → 逐个列出可定位的原因（缺哪项资料 / 路由组）；禁发", () => {
    const v = derivePiModelView(ready([THIN, GROUP]), undefined, knownName);
    expect(v.issue).toMatchObject({ kind: "all-unavailable", reasons: [{ id: "fake/thin", availability: "insufficient-metadata", reason: "上下文窗口未知；最大输出未知" }, { id: "group/smart", availability: "routing-group", reason: "路由组：无法核对最终模型" }] });
    expect(v.issue?.message).toContain("fake/thin");
    expect(v.issue?.message).toContain("上下文窗口未知；最大输出未知");
    expect(v.issue?.message).toContain("group/smart");
    expect(v.blocked).toBe(true);
    expect(v.canOpen).toBe(false);
  });
});

describe("已选模型相对最新目录（裁决 E：刷新只重新判定，不换模型）", () => {
  it("所选完整 ID 不在目录 → 已移除：原型 F11 文案、chip「名称（已移除）」、禁发；面板仍可打开供重选", () => {
    const v = derivePiModelView(ready([B]), A.id, knownName);
    expect(v.issue).toEqual({ kind: "selected-removed", modelId: A.id, message: "当前模型已从 Magpie 目录移除。请选择另一个模型，或恢复原模型后重试。" });
    expect(v).toMatchObject({ blocked: true, chipLabel: "GPT-6 Luna（已移除）", canOpen: true });
    // 本进程没见过名称（重启后目录里已没有它）→ 用完整 ID，仍然可定位
    expect(derivePiModelView(ready([B]), A.id, () => undefined).chipLabel).toBe(`${A.id}（已移除）`);
  });

  it("所选模型在目录但资料不足 → 文案含完整 ID 与缺项；chip「名称（不可用）」；禁发", () => {
    const v = derivePiModelView(ready([A, THIN]), THIN.id, knownName);
    expect(v.issue).toMatchObject({ kind: "selected-unavailable", modelId: THIN.id, availability: "insufficient-metadata" });
    expect(v.issue?.message).toContain("fake/thin");
    expect(v.issue?.message).toContain("上下文窗口未知；最大输出未知");
    expect(v).toMatchObject({ blocked: true, chipLabel: "Thin（不可用）", canOpen: true });
  });

  it("所选是路由组 → 路由组文案（网关会在成员之间回退，无法核对最终模型）；禁发", () => {
    const v = derivePiModelView(ready([A, GROUP]), GROUP.id, knownName);
    expect(v.issue).toMatchObject({ kind: "selected-unavailable", modelId: GROUP.id, availability: "routing-group" });
    expect(v.issue?.message).toContain("路由组");
    expect(v.blocked).toBe(true);
  });

  it("所选模型可用 → 没有状态行、不禁发、chip 显示名称、面板可打开", () => {
    expect(derivePiModelView(ready([A, B, THIN]), B.id, knownName)).toEqual({ issue: null, blocked: false, chipLabel: "Claude Sonnet", canOpen: true });
  });
});

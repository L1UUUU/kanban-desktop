// 用途：Pi provider / 网关 / 模型配置的密封测试（#99；D-05、D-07 表第 9 条；#101 起目录含不可用条目）—— 目录条目 → Pi 模型条目的字段映射与
// 「不可用」规则、目录拉取只打指定网关；全程用进程内测试网关，不碰真实模型。网关发现流程与测试 env 开关见 gateway-discovery.test.ts
import { afterEach, describe, expect, it } from "vitest";
import { PI_GATEWAY_API_KEY, PI_GATEWAY_PROVIDER_ID, fetchGatewayCatalog, toModelEntries, toPiModel } from "./gateway-config";
import { startTestGateway, type TestGateway } from "../testing/test-gateway";
import { insufficientMetadataEntry, routingGroupEntry, usableModelEntry } from "../testing/test-gateway-scripts";

const opened: TestGateway[] = [];
afterEach(async () => {
  await Promise.all(opened.splice(0).map((g) => g.close()));
});

describe("目录条目 → Pi 模型条目（能力字段来自目录；缺必需资料即不可用）", () => {
  it("资料齐全的条目映射为可用模型：完整 ID 原样作 id，能力字段取目录值，图片输入不启用", () => {
    const result = toPiModel(usableModelEntry());
    expect(result.usable).toBe(true);
    if (!result.usable) return;
    expect(result.model).toMatchObject({
      id: "fake/model-a",
      name: "Model A",
      reasoning: false,
      input: ["text"],
      contextWindow: 200000,
      maxTokens: 8192,
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
    });
    expect(result.model).not.toHaveProperty("thinkingLevelMap");
  });

  it("缺 context_window / max_output_tokens / tool_call 的条目不可用，并逐项给出缺哪项资料", () => {
    const result = toPiModel(insufficientMetadataEntry("fake/thin"));
    expect(result.usable).toBe(false);
    if (result.usable) return;
    expect(result.reason).toContain("上下文窗口未知");
    expect(result.reason).toContain("最大输出未知");
    expect(result.reason).toContain("不支持工具调用");
  });

  it("路由组条目不可用：网关会在成员之间回退，最终模型无法核对", () => {
    const result = toPiModel(routingGroupEntry());
    expect(result.usable).toBe(false);
    if (result.usable) return;
    expect(result.reason).toContain("路由组");
  });

  it("成本按目录的每 token 字符串 × 1,000,000 换算为每百万 token；推理档位映射为 Pi 的 thinkingLevelMap", () => {
    const entry = {
      ...usableModelEntry("fake/reasoner"),
      reasoning: true,
      reasoning_levels: ["none", "low", "ultra"],
      supported_reasoning_levels: [{ effort: "none" }, { effort: "low" }],
      pricing: { prompt: "0.000008", completion: "0.000016", input_cache_read: "0.000001", input_cache_write: "0.000002" },
    };
    const result = toPiModel(entry);
    expect(result.usable).toBe(true);
    if (!result.usable) return;
    expect(result.model.cost).toEqual({ input: 8, output: 16, cacheRead: 1, cacheWrite: 2 });
    expect(result.model.reasoning).toBe(true);
    // Pi 的 7 档逐一映射：目录里有的档用线上名（off 对应 none），没有的档为 null；目录里的非 Pi 档名（ultra）丢弃
    expect(result.model.thinkingLevelMap).toEqual({ off: "none", low: "low", minimal: null, medium: null, high: null, xhigh: null, max: null });
  });

  it("字段类型不对按资料不足处理（不抛错）：context_window 为字符串、tool_call 缺失", () => {
    const result = toPiModel({ ...usableModelEntry(), context_window: "200000", tool_call: undefined });
    expect(result.usable).toBe(false);
    if (result.usable) return;
    expect(result.reason).toContain("上下文窗口未知");
  });

  it("目录 → 统一 ModelEntry：可用模型照常列出且不标记默认项；不可用条目一并列出，带可用性分类与可定位原因（不隐藏、不可选）", () => {
    const entries = toModelEntries([usableModelEntry(), insufficientMetadataEntry("fake/thin"), routingGroupEntry()]);
    expect(entries).toEqual([
      { id: "fake/model-a", displayName: "Model A", description: "fake · 上下文 200000 · 最大输出 8192", isDefault: false },
      { id: "fake/thin", displayName: "fake/thin", description: "", isDefault: false, availability: "insufficient-metadata", unavailableReason: "上下文窗口未知；最大输出未知；不支持工具调用" },
      { id: "group/smart", displayName: "group/smart", description: "", isDefault: false, availability: "routing-group", unavailableReason: "路由组：无法核对最终模型" },
    ]);
  });

  it("不可用结果的可用性分类与原因：缺哪项资料逐项列出（原因不含 id，id 在条目上）；display_name 缺失回落 id；无 id 的坏条目丢弃", () => {
    const thin = toPiModel({ ...usableModelEntry("fake/no-tools"), tool_call: false });
    expect(thin).toEqual({ usable: false, availability: "insufficient-metadata", reason: "不支持工具调用" });
    const group = toPiModel(routingGroupEntry("group/x"));
    expect(group).toEqual({ usable: false, availability: "routing-group", reason: "路由组：无法核对最终模型" });
    expect(toModelEntries([{ object: "model", display_name: "无 id" }])).toEqual([]);
    expect(toModelEntries([{ id: "fake/unnamed", context_window: 1, max_output_tokens: 1, tool_call: true }])[0]).toMatchObject({ id: "fake/unnamed", displayName: "fake/unnamed" });
  });
});

describe("目录拉取只打指定网关", () => {
  it("GET <baseUrl>/v1/models 带应用 key；返回目录条目", async () => {
    const gw = await startTestGateway({ catalog: [usableModelEntry()] });
    opened.push(gw);
    const config = { baseUrl: gw.baseUrl, apiKey: PI_GATEWAY_API_KEY, providerId: PI_GATEWAY_PROVIDER_ID };
    const catalog = await fetchGatewayCatalog(config);
    expect(catalog.map((m) => m.id)).toEqual(["fake/model-a"]);
    expect(gw.requests()).toHaveLength(1);
    expect(gw.requests()[0]).toMatchObject({ method: "GET", path: "/v1/models" });
    expect(gw.requests()[0].headers.authorization).toBe(`Bearer ${PI_GATEWAY_API_KEY}`);
  });

  it("网关返回非 2xx 或目录形状不对 → AdapterError(E_INTERNAL)，消息带状态码", async () => {
    const gw = await startTestGateway({ hello: { status: 200, body: {} } });
    opened.push(gw);
    await expect(fetchGatewayCatalog({ baseUrl: `${gw.baseUrl}/not-magpie`, apiKey: "k", providerId: "p" })).rejects.toMatchObject({
      code: "E_INTERNAL",
    });
  });
});

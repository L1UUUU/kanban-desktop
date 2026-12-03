// 用途：TD05 模型解析器的密封测试（#101 Step 5；spec #98 TD05、AC6）—— KANBAN_CODEX_MODEL 白名单短名 → Magpie 目录完整 ID：
// 只认「明确指定的来源 provider + 短名」的完整 ID，按白名单顺序取第一个可用；禁止按斜杠或同名后缀猜测来源；排除路由组与资料不足条目；
// 全不匹配报错且（由调用方保证）零请求。目录用测试网关的合成条目，不碰真实模型。
import { describe, expect, it } from "vitest";
import { CODEX_PROVIDER, ENV_CODEX_MODEL_WHITELIST, parseModelWhitelist, resolveCodexWhitelistModel } from "./codex-model-resolve";
import { insufficientMetadataEntry, routingGroupEntry, usableModelEntry } from "../testing";

const LUNA = "gpt-6-luna";
const LUNA_56 = "gpt-5.6-luna";

describe("白名单解析（与 codex 探测链同一语义）", () => {
  it("逗号分隔、去空白、去重保序；空值与空白 → 空名单", () => {
    expect(parseModelWhitelist(`${LUNA}, ${LUNA_56} ,${LUNA}`)).toEqual([LUNA, LUNA_56]);
    expect(parseModelWhitelist("")).toEqual([]);
    expect(parseModelWhitelist(" , ")).toEqual([]);
    expect(parseModelWhitelist(undefined)).toEqual([]);
    expect(ENV_CODEX_MODEL_WHITELIST).toBe("KANBAN_CODEX_MODEL");
    expect(CODEX_PROVIDER).toBe("openai");
  });
});

describe("白名单短名 → 目录完整 ID（明确来源，按序）", () => {
  it("白名单首项在目录里 → 返回它的完整 ID（provider/model）", () => {
    const catalog = [usableModelEntry("openai/gpt-6-luna"), usableModelEntry("openai/gpt-5.6-luna")];
    expect(resolveCodexWhitelistModel(catalog, [LUNA, LUNA_56], "openai")).toEqual({ ok: true, modelId: "openai/gpt-6-luna" });
  });

  it("首项不在目录 → 按序取下一个；返回的是被选中那一项的完整 ID", () => {
    const catalog = [usableModelEntry("openai/gpt-5.6-luna")];
    expect(resolveCodexWhitelistModel(catalog, [LUNA, LUNA_56], "openai")).toEqual({ ok: true, modelId: "openai/gpt-5.6-luna" });
  });

  it("同名后缀负例：别的 provider 下的同名模型、以及把 provider 名嵌进 model 段的条目，都不算命中", () => {
    const catalog = [usableModelEntry("azure/gpt-6-luna"), usableModelEntry("foo/openai/gpt-6-luna"), usableModelEntry("group/gpt-6-luna")];
    const r = resolveCodexWhitelistModel(catalog, [LUNA], "openai");
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error).toContain("openai/gpt-6-luna");
  });

  it("排除路由组（无法核对最终模型）：group/… 的 id 与「provider/短名」不相等；即便把来源写成 group，路由组条目也不可用、不采用", () => {
    const catalog = [routingGroupEntry("group/smart"), usableModelEntry("openai/gpt-6-luna")];
    expect(resolveCodexWhitelistModel(catalog, ["smart", LUNA], "openai")).toEqual({ ok: true, modelId: "openai/gpt-6-luna" });
    expect(resolveCodexWhitelistModel(catalog, ["smart"], "group").ok).toBe(false);
  });

  it("资料不足的条目不算命中：跳到下一个可用项（不可核对能力的模型不用于真实验证）", () => {
    const catalog = [insufficientMetadataEntry("openai/gpt-6-luna"), usableModelEntry("openai/gpt-5.6-luna")];
    expect(resolveCodexWhitelistModel(catalog, [LUNA, LUNA_56], "openai")).toEqual({ ok: true, modelId: "openai/gpt-5.6-luna" });
  });

  it("全不匹配（含空目录、空名单、仅有不可用条目）→ 明确报错，消息列出尝试过的完整 ID 且声明零请求", () => {
    for (const [catalog, names] of [
      [[], [LUNA]],
      [[usableModelEntry("openai/gpt-6-luna")], []],
      [[insufficientMetadataEntry("openai/gpt-6-luna"), routingGroupEntry()], [LUNA]],
    ] as const) {
      const r = resolveCodexWhitelistModel(catalog, names, "openai");
      expect(r.ok).toBe(false);
      if (!r.ok) {
        expect(r.error).toContain("KANBAN_CODEX_MODEL");
        expect(r.error).toContain("不发起任何模型请求");
      }
    }
    const empty = resolveCodexWhitelistModel([], [LUNA, LUNA_56], "openai");
    if (!empty.ok) {
      expect(empty.error).toContain("openai/gpt-6-luna");
      expect(empty.error).toContain("openai/gpt-5.6-luna");
    }
  });
});

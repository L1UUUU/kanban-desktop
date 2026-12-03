// 用途：TD05 模型解析（#101；spec #98 TD05）—— 真实模型验证门控用：把 KANBAN_CODEX_MODEL 白名单的短名按序映射为 Magpie 目录里的完整 ID。
// 只认「明确指定的来源 provider + "/" + 短名」这一个完整 ID，禁止按斜杠或同名后缀猜测来源；排除路由组（无法核对最终模型）与资料不足的条目；
// 全不匹配报错——调用方据此不发起任何模型请求。纯函数、零请求；真实运行门禁的用法见 docs/testing.md。
import { toPiModel, type GatewayCatalogEntry } from "./gateway-config";

/** 真实测试模型白名单的 env 变量名（测试脚本 / CI 默认注入；codex 探测链与 Pi 的 Magpie 目录解析共用同一变量与解析语义） */
export const ENV_CODEX_MODEL_WHITELIST = "KANBAN_CODEX_MODEL";

/** Codex 模型的明确来源 provider（Magpie 目录里 provider/model 的 provider 段；不做任何推断） */
export const CODEX_PROVIDER = "openai";

/** 解析白名单：逗号分隔、去空格、去重保序；空值 → 空名单 */
export function parseModelWhitelist(raw: string | undefined): string[] {
  if (!raw) return [];
  return [...new Set(raw.split(",").map((s) => s.trim()).filter(Boolean))];
}

export type CodexModelResolution = { ok: true; modelId: string } | { ok: false; error: string };

/**
 * 白名单短名 → 目录完整 ID：按白名单顺序取第一个「<provider>/<短名> 在目录里且可用」的条目。
 * 同名后缀的其它 provider 条目、把 provider 名嵌进 model 段的条目都不算命中；路由组与资料不足的条目跳过。
 */
export function resolveCodexWhitelistModel(catalog: readonly GatewayCatalogEntry[], shortNames: readonly string[], provider: string): CodexModelResolution {
  for (const shortName of shortNames) {
    const modelId = `${provider}/${shortName}`;
    const entry = catalog.find((e) => e.id === modelId);
    if (entry && toPiModel(entry).usable) return { ok: true, modelId };
  }
  const tried = shortNames.map((n) => `${provider}/${n}`);
  return {
    ok: false,
    error:
      `${ENV_CODEX_MODEL_WHITELIST} 白名单模型在 Magpie 目录里均无匹配（来源 ${provider}；已尝试：${tried.length ? tried.join("、") : "（空名单）"}）；` +
      "为控制成本不发起任何模型请求",
  };
}

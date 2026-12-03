// 用途：@kanban/cli-host/testing 子路径入口 —— 可控本机测试网关（#99 起，Pi 相关 A / B / C 类验证共用）；
// 独立于包主入口（主入口含 import.meta，Playwright 的 CJS 转译不兼容），供 Playwright spec 在测试进程里直接 import 并启动
export {
  startTestGateway,
  type ChatReply,
  type ChatScript,
  type GatewayCatalogEntry,
  type GatewayRequest,
  type TestGateway,
  type TestGatewayOptions,
} from "./test-gateway";
export {
  DEFAULT_MODEL_ID,
  REPLIES,
  hangUntilReleased,
  hasToolResult,
  httpError,
  insufficientMetadataEntry,
  isTitleSummaryRequest,
  lastUserText,
  routeByPrompt,
  routingGroupEntry,
  scriptSequence,
  streamBreak,
  text,
  textStream,
  titleSummaryUnavailable,
  toolCallThenText,
  usableModelEntry,
} from "./test-gateway-scripts";
// #101：TD05 白名单 → 目录完整 ID 解析（真实运行门控的 Playwright spec 在测试进程里直接用；纯函数、零请求）
export { CODEX_PROVIDER, ENV_CODEX_MODEL_WHITELIST, parseModelWhitelist, resolveCodexWhitelistModel, type CodexModelResolution } from "../pi/codex-model-resolve";

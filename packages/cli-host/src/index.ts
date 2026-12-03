// 用途：@kanban/cli-host 入口（#107 收口）—— C1 Adapter 统一契约 + 内嵌 Pi 运行时 + FakeAdapter（仅测试可达）+ AdapterRouter + CliHost seam + Job guard
export * from "./adapter";
export { FakeAdapter, FAKE_SUMMARIZED_TITLE, type FakeAdapterOptions } from "./fake-adapter";
export type { ScriptStep } from "./fake-scripts";
export { pickScript, DEFAULT_TURN_SCRIPT, APPROVAL_SCRIPT, EXPIRY_SCRIPT, ERROR_SCRIPT } from "./fake-scripts";
export { VirtualClock, SystemClock, type FakeClock } from "./clock";
export { AdapterRouter, type AdapterFactory } from "./router-adapter";
export { CliHost, type HostCommandReturn, type ShutdownOptions } from "./host/cli-host";
// issue #73：消息面 wire 契约（HostCommand/返回值由 CliAdapter 派生）+ worker 协议处理器（密封 roundtrip 测试注入位）
export { type HostCommand, type CommandKeys, type ReturnOf } from "./host/wire";
export { createPortHandler, type ParentPortLike } from "./host/port-handler";
export {
  createDesktopAdapterFactory,
  ENV_TEST_BOOT_DRAFT_CLI,
  ENV_TEST_FAKE_ADAPTER,
  isActiveStructuredCli,
  PRODUCTION_STRUCTURED_CLI,
  type DesktopAdapterFactoryOptions,
} from "./host/desktop-adapters";
export { JOB_GUARD_PS, JOB_TERMINATE_PS, terminateNamedJob } from "./host/job-guard";
// #99 / #100：Pi 运行时与会话文件定位（不依赖 SDK 的路径 helper 由 Main 与 Worker 共用）
export { PiAdapter, type PiAdapterOptions } from "./pi/pi-adapter";
export { resolvePiPaths, toPiSessionId, type PiPaths } from "./pi/session-store";
export { findPiSessionFile } from "./pi/session-file";
// #101：TD05 真实测试模型白名单 → Magpie 目录完整 ID 的解析（纯函数、零请求；真实运行门禁用法见 docs/testing.md）
export { CODEX_PROVIDER, ENV_CODEX_MODEL_WHITELIST, parseModelWhitelist, resolveCodexWhitelistModel, type CodexModelResolution } from "./pi/codex-model-resolve";

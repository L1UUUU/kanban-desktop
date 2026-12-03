// 用途：@kanban/cli-host 入口 —— C1 Adapter 统一契约 + FakeAdapter + CodexAdapter/ClaudeAdapter/OpenCodeAdapter（真实结构化会话）+ AdapterRouter + CliHost seam
export * from "./adapter";
export { FakeAdapter, FAKE_SUMMARIZED_TITLE, type FakeAdapterOptions } from "./fake-adapter";
export type { ScriptStep } from "./fake-scripts";
export { pickScript, DEFAULT_TURN_SCRIPT, APPROVAL_SCRIPT, EXPIRY_SCRIPT, ERROR_SCRIPT } from "./fake-scripts";
export { detectSkillConflicts, resolveUserClaudeDir } from "./skill-conflicts";
export { parseFrontmatter } from "./frontmatter";
// issue #89（spec #82 E 块）：斜杠命令目录扫描源（claude skills / codex prompts，目录级纯函数）；issue #92：codex 展开纯函数
export { listClaudeSkillCommands } from "./claude/skill-commands";
export { listCodexPromptCommands, expandCodexPromptCommand } from "./codex/prompt-commands";
export { VirtualClock, SystemClock, type FakeClock } from "./clock";
// arch D5：CLI 名单/解析链/Fake 回切开关单源注册表（status 探测、router 预热、desktop 工厂开关遍历派生）+ 按注册表解析入口
export { CLI_REGISTRY, REAL_CLI_KINDS, EXE_CHAINS, resolveCliExe, type CliExeEntry } from "./exe-registry";
export { CodexAdapter, type CodexAdapterOptions, type CodexRpcClientLike } from "./codex-adapter";
export { resolveCodexExe, readCodexVersion } from "./codex/exe";
export { CodexRpcClient, RpcError } from "./codex/rpc";
export { createDefaultModelResolver, latestRolloutModel, probeModelWithMinimalTurn, type ModelResolver, type ProbeClient } from "./codex/model-probe";
export { probeProtocol, type ProtocolProbeResult } from "./codex/protocol-probe";
export { ClaudeAdapter, type ClaudeAdapterOptions, type ClaudeStreamClientLike } from "./claude-adapter";
export { resolveClaudeExe } from "./claude/exe";
export { ClaudeStreamClient, CLAUDE_BASE_ARGS, assertApprovalFlag, buildSetModelControlRequest, parseSetModelResponse, ClaudeSetModelError, type ClaudeStreamOptions } from "./claude/client";
export { resolveHookNodeBin } from "./claude/hook-inject";
export { findTranscriptFile } from "./claude/transcript";
export { OpenCodeAdapter, type OpenCodeAdapterOptions, splitModelId } from "./opencode-adapter";
export { resolveOpenCodeExe } from "./opencode/exe";
export { OpenCodeHttpServerClient, type OpenCodeServerClientLike, type OpenCodeSseEvent, type OpenCodeApiResponse } from "./opencode/client";
export { OpenCodeServerHost, OPENCODE_PERM_CONFIG, verifyRegistryEntry, readServerRegistry, pathCompareKey, type OpenCodeServerHostLike, type OpenCodeServerHostOptions, type RegistryEntry } from "./opencode/server-host";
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
// #29 C5 演进：run-once 一次性执行（spec #27 C 节）+ Job guard 脚本单一事实源
export { RunOnceRunner, DEFAULT_RUN_ONCE_TIMEOUT_MS, type RunOnceInput, type RunOnceResult } from "./host/run-once";
export { JOB_GUARD_PS, JOB_TERMINATE_PS, terminateNamedJob } from "./host/job-guard";
// #100：Pi 会话目录与会话文件定位（不依赖 SDK；Main 的首条落盘探针与 Worker 的历史读回共用同一规则）
export { resolvePiPaths, toPiSessionId, type PiPaths } from "./pi/session-store";
export { findPiSessionFile } from "./pi/session-file";
// #101：TD05 真实测试模型白名单 → Magpie 目录完整 ID 的解析（纯函数、零请求；真实运行门禁用法见 docs/testing.md）
export { CODEX_PROVIDER, ENV_CODEX_MODEL_WHITELIST, parseModelWhitelist, resolveCodexWhitelistModel, type CodexModelResolution } from "./pi/codex-model-resolve";

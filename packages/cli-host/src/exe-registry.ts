// 用途：旧原生 CLI 单源注册表（arch C4/D5）—— cli 名、exe 解析链、KANBAN_DISABLE_* Fake 回切开关名一处登记；router 预热、desktop 工厂开关判断遍历此处派生（原 cli:status 探测面已随 #106 移除，剩余原生适配留待 #107 清理）
import { CLAUDE_EXE_CHAIN } from "./claude/exe";
import { CODEX_EXE_CHAIN } from "./codex/exe";
import { resolveExeChain, type ExeChainSpec } from "./exe-chain";
import { OPENCODE_EXE_CHAIN } from "./opencode/exe";

/** 旧原生三 CLI 种类（随原生适配留待 #107 清理） */
export type RealCliKind = "codex" | "claude" | "opencode";

/** 注册表条目（arch D5）：exe 解析链（arch C4）+ Fake 回切开关名 */
export interface CliExeEntry {
  /** exe 探测链 */
  chain: ExeChainSpec;
  /** Fake 回切开关环境变量名（=1 时会话回落 Fake 演示模式） */
  disableEnv: string;
}

/** cli 名 → 单源注册条目 */
export const CLI_REGISTRY: Readonly<Record<RealCliKind, CliExeEntry>> = {
  claude: { chain: CLAUDE_EXE_CHAIN, disableEnv: "KANBAN_DISABLE_CLAUDE" },
  codex: { chain: CODEX_EXE_CHAIN, disableEnv: "KANBAN_DISABLE_CODEX" },
  opencode: { chain: OPENCODE_EXE_CHAIN, disableEnv: "KANBAN_DISABLE_OPENCODE" },
};

/** 真实 CLI 名单（列举序 = 注册键序；router 预热遍历派生，勿另抄） */
export const REAL_CLI_KINDS: readonly RealCliKind[] = Object.keys(CLI_REGISTRY) as RealCliKind[];

/** cli → 解析链视图：run-once 等按 cli 名取链的单一分发点（自注册表派生，勿另行登记） */
export const EXE_CHAINS: Readonly<Record<string, ExeChainSpec>> = Object.fromEntries(
  REAL_CLI_KINDS.map((cli) => [cli, CLI_REGISTRY[cli].chain]),
);

/** 按注册表解析指定 cli 的真实 exe（找不到抛 ExeNotFoundError） */
export function resolveCliExe(cli: RealCliKind, options: { manualOverride?: string | null } = {}): string {
  return resolveExeChain(CLI_REGISTRY[cli].chain, options);
}

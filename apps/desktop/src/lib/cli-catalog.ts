// 用途：CLI 展示目录（渲染端）—— 色点与默认新建运行时由单一目录表派生，新增运行时只改本表（键完备受 CliKind 约束）；
// 显示名单源在 @kanban/ipc-schema（arch C8：main 新会话默认标题与渲染端展示同源，本表仅引用不复制）
import { CLI_LABELS, type CliKind } from "@kanban/ipc-schema";

/** 目录条目：一个运行时的全部渲染端展示属性 */
export interface CliCatalogEntry {
  cli: CliKind;
  /** 显示名（错误卡标题/归档行/消息发送者标签；值取自 ipc-schema 单源表） */
  label: string;
  /** 色点 tailwind 类（保留已存旧会话与看板证据的色点映射） */
  dotCls: string;
}

// 目录主表：Record 键完备 → CliKind 加成员而漏配时编译报错
const CATALOG_BY_CLI: Record<CliKind, CliCatalogEntry> = {
  codex: { cli: "codex", label: CLI_LABELS.codex, dotCls: "bg-codex" },
  claude: { cli: "claude", label: CLI_LABELS.claude, dotCls: "bg-claude" },
  opencode: { cli: "opencode", label: CLI_LABELS.opencode, dotCls: "bg-opencode" },
  fake: { cli: "fake", label: CLI_LABELS.fake, dotCls: "bg-accent2" },
  pi: { cli: "pi", label: CLI_LABELS.pi, dotCls: "bg-primary" },
};

/** 目录条目列表（主表顺序） */
export const CLI_CATALOG: readonly CliCatalogEntry[] = Object.values(CATALOG_BY_CLI);

// CLI 显示名单源 re-export（@kanban/ipc-schema；保持既有 import 面不变）
export { CLI_LABELS };

/** CLI 色点类（会话行/归档行/关联区；pty 终端为目录外会话类型，另行并入 pty 色） */
export const CLI_DOT_CLS: Record<string, string> = {
  ...Object.fromEntries(CLI_CATALOG.map((e) => [e.cli, e.dotCls])),
  pty: "bg-pty",
};

/** 新建会话默认运行时（#105 起项目行与需求卡「＋」直接打开 Pi 草稿） */
export const DEFAULT_NEW_SESSION_CLI: CliKind = "pi";

// 会话域 cli 词表超集：pty 终端 + tracker 侧 claude-code 别名（目录表外，不属 CliKind）
const SESSION_EXTRA_LABELS: Record<string, string> = { pty: "PTY", "claude-code": "Claude" };
const SESSION_LABELS: Record<string, string> = { ...CLI_LABELS, ...SESSION_EXTRA_LABELS };

/** 会话 cli → 显示名（含 pty 终端与 tracker 词表 claude-code 别名；未知原样返回） */
export function sessionCliLabel(cli: string): string {
  return SESSION_LABELS[cli] ?? cli;
}

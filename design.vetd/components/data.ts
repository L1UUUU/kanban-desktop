// 设计稿示例数据（交接说明 §5 文案约束 / §6 真实感示例数据）—— 帧与外壳全部从这里渲染，不在帧内散落字面量

export type Cli = "codex" | "claude" | "opencode" | "pty";
export type Status = "idle" | "running" | "waiting" | "disconnected";

/** CLI 身份：显示名 + 6px 色点色（只作色点用） */
export const CLI: Record<Cli, { name: string; color: string }> = {
  codex: { name: "Codex", color: "#3fb27f" },
  claude: { name: "Claude", color: "#d97757" },
  opencode: { name: "OpenCode", color: "#8b7cf6" },
  pty: { name: "PTY", color: "#d4a72c" },
};

export interface SessionItem {
  id: string;
  cli: Cli;
  status: Status;
  title: string;
  /** 右侧等宽元信息（hover 被操作覆盖） */
  meta?: string;
  metaTone?: "accent";
  active?: boolean;
}

export const PROJECTS = [
  { id: "p1", name: "kanban-desktop", current: true },
  { id: "p2", name: "registry-fallback-proxy", current: false },
  { id: "p3", name: "dotfiles", current: false, missing: true },
];

export const SESSIONS: SessionItem[] = [
  { id: "s1", cli: "codex", status: "running", title: "侧栏宽度拖拽与偏好持久化", meta: "REQ-021", active: true },
  { id: "s2", cli: "claude", status: "idle", title: "梳理 Diff 视图的截断保护", meta: "diff-guard", metaTone: "accent" },
  { id: "s3", cli: "opencode", status: "waiting", title: "模型列表加载失败的手输兜底" },
  { id: "s4", cli: "codex", status: "disconnected", title: "看板卡片行内重命名" },
];

export const TERMINALS: SessionItem[] = [{ id: "t1", cli: "pty", status: "idle", title: "zsh · kanban-desktop" }];

export type ViewKey = "chat" | "kanban" | "memory" | "diff" | "terminal";

export const VIEW_META: Record<ViewKey, { label: string; icon: string; count: string }> = {
  chat: { label: "聊天", icon: "icon-[lucide--message-square]", count: "4" },
  kanban: { label: "看板", icon: "icon-[lucide--kanban]", count: "7" },
  memory: { label: "记忆", icon: "icon-[lucide--brain]", count: "5" },
  diff: { label: "Diff", icon: "icon-[lucide--git-compare]", count: "6" },
  terminal: { label: "终端", icon: "icon-[lucide--terminal]", count: "1" },
};

/** 路径 → 所属视图（供外壳高亮与面包屑） */
export function viewOf(pathname: string): ViewKey {
  if (pathname.startsWith("/kanban")) return "kanban";
  if (pathname.startsWith("/memory")) return "memory";
  if (pathname.startsWith("/diff")) return "diff";
  if (pathname.startsWith("/terminal")) return "terminal";
  return "chat";
}

/** 权限三档（产品既有措辞，勿改写） */
export const PERM = {
  ask: { label: "请求", icon: "icon-[lucide--lock]", desc: "所有工具调用前弹出审批卡片" },
  auto: { label: "自动", icon: "icon-[lucide--zap]", desc: "安全操作放行，风险操作弹审批" },
  full: { label: "完全访问", icon: "icon-[lucide--unlock]", desc: "全部自动放行，不弹任何审批" },
} as const;

export const CHAT_PLACEHOLDER = "输入消息，/ 开头触发 Skill…";
export const DRAFT_HINT = "草稿 · 新会话 · Claude — 尚未保存、未启动 CLI，发出第一条消息后才创建会话";
export const RESUME_TEXT = "读取原生历史并恢复";

export const STAGES = ["未开始", "Design", "Implement", "PR", "Retro"] as const;

export interface Card {
  id: string;
  title: string;
  sessions: number;
  /** 阶段依据行（skill · CLI · MM-DD 或 手动修正 · MM-DD） */
  basis: string;
  uncertain?: boolean;
  verified?: boolean;
}

/** 五列卡片（7 张：未开始 2 / Design 2 / Implement 1 / PR 1 / Retro 1） */
export const BOARD: Record<(typeof STAGES)[number], Card[]> = {
  未开始: [
    { id: "REQ-024", title: "会话归档后的侧栏分组收起", sessions: 1, basis: "" },
    { id: "REQ-025", title: "残留进程表支持按路径排序", sessions: 0, basis: "" },
  ],
  Design: [
    { id: "REQ-021", title: "侧栏宽度拖拽与偏好持久化", sessions: 2, basis: "design-feature · Codex · 11-24", verified: true },
    { id: "REQ-023", title: "设置弹层的归档分组折叠态记忆", sessions: 1, basis: "design-feature · Claude · 11-25" },
  ],
  Implement: [
    { id: "REQ-019", title: "Diff 截断保护的三类上限提示", sessions: 1, basis: "implement-spec · Codex · 11-26", uncertain: true },
  ],
  PR: [{ id: "REQ-017", title: "看板卡片行内重命名", sessions: 1, basis: "pr · Claude · 11-22", verified: true }],
  Retro: [{ id: "REQ-014", title: "记忆候选的冲突并存落库", sessions: 2, basis: "retro · Codex · 11-18", verified: true }],
};

export const DIFF_FILES = [
  { type: "M", path: "apps/desktop/src/lib/use-panel-size.ts", adds: 38, dels: 12 },
  { type: "A", path: "apps/desktop/src/lib/panel-resize.ts", adds: 96, dels: 0, open: true },
  { type: "M", path: "docs/testing.md", adds: 24, dels: 9 },
  { type: "M", path: "apps/desktop/src/components/Sidebar.tsx", adds: 26, dels: 16 },
  { type: "R", path: "apps/desktop/src/lib/resize.ts", oldPath: "apps/desktop/src/lib/drag-resize.ts", adds: 0, dels: 0 },
  { type: "U", path: "docs/prototypes/linear-notes.md", adds: 0, dels: 0 },
];

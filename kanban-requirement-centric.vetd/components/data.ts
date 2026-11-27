// 需求工作台数据模型：一切围绕「需求」。时间线把该需求下所有会话的事件按时间合并成一条流。
export type Stage = "none" | "design" | "implement" | "pr" | "retro";
export type Cli = "codex" | "claude" | "opencode" | "pty";
export type Status = "idle" | "running" | "waiting" | "disconnected";

export const STAGES: { key: Stage; label: string; color: string }[] = [
  { key: "none", label: "未开始", color: "var(--color-stage-none)" },
  { key: "design", label: "Design", color: "var(--color-stage-design)" },
  { key: "implement", label: "Implement", color: "var(--color-stage-implement)" },
  { key: "pr", label: "PR", color: "var(--color-stage-pr)" },
  { key: "retro", label: "Retro", color: "var(--color-stage-retro)" },
];

export const CLI: Record<Cli, { name: string; color: string }> = {
  codex: { name: "Codex", color: "var(--color-codex)" },
  claude: { name: "Claude", color: "var(--color-claude)" },
  opencode: { name: "OpenCode", color: "var(--color-opencode)" },
  pty: { name: "PTY", color: "var(--color-pty)" },
};

export interface Session {
  id: string;
  cli: Cli;
  status: Status;
  title: string;
  model: string;
  /** 时间线竖条色 = CLI 色 */
}

export interface Requirement {
  id: string;
  title: string;
  stage: Stage;
  /** 依据：skill · CLI · 证据等级 · 时间 */
  basis: string;
  uncertain?: boolean;
  verified?: boolean;
  sessions: Session[];
  /** 待审候选数 / 已接受知识数 */
  knowledge: { pending: number; accepted: number };
  /** 触及文件数 */
  files: number;
  /** 需人处理：待审批 / 待确认阶段 */
  needs?: "approval" | "confirm";
}

export const REQUIREMENTS: Requirement[] = [
  { id: "REQ-019", title: "Diff 截断保护的三类上限提示", stage: "implement", basis: "implement-spec · Codex · self_reported · 11-26 14:20", uncertain: true, needs: "confirm", files: 4, knowledge: { pending: 1, accepted: 0 },
    sessions: [{ id: "s3", cli: "codex", status: "running", title: "梳理 Diff 截断的计数口径", model: "gpt-5.6-luna" }] },
  { id: "REQ-021", title: "侧栏宽度拖拽与偏好持久化", stage: "design", basis: "design-feature · Codex · verified · 11-24 10:02", verified: true, files: 3, knowledge: { pending: 0, accepted: 2 },
    sessions: [{ id: "s1", cli: "codex", status: "running", title: "宽度落盘时序", model: "gpt-5.6-luna" }] },
  { id: "REQ-023", title: "设置弹层的归档分组折叠态记忆", stage: "design", basis: "design-feature · Claude · verified · 11-25 16:40", verified: true, files: 1, knowledge: { pending: 0, accepted: 0 },
    sessions: [{ id: "s6", cli: "claude", status: "idle", title: "折叠态记忆", model: "sonnet-4.8" }] },
  { id: "REQ-022", title: "模型列表加载失败的手输兜底", stage: "implement", basis: "implement-spec · OpenCode · verified · 11-26 09:12", verified: true, needs: "approval", files: 2, knowledge: { pending: 0, accepted: 1 },
    sessions: [{ id: "s2", cli: "opencode", status: "waiting", title: "ModelCombobox 兜底", model: "opus-4.5" }] },
  { id: "REQ-017", title: "看板卡片行内重命名", stage: "pr", basis: "pr · Claude · verified · 11-22 11:30", verified: true, files: 2, knowledge: { pending: 0, accepted: 1 },
    sessions: [{ id: "s4", cli: "codex", status: "disconnected", title: "行内重命名", model: "gpt-5.6-luna" }] },
  { id: "REQ-024", title: "会话归档后的侧栏分组收起", stage: "none", basis: "", files: 0, knowledge: { pending: 0, accepted: 0 }, sessions: [] },
  { id: "REQ-025", title: "残留进程表支持按路径排序", stage: "none", basis: "", files: 0, knowledge: { pending: 0, accepted: 0 }, sessions: [] },
  { id: "REQ-014", title: "记忆候选的冲突并存落库", stage: "retro", basis: "retro · Codex · verified · 11-18 17:05", verified: true, files: 5, knowledge: { pending: 0, accepted: 3 },
    sessions: [{ id: "s5", cli: "claude", status: "idle", title: "冲突并存语义", model: "opus-4.5" }] },
];

export const ACTIVE = "REQ-019";

/** 需求 → 工作区帧路由（设计稿只建了三个状态帧，其余需求落到最接近的状态） */
export const REQ_ROUTE: Record<string, string> = {
  "REQ-019": "/",
  "REQ-021": "/",
  "REQ-023": "/",
  "REQ-022": "/workspace-approval",
  "REQ-017": "/workspace-exit",
  "REQ-024": "/workspace-exit",
  "REQ-025": "/workspace-exit",
  "REQ-014": "/",
};

/** 时间线事件：合并该需求下所有会话；每条带 session 色 */
export type Ev =
  | { k: "stage"; at: string; text: string }
  | { k: "user"; at: string; s: string; text: string }
  | { k: "assistant"; at: string; s: string; text: string; streaming?: boolean }
  | { k: "tool"; at: string; s: string; name: string; args: string; dur: string; running?: boolean; out?: string[] }
  | { k: "approval"; at: string; s: string; cmd: string; hint: string }
  | { k: "error"; at: string; s: string; code: string; lead: string; raw: string };

export const TIMELINE: Ev[] = [
  { k: "stage", at: "11-26 14:18", text: "阶段 Implement ← 由 implement-spec · Codex 驱动（self_reported）" },
  { k: "user", at: "14:20", s: "s3", text: "Diff 超出 maxFiles 之后只列文件名，用户看不出是被截断了。看看 #47 当时的处理，三类上限分别计数。" },
  { k: "tool", at: "14:20", s: "s3", name: "read_file", args: "apps/desktop/src/features/diff/DiffWorkspace.tsx", dur: "0.1s", out: ["{state.status === \"ok\" && state.truncated ? (", "  <div data-testid=\"diff-truncated\">⚠ 已截断</div>", ") : null}"] },
  { k: "assistant", at: "14:21", s: "s3", text: "已有 truncated 提示条，但没有说明是哪一类上限触发的。主进程返回体里带了 truncatedKind，三类上限各自有计数。" },
  { k: "tool", at: "14:21", s: "s3", name: "grep", args: '"truncatedKind" packages/main apps/desktop/src', dur: "0.1s" },
  { k: "assistant", at: "14:22", s: "s3", text: "命中 3 处。改法：提示条按触发类型分三句文案，并给出对应配置键。现在动 DiffWorkspace。" },
  { k: "tool", at: "14:22", s: "s3", name: "apply_patch", args: "apps/desktop/src/features/diff/DiffWorkspace.tsx", dur: "运行中", running: true },
];

export const TIMELINE_APPROVAL: Ev[] = [
  { k: "stage", at: "11-26 09:12", text: "阶段 Implement ← implement-spec · OpenCode（verified）" },
  { k: "user", at: "14:31", s: "s2", text: "把 model-catalog 拉取失败的分支补一个手输兜底，顺便看看现有的 e2e 夹具能不能复用。" },
  { k: "tool", at: "14:31", s: "s2", name: "grep", args: '"模型列表获取失败" apps/desktop/src apps/desktop/e2e', dur: "0.1s" },
  { k: "assistant", at: "14:31", s: "s2", text: "命中 2 处，都在 ModelCombobox。先在仓库里跑一次真实的模型目录探测，拿到失败时的原始响应再写兜底。" },
  { k: "approval", at: "14:32", s: "s2", cmd: "pnpm opencode models --json", hint: "仅本次 工作目录内命令 · 总是允许 pnpm 开头的命令" },
];

export const TIMELINE_EXIT: Ev[] = [
  { k: "user", at: "昨天 18:40", s: "s4", text: "卡片标题现在只能进详情面板改，加一个悬浮铅笔做行内重命名，Enter 提交 Esc 还原。" },
  { k: "assistant", at: "昨天 18:41", s: "s4", text: "可以复用侧栏会话行的 useInlineRename，卡片只需要接 editing 上升沿和提交回调。先改 RequirementCard。" },
  { k: "error", at: "昨天 18:44", s: "s4", code: "CLI_EXIT", lead: "会话「行内重命名」的 CLI 进程已退出，会话已断开。已产生的对话与文件修改不受影响。", raw: "exit code 137" },
];

export const KNOWLEDGE = [
  { id: "K-011", req: "REQ-019", claim: "Diff 截断提示需标明触发上限的类型（maxBytes / maxFiles / maxUntrackedLines）", scope: "features/diff", from: 1, status: "pending" },
  { id: "K-012", req: "REQ-021", claim: "侧栏宽度偏好落盘前必须等 bounds 就绪，否则 clamp 会用临时上限覆盖已存值", scope: "lib/use-panel-size", from: 2, status: "edited" },
  { id: "K-013", req: "REQ-021", claim: "读取阶段只做数值合法性校验，钳制推迟到首次 layout effect", scope: "lib/use-panel-size", from: 1, status: "accepted" },
  { id: "K-009", req: "REQ-014", claim: "看板阶段只由 skill 信号或人工修正驱动，聊天文本不直接改阶段", scope: "tracker", from: 3, status: "accepted" },
  { id: "K-010", req: "REQ-014", claim: "PTY 终端不参与需求经验提取（无 skill 信号）", scope: "memory", from: 1, status: "accepted" },
  { id: "K-008", req: "REQ-014", claim: "删除需求保留已接受知识；需求总结与待审候选一并删除", scope: "memory", from: 2, status: "accepted" },
];

export const CHANGES = [
  { type: "M", path: "apps/desktop/src/features/diff/DiffWorkspace.tsx", adds: 38, dels: 12, open: true },
  { type: "A", path: "apps/desktop/src/features/diff/truncate-kind.ts", adds: 41, dels: 0 },
  { type: "M", path: "packages/main/src/diff.ts", adds: 14, dels: 3 },
  { type: "M", path: "docs/testing.md", adds: 6, dels: 0 },
];

export const HUNK = [
  { kind: "hunk", text: "@@ -82,6 +82,11 @@ export function DiffWorkspace({ controller }) {" },
  { kind: "ctx", text: "  const { state, refresh } = controller;" },
  { kind: "del", text: "  {state.status === \"ok\" && state.truncated ? <Truncated /> : null}" },
  { kind: "add", text: "  const kind = state.truncatedKind ?? \"bytes\";" },
  { kind: "add", text: "  {state.status === \"ok\" && state.truncated ? <Truncated kind={kind} /> : null}" },
  { kind: "ctx", text: "" },
] as const;

export const PLACEHOLDER = "输入消息，/ 开头触发 Skill…";

// 用途：详情面板「关联会话」区（#20，原型一致项 4 关联区）—— 关联会话列表（CLI 色点 + 活动状态徽标 + 跳转 + 解除，US18 分离：活动状态只在会话行显示）、「＋新建会话」四 CLI 菜单（NewSessionCliMenu 深组件，arch D9；PTY 项标注「无 skill 信号」；session:create/terminal:create+requirementId 原子关联）、关联已有会话选择器（仅当前项目未关联会话，含 PTY）+ link 拒绝原因直达呈现；挂点 data-testid="detail-sessions" 保持稳定（#19 约定），无动作上下文时保持占位形态
import { useState } from "react";
import type { RequirementCardRow } from "@kanban/ipc-schema";
import { NewSessionCliMenu } from "../../components/NewSessionCliMenu";
import { CLI_DOT_CLS } from "../../lib/cli-catalog";
import type { CliStatusChannel } from "../../lib/use-cli-status";
import { originSessionOf } from "./origin-session";
import type { SessionView } from "../chat/chat-store";
import type { SessionDraftCli } from "../chat/use-chat";
import { StatusBadge } from "../chat/components/StatusBadge";

/** 关联区动作面（ChatWorkspace 接线：kanban:link/unlink + 跳转 + 建会话，全部经 IPC） */
export interface RelatedSessionActions {
  /** 解除关联（kanban:unlink；不删历史、不回退阶段，卡片会话数经 tracker 推送即时更新） */
  onUnlink(sessionId: string): void;
  /** 关联已有会话（kanban:link）：返回拒绝原因（null=成功），UI 直达呈现 */
  onLinkExisting(sessionId: string, requirementId: string): Promise<string | null>;
  /** 跳转会话：切回聊天视图并选中该会话（S2-14） */
  onJumpToSession(sessionId: string): void;
  /** ＋新建会话（三 CLI + PTY 终端；创建即自动关联本需求，S2-11）—— CLI 判别联合（arch C6） */
  onCreateSession(cli: SessionDraftCli, card: RequirementCardRow): void;
}

export interface RelatedSessionsAreaProps {
  /** 当前需求行（sessions = 已关联会话 id 列表；标题随面板实时更新） */
  card: RequirementCardRow;
  /** 全部已登记会话（关联行详情与「关联已有」候选数据源；缺省空） */
  sessions?: SessionView[];
  /** 会话→需求反查映射（「关联已有」过滤：已关联任何需求的会话不列） */
  sessionToReq?: Record<string, string>;
  /** 关联区动作（缺省时保持 #19 占位形态——挂点在无动作上下文时不半渲染） */
  actions?: RelatedSessionActions;
  /** cli:status 通道（arch D9：经 transport seam 拉「＋新建会话」菜单安装表；缺省不拦菜单） */
  transport?: CliStatusChannel | null;
}

/** 会话行需求徽标展示名：CLI 类型后缀区分 PTY 终端（判别联合 kind 收窄） */
function optionLabel(s: SessionView): string {
  return s.kind === "pty" ? `${s.title} · PTY` : s.title;
}

export function RelatedSessionsArea({ card, sessions = [], sessionToReq = {}, actions, transport = null }: RelatedSessionsAreaProps) {
  // 「＋新建会话」菜单开合（一次只开一个，与侧栏项目「＋」菜单同交互形态）
  const [menuOpen, setMenuOpen] = useState(false);
  // link 拒绝原因（null=无待展示；成功关联即清除）
  const [rejectReason, setRejectReason] = useState<string | null>(null);

  // #103（DECISIONS H / 原型 F8b）：发起会话 = 触发该 Skill 观察的会话；已不在关联列表里（被解除关联）时按现有「关联会话」列表处理
  const originSessionId = originSessionOf(card);

  if (!actions) {
    // 无动作上下文（#19 占位形态保持）
    return (
      <section data-testid="detail-sessions" className="flex flex-col gap-2">
        <h5 className="text-[11px] tracking-wide text-muted-foreground">关联会话（{card.sessions.length}）</h5>
        <p className="rounded-lg border border-dashed border-border px-3 py-2 text-xs text-fg-faint">
          关联会话列表、关联已有会话与「＋新建会话」即将提供
        </p>
      </section>
    );
  }

  /** 关联已有：发起 link 并直达呈现拒绝原因（成功清除） */
  const linkExisting = (sessionId: string): void => {
    void actions.onLinkExisting(sessionId, card.id).then((reason) => setRejectReason(reason));
  };

  // 关联已有候选：当前需求同项目 + 未关联任何需求的会话（含 PTY 终端，S2-12）
  const candidates = sessions.filter((s) => s.projectId === card.projectId && !(s.sessionId in sessionToReq));

  return (
    <section data-testid="detail-sessions" className="flex flex-col gap-2">
      <h5 className="text-[11px] tracking-wide text-muted-foreground">关联会话（{card.sessions.length}）</h5>
      {/* 关联会话列表：CLI 色点 + 标题 + 活动状态徽标（US18：仅会话行显示）+ 跳转 + 解除 */}
      {card.sessions.length === 0 ? (
        <p className="rounded-lg border border-dashed border-border px-3 py-2 text-xs text-fg-faint">暂无关联会话</p>
      ) : (
        card.sessions.map((sessionId) => {
          const s = sessions.find((x) => x.sessionId === sessionId);
          return (
            <div
              key={sessionId}
              data-testid="related-session"
              className="flex items-center gap-1.5 rounded-lg border border-border bg-muted px-2.5 py-1.5 text-xs"
            >
              <span
                aria-hidden
                className={`h-2 w-2 flex-none rounded-full ${s ? (s.kind === "pty" ? "bg-pty" : (CLI_DOT_CLS[s.cli] ?? "bg-accent2")) : "bg-fg-faint"}`}
              />
              <span className="min-w-0 flex-1 truncate" title={sessionId}>
                {s?.title ?? sessionId}
              </span>
              {sessionId === originSessionId ? (
                // #103：发起会话标识（与后来手动关联的会话区分）
                <span data-testid="related-origin-badge" title="触发该需求 Skill 调用的会话" className="flex-none rounded-full border border-ok/50 px-1.5 text-[10px] text-ok">
                  发起会话
                </span>
              ) : null}
              {s ? <StatusBadge status={s.status} /> : null}
              {s ? (
                <button
                  type="button"
                  data-testid="related-jump"
                  title="跳到该会话的聊天视图"
                  className="flex-none rounded-md border border-border px-2 py-0.5 text-muted-foreground hover:border-primary hover:text-primary"
                  onClick={() => actions.onJumpToSession(s.sessionId)}
                >
                  ↩ 跳转
                </button>
              ) : null}
              <button
                type="button"
                data-testid="related-unlink"
                title="解除关联（不删历史、不回退阶段）"
                className="flex-none rounded-md border border-border px-2 py-0.5 text-muted-foreground hover:border-destructive hover:text-destructive"
                onClick={() => actions.onUnlink(sessionId)}
              >
                解除
              </button>
            </div>
          );
        })
      )}
      {originSessionId ? (
        // #103（原型 F8b）：一键回到实际发起会话
        <button
          type="button"
          data-testid="detail-jump-origin"
          className="self-start rounded-md border border-border bg-muted px-2.5 py-1 text-xs text-muted-foreground hover:border-primary hover:text-primary"
          onClick={() => actions.onJumpToSession(originSessionId)}
        >
          ↩ 返回发起会话
        </button>
      ) : null}
      {/* ＋新建会话：四 CLI 菜单（创建即自动关联本需求，S2-11） */}
      <div className="relative flex flex-col">
        <button
          type="button"
          data-testid="new-session-menu"
          className="rounded-md border border-border bg-muted px-2.5 py-1 text-xs text-muted-foreground hover:border-primary hover:text-primary"
          onClick={() => setMenuOpen((v) => !v)}
        >
          ＋ 新建会话（自动关联）
        </button>
        {/* ＋新建会话：四 CLI 菜单（创建即自动关联本需求，S2-11）；arch D9 深组件——安装表拉取/灰置/PTY 尾注内聚，本区只留触发与回调（#80 灰置口径不变） */}
        <NewSessionCliMenu
          transport={transport}
          open={menuOpen}
          onClose={() => setMenuOpen(false)}
          ptyNote="无 skill 信号"
          menuClassName="left-0 min-w-[190px]"
          itemClassName="text-xs"
          itemTestIdPrefix="new-session-item"
          onPick={(cli: SessionDraftCli) => actions.onCreateSession(cli, card)}
        />
      </div>
      {/* 关联已有会话：仅列出当前项目未关联会话（原型一致项 4；选择即发起 link） */}
      <select
        data-testid="link-existing-select"
        aria-label="关联已有会话"
        className="rounded-md border border-border bg-muted px-2 py-1 text-xs text-foreground"
        value=""
        onChange={(e) => {
          const v = e.currentTarget.value;
          if (v) linkExisting(v); // 选择后即复位占位项（可再次选择）
        }}
      >
        <option value="">关联已有会话…（仅列出当前项目未关联会话）</option>
        {candidates.map((s) => (
          <option key={s.sessionId} value={s.sessionId}>
            {optionLabel(s)}
          </option>
        ))}
      </select>
      {/* link 拒绝原因直达呈现（已关联他卡/跨项目/无项目会话；成功即清除） */}
      {rejectReason ? (
        <p data-testid="link-reject-reason" className="rounded-lg border border-warn/40 bg-warn/10 px-2.5 py-1.5 text-[11px] text-warn">
          ⚠ {rejectReason}
        </p>
      ) : null}
    </section>
  );
}

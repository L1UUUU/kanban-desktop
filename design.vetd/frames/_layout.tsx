// 用途：设计稿共享外壳（frames/_layout.tsx，非帧）—— 44px 标题栏面包屑（Kanban / 项目 / 当前视图）+ 右侧图标钮；
// 侧栏 240：项目组 / 会话组 / 终端组 + 顶部视图导航行（聊天/看板/记忆/Diff/终端）；全局提示条槽（退出条最上、残留条其下）
import { Link, Outlet, useLocation } from "react-router";
import { StatusRing } from "../components/ui";
import { CLI, PROJECTS, SESSIONS, VIEW_META, TERMINALS, viewOf, type SessionItem, type ViewKey } from "../components/data";

export default function Layout() {
  const { pathname } = useLocation();
  const view = viewOf(pathname);
  const meta = VIEW_META[view];
  return (
    <div className="flex h-full flex-col bg-surface font-sans text-[13px] text-surface-foreground">
      <header className="flex h-11 flex-none items-center gap-2.5 border-b border-border px-3.5">
        <span className="flex items-center gap-2 font-semibold tracking-tight">
          <span className="size-4 rounded-sm bg-linear-to-br from-primary to-accent" />
          Kanban
        </span>
        <span className="text-muted-dim">/</span>
        <span className="text-muted">kanban-desktop</span>
        <span className="text-muted-dim">/</span>
        <h1 className="truncate font-medium">{meta.label}</h1>
        <div className="ml-auto flex items-center gap-0.5">
          <Link
            to="/settings"
            className="flex h-7 w-7 items-center justify-center rounded-md text-muted transition-colors hover:bg-surface-raised hover:text-surface-foreground"
            title="设置"
          >
            <span className="icon-[lucide--settings] size-4" />
          </Link>
        </div>
      </header>
      <div className="flex min-h-0 flex-1">
        <Sidebar view={view} />
        <main className="relative flex min-w-0 flex-1 flex-col">
          <Outlet />
        </main>
      </div>
    </div>
  );
}


/** 视图导航行（30px）：同 Linear 侧栏行体系；选中态 = raised 底 + 左侧主色 2px 指示条 */
function Sidebar({ view }: { view: ViewKey }) {
  return (
    <aside className="flex w-60 flex-none flex-col border-r border-border bg-surface px-2 pb-2 pt-1.5">
      {/* 视图导航 */}
      <nav className="mb-1 flex flex-col gap-px">
        {(["chat", "kanban", "memory", "diff", "terminal"] as const).map((k) => {
          const on = k === view;
          return (
            <Link
              key={k}
              to={`/${k}`}
              className={`relative flex h-[30px] items-center gap-2 rounded-md px-2 text-[13px] transition-colors ${
                on ? "bg-surface-raised text-surface-foreground" : "text-muted hover:bg-surface-raised hover:text-surface-foreground"
              }`}
            >
              {on ? <span className="absolute -left-2 top-1/2 h-4 w-0.5 -translate-y-1/2 rounded-full bg-primary" /> : null}
              <span className={`${VIEW_META[k].icon} size-4 ${on ? "text-primary-hover" : ""}`} />
              <span className="truncate">{VIEW_META[k].label}</span>
              <span className="ml-auto font-mono text-[11px] text-muted-dim">{VIEW_META[k].count}</span>
            </Link>
          );
        })}
      </nav>

      {/* 项目组 */}
      <GroupLabel count={PROJECTS.length}>项目</GroupLabel>
      <div className="flex flex-col gap-px">
        {PROJECTS.map((p) => (
          <div
            key={p.id}
            className={`flex h-[30px] items-center gap-2 rounded-md px-2 text-[13px] ${
              p.current ? "bg-surface-raised text-surface-foreground" : "text-muted hover:bg-surface-raised hover:text-surface-foreground"
            }`}
          >
            <span className="icon-[lucide--folder] size-4" />
            <span className="truncate">{p.name}</span>
            {p.missing ? <span className="ml-auto flex-none text-[11px] text-warn">目录缺失</span> : null}
          </div>
        ))}
      </div>

      {/* 会话组 */}
      <GroupLabel count={SESSIONS.length}>会话</GroupLabel>
      <div className="min-h-0 flex-1 overflow-hidden">
        <div className="flex flex-col gap-px">
          {SESSIONS.map((s) => (
            <SessionLine key={s.id} s={s} />
          ))}
        </div>
      </div>

      {/* 终端组 */}
      <GroupLabel count={TERMINALS.length}>终端</GroupLabel>
      <div className="flex flex-col gap-px">
        {TERMINALS.map((t) => (
          <SessionLine key={t.id} s={t} />
        ))}
      </div>
    </aside>
  );
}

function GroupLabel({ count, children }: { count: number; children: React.ReactNode }) {
  return (
    <div className="mt-3 flex h-[26px] items-center gap-2 px-2 text-[12px] font-medium text-muted first:mt-1">
      <span>{children}</span>
      <span className="ml-auto font-mono text-[11px] text-muted-dim">{count}</span>
    </div>
  );
}

/** 会话行（36px）：CLI 色点 + 状态环 + 标题；右侧等宽元信息；hover 浮出重命名/归档/删除覆盖右侧 */
function SessionLine({ s }: { s: SessionItem }) {
  const on = s.active;
  return (
    <div
      className={`group relative flex h-9 items-center gap-2 rounded-md pl-2.5 pr-1.5 text-[13px] transition-colors ${
        on ? "text-surface-foreground hover:bg-surface-raised" : "text-muted hover:bg-surface-raised hover:text-surface-foreground"
      }`}
    >
      {on ? <span className="absolute left-0 top-2 bottom-2 w-0.5 rounded-full bg-primary" /> : null}
      <span className="size-1.5 flex-none rounded-full" style={{ background: CLI[s.cli].color }} />
      <StatusRing status={s.status} />
      <span className="min-w-0 flex-1 truncate">{s.title}</span>
      {/* hover 浮出操作：覆盖右侧元信息 */}
      <span className="absolute right-1.5 flex items-center gap-px rounded-md bg-surface py-px opacity-0 transition-opacity group-hover:opacity-100">
        <span className="icon-[lucide--pencil] size-3.5 px-0.5 text-muted" />
        <span className="px-1 text-[11px] text-muted">归档</span>
        <span className="px-1 text-[11px] text-muted transition-colors hover:text-danger">删除</span>
      </span>
      {/* 元信息（hover 时被操作覆盖） */}
      <span className="flex-none font-mono text-[11px] text-muted-dim group-hover:hidden">
        {s.meta}
      </span>
    </div>
  );
}

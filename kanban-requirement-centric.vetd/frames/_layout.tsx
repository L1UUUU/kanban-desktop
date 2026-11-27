// 外壳：顶条（项目切换 + 需处理计数 + 收件箱/记忆/终端/设置入口）+ 左侧需求列表（按阶段分组、2px 阶段轨道）+ 工作区
import { Link, Outlet, useLocation } from "react-router";
import { Kbd, StatusDot } from "../components/ui";
import { REQ_ROUTE, REQUIREMENTS, STAGES, type Requirement } from "../components/data";

export default function Layout() {
  const { pathname } = useLocation();
  const needs = REQUIREMENTS.filter((r) => r.needs).length;
  const running = REQUIREMENTS.filter((r) => r.sessions.some((s) => s.status === "running")).length;
  const inList = !pathname.startsWith("/inbox") && !pathname.startsWith("/memory") && !pathname.startsWith("/terminal");
  return (
    <div className="flex h-full flex-col bg-ground font-sans text-[13px] text-ink">
      <TopBar needs={needs} running={running} pathname={pathname} />
      <div className="flex min-h-0 flex-1">
        {inList ? <RequirementList pathname={pathname} /> : null}
        <main className="relative flex min-w-0 flex-1 flex-col">
          <Outlet />
        </main>
      </div>
    </div>
  );
}

/** 顶条 36px：项目名（下拉）| 搜索/命令 | 右侧：进行中 n · 需处理 n · 入口 */
function TopBar({ needs, running, pathname }: { needs: number; running: number; pathname: string }) {
  const on = (p: string) => pathname.startsWith(p);
  const nav = "flex h-7 items-center gap-1.5 rounded-sm px-2 text-[12px] transition-colors";
  return (
    <header className="flex h-9 flex-none items-center gap-3 border-b border-seam px-3">
      <button type="button" className="flex h-7 items-center gap-1.5 rounded-sm px-1.5 font-display text-[13px] font-semibold text-ink hover:bg-hover">
        kanban-desktop
        <span className="icon-[lucide--chevrons-up-down] size-3 text-ink-3" />
      </button>
      <span className="text-seam-2">/</span>
      <button type="button" className="flex h-7 items-center gap-2 rounded-sm border border-seam-2 px-2 text-[12px] text-ink-3 transition-colors hover:border-ink-3">
        <span className="icon-[lucide--search] size-3" />
        跳到需求、会话…
        <Kbd>⌘K</Kbd>
      </button>
      <span className="flex-1" />
      <span className={`${"font-mono"} flex items-center gap-1.5 text-[12px] text-ink-2`}>
        <span className="size-1.5 rounded-full bg-moss" />
        进行中 <b className="text-ink">{running}</b>
      </span>
      <span className={`${"font-mono"} flex items-center gap-1.5 text-[12px] text-ink-2`}>
        <span className="size-1.5 rounded-full bg-amber" />
        需处理 <b className="text-ink">{needs}</b>
      </span>
      <span className="mx-1 h-4 w-px bg-seam-2" />
      <nav className="flex items-center gap-px">
        <Link to="/inbox" className={`${nav} ${on("/inbox") ? "bg-active text-ink" : "text-ink-2 hover:bg-hover hover:text-ink"}`}>
          <span className="icon-[lucide--inbox] size-3.5" />
          收件箱
          {needs > 0 ? <span className={`${"font-mono"} text-[11px] text-amber`}>{needs}</span> : null}
        </Link>
        <Link to="/memory" className={`${nav} ${on("/memory") ? "bg-active text-ink" : "text-ink-2 hover:bg-hover hover:text-ink"}`}>
          <span className="icon-[lucide--brain] size-3.5" />
          记忆
        </Link>
        <Link to="/terminal" className={`${nav} ${on("/terminal") ? "bg-active text-ink" : "text-ink-2 hover:bg-hover hover:text-ink"}`}>
          <span className="icon-[lucide--terminal] size-3.5" />
          终端
        </Link>
        <Link to="/settings" className={`${nav} ${on("/settings") ? "bg-active text-ink" : "text-ink-2 hover:bg-hover hover:text-ink"}`}>
          <span className="icon-[lucide--settings-2] size-3.5" />
        </Link>
      </nav>
    </header>
  );
}

/** 需求列表 264：按阶段分组；每行 30px，左 2px 阶段轨道贯穿同组 */
function RequirementList({ pathname }: { pathname: string }) {
  return (
    <aside className="flex w-[264px] flex-none flex-col overflow-hidden border-r border-seam">
      <div className="flex h-8 flex-none items-center px-3 text-[12px] text-ink-3">
        需求
        <span className={`${"font-mono"} ml-auto text-[11px]`}>{REQUIREMENTS.length}</span>
        <button type="button" title="新建需求" className="ml-1 flex size-5 items-center justify-center rounded-xs text-ink-3 hover:bg-hover hover:text-ink">
          <span className="icon-[lucide--plus] size-3.5" />
        </button>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto pb-2">
        {STAGES.map((g) => {
          const items = REQUIREMENTS.filter((r) => r.stage === g.key);
          if (items.length === 0) return null;
          return (
            <div key={g.key} className="flex">
              {/* 组级 2px 轨道：同组行共享 */}
              <div className="ml-3 mr-2 w-0.5 flex-none" style={{ background: g.color, opacity: 0.9 }} />
              <div className="min-w-0 flex-1">
                <div className="flex h-6 items-center gap-2 pr-2 text-[11px] text-ink-3">
                  {g.label}
                  <span className={`${"font-mono"} text-[11px]`}>{items.length}</span>
                </div>
                {items.map((r) => (
                  <ReqRow key={r.id} r={r} active={(REQ_ROUTE[r.id] ?? "/") === pathname} />
                ))}
              </div>
            </div>
          );
        })}
      </div>
    </aside>
  );
}

function ReqRow({ r, active }: { r: Requirement; active: boolean }) {
  const running = r.sessions.find((s) => s.status === "running");
  const waiting = r.sessions.find((s) => s.status === "waiting");
  return (
    <Link
      to={REQ_ROUTE[r.id] ?? "/"}
      className={`group flex h-[30px] items-center gap-2 pr-2 text-[12.5px] transition-colors ${active ? "bg-active text-ink" : "text-ink-2 hover:bg-hover hover:text-ink"}`}
    >
      <span className={`${"font-mono"} w-14 flex-none text-[11px] ${active ? "text-ink-2" : "text-ink-3"}`}>{r.id.replace("REQ-", "#")}</span>
      <span className="min-w-0 flex-1 truncate">{r.title}</span>
      <span className="flex flex-none items-center gap-1.5">
        {r.knowledge.pending > 0 ? <span className={`${"font-mono"} text-[11px] text-amber`}>{r.knowledge.pending}待审</span> : null}
        {r.needs === "confirm" ? <span className="text-[11px] text-amber">待确认</span> : null}
        {running ? <StatusDot status="running" /> : waiting ? <StatusDot status="waiting" /> : null}
        {r.files > 0 ? <span className={`${"font-mono"} text-[11px] text-ink-3`}>{r.files}</span> : null}
      </span>
    </Link>
  );
}

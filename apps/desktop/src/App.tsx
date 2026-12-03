// 用途：renderer 根组件 —— 原型变体 A 三区布局：42px 顶栏（当前项目名）+ 退出提示条（生命周期序列 UI 提示，#13；#105 起生产装配已停止残留横幅渲染）+ 主区（可拖拽宽侧栏，默认 240px，#85 + 中央聊天/看板视图切换，#18）；transport 经 preload 桥接（不可用时聊天区降级占位）；AppShell 为可注入骨架（组件测试直挂 Fake transport）
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import type { AppInfo, CliKind } from "@kanban/ipc-schema";
import { AppInfoLine } from "./components/Sidebar";
import { TopBar } from "./components/TopBar";
import { ChatWorkspace } from "./features/chat/ChatWorkspace";
import type { ChatController } from "./features/chat/use-chat";
import { useArchivedSessions } from "./features/chat/use-archived-sessions";
import { KanbanEntryButton } from "./features/kanban/KanbanWorkspace";
import { useKanban } from "./features/kanban/use-kanban";
import { MemoryEntryButton, MemoryWorkspace } from "./features/memory/MemoryWorkspace";
import { useMemory } from "./features/memory/use-memory";
import { DiffEntryButton, DiffWorkspace } from "./features/diff/DiffWorkspace";
import { createWindowDiffTransport, type DiffTransport } from "./features/diff/diff-transport";
import { useWorkspaceDiff } from "./features/diff/use-workspace-diff";
import { useProjects } from "./features/projects/use-projects";
import { createWindowTransport, type ChatTransport } from "./lib/kanban-api";
import type { AppView } from "./lib/app-view";

export function App() {
  const [info, setInfo] = useState<AppInfo | null>(null);
  // 退出序列第 1 步的 UI 提示（spec H：停止接收新请求 → 主进程推送 app:shutdown）
  const [shutdownNotice, setShutdownNotice] = useState<string | null>(null);
  const transport = useMemo(() => createWindowTransport(), []);

  // IPC 冒烟：经 preload 桥接拉取运行信息（window.api 缺失时保持 null 降级）
  useEffect(() => {
    window.api
      ?.getAppInfo()
      .then(setInfo)
      .catch(() => setInfo(null));
    const offShutdown = window.api?.onShutdownNotice((notice) => setShutdownNotice(notice.reason));
    return () => {
      offShutdown?.();
    };
  }, []);

  return (
    <AppShell
      transport={transport}
      demoCwd={info?.fakeDemoCwd ?? null}
      bootDraftCli={info?.bootDraftCli}
      configPath={info?.configPath ?? null}
      shutdownNotice={shutdownNotice}
      sidebarFooter={<AppInfoLine info={info} />}
    />
  );
}

/**
 * 应用骨架（App 的可注入部分，#18）：项目 + 看板/记忆控制器与视图状态在此常驻 —— 视图切换只换中央区
 * （ChatWorkspace 常挂不卸载；#34 起 chat|kanban|memory 三态），CLI 会话/终端生命周期与视图无关（spec D/G 节）
 */
export function AppShell({
  transport,
  demoCwd,
  bootDraftCli,
  configPath = null,
  shutdownNotice = null,
  sidebarFooter,
  onChatController,
  diffTransport = null,
}: {
  transport: ChatTransport | null;
  demoCwd?: string | null;
  /** #101/#105 测试专用：覆盖草稿默认运行时（AppInfo 注入；生产不传 → 「＋」默认 Pi） */
  bootDraftCli?: CliKind;
  /** #46：配置文件绝对路径（AppInfo 注入；spawn 失败卡「复制配置路径」数据源） */
  configPath?: string | null;
  /** 退出序列提示文案（null=不渲染提示条） */
  shutdownNotice?: string | null;
  /** 侧栏底部附加槽（App 传运行信息行） */
  sidebarFooter?: ReactNode;
  /** 暴露 chat controller（测试驱动用；生产不传） */
  onChatController?: (controller: ChatController) => void;
  /** diff 传输 seam（#43；缺省经 window.api 桥接，测试注入 fake） */
  diffTransport?: DiffTransport | null;
}) {
  // 视图状态（#18 spec D 节 + #34 记忆视图 + #43 Diff 视图）：chat|kanban|memory|diff，四视图共享侧栏
  const [view, setView] = useState<AppView>("chat");
  const projects = useProjects(transport);
  const kanban = useKanban(transport);
  // #63 chat controller 常驻引用（ChatWorkspace 经 effect 上抛）：取消归档成功 → registerRestored 行回默认列表
  const chatRef = useRef<ChatController | null>(null);
  // #74 已归档会话控制器（归档三通道单执行路径 transport.invoke，错误面自持）：设置面板经 TopBar 消费；取消归档成功回 store.registerRestored
  const archived = useArchivedSessions(transport, (row) => chatRef.current?.registerRestored(row));
  // #34 + arch D8：memory 通道并入 transport（双轨合一后无独立 factory）；transport 未接 invokeMemory（旧 fake/桥接缺失）→ 视图降级
  const memory = useMemory(transport, projects.currentProjectId);
  // #43：diff transport 缺省桥接；控制器常挂（视图切换不卸载），读取由视图挂载触发
  const [diffTransport_] = useState(() => diffTransport ?? createWindowDiffTransport());
  const diff = useWorkspaceDiff(diffTransport_, projects.currentProjectId);

  return (
    <div className="flex h-screen flex-col overflow-hidden bg-background text-foreground">
      <TopBar
        currentProject={projects.currentProject}
        projects={projects.projects}
        archived={archived}
      />
      {shutdownNotice ? (
        <div data-testid="shutdown-banner" className="flex-none border-b border-warn/40 bg-warn/10 px-4 py-1.5 text-xs text-warn">
          正在退出应用：已停止接收新请求，正在有序结束会话…
        </div>
      ) : null}
      <ChatWorkspace
        transport={transport}
        projects={projects}
        demoCwd={demoCwd}
        bootDraftCli={bootDraftCli}
        configPath={configPath}
        onController={(c) => {
          chatRef.current = c;
          onChatController?.(c);
        }}
        view={view}
        kanban={kanban}
        onSetView={setView}
        memory={
          transport?.invokeMemory ? (
            <MemoryWorkspace memory={memory} projectName={projects.currentProject?.name ?? null} />
          ) : (
            // 记忆服务不可用降级（transport 未接 memory 通道，与聊天区降级同口径）
            <section data-testid="memory-unavailable" className="flex items-center justify-center bg-background p-6 text-xs text-fg-faint">
              记忆服务不可用（memory 通道未接入）
            </section>
          )
        }
        diff={<DiffWorkspace controller={diff} />}
        sidebarFooter={
          <>
            {/* 侧栏底部「看板」入口（原型一致项 1）：带当前项目指示，点击在看板/其余视图间切换 */}
            <KanbanEntryButton
              active={view === "kanban"}
              projectName={projects.currentProject?.name ?? null}
              onToggle={() => setView((v) => (v === "kanban" ? "chat" : "kanban"))}
            />
            {/* 侧栏底部「记忆」入口（#34 原型一致项 1）：看板入口之侧，点击在记忆/其余视图间切换 */}
            <MemoryEntryButton
              active={view === "memory"}
              projectName={projects.currentProject?.name ?? null}
              onToggle={() => setView((v) => (v === "memory" ? "chat" : "memory"))}
            />
            {/* 侧栏底部「Diff」入口（#43 第四态，原型 d1 一致项 5）：无当前项目禁用（US7/F9） */}
            <DiffEntryButton
              active={view === "diff"}
              disabled={projects.currentProjectId == null}
              projectName={projects.currentProject?.name ?? null}
              onToggle={() => setView((v) => (v === "diff" ? "chat" : "diff"))}
            />
            {sidebarFooter}
          </>
        }
      />
    </div>
  );
}

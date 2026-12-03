// 用途：Skill 证据在界面上的完整路径（#103；A 类 React 集成，原型 F7 → F8 → F8b）—— 真 Main IPC 路由 + 真 Tracker（SQLite）+ 真事件泵
// + AppShell：Worker 发来的 Pi 可信观察 → 时间线出现回执行与「查看已建需求」→ 进入看板，Design 列出现需求卡（verified）与详情 →
// 「返回发起会话」回到聊天并选中发起会话。FakeAdapter 承担会话创建；Pi 的 SkillObservation 经事件泵注入（等价于 Worker 发来）。
/// <reference types="node" />
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { mkdirSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AdapterEvent, CliKind, IpcRequest, IpcResult, ModelsRequest, TrackerChangeWire } from "@kanban/ipc-schema";
import { FakeAdapter, VirtualClock } from "@kanban/cli-host";
import { TrackerEngine } from "@kanban/tracker";
import { openDatabase } from "../../../electron/main/db";
import { createAdapterEventHandler } from "../../../electron/main/adapter-events";
import { handleIpc, handleModelsIpc, type IpcDeps } from "../../../electron/main/ipc";
import { createPtyHost, type PtyLike, type PtyProcess } from "../../../electron/main/pty-host";
import { createAdapterSessionProcesses, createSessionLifecycle } from "../../../electron/main/session-lifecycle";
import { ProjectStore } from "../../../electron/main/project-store";
import { SessionStore } from "../../../electron/main/session-store";
import { AppShell } from "../../App";
import type { ChatController } from "../chat/use-chat";
import type { ChatTransport } from "../../lib/kanban-api";
import { rmTmpDir } from "../../../tests/rm-tmp-dir";

const openDbs: Array<{ close(): void }> = [];

if (typeof globalThis.ResizeObserver === "undefined") {
  globalThis.ResizeObserver = class {
    observe(): void {}
    unobserve(): void {}
    disconnect(): void {}
  } as unknown as typeof ResizeObserver;
}
if (typeof window !== "undefined" && !window.matchMedia) {
  window.matchMedia = ((query: string): MediaQueryList =>
    ({ matches: false, media: query, onchange: null, addListener: () => undefined, removeListener: () => undefined, addEventListener: () => undefined, removeEventListener: () => undefined, dispatchEvent: () => false }) as MediaQueryList);
}

/** 可向事件泵注入任意 AdapterEvent 的 FakeAdapter（Pi 的 SkillObservation 等价于 Worker 发来） */
class EmitFakeAdapter extends FakeAdapter {
  private readonly sinks = new Set<(event: AdapterEvent) => void>();
  override subscribe(handler: (event: AdapterEvent) => void): () => void {
    this.sinks.add(handler);
    const off = super.subscribe(handler);
    return () => {
      this.sinks.delete(handler);
      off();
    };
  }
  /** 向全部订阅者（含 Main 事件泵）发一条事件 */
  emitEvent(event: AdapterEvent): void {
    for (const h of this.sinks) h(event);
  }
}

/** 回显 mock PTY（IpcDeps 形状补齐） */
class EchoPty implements PtyLike {
  spawn(): PtyProcess {
    let onData: ((data: string) => void) | null = null;
    let onExit: ((info: { exitCode: number; signal?: number }) => void) | null = null;
    const proc: PtyProcess = {
      pid: 1,
      onData: (l) => {
        onData = l;
        return l;
      },
      onExit: (l) => {
        onExit = l;
        return l;
      },
      resize: () => undefined,
      write: (data) => onData?.(data),
      kill: () => onExit?.({ exitCode: 0 }),
    };
    queueMicrotask(() => onData?.("PS> "));
    return proc;
  }
}

/** 真 Main 路由 + 真 Tracker + 真事件泵的 transport（与生产装配同序：观察先落证据、推送看板，再转发 renderer） */
function makeTransport(adapter: EmitFakeAdapter, dbPath: string, pick: () => Promise<string | null>): ChatTransport {
  const db = openDatabase(dbPath);
  openDbs.push(db);
  const state = { currentProjectId: null as string | null };
  const chatListeners = new Set<(event: AdapterEvent) => void>();
  const trackerListeners = new Set<(change: TrackerChangeWire) => void>();
  const emitTracker = (change: TrackerChangeWire): void => {
    for (const l of trackerListeners) l(change);
  };
  const sessions = new SessionStore(db);
  const engine = new TrackerEngine(db);
  adapter.subscribe(
    createAdapterEventHandler({
      sessions,
      engine,
      send: (event) => {
        for (const l of chatListeners) l(event);
      },
      sendChange: emitTracker,
    }),
  );
  const pty = createPtyHost(
    {
      pty: new EchoPty(),
      execFileSync: () => undefined,
      execFileTextSync: () => "",
      existsSync: () => true,
      resolve: (p) => p,
      tmpdir: () => "C:\\tmp",
      env: { USERPROFILE: "C:\\home\\u" },
      platform: "win32",
      cwd: () => "C:\\cwd",
      shellOverride: () => null,
      cliExeOverride: () => null,
    },
    { started: () => undefined, data: () => undefined, exit: () => undefined, error: () => undefined },
  );
  const deps: IpcDeps = {
    adapter,
    pty,
    projects: new ProjectStore(db),
    sessions,
    engine,
    emitTrackerChange: emitTracker,
    pickDirectory: pick,
    getCurrentProjectId: () => state.currentProjectId,
    setCurrentProjectId: (id) => {
      state.currentProjectId = id;
    },
    lifecycle: createSessionLifecycle({ sessions, procs: createAdapterSessionProcesses(adapter, pty) }),
  };
  return {
    invoke: (req: IpcRequest) => handleIpc(deps, req),
    invokeModels: (req: ModelsRequest) => handleModelsIpc(deps, req),
    onEvent: (h) => {
      chatListeners.add(h);
      return () => {
        chatListeners.delete(h);
      };
    },
    onTerminalEvent: () => () => undefined,
    onTrackerEvent: (h) => {
      trackerListeners.add(h);
      return () => {
        trackerListeners.delete(h);
      };
    },
  };
}

/** Pi 运行时确认的 design-feature 观察（与 Worker 发出的形状一致） */
function observation(sessionId: string): AdapterEvent {
  return {
    eventId: `pi-skill:${sessionId}:t-1:design-feature:2026-12-03T00:00:00.000Z`,
    kind: "skill",
    sessionId,
    cli: "pi",
    skill: "design-feature",
    stage: null,
    requirementId: null,
    occurredAt: "2026-12-03T00:00:00.000Z",
    receivedAt: "2026-12-03T00:00:05.000Z",
    seq: null,
    evidenceLevel: "verified",
    source: "pi-skill",
  };
}

async function flush(): Promise<void> {
  await act(async () => {
    await new Promise((r) => setTimeout(r, 0));
  });
}

async function invoke(transport: ChatTransport, req: IpcRequest): Promise<IpcResult> {
  let res: IpcResult = { ok: false, error: { code: "E_INTERNAL", message: "未执行" } };
  await act(async () => {
    res = await transport.invoke(req);
  });
  return res;
}

afterEach(() => {
  cleanup();
  for (const db of openDbs.splice(0)) db.close();
});

describe("Skill 证据的界面路径：回执 → 查看已建需求 → 返回发起会话", () => {
  it("观察到达后时间线出现回执与「查看已建需求」；点进看板见 Design 列的 verified 卡与详情；「返回发起会话」回到聊天并选中该会话", async () => {
    const tmpRoot = mkdtempSync(join(tmpdir(), "kb-skill-flow-"));
    try {
      const projDir = join(tmpRoot, "demo-repo");
      mkdirSync(join(projDir, ".git"), { recursive: true });
      const adapter = new EmitFakeAdapter({ clock: new VirtualClock() });
      const transport = makeTransport(adapter, join(tmpRoot, "state.db"), async () => projDir);
      const holder: { controller?: ChatController } = {};
      render(<AppShell transport={transport} demoCwd={projDir} onChatController={(c) => (holder.controller = c)} />);
      await flush();
      const ctl = (): ChatController => {
        if (!holder.controller) throw new Error("controller 未就绪");
        return holder.controller;
      };

      // 注册项目并在项目内建一个会话（首条消息走 Fake；回合立即完成）
      fireEvent.click(screen.getByRole("button", { name: "＋ 注册本地目录…" }));
      await screen.findAllByText("demo-repo");
      await flush();
      await act(async () => {
        const r = ctl().openSessionDraft({ kind: "structured", projectId: await currentProjectId(transport), cli: "claude" as CliKind });
        if (!r.ok) throw new Error(`草稿打开失败：${r.reason}`);
        ctl().updateDraft({ input: "你好" });
        await waitFor(() => {
          const d = ctl().draft;
          if (d?.kind !== "structured") throw new Error("结构化草稿不在位");
          expect(d.data.model).toBeDefined();
        });
        await ctl().submitDraft();
      });
      await within(screen.getByRole("complementary")).findByText("你好");
      const active = ctl().activeSession;
      if (!active) throw new Error("会话未激活");
      const sessionId = active.sessionId;

      // Worker 发来 Pi 的可信观察（经 Main 事件泵：落证据 → 建卡 → 推送看板 → 转发 renderer）
      await act(async () => {
        adapter.emitEvent(observation(sessionId));
      });

      // 时间线：回执行 +「查看已建需求」（需求卡由看板再水化带回会话→需求映射）
      const receipt = await screen.findByTestId("skill-receipt");
      expect(receipt.textContent).toContain("运行时已确认使用 design-feature");
      const open = await within(receipt).findByTestId("skill-receipt-open-requirement");
      fireEvent.click(open);

      // 看板：Design 列出现 verified 卡，带「返回发起会话」；详情面板打开，关联区标出发起会话
      await screen.findByTestId("kanban-board");
      const card = await within(screen.getByTestId("kanban-col-Design")).findByTestId("requirement-card");
      expect(within(card).getByTestId("verified-badge")).toBeTruthy();
      expect(within(card).getByTestId("card-jump-origin").textContent).toBe("↩ 返回发起会话");
      const detail = screen.getByTestId("detail-panel");
      expect(within(detail).getByTestId("related-origin-badge").textContent).toBe("发起会话");
      expect(within(detail).getByTestId("detail-jump-origin")).toBeTruthy();

      // 返回发起会话：回到聊天视图并选中该会话
      fireEvent.click(within(detail).getByTestId("detail-jump-origin"));
      expect(screen.queryByTestId("kanban-board")).toBeNull();
      expect(screen.getByPlaceholderText("输入消息，/ 开头触发 Skill…")).toBeTruthy();
      expect(ctl().activeId).toBe(sessionId);
      // 重复投递同一条观察：时间线不重复落回执
      await act(async () => {
        adapter.emitEvent(observation(sessionId));
      });
      expect(screen.getAllByTestId("skill-receipt")).toHaveLength(1);
    } finally {
      cleanup();
      for (const db of openDbs.splice(0)) db.close();
      rmTmpDir(tmpRoot);
    }
  }, 30_000);
});

async function currentProjectId(transport: ChatTransport): Promise<string> {
  const r = await invoke(transport, { channel: "project:list" });
  return (r.ok && r.currentProjectId) || "";
}

// 用途：断开 Pi 会话在聊天工作区里的只读历史与失联表现（#100 / US08 / US09；A 类组件集成）—— 桩 transport + 真控制器 / 中央区：
// 选中（或启动自动选中）断开的 Pi 会话即自动只读读回已保存历史（不重连、不拉模型目录）；读不回显示具体原因并可重试；
// 「恢复会话」只重连不重读历史；Worker 失联通知让运行中的会话退出运行并给出恢复入口，不自动重发、不重读历史
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import type { AdapterEvent, ChatEvent, IpcRequest, IpcResult, ModelsResult, SessionEventWire, SessionRow, TerminalEvent } from "@kanban/ipc-schema";
import type { ChatTransport } from "../../lib/kanban-api";
import { ChatWorkspace } from "./ChatWorkspace";
import { useProjects } from "../projects/use-projects";

const PI_ROW: SessionRow = {
  id: "s-pi",
  kind: "structured",
  cli: "pi",
  nativeSessionId: "s-pi",
  projectId: null,
  title: "重启前的 Pi 会话",
  cwd: null,
  permMode: "auto",
  status: "disconnected",
  lastActiveAt: "2026-12-02T01:00:00.000Z",
  createdAt: "2026-12-02T01:00:00.000Z",
  archivedAt: null,
  dirIdentity: "none",
  worktreeName: null,
};

/** 只读投影的快照（session-history 的输出形态：没有 session_status，seq 从 1 起） */
const PI_HISTORY: ChatEvent[] = [
  { type: "turn_started", sessionId: "s-pi", seq: 1, at: "2026-12-02T01:00:00Z", turnId: "e1" },
  { type: "message_delta", sessionId: "s-pi", seq: 2, at: "2026-12-02T01:00:01Z", itemId: "e2", partId: "text", delta: "上次保存下来的回复" },
  { type: "message_completed", sessionId: "s-pi", seq: 3, at: "2026-12-02T01:00:02Z", itemId: "e2", partId: "text" },
  { type: "turn_completed", sessionId: "s-pi", seq: 4, at: "2026-12-02T01:00:03Z" },
];

afterEach(cleanup);

/** 桩 transport：按 channel 编程应答（可按调用次序给出不同应答），记录全部出站请求；暴露事件推送口 */
function makeTransport(replies: Partial<Record<string, IpcResult | IpcResult[]>> = {}) {
  const requests: IpcRequest[] = [];
  const counts = new Map<string, number>();
  let eventHandler: ((event: AdapterEvent) => void) | null = null;
  let sessionEventHandler: ((event: SessionEventWire) => void) | null = null;
  const transport: ChatTransport = {
    invoke: (req) => {
      requests.push(req);
      const reply = replies[req.channel];
      const nth = (counts.get(req.channel) ?? 0) + 1;
      counts.set(req.channel, nth);
      const resolved = Array.isArray(reply) ? reply[Math.min(nth, reply.length) - 1] : reply;
      return Promise.resolve(resolved ?? ({ ok: true, commands: [] } satisfies IpcResult));
    },
    onEvent: (h) => {
      eventHandler = h;
      return () => {
        eventHandler = null;
      };
    },
    onTerminalEvent: (_h: (event: TerminalEvent) => void) => () => undefined,
    onTrackerEvent: () => () => undefined,
    onSessionEvent: (h) => {
      sessionEventHandler = h;
      return () => {
        sessionEventHandler = null;
      };
    },
    invokeModels: () => Promise.resolve({ ok: true, models: [] } satisfies ModelsResult),
  };
  const flush = async (): Promise<void> => {
    await act(async () => {
      await new Promise((r) => setTimeout(r, 0));
    });
  };
  return {
    transport,
    requests,
    flush,
    channels: () => requests.map((r) => r.channel),
    pushEvent: (event: AdapterEvent) => {
      act(() => eventHandler?.(event));
    },
    pushSessionEvent: (event: SessionEventWire) => {
      act(() => sessionEventHandler?.(event));
    },
  };
}

/** 挂载工作区（含真实 useProjects host） */
function mount(transport: ChatTransport): void {
  function Host() {
    const projects = useProjects(transport);
    // demoCwd 非空才会触发启动自举（session:list → 按行登记）
    return <ChatWorkspace transport={transport} projects={projects} demoCwd="C:\\demo" />;
  }
  render(<Host />);
}

describe("断开 Pi 会话的只读历史（#100 / US09）", () => {
  it("启动自动选中重启前的 Pi 会话：只发 session:readHistory 就显示已保存内容（不重连、不拉模型目录），恢复条只提供「恢复会话」", async () => {
    const t = makeTransport({
      "project:list": { ok: true, projects: [], currentProjectId: null },
      "session:list": { ok: true, sessions: [PI_ROW] },
      "session:readHistory": { ok: true, events: PI_HISTORY },
    });
    mount(t.transport);
    await waitFor(() => expect(screen.getByText("上次保存下来的回复")).toBeTruthy());
    expect(t.channels()).toContain("session:readHistory");
    expect(t.channels()).not.toContain("session:resume");
    expect(t.channels()).not.toContain("models:list"); // 看历史不需要模型
    // 状态与恢复入口
    expect(screen.getByText("已断开")).toBeTruthy();
    expect(screen.getByRole("button", { name: "恢复会话" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "读取原生历史并恢复" })).toBeNull();
  });

  it("历史读不回：显示具体原因与「重试」，不以空历史冒充；重试成功后显示内容", async () => {
    const t = makeTransport({
      "project:list": { ok: true, projects: [], currentProjectId: null },
      "session:list": { ok: true, sessions: [PI_ROW] },
      "session:readHistory": [
        { ok: false, error: { code: "E_INTERNAL", message: "会话历史文件不存在（Pi 会话 s-pi）" } },
        { ok: true, events: PI_HISTORY },
      ],
    });
    mount(t.transport);
    const notice = await screen.findByTestId("history-notice");
    expect(notice.textContent).toContain("无法读取会话历史");
    expect(notice.textContent).toContain("会话历史文件不存在（Pi 会话 s-pi）");
    expect(screen.getByText("已断开")).toBeTruthy(); // 会话保持断开，恢复入口仍在
    fireEvent.click(screen.getByRole("button", { name: "重试" }));
    await waitFor(() => expect(screen.getByText("上次保存下来的回复")).toBeTruthy());
    expect(t.requests.filter((r) => r.channel === "session:readHistory")).toHaveLength(2);
    expect(screen.queryByTestId("history-notice")).toBeNull();
  });

  it("「恢复会话」只重连（session:resume），不再读历史；实时 session_status 到达后恢复条消失", async () => {
    const t = makeTransport({
      "project:list": { ok: true, projects: [], currentProjectId: null },
      "session:list": { ok: true, sessions: [PI_ROW] },
      "session:readHistory": { ok: true, events: PI_HISTORY },
      "session:resume": { ok: true },
    });
    mount(t.transport);
    await waitFor(() => expect(screen.getByText("上次保存下来的回复")).toBeTruthy());
    fireEvent.click(screen.getByRole("button", { name: "恢复会话" }));
    await waitFor(() => expect(t.channels()).toContain("session:resume"));
    expect(t.requests.filter((r) => r.channel === "session:readHistory")).toHaveLength(1); // 没有重读历史
    await waitFor(() => expect(screen.getByTestId("resume-banner").textContent).toContain("正在恢复会话"));
    t.pushEvent({ type: "session_status", sessionId: "s-pi", seq: 5, at: "2026-12-02T02:00:00Z", status: "idle" });
    await waitFor(() => expect(screen.queryByTestId("resume-banner")).toBeNull());
    expect(screen.getByText("上次保存下来的回复")).toBeTruthy(); // 历史仍在
    expect(screen.getByText("空闲")).toBeTruthy();
  });
});

describe("Worker 失联通知在界面上的表现（#100 / US08 / ID02）", () => {
  it("运行中的 Pi 会话：收到通知后退出运行、收起流式态、显示原因与恢复入口；不自动重发、不重读历史", async () => {
    const t = makeTransport({
      "project:list": { ok: true, projects: [], currentProjectId: null },
      "session:list": { ok: true, sessions: [{ ...PI_ROW, status: "idle", title: "在线的 Pi 会话" }] },
    });
    mount(t.transport);
    await waitFor(() => expect(screen.getByText("空闲")).toBeTruthy());
    // 实时流：运行中 + 一段增量（回合并未结束）
    t.pushEvent({ type: "session_status", sessionId: "s-pi", seq: 1, at: "2026-12-02T02:00:00Z", status: "running" });
    t.pushEvent({ type: "turn_started", sessionId: "s-pi", seq: 2, at: "2026-12-02T02:00:01Z", turnId: "t1" });
    t.pushEvent({ type: "message_delta", sessionId: "s-pi", seq: 3, at: "2026-12-02T02:00:02Z", itemId: "m-1", partId: "text", delta: "流到一半的内容" });
    await waitFor(() => expect(screen.getByText("流到一半的内容")).toBeTruthy());

    t.pushSessionEvent({ type: "disconnected", sessionId: "s-pi", message: "会话运行时意外退出（exit 1），会话已断开" });

    await waitFor(() => expect(screen.getByText("已断开")).toBeTruthy());
    expect(screen.getByText("流到一半的内容")).toBeTruthy(); // 已产生的内容保留
    expect(screen.getByTestId("error-card").textContent).toContain("会话运行时意外退出（exit 1）");
    expect(screen.getByRole("button", { name: "恢复会话" })).toBeTruthy(); // 恢复入口
    await t.flush();
    // 不自动重发、不重读历史、不自行恢复：除启动自举外没有任何会话命令
    expect(t.requests.filter((r) => r.channel.startsWith("session:") && r.channel !== "session:list")).toEqual([]);
  });
});

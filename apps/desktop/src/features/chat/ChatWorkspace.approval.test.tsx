// 用途：聊天工作区里「审批 / 权限档位 / 等待时取消」的表现（#102 / US07 / US08；A 类组件集成）—— 桩 transport + 真控制器 / 中央区：
// 等待审批时输入区同时给出「停止输出」与「发送」（取消可点、排队仍可发）；点停止 → session:interrupt，卡片收起、「本轮已取消」提示出现；
// 审批决定按当前请求标识下发且卡片立即消失；权限 chip 切换走 session:setPermMode（乐观更新、失败回滚 + 错误卡）；菜单说明文案与自动档实际规则一致
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import type { AdapterEvent, IpcRequest, IpcResult, ModelsResult, SessionRow, TerminalEvent } from "@kanban/ipc-schema";
import type { ChatTransport } from "../../lib/kanban-api";
import { ChatWorkspace } from "./ChatWorkspace";
import { useProjects } from "../projects/use-projects";

/** 一条处于指定状态的结构化 Pi 会话行（无项目，启动自举会自动选中） */
function row(status: "idle" | "running" | "waiting", permMode: "ask" | "auto" | "full" = "ask"): SessionRow {
  return {
    id: "s-pi",
    kind: "structured",
    cli: "pi",
    nativeSessionId: "s-pi",
    projectId: null,
    title: "审批中的会话",
    cwd: "C:\\repo",
    permMode,
    status,
    lastActiveAt: "2026-12-03T01:00:00.000Z",
    createdAt: "2026-12-03T01:00:00.000Z",
    archivedAt: null,
    dirIdentity: "none",
    worktreeName: null,
  };
}

const APPROVAL: AdapterEvent = { type: "approval_requested", sessionId: "s-pi", seq: 5, at: "2026-12-03T01:00:05Z", requestId: "call_9", itemId: "call_9", command: "write out.txt", suggestions: [] };
const INTERRUPTED: AdapterEvent[] = [
  { type: "turn_interrupted", sessionId: "s-pi", seq: 6, at: "2026-12-03T01:00:06Z", reason: "user" },
  { type: "session_status", sessionId: "s-pi", seq: 7, at: "2026-12-03T01:00:06Z", status: "interrupted" },
];

afterEach(cleanup);

/** 桩 transport：按 channel 编程应答（启动自举的两条查询缺省返回该会话行），记录全部出站请求；暴露事件推送口 */
function makeTransport(overrides: Partial<Record<string, IpcResult>> = {}, status: "idle" | "running" | "waiting" = "waiting", permMode: "ask" | "auto" | "full" = "ask") {
  const requests: IpcRequest[] = [];
  const replies: Partial<Record<string, IpcResult>> = {
    "project:list": { ok: true, projects: [], currentProjectId: null },
    "session:list": { ok: true, sessions: [row(status, permMode)] },
    ...overrides,
  };
  let eventHandler: ((event: AdapterEvent) => void) | null = null;
  const transport: ChatTransport = {
    invoke: (req) => {
      requests.push(req);
      return Promise.resolve(replies[req.channel] ?? ({ ok: true } satisfies IpcResult));
    },
    onEvent: (h) => {
      eventHandler = h;
      return () => {
        eventHandler = null;
      };
    },
    onTerminalEvent: (_h: (event: TerminalEvent) => void) => () => undefined,
    onTrackerEvent: () => () => undefined,
    invokeModels: () => Promise.resolve({ ok: true, models: [] } satisfies ModelsResult),
  };
  const channels = (): string[] => requests.map((r) => r.channel);
  const flush = async (): Promise<void> => {
    await act(async () => {
      await new Promise((r) => setTimeout(r, 0));
    });
  };
  return {
    requests,
    flush,
    channels,
    mount: () => {
      function Host() {
        const projects = useProjects(transport);
        return <ChatWorkspace transport={transport} projects={projects} demoCwd="C:\\demo" />;
      }
      render(<Host />);
    },
    pushEvent: (event: AdapterEvent) => {
      act(() => eventHandler?.(event));
    },
  };
}

const stopButton = (): HTMLElement | null => screen.queryByRole("button", { name: "⏹ 停止输出" });
const sendButton = (): HTMLElement | null => screen.queryByRole("button", { name: "发送 ➤" });

describe("等待审批时的输入区（US08）", () => {
  it("waiting：同时显示「停止输出」与「发送」；点停止 → session:interrupt；随后卡片收起、出现「本轮已取消」且停止按钮消失", async () => {
    const t = makeTransport({}, "waiting");
    t.mount();
    await waitFor(() => expect(screen.getByText("等待审批")).toBeTruthy());
    t.pushEvent(APPROVAL);
    await t.flush();
    expect(screen.getByText("⚙ 需要审批：write out.txt")).toBeTruthy();
    expect(stopButton()).not.toBeNull(); // 等待审批时可以取消
    expect(sendButton()).not.toBeNull(); // 等待期间仍可发消息（进入排队）
    expect((screen.getByPlaceholderText("输入消息，/ 开头触发 Skill…") as HTMLTextAreaElement).disabled).toBe(false);

    fireEvent.click(stopButton()!);
    await t.flush();
    expect(t.channels()).toContain("session:interrupt");
    for (const e of INTERRUPTED) t.pushEvent(e);
    await t.flush();
    expect(screen.queryByText("⚙ 需要审批：write out.txt")).toBeNull(); // 审批结束
    expect(screen.getByText("— 本轮已取消，会话保留，可继续发消息 —")).toBeTruthy();
    expect(stopButton()).toBeNull();
    expect(sendButton()).not.toBeNull();
  });

  it("running：只有「停止输出」没有「发送」（既有行为不变）", async () => {
    const t = makeTransport({}, "running");
    t.mount();
    await waitFor(() => expect(screen.getByText("运行中")).toBeTruthy());
    expect(stopButton()).not.toBeNull();
    expect(sendButton()).toBeNull();
  });

  it("idle：只有「发送」没有「停止」", async () => {
    const t = makeTransport({}, "idle");
    t.mount();
    await waitFor(() => expect(screen.getByText("空闲")).toBeTruthy());
    expect(stopButton()).toBeNull();
    expect(sendButton()).not.toBeNull();
  });
});

describe("审批决定按请求标识下发（ID05）", () => {
  it("点「允许一次」：卡片立即消失，请求携带当前审批卡的 requestId；之后迟到的同标识请求由 Main 明确拒绝（错误落会话卡）", async () => {
    const t = makeTransport({ "session:resolveApproval": { ok: false, error: { code: "E_APPROVAL_EXPIRED", message: "审批请求不存在或已终结：call_9" } } });
    t.mount();
    await waitFor(() => expect(screen.getByText("等待审批")).toBeTruthy());
    t.pushEvent(APPROVAL);
    await t.flush();
    fireEvent.click(screen.getByRole("button", { name: "允许一次" }));
    expect(screen.queryByText("⚙ 需要审批：write out.txt")).toBeNull(); // 决定即时生效：卡片立即消失
    await t.flush();
    expect(t.requests).toContainEqual({ channel: "session:resolveApproval", sessionId: "s-pi", requestId: "call_9", decision: "allow-once" });
    await waitFor(() => expect(screen.getByTestId("error-card")).toBeTruthy());
    expect(within(screen.getByTestId("error-card")).getByText(/审批请求不存在或已终结/)).toBeTruthy();
  });
});

describe("权限档位 chip（US07）", () => {
  it("菜单里自动档的说明与实际规则一致（只读限项目与已加载 Skill 目录；写文件 / 执行命令 / 越界弹审批）", async () => {
    const t = makeTransport({}, "idle", "auto");
    t.mount();
    await waitFor(() => expect(screen.getByText("空闲")).toBeTruthy());
    fireEvent.click(screen.getByText("⚡ 权限：自动 ▾"));
    expect(screen.getByText("⚡ 自动（推荐）")).toBeTruthy();
    expect(screen.getByText("项目与已加载 Skill 目录内的只读操作自动放行；写文件、执行命令、越界或无法确认的操作弹审批")).toBeTruthy();
    expect(screen.getByText("所有工具调用前弹出审批卡片")).toBeTruthy();
    expect(screen.getByText("全部自动放行，不弹任何审批")).toBeTruthy();
  });

  it("切换档位：chip 乐观更新并经 session:setPermMode 下发", async () => {
    const t = makeTransport({}, "idle", "ask");
    t.mount();
    await waitFor(() => expect(screen.getByText("空闲")).toBeTruthy());
    fireEvent.click(screen.getByText("🔒 权限：请求 ▾"));
    fireEvent.click(screen.getByText("🔓 完全访问"));
    expect(screen.getByText("🔓 权限：完全访问 ▾")).toBeTruthy(); // 乐观更新：chip 立即显示新档位
    await t.flush();
    expect(t.requests).toContainEqual({ channel: "session:setPermMode", sessionId: "s-pi", permMode: "full" });
    expect(screen.queryByTestId("error-card")).toBeNull();
  });

  it("下发被拒：chip 回滚为切换前的档位并显示错误卡", async () => {
    const t = makeTransport({ "session:setPermMode": { ok: false, error: { code: "E_INTERNAL", message: "运行时拒绝" } } }, "idle", "full");
    t.mount();
    await waitFor(() => expect(screen.getByText("空闲")).toBeTruthy());
    fireEvent.click(screen.getByText("🔓 权限：完全访问 ▾"));
    fireEvent.click(screen.getByText("🔒 请求"));
    expect(screen.getByText("🔒 权限：请求 ▾")).toBeTruthy(); // 乐观更新
    await waitFor(() => expect(screen.getByTestId("error-card")).toBeTruthy());
    expect(screen.getByText("🔓 权限：完全访问 ▾")).toBeTruthy(); // 回滚为切换前值
    expect(within(screen.getByTestId("error-card")).getByText(/运行时拒绝/)).toBeTruthy();
  });
});

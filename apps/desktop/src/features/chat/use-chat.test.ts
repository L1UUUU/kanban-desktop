// 用途：use-chat 编排函数密封测试（A 类，issue #71 S1/S5）—— 真 ChatStore + 内存 fake transport 直测：resumeChain 三态、
// openSessionDraftAction（cwd 解析/提示/单调用委托；arch C8 互斥内聚于 store，矩阵经 store 快照判别联合断言）、
// setModelChain/renameSessionChain（arch C7 错误统一形态断言）（无 React 树、无 fs/db/进程）；
// 切会话/全丢弃两动作已内聚为 store 单调用，行为断言移 chat-store.test「草稿单属主」套；
// submitDraftChain 原子链直测随 arch C7 收口 send-chain（移 send-chain.test）；含 resolveSessionCwd 纯函数直测（issue #71 S5 自 harness 下沉，紧邻被测源码）
import { describe, expect, it } from "vitest";
import type { ChatEvent, IpcRequest, IpcResult, ProjectRow, SessionEventWire } from "@kanban/ipc-schema";
import type { ChatTransport } from "../../lib/kanban-api";
import { ChatStore, type ChatStoreDeps } from "./chat-store";
import type { DraftSession, StructuredSessionView } from "./chat-store";
import type { TerminalDraftSnapshot } from "../terminal/terminal-draft";
import { loadHistoryChain } from "./history-chain";
import { openSessionDraftAction, renameSessionChain, resolveSessionCwd, resumeChain, setModelChain, subscribeSessionEvents, type SessionDraftEnv } from "./use-chat";

/** 最小构造依赖（PTY 草稿 IPC 链路 stub；互斥矩阵经 store 快照断言，不驱动终端创建） */
const MIN_DEPS: ChatStoreDeps = {
  invoke: () => Promise.resolve({ ok: false, error: { code: "E_INTERNAL", message: "stub" } } satisfies IpcResult),
  disposeTerminal: () => undefined,
};

/** 取结构化草稿数据（收窄断言辅助：快照草稿为判别联合） */
function structuredDraft(store: ChatStore): DraftSession {
  const d = store.getSnapshot().draft;
  if (!d || d.kind !== "structured") throw new Error("结构化草稿不在位");
  return d.data;
}

/** 取 PTY 草稿快照（收窄断言辅助） */
function ptyDraft(store: ChatStore): TerminalDraftSnapshot {
  const d = store.getSnapshot().draft;
  if (!d || d.kind !== "pty") throw new Error("PTY 草稿不在位");
  return d.data;
}

describe("「＋」新建 cwd 解析（resolveSessionCwd：项目查不到不回退任何路径，code-review 硬违规回归）", () => {
  const proj: ProjectRow = { id: "p1", name: "repo", canonicalPath: "C:\\repo", status: "ok", createdAt: "2026-01-01T00:00:00Z" };

  it("项目在列表：返回 canonicalPath", () => {
    expect(resolveSessionCwd([proj], "p1", { kind: "structured", cli: "claude" }, null)).toBe("C:\\repo");
    expect(resolveSessionCwd([proj], "p1", { kind: "pty" }, null)).toBe("C:\\repo");
  });

  it("项目查不到 + 真实 CLI/PTY：返回 null（不得回退演示目录或任何内置路径）", () => {
    expect(resolveSessionCwd([proj], "ghost", { kind: "structured", cli: "claude" }, "C:\\demo")).toBeNull();
    expect(resolveSessionCwd([proj], "ghost", { kind: "structured", cli: "codex" }, "C:\\demo")).toBeNull();
    expect(resolveSessionCwd([proj], "ghost", { kind: "pty" }, "C:\\demo")).toBeNull();
  });

  it("项目查不到 + Fake：回落注入的演示 cwd；未注入则 null", () => {
    expect(resolveSessionCwd([proj], "ghost", { kind: "structured", cli: "fake" }, "C:\\demo")).toBe("C:\\demo");
    expect(resolveSessionCwd([proj], "ghost", { kind: "structured", cli: "fake" }, null)).toBeNull();
  });
});

/** 内存 fake transport：按 channel 编程应答（缺省通用成功），记录全部出站请求 */
function makeTransport(replies: Partial<Record<string, IpcResult>> = {}): { transport: ChatTransport; requests: IpcRequest[] } {
  const requests: IpcRequest[] = [];
  return {
    requests,
    transport: {
      invoke: (req) => {
        requests.push(req);
        return Promise.resolve(
          replies[req.channel] ?? { ok: true },
        );
      },
      onEvent: () => () => undefined,
      onTerminalEvent: () => () => undefined,
      onTrackerEvent: () => () => undefined,
    },
  };
}

/** 取结构化会话视图（收窄断言：本套编排用例登记的均为结构化会话） */
function structured(store: ChatStore, id: string): StructuredSessionView {
  const s = store.getSession(id);
  if (!s || s.kind !== "structured") throw new Error(`会话 ${id} 非结构化视图`);
  return s;
}

/** 快照事件（readHistory 响应载荷）：一条助手增量 + 终结 */
const HISTORY_EVENTS: ChatEvent[] = [
  { type: "message_delta", sessionId: "s-resume", seq: 0, at: "2026-01-01T00:00:00Z", itemId: "i-1", partId: "p-1", delta: "历史消息" },
  { type: "message_completed", sessionId: "s-resume", seq: 1, at: "2026-01-01T00:00:01Z", itemId: "i-1", partId: "p-1" },
];

describe("resumeChain（readHistory 快照重建 → resume 重连两步编排）", () => {
  /** 装配：登记一个断开会话的 store */
  function storeWithDisconnected(): ChatStore {
    const store = new ChatStore(MIN_DEPS);
    store.registerSession({ sessionId: "s-resume", cli: "claude", title: "历史会话", permMode: "auto" });
    store.updateStatus("s-resume", "disconnected");
    return store;
  }

  it("readHistory 失败：进失败态（code/message 供重试与复制详情），不发出 resume", async () => {
    const store = storeWithDisconnected();
    const { transport, requests } = makeTransport({
      "session:readHistory": { ok: false, error: { code: "E_INTERNAL", message: "注入的恢复失败" } },
    });
    await resumeChain(store, transport, "s-resume");
    expect(structured(store, "s-resume").resumeState).toEqual({ phase: "failed", code: "E_INTERNAL", message: "注入的恢复失败" });
    expect(requests.filter((r) => r.channel === "session:resume")).toHaveLength(0);
  });

  it("readHistory 成功 + resume 失败：快照已重建消息流，进失败态", async () => {
    const store = storeWithDisconnected();
    const { transport } = makeTransport({
      "session:readHistory": { ok: true, events: HISTORY_EVENTS },
      "session:resume": { ok: false, error: { code: "E_SESSION_NOT_FOUND", message: "重连失败（注入）" } },
    });
    await resumeChain(store, transport, "s-resume");
    const s = structured(store, "s-resume");
    expect(s?.items).toHaveLength(1); // 快照重建（message_delta 归并一条）
    expect(s?.items[0]).toMatchObject({ kind: "assistant", text: "历史消息" });
    expect(s?.resumeState).toEqual({ phase: "failed", code: "E_SESSION_NOT_FOUND", message: "重连失败（注入）" });
  });

  it("全成功：快照重建消息流；成功收敛不由链内置（由 resume 后实时 session_status 驱动）", async () => {
    const store = storeWithDisconnected();
    const { transport } = makeTransport({
      "session:readHistory": { ok: true, events: HISTORY_EVENTS },
      "session:resume": { ok: true },
    });
    await resumeChain(store, transport, "s-resume");
    const s = structured(store, "s-resume");
    expect(s?.items).toHaveLength(1);
    expect(s?.resumeState).toEqual({ phase: "resuming" }); // 链不宣称成功：收敛由实时事件驱动复位
    // 实时事件到达即收敛（applyEvent 的 session_status 分支复位 resumeState）
    store.applyEvent({ type: "session_status", sessionId: "s-resume", seq: 2, at: "2026-01-01T00:00:02Z", status: "idle" });
    expect(structured(store, "s-resume").resumeState).toEqual({ phase: "idle" });
    expect(store.getSession("s-resume")?.status).toBe("idle");
  });

  it("第一步前先置「恢复中」（发出即不可中断，D1）", async () => {
    const store = storeWithDisconnected();
    const pending = new Promise<IpcResult>(() => undefined); // 悬挂 readHistory
    const requests: IpcRequest[] = [];
    const transport: ChatTransport = {
      invoke: (req) => {
        requests.push(req);
        return pending;
      },
      onEvent: () => () => undefined,
      onTerminalEvent: () => () => undefined,
      onTrackerEvent: () => () => undefined,
    };
    void resumeChain(store, transport, "s-resume");
    expect(structured(store, "s-resume").resumeState).toEqual({ phase: "resuming" });
    expect(requests[0]?.channel).toBe("session:readHistory");
  });
});

describe("openSessionDraftAction 互斥矩阵（issue #71 S5 / arch C8：全局任一时刻至多一个草稿，两类互相替换；互斥判定内聚于 store，此处经快照判别联合断言）", () => {
  /** 装配 headless 草稿环境：真 store，resolveCwd 缺省命中固定目录，onNotice 收集提示 */
  function makeEnv(opts?: { resolveCwd?: SessionDraftEnv["resolveCwd"] }) {
    const store = new ChatStore(MIN_DEPS);
    const notices: string[] = [];
    const env: SessionDraftEnv = {
      store,
      resolveCwd: opts?.resolveCwd ?? (() => "C:\\repo"),
      onNotice: (m) => notices.push(m),
    };
    return { env, notices };
  }

  it("首开结构化草稿：无替换（replaced=null），replacedHint=false", () => {
    const { env } = makeEnv();
    expect(openSessionDraftAction(env, { kind: "structured", projectId: "p1", cli: "claude" })).toEqual({ ok: true, replaced: null });
    expect(structuredDraft(env.store).replacedHint).toBe(false);
  });

  it("structured→structured：同类替换，replaced=structured 且 replacedHint=true，旧输入不保留", () => {
    const { env } = makeEnv();
    openSessionDraftAction(env, { kind: "structured", projectId: "p1", cli: "claude" });
    env.store.updateDraft({ input: "旧输入" });
    expect(openSessionDraftAction(env, { kind: "structured", projectId: "p1", cli: "codex" })).toEqual({ ok: true, replaced: "structured" });
    const d = structuredDraft(env.store);
    expect(d.cli).toBe("codex");
    expect(d.replacedHint).toBe(true);
    expect(d.input).toBe(""); // 旧输入不保留
  });

  it("structured→pty：PTY 草稿替换结构化草稿（#65 反向缺失根因修复），跨类 replacedHint=true", () => {
    const { env } = makeEnv();
    openSessionDraftAction(env, { kind: "structured", projectId: "p1", cli: "claude" });
    expect(openSessionDraftAction(env, { kind: "pty", projectId: "p1" })).toEqual({ ok: true, replaced: "structured" });
    const pty = ptyDraft(env.store); // 判别联合已并作 PTY 分支 = 结构化草稿被静默丢弃
    expect(pty.cwd).toBe("C:\\repo");
    expect(pty.projectId).toBe("p1");
    expect(pty.replacedHint).toBe(true); // 跨类替换也提示（与「全局仅一个」用户感知一致）
  });

  it("pty→structured：结构化草稿替换 PTY 草稿（双向替换），PTY 快照让位", () => {
    const { env } = makeEnv();
    openSessionDraftAction(env, { kind: "pty", projectId: "p1" });
    expect(openSessionDraftAction(env, { kind: "structured", projectId: "p1", cli: "claude" })).toEqual({ ok: true, replaced: "pty" });
    const d = structuredDraft(env.store); // 判别联合已并作结构化分支 = PTY 草稿被丢弃
    expect(d.cli).toBe("claude");
    expect(d.replacedHint).toBe(true); // 跨类替换也提示
  });

  it("pty→pty：同类替换，新草稿 replacedHint=true", () => {
    const { env } = makeEnv();
    openSessionDraftAction(env, { kind: "pty", projectId: "p1" });
    expect(openSessionDraftAction(env, { kind: "pty", projectId: "p1" })).toEqual({ ok: true, replaced: "pty" });
    expect(ptyDraft(env.store).replacedHint).toBe(true);
  });

  it("resolveCwd 失败：拒绝打开并单点提示（项目不存在），两类草稿都不开", () => {
    const { env, notices } = makeEnv({ resolveCwd: () => null });
    expect(openSessionDraftAction(env, { kind: "structured", projectId: "ghost", cli: "claude" })).toEqual({ ok: false, reason: "project-missing" });
    expect(notices).toEqual(["新建失败：项目不存在或已失效，请刷新项目列表后重试"]);
    expect(env.store.getSnapshot().draft).toBeNull(); // 判别联合 null = 两类均未开
    // 已有草稿时解析失败：原草稿保留（替换只发生在成功打开时）
    const ok = makeEnv({ resolveCwd: (projectId) => (projectId === "p1" ? "C:\\repo" : null) });
    openSessionDraftAction(ok.env, { kind: "structured", projectId: "p1", cli: "claude" });
    openSessionDraftAction(ok.env, { kind: "structured", projectId: "ghost", cli: "codex" });
    expect(structuredDraft(ok.env.store).cli).toBe("claude");
  });

  it("fromSessionId：cwd 取该会话（认证失效卡「打开 PTY 终端」），projectId 随会话", () => {
    const { env } = makeEnv();
    env.store.registerSession({ sessionId: "s-auth", cli: "claude", title: "认证会话", permMode: "auto", projectId: "p9", cwd: "C:\\auth-dir" });
    expect(openSessionDraftAction(env, { kind: "pty", projectId: "ignored", fromSessionId: "s-auth" })).toEqual({ ok: true, replaced: null });
    const pty = ptyDraft(env.store);
    expect(pty.cwd).toBe("C:\\auth-dir"); // 会话 cwd，非 resolveCwd 结果
    expect(pty.projectId).toBe("p9");
  });

  it("fromSessionId 会话无 cwd（不可建终端的守卫路径）：拒绝且提示", () => {
    const { env, notices } = makeEnv();
    env.store.registerSession({ sessionId: "s-nocwd", cli: "claude", title: "无目录会话", permMode: "auto", projectId: null, cwd: null });
    expect(openSessionDraftAction(env, { kind: "pty", projectId: null, fromSessionId: "s-nocwd" })).toEqual({ ok: false, reason: "project-missing" });
    expect(notices).toHaveLength(1);
    expect(env.store.getSnapshot().draft).toBeNull();
  });

  it("模型继承：结构化草稿继承当前草稿（同类替换）或激活会话的模型", () => {
    const { env } = makeEnv();
    env.store.registerSession({ sessionId: "s-a", cli: "claude", title: "A", permMode: "auto", model: "gpt-5.6-luna" });
    openSessionDraftAction(env, { kind: "structured", projectId: "p1", cli: "claude" });
    expect(structuredDraft(env.store).model).toBe("gpt-5.6-luna"); // 继承激活会话
    env.store.updateDraft({ model: "sonnet-4.6" });
    openSessionDraftAction(env, { kind: "structured", projectId: "p1", cli: "codex" });
    expect(structuredDraft(env.store).model).toBe("sonnet-4.6"); // 继承被替换草稿
  });

  // 切会话（switchTo）与两类齐丢（discardAllDrafts）已内聚为 store 单调用（setActive/discardAllDrafts），
  // 行为断言（含 xterm 释放）移 chat-store.test「草稿单属主」套
});

describe("setModelChain（issue #79：session:setModel 中途切换编排）", () => {
  /** 已建会话的 store（模型 fake-standard，与 FakeAdapter 目录一致） */
  function storeWithSession(): ChatStore {
    const store = new ChatStore(MIN_DEPS);
    store.registerSession({ sessionId: "s-sw", cli: "fake", title: "切换会话", permMode: "auto", model: "fake-standard", cwd: "C:\\repo" });
    return store;
  }

  it("成功：乐观更新 → session:setModel 下发；响应实际模型回写 + 「下一轮起生效」标注；下一 turn_started 自动清除标注", async () => {
    const store = storeWithSession();
    const { transport, requests } = makeTransport({ "session:setModel": { ok: true, model: "claude-actual-id" } });
    const p = setModelChain(store, transport, "s-sw", "claude-alias");
    expect(structured(store, "s-sw").model).toBe("claude-alias"); // 乐观更新：chip 立即显示新模型
    await expect(p).resolves.toBe(true);
    expect(requests).toEqual([{ channel: "session:setModel", sessionId: "s-sw", model: "claude-alias" }]);
    const s = structured(store, "s-sw");
    expect(s.model).toBe("claude-actual-id"); // 响应实际模型名回写（claude 语义）
    expect(s.modelChangePending).toBe(true); // 「下一轮起生效」标注
    store.applyEvent({ type: "turn_started", sessionId: "s-sw", seq: 1, at: "2026-01-01T00:00:00Z", turnId: "t-1" });
    expect(structured(store, "s-sw").modelChangePending).toBe(false); // 下一轮开始即清除
  });

  it("失败：回滚为切换前值 + 错误直达会话错误卡（既有形态），不发标注", async () => {
    const store = storeWithSession();
    const { transport } = makeTransport({
      "session:setModel": { ok: false, error: { code: "E_INTERNAL", message: "本轮进行中，结束后再切换" } },
    });
    await expect(setModelChain(store, transport, "s-sw", "fake-lite")).resolves.toBe(false);
    const s = structured(store, "s-sw");
    expect(s.model).toBe("fake-standard"); // 回滚为切换前值
    expect(s.modelChangePending).toBe(false);
    expect(s.lastError).toEqual({ code: "E_INTERNAL", message: "本轮进行中，结束后再切换" });
  });

  it("守卫：同值切换 no-op 不发请求（幂等）", async () => {
    const store = storeWithSession();
    const { transport, requests } = makeTransport();
    await expect(setModelChain(store, transport, "s-sw", "fake-standard")).resolves.toBe(true);
    expect(requests).toHaveLength(0);
  });
});

describe("renameSessionChain（session:rename 手动重命名，#94 / ADR 0003；arch C7 返回统一错误形态）", () => {
  it("成功：invoke session:rename → 本地刷新标题，返回 null（无错误）", async () => {
    const store = new ChatStore(MIN_DEPS);
    store.registerSession({ sessionId: "s-1", cli: "claude", title: "默认演示", permMode: "auto" });
    const { transport, requests } = makeTransport({ "session:rename": { ok: true, title: "我起的名字" } });
    await expect(renameSessionChain(store, transport, "s-1", "我起的名字")).resolves.toBeNull();
    expect(store.getSession("s-1")?.title).toBe("我起的名字");
    expect(requests).toEqual([{ channel: "session:rename", sessionId: "s-1", title: "我起的名字" }]);
  });

  it("IPC 失败：返回统一错误形态（行内提示展示 message），标题不动", async () => {
    const store = new ChatStore(MIN_DEPS);
    store.registerSession({ sessionId: "s-1", cli: "claude", title: "默认演示", permMode: "auto" });
    const { transport } = makeTransport({ "session:rename": { ok: false, error: { code: "E_SESSION_NOT_FOUND", message: "会话不存在：s-1" } } });
    await expect(renameSessionChain(store, transport, "s-1", "我起的名字")).resolves.toEqual({
      code: "E_SESSION_NOT_FOUND",
      message: "会话不存在：s-1",
    });
    expect(store.getSession("s-1")?.title).toBe("默认演示");
  });

  it("transport 异常：返回统一错误形态（异常兜底 E_INTERNAL + message 原文），标题不动（不静默）", async () => {
    const store = new ChatStore(MIN_DEPS);
    store.registerSession({ sessionId: "s-1", cli: "claude", title: "默认演示", permMode: "auto" });
    const transport: ChatTransport = {
      invoke: () => Promise.reject(new Error("桥已断")),
      onEvent: () => () => undefined,
      onTerminalEvent: () => () => undefined,
      onTrackerEvent: () => () => undefined,
    };
    await expect(renameSessionChain(store, transport, "s-1", "我起的名字")).resolves.toEqual({ code: "E_INTERNAL", message: "桥已断" });
    expect(store.getSession("s-1")?.title).toBe("默认演示");
  });
});

describe("subscribeSessionEvents（session:event 轻通道订阅，#95 / ADR 0003 摘要标题推送）", () => {
  /** 捕获订阅 handler 的 transport 替身 */
  function makeSessionEventTransport(): { transport: ChatTransport; emit: (event: unknown) => void } {
    let handler: ((event: SessionEventWire) => void) | null = null;
    return {
      transport: {
        invoke: () => Promise.resolve({ ok: true } satisfies IpcResult),
        onEvent: () => () => undefined,
        onTerminalEvent: () => () => undefined,
        onTrackerEvent: () => () => undefined,
        onSessionEvent: (h) => {
          handler = h;
          return () => {
            handler = null;
          };
        },
      },
      emit: (event) => handler?.(event as SessionEventWire),
    };
  }

  it("title 事件 → store.updateSession 本地刷新侧栏标题", () => {
    const store = new ChatStore(MIN_DEPS);
    store.registerSession({ sessionId: "s-sum", cli: "claude", title: "派生标题", permMode: "auto" });
    const { transport, emit } = makeSessionEventTransport();
    const off = subscribeSessionEvents(store, transport);
    emit({ type: "title", sessionId: "s-sum", title: "模型摘要标题" });
    expect(store.getSession("s-sum")?.title).toBe("模型摘要标题");
    off();
  });

  it("未知会话 id 安全 no-op；transport 未实现 onSessionEvent（旧 fake）安全 no-op；退订后不再刷新", () => {
    const store = new ChatStore(MIN_DEPS);
    store.registerSession({ sessionId: "s-known", cli: "claude", title: "派生标题", permMode: "auto" });
    const { transport, emit } = makeSessionEventTransport();
    const off = subscribeSessionEvents(store, transport);
    emit({ type: "title", sessionId: "s-ghost", title: "幽灵" }); // 未知会话：updateSession no-op
    expect(store.getSession("s-known")?.title).toBe("派生标题");
    off();
    emit({ type: "title", sessionId: "s-known", title: "退订后的迟到推送" });
    expect(store.getSession("s-known")?.title).toBe("派生标题");
    // 旧 fake（无 onSessionEvent 可选方法）：不抛错
    const legacy: ChatTransport = {
      invoke: () => Promise.resolve({ ok: true } satisfies IpcResult),
      onEvent: () => () => undefined,
      onTerminalEvent: () => () => undefined,
      onTrackerEvent: () => () => undefined,
    };
    expect(() => subscribeSessionEvents(store, legacy)).not.toThrow();
  });
});

// ========== #100 断开 Pi 会话：读历史与重连拆开（US09）；Worker 失联通知（US08 / ID02） ==========
describe("断开 Pi 会话：读历史与重连拆开（#100 / US09）", () => {
  /** 断开的 Pi 会话（重启后按 DB 行登记） */
  function storeWithRestoredPi(): ChatStore {
    const store = new ChatStore(MIN_DEPS);
    store.registerRestored({
      id: "s-pi",
      kind: "structured",
      cli: "pi",
      nativeSessionId: "s-pi",
      projectId: null,
      title: "Pi 历史会话",
      cwd: null,
      permMode: "auto",
      status: "disconnected",
      lastActiveAt: null,
      createdAt: "2026-12-02T00:00:00.000Z",
      archivedAt: null,
      dirIdentity: "none",
      worktreeName: null,
    });
    return store;
  }
  const PI_HISTORY: ChatEvent[] = [
    { type: "turn_started", sessionId: "s-pi", seq: 1, at: "2026-12-02T01:00:00Z", turnId: "e1" },
    { type: "message_delta", sessionId: "s-pi", seq: 2, at: "2026-12-02T01:00:01Z", itemId: "e2", partId: "text", delta: "已保存的回复" },
    { type: "message_completed", sessionId: "s-pi", seq: 3, at: "2026-12-02T01:00:02Z", itemId: "e2", partId: "text" },
    { type: "turn_completed", sessionId: "s-pi", seq: 4, at: "2026-12-02T01:00:03Z" },
  ];

  it("loadHistoryChain：只发 session:readHistory（不重连、不拉模型目录）；读回中 → 快照重建 → 已读回；会话仍是断开态", async () => {
    const store = storeWithRestoredPi();
    const { transport, requests } = makeTransport({ "session:readHistory": { ok: true, events: PI_HISTORY } });
    await loadHistoryChain(store, transport, "s-pi");
    expect(requests.map((r) => r.channel)).toEqual(["session:readHistory"]);
    const s = structured(store, "s-pi");
    expect(s.items).toEqual([expect.objectContaining({ kind: "assistant", text: "已保存的回复" })]);
    expect(s.historyState).toBeNull();
    expect(s.status).toBe("disconnected");
    expect(s.resumeState).toEqual({ phase: "idle" });
  });

  it("读不回：historyState 带具体原因（Main 给的原文：文件不存在 / 不是有效会话文件 / 版本不支持），不以空历史冒充、会话保持断开", async () => {
    for (const reason of ["会话历史文件不存在（Pi 会话 s-pi）", "会话历史文件不是有效的 Pi 会话文件", "会话历史文件版本（v99）高于当前支持的版本"]) {
      const store = storeWithRestoredPi();
      const { transport } = makeTransport({ "session:readHistory": { ok: false, error: { code: "E_INTERNAL", message: reason } } });
      await loadHistoryChain(store, transport, "s-pi");
      expect(structured(store, "s-pi").historyState).toEqual({ failed: reason });
      expect(structured(store, "s-pi").status).toBe("disconnected");
    }
  });

  it("transport 抛异常：同样落到读不回（原因 = 异常原文），不悬挂", async () => {
    const store = storeWithRestoredPi();
    const transport: ChatTransport = {
      invoke: () => Promise.reject(new Error("桥已断开")),
      onEvent: () => () => undefined,
      onTerminalEvent: () => () => undefined,
      onTrackerEvent: () => () => undefined,
    };
    await loadHistoryChain(store, transport, "s-pi");
    expect(structured(store, "s-pi").historyState).toEqual({ failed: "桥已断开" });
  });

  it("读回在途时用户点了恢复：迟到的读回结果不覆盖视图（恢复后历史以实时流为准）", async () => {
    const store = storeWithRestoredPi();
    let release!: (r: IpcResult) => void;
    const requests: IpcRequest[] = [];
    const transport: ChatTransport = {
      invoke: (req) => {
        requests.push(req);
        return new Promise<IpcResult>((resolve) => {
          release = resolve;
        });
      },
      onEvent: () => () => undefined,
      onTerminalEvent: () => () => undefined,
      onTrackerEvent: () => () => undefined,
    };
    const loading = loadHistoryChain(store, transport, "s-pi");
    expect(structured(store, "s-pi").historyState).toBe("loading");
    store.markResuming("s-pi"); // 用户点「恢复会话」
    release({ ok: true, events: PI_HISTORY });
    await loading;
    expect(structured(store, "s-pi").items).toHaveLength(0); // 迟到快照被丢弃
    expect(structured(store, "s-pi").historyState).toBeNull();
  });

  it("resumeChain 对 Pi 会话只重连（session:resume），不再读历史——视图里本地回显的用户消息不会被重读的快照清掉", async () => {
    const store = storeWithRestoredPi();
    store.applySnapshot("s-pi", PI_HISTORY); // 选中时已只读读回
    store.appendUserMessage("s-pi", "失联前发出的消息"); // 本地回显（ChatEvent 无用户消息成员）
    const { transport, requests } = makeTransport({ "session:resume": { ok: true } });
    await resumeChain(store, transport, "s-pi");
    expect(requests.map((r) => r.channel)).toEqual(["session:resume"]);
    const s = structured(store, "s-pi");
    expect(s.items.map((i) => i.kind)).toEqual(["assistant", "user"]);
    expect(s.resumeState).toEqual({ phase: "resuming" });
  });

  it("Pi 会话恢复失败：进失败态（原因 / 重试 / 复制详情沿用既有三态）；已读回的历史仍可查看", async () => {
    const store = storeWithRestoredPi();
    store.applySnapshot("s-pi", PI_HISTORY);
    const { transport } = makeTransport({ "session:resume": { ok: false, error: { code: "E_INTERNAL", message: "模型网关不可达" } } });
    await resumeChain(store, transport, "s-pi");
    expect(structured(store, "s-pi")).toMatchObject({ status: "disconnected", resumeState: { phase: "failed", code: "E_INTERNAL", message: "模型网关不可达" } });
    expect(structured(store, "s-pi").items).toHaveLength(1);
  });
});

describe("subscribeSessionEvents disconnected 成员（#100：Worker 失联通知）", () => {
  it("disconnected 事件 → 会话退出运行、收起审批与流式态、附原因；未知会话 no-op", () => {
    const store = new ChatStore(MIN_DEPS);
    store.registerSession({ sessionId: "s-run", cli: "pi", title: "t", permMode: "auto" });
    // 实时流先行状态：运行中 + 流式增量（与 Worker 侧事件顺序一致）
    store.applyEvent({ type: "session_status", sessionId: "s-run", seq: 0, at: "x", status: "running" });
    store.applyEvent({ type: "turn_started", sessionId: "s-run", seq: 1, at: "x", turnId: "t1" });
    store.applyEvent({ type: "message_delta", sessionId: "s-run", seq: 2, at: "x", itemId: "m", partId: "text", delta: "流到一半" });
    const { transport, emit } = makeSessionEventTransportFor();
    const off = subscribeSessionEvents(store, transport);
    emit({ type: "disconnected", sessionId: "s-ghost", message: "x" });
    emit({ type: "disconnected", sessionId: "s-run", message: "会话运行时意外退出（exit 1），会话已断开" });
    off();
    const s = store.getSession("s-run");
    expect(s).toMatchObject({ status: "disconnected", lastError: { code: "E_SESSION_EXIT", message: "会话运行时意外退出（exit 1），会话已断开" } });
    expect(s?.kind === "structured" && s.items[0]).toMatchObject({ kind: "assistant", streaming: false, text: "流到一半" });
  });

  /** 捕获订阅 handler 的 transport 替身（与上一套同形，本套内联） */
  function makeSessionEventTransportFor(): { transport: ChatTransport; emit: (event: unknown) => void } {
    let handler: ((event: SessionEventWire) => void) | null = null;
    return {
      transport: {
        invoke: () => Promise.resolve({ ok: true } satisfies IpcResult),
        onEvent: () => () => undefined,
        onTerminalEvent: () => () => undefined,
        onTrackerEvent: () => () => undefined,
        onSessionEvent: (h) => {
          handler = h;
          return () => {
            handler = null;
          };
        },
      },
      emit: (event) => handler?.(event as SessionEventWire),
    };
  }
});

// 用途：统一退出序列与启动恢复编排单测（#13/spec H）—— 状态机顺序（拒新→有序取消→有限等待→Session 粒度 dispose→全量 dispose→PTY 停止）、幂等、有限等待超时放行、异常不阻断退出；#70 起启动收养经 session-lifecycle.adoptRestored（唯一写者）断言面不变；arch C11 起退出序列进程操作经 SessionProcesses seam（与生产同装配 createAdapterSessionProcesses），断言面不变（仍记 adapter 调用与 PTY killAll）
import { describe, expect, it } from "vitest";
import type { AdoptSessionInput, AdapterEvent, ChatEvent, CliAdapter, DisposeInput } from "@kanban/cli-host";
import { AdapterError } from "@kanban/cli-host";
import { openDatabase } from "./db";
import { SessionStore, type SessionRecord } from "./session-store";
import { createAdapterSessionProcesses, createSessionLifecycle } from "./session-lifecycle";
import { createShutdownOrchestrator } from "./shutdown";
import type { PtyHost } from "./pty-host";

/** 记录型 fake adapter：interruptTurn/dispose(含单会话)记录调用；可选钩子模拟事件落库/失败；arch D2 起目录面挂 forCli 句柄（adopt 记录补回 forCli 绑定的 cli，保持「cli 透传」断言面） */
function makeFakeAdapter(hooks: { onInterrupt?: (id: string) => void; failInterrupt?: boolean } = {}) {
  const calls: string[] = [];
  const adopted: Array<AdoptSessionInput & { cli?: string }> = [];
  const adapter: CliAdapter = {
    // arch C13：能力声明与可选方法在场同步（本桩实现 adoptSession，无 listChildPids/runOnce）
    capabilities: { approval: true, interrupt: true, resume: true, readHistory: true, skillSignal: false, adoptSession: true, runOnce: false, listChildPids: false, summarizeTitle: false },
    forCli: (cli) => ({
      createSession: async () => {
        throw new Error("测试不使用");
      },
      listModels: async () => [],
      listCommands: async () => [],
      adoptSession: async (input) => {
        adopted.push({ ...input, cli });
      },
    }),
    setModel: async () => ({ model: "" }),
    setPermMode: async () => {},
    summarizeTitle: async () => null,
    sendTurn: async () => {},
    interruptTurn: async (id) => {
      calls.push(`interrupt:${id}`);
      if (hooks.failInterrupt) throw new AdapterError("E_INTERNAL", "模拟中断失败");
      hooks.onInterrupt?.(id);
    },
    resolveApproval: async () => {},
    readHistory: async () => [] as ChatEvent[],
    readTranscript: async () => [],
    resume: async () => {},
    dispose: async (input?: DisposeInput) => {
      calls.push(input?.sessionId ? `dispose-one:${input.sessionId}` : "dispose-all");
    },
    subscribe: () => () => {},
  };
  return { adapter, calls, adopted };
}

/** fake PTY：记录 killAll */
function makePty() {
  const killed: string[] = [];
  const pty: PtyHost = {
    spawn: () => ({ ok: true, label: "x", shell: "x", cwd: "x" }),
    write: () => ({ ok: true }),
    resize: () => undefined,
    kill: (id) => {
      killed.push(id);
    },
    isRunning: () => false,
    killAll: () => {
      killed.push("*");
    },
  };
  return { pty, killed };
}

/** 内存库 + 会话行工厂 */
function makeSessions(rows: Partial<SessionRecord>[]): SessionStore {
  const db = openDatabase(":memory:");
  const store = new SessionStore(db);
  for (const r of rows) {
    store.insert({
      id: r.id ?? `s-${Math.random().toString(36).slice(2, 8)}`,
      kind: r.kind ?? "structured",
      cli: r.cli ?? "fake",
      nativeSessionId: r.nativeSessionId ?? null,
      projectId: null,
      title: r.title ?? "t",
      cwd: r.cwd ?? "C:\\demo",
      permMode: r.permMode ?? null,
      status: r.status ?? "idle",
      lastActiveAt: null,
    archivedAt: null,
    });
  }
  return store;
}

describe("统一退出序列（spec H §6.1）", () => {
  it("完整顺序：拒新+通知 → 活跃会话有序取消 → 等待落定 → Session 粒度 dispose → 全量 dispose → PTY 全停", async () => {
    const sessions = makeSessions([
      { id: "s-run", status: "running", nativeSessionId: "n1" },
      { id: "s-wait", status: "waiting", nativeSessionId: "n2" },
      { id: "s-idle", status: "idle", nativeSessionId: "n3" },
      { id: "s-disc", status: "disconnected", nativeSessionId: "n4" },
      { id: "s-pty", kind: "pty", cli: "pty", status: "idle" },
    ]);
    // 中断即落定（模拟 turn_interrupted → session_status 落库）
    const { adapter, calls } = makeFakeAdapter({ onInterrupt: (id) => sessions.updateStatus(id, "interrupted") });
    const { pty, killed } = makePty();
    const notices: string[] = [];
    const orch = createShutdownOrchestrator({
      procs: createAdapterSessionProcesses(adapter, pty),
      sessions,
      graceMs: 1000,
      notifyShutdown: (r) => notices.push(r),
      sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
    });
    expect(orch.isShuttingDown()).toBe(false);
    await orch.begin("app-quit");
    // 1. 拒新 + UI 提示
    expect(orch.isShuttingDown()).toBe(true);
    expect(notices).toEqual(["app-quit"]);
    // 2. 有序取消：仅 running/waiting 两个结构化会话
    expect(calls.filter((c) => c.startsWith("interrupt:")).sort()).toEqual(["interrupt:s-run", "interrupt:s-wait"]);
    // 4. Session 粒度受控终止：interrupted/idle 会话逐个 dispose（disconnected/PTY 不在列）
    expect(calls.filter((c) => c.startsWith("dispose-one:")).sort()).toEqual(["dispose-one:s-idle", "dispose-one:s-run", "dispose-one:s-wait"]);
    // 5+6. 全量 dispose + PTY 全停（顺序在全量 dispose 之后）
    expect(calls.at(-1)).toBe("dispose-all");
    expect(killed).toEqual(["*"]);
  });

  it("有限等待超时放行：会话不落定时最长等待 graceMs 后仍走受控终止（不无限阻塞退出）", async () => {
    const sessions = makeSessions([{ id: "s-stuck", status: "running" }]);
    const { adapter, calls } = makeFakeAdapter(); // 不模拟落定：永远 running
    const { pty } = makePty();
    let slept = 0;
    const orch = createShutdownOrchestrator({
      procs: createAdapterSessionProcesses(adapter, pty),
      sessions,
      graceMs: 120,
      notifyShutdown: () => {},
      sleep: async (ms) => {
        slept += ms;
      }, // 立即返回：循环由 deadline 驱动退出
    });
    const t0 = Date.now();
    await orch.begin("quit");
    expect(Date.now() - t0).toBeLessThan(2000); // 快速收敛（deadline 到即出循环）
    expect(slept).toBeGreaterThan(0);
    expect(calls).toContain("dispose-one:s-stuck"); // 超时后仍受控终止
    expect(calls).toContain("dispose-all");
  });

  it("memory 提取停止排在 adapter 全量 dispose 与 PTY 全停之后（issue #32，spec #27 C 节：DB 关闭前）", async () => {
    const sessions = makeSessions([]);
    const base = makeFakeAdapter();
    const seq: string[] = [];
    const adapter: CliAdapter = {
      ...base.adapter,
      dispose: async (input) => {
        if (!input?.sessionId) seq.push("dispose-all");
        return base.adapter.dispose(input);
      },
    };
    const { pty } = makePty();
    const orch = createShutdownOrchestrator({
      // arch C11：退出序列经 SessionProcesses seam 分派（同生产装配路径），断言面仍是 adapter 调用记录 + PTY killAll 时序
      procs: createAdapterSessionProcesses(adapter, { ...pty, killAll: () => seq.push("pty") }),
      sessions,
      graceMs: 100,
      notifyShutdown: () => {},
      sleep: async () => {},
      memory: { stop: async () => { seq.push("memory-stop"); } },
    });
    await orch.begin("app-quit");
    // 同一序列内严格顺序：全量 dispose → PTY 全停 → memory 停止（DB 关闭发生在 quit，晚于本序列）
    expect(seq).toEqual(["dispose-all", "pty", "memory-stop"]);
  });

  it("幂等：并发/重复 begin 只跑一次序列；interrupt 失败不阻断（best-effort）", async () => {
    const sessions = makeSessions([{ id: "s-run", status: "running" }]);
    const { adapter, calls } = makeFakeAdapter({ failInterrupt: true });
    const { pty } = makePty();
    const orch = createShutdownOrchestrator({
      procs: createAdapterSessionProcesses(adapter, pty),
      sessions,
      graceMs: 50,
      notifyShutdown: () => {},
      sleep: async () => {},
    });
    await Promise.all([orch.begin("a"), orch.begin("b")]);
    await orch.begin("c");
    expect(calls.filter((c) => c === "dispose-all").length).toBe(1); // 单次序列
    expect(calls).toContain("dispose-one:s-run"); // interrupt 失败仍受控终止
  });
});

describe("重开恢复编排（#13；#70 起经 session-lifecycle.adoptRestored）", () => {
  it("启动收养：全部结构化会话（含上次已断开）adoptSession（DB id/native id/cwd/cli 透传）并落库断开；PTY 不收养但统一断开——二次重启后断开会话仍可恢复", async () => {
    const sessions = makeSessions([
      { id: "s-live", cli: "codex", nativeSessionId: "th-1", status: "running", permMode: "auto" },
      { id: "s-null-native", cli: "fake", nativeSessionId: null, status: "idle" },
      { id: "s-already", cli: "claude", nativeSessionId: "cl-1", status: "disconnected" },
      { id: "s-pty", kind: "pty", cli: "pty", status: "idle" },
    ]);
    const { adapter, adopted } = makeFakeAdapter();
    await createSessionLifecycle({ sessions, procs: createAdapterSessionProcesses(adapter, makePty().pty) }).adoptRestored();
    expect(adopted.map((a) => a.sessionId).sort()).toEqual(["s-already", "s-live", "s-null-native"]);
    expect(adopted.find((a) => a.sessionId === "s-live")).toMatchObject({ nativeSessionId: "th-1", cli: "codex", permMode: "auto" });
    expect(adopted.find((a) => a.sessionId === "s-null-native")).toMatchObject({ nativeSessionId: "" });
    for (const id of ["s-live", "s-null-native", "s-already", "s-pty"]) {
      expect(sessions.list().find((r) => r.id === id)?.status).toBe("disconnected");
    }
  });

  it("#58 已归档会话不参与启动收养（取消归档时按需 adopt，避免重复登记「会话已存在」冲突）；归档行保持归档态", async () => {
    const sessions = makeSessions([
      { id: "s-live", cli: "codex", nativeSessionId: "th-1", status: "running" },
      { id: "s-arch", cli: "codex", nativeSessionId: "th-2", status: "idle" },
      { id: "s-pty-arch", kind: "pty", cli: "pty", status: "idle" },
    ]);
    sessions.archive("s-arch", "2026-11-10T08:00:00.000Z");
    sessions.archive("s-pty-arch", "2026-11-10T08:00:01.000Z");
    const { adapter, adopted } = makeFakeAdapter();
    await createSessionLifecycle({ sessions, procs: createAdapterSessionProcesses(adapter, makePty().pty) }).adoptRestored();
    expect(adopted.map((a) => a.sessionId)).toEqual(["s-live"]); // 只收养未归档结构化会话
    // 归档行不被退出收养改动（保持归档态，供设置面板/取消归档使用）
    expect(sessions.listArchived().map((r) => r.id).sort()).toEqual(["s-arch", "s-pty-arch"]);
  });

  it("adapter 无 adoptSession 能力或收养抛错：落库断开不中断其余会话收养", async () => {
    const sessions = makeSessions([
      { id: "s-a", cli: "codex", nativeSessionId: "n-a", status: "idle" },
      { id: "s-b", cli: "claude", nativeSessionId: "n-b", status: "idle" },
    ]);
    const noAdopt: CliAdapter = {
      // arch C13：可选面全缺席——能力声明全 false（adopt 缺席走 reject 降级路径）；arch D2 起目录面挂 forCli 句柄（adoptSession 缺席）
      capabilities: { approval: true, interrupt: true, resume: true, readHistory: true, skillSignal: false, adoptSession: false, runOnce: false, listChildPids: false, summarizeTitle: false },
      forCli: () => ({
        createSession: async () => {
          throw new Error("unused");
        },
        listModels: async () => [],
        listCommands: async () => [],
      }),
      setModel: async () => ({ model: "" }),
      setPermMode: async () => {},
    summarizeTitle: async () => null,
      sendTurn: async () => {},
      interruptTurn: async () => {},
      resolveApproval: async () => {},
      readHistory: async () => [],
      readTranscript: async () => [],
      resume: async () => {},
      dispose: async () => {},
      subscribe: (_h: (event: AdapterEvent) => void) => () => {},
    };
    const logs: string[] = [];
    await createSessionLifecycle({
      sessions,
      procs: createAdapterSessionProcesses(noAdopt, makePty().pty),
      log: (_level, _scope, message) => logs.push(message),
    }).adoptRestored();
    expect(sessions.list().every((r) => r.status === "disconnected")).toBe(true);
    expect(logs.length).toBe(2); // 每会话一条失败日志
  });
});

// 用途：CliHostClient 密封测试（#54 / spec #52 B/F/G 节 + issue #73）—— fork 注入替身 proc，覆盖 {log} 消息分派顺序（先于事件/无 id 分支）、Logger 未就绪不抛错、pending 白名单摘要（含 init.cli、不含 stdin 正文）、命令失败 error、worker 意外退出 error 与 exit 汇总一条、正常停机/超时强杀不误报；buildWorkerEnv 纯函数（env 显式化：base 打底保留/config 覆盖/不突变 base）
import { describe, expect, it, vi } from "vitest";

// node 测试环境无 Electron 运行时：桩掉 utilityProcess（测试一律经 fork 注入替身，真实 fork 分支不触达）
vi.mock("electron", () => ({
  utilityProcess: {
    fork: (): never => {
      throw new Error("测试必须注入 fork 替身");
    },
  },
}));

// Job guard 断言用：若替身形态误拉起 guard，spawn 可观察（真实 child_process 不在本测试图内使用）
vi.mock("node:child_process", () => ({ spawn: vi.fn() }));

import { AdapterError } from "@kanban/cli-host";
import type { AdapterEvent, SessionEventWire } from "@kanban/ipc-schema";
import { TrackerEngine } from "@kanban/tracker";
import { spawn } from "node:child_process";
import { createAdapterEventHandler } from "./adapter-events";
import { openDatabase } from "./db";
import { createShutdownOrchestrator } from "./shutdown";
import { SessionStore } from "./session-store";
import { createAdapterSessionProcesses } from "./session-lifecycle";
import { buildWorkerEnv, CliHostClient, type UtilityProcessLike } from "./cli-host-client";
import { createWorkerLossHandler } from "./worker-loss";

/** 记录型替身 proc：捕获 postMessage/kill 与 message/exit/spawn 监听器，供测试按消息协议驱动 */
class FakeProc implements UtilityProcessLike {
  readonly posted: unknown[] = [];
  readonly messageListeners: Array<(msg: unknown) => void> = [];
  readonly exitListeners: Array<(code: number, signal?: string | null) => void> = [];
  readonly spawnListeners: Array<() => void> = [];
  killCalls = 0;
  readonly pid = 4321;
  postMessage(message: unknown): void {
    this.posted.push(message);
  }
  on(event: "message" | "exit" | "spawn", listener: (...args: never[]) => void): void {
    if (event === "message") this.messageListeners.push(listener as unknown as (msg: unknown) => void);
    else if (event === "exit") this.exitListeners.push(listener as unknown as (code: number, signal?: string | null) => void);
    else this.spawnListeners.push(listener as unknown as () => void);
  }
  kill(): void {
    this.killCalls++;
  }
  /** 测试驱动：模拟 worker 发来一条消息 */
  emitWorkerMessage(msg: unknown): void {
    for (const l of this.messageListeners) l(msg);
  }
  /** 测试驱动：模拟 worker 进程退出 */
  emitExit(code: number, signal?: string | null): void {
    for (const l of this.exitListeners) l(code, signal);
  }
}

interface Bench {
  proc: FakeProc;
  client: CliHostClient;
  logKinds: Array<[string, string]>;
  workerLogs: Array<[string, string]>;
}

/** 组装被测 client：注入 fork 替身 + 收集 2 参 log / onWorkerLog 回调（withWorkerLog=false 模拟 Logger 未就绪）；extra 透传其余构造选项（如 #99 的 jobName / jobTerminator） */
function bench(withWorkerLog = true, fullDisposeWaitMs?: number, extra: { jobName?: string | null; jobTerminator?: (jobName: string) => Promise<boolean> } = {}): Bench {
  const proc = new FakeProc();
  const logKinds: Array<[string, string]> = [];
  const workerLogs: Array<[string, string]> = [];
  const client = new CliHostClient({
    workerPath: "unused-with-fake-fork",
    dataDir: "unused",
    ...(fullDisposeWaitMs !== undefined ? { fullDisposeWaitMs } : {}),
    fork: () => proc,
    log: (kind, detail) => logKinds.push([kind, detail]),
    ...(withWorkerLog ? { onWorkerLog: (kind: string, detail: string) => workerLogs.push([kind, detail]) } : {}),
    ...extra,
  });
  return { proc, client, logKinds, workerLogs };
}

describe("CliHostClient {log} 分派（#54 spec #52 B 节）", () => {
  it("{log} 消息分派给 onWorkerLog（判别位于事件分支与无 id 分支之前——否则将被静默丢弃）", () => {
    const b = bench();
    b.proc.emitWorkerMessage({ log: { kind: "stderr", detail: "boom" } });
    b.proc.emitWorkerMessage({ log: { kind: "brand-new-kind", detail: "d" } });
    expect(b.workerLogs).toEqual([
      ["stderr", "boom"],
      ["brand-new-kind", "d"],
    ]);
  });

  it("既有通道不受影响：事件仍进 handlers、命令响应仍按 id 结算", async () => {
    const b = bench();
    const events: unknown[] = [];
    b.client.subscribe((e) => events.push(e));
    b.proc.emitWorkerMessage({ event: { type: "session_status" } });
    expect(events.length).toBe(1);
    const p = b.client.readHistory("s1");
    const posted = b.proc.posted[0] as { id: number };
    b.proc.emitWorkerMessage({ id: posted.id, ok: true, result: [] }); // issue #73：返回值直传（readHistory 即 ChatEvent[]）
    expect(await p).toEqual([]);
  });

  it("Logger 未就绪（未注入 onWorkerLog）：{log} 消息不抛错、不影响后续命令往返", async () => {
    const b = bench(false);
    expect(() => b.proc.emitWorkerMessage({ log: { kind: "dead", detail: "x" } })).not.toThrow();
    const p = b.client.resume("s1");
    const posted = b.proc.posted[0] as { id: number };
    b.proc.emitWorkerMessage({ id: posted.id, ok: true, result: undefined }); // issue #73：void 方法返回值直传 undefined
    await expect(p).resolves.toBeUndefined();
  });

  it("注入 fork 替身时不拉起 Job guard powershell（Job Object 只绑真实 utilityProcess）", () => {
    bench();
    expect(vi.mocked(spawn)).not.toHaveBeenCalled();
  });

  it("静态能力面与 Worker 内 PiAdapter 对齐：skillSignal / summarizeTitle / adoptSession 均为 true", () => {
    const b = bench();
    expect(b.client.capabilities).toEqual({
      approval: true,
      interrupt: true,
      resume: true,
      readHistory: true,
      skillSignal: true,
      adoptSession: true,
      summarizeTitle: true,
    });
  });
});

describe("CliHostClient 命令失败与白名单摘要（#54 spec #52 G 节 M5）", () => {
  it("命令失败记一条 command-failed：detail 含错误码与白名单摘要（createSession 的顶层 cli 计入 cli，arch D2）", async () => {
    const b = bench();
    const p = b.client.forCli("claude").createSession({ cwd: "C:\\w" });
    const posted = b.proc.posted[0] as { id: number };
    b.proc.emitWorkerMessage({ id: posted.id, ok: false, error: { code: "E_SPAWN_NOT_FOUND", message: "no exe" } });
    await expect(p).rejects.toMatchObject({ code: "E_SPAWN_NOT_FOUND" });
    const failures = b.logKinds.filter(([k]) => k === "command-failed");
    expect(failures.length).toBe(1);
    expect(failures[0][1]).toContain("E_SPAWN_NOT_FOUND");
    expect(failures[0][1]).toContain("kind=createSession cli=claude");
  });

  it("摘要不含正文：sendTurn 的 text 与一次性调用的消息均不进日志（Q8/M5；#104）", async () => {
    const b = bench();
    const p = b.client.sendTurn({ sessionId: "s9", text: "SECRET-TURN-TEXT" });
    void b.client.forCli("pi").completeOnce!({ callId: "os1", model: "m/x", messages: [{ role: "user", content: "SECRET-ONE-SHOT-PROMPT" }], timeoutMs: 1 });
    const first = b.proc.posted[0] as { id: number };
    b.proc.emitWorkerMessage({ id: first.id, ok: false, error: { code: "E_INTERNAL", message: "x" } });
    await expect(p).rejects.toThrow();
    const text = b.logKinds.filter(([k]) => k === "command-failed").map(([, d]) => d).join("\n");
    expect(text).toContain("kind=sendTurn sessionId=s9");
    expect(text).not.toContain("SECRET-TURN-TEXT");
    expect(text).not.toContain("SECRET-ONE-SHOT-PROMPT");
  });

  it("全部命令形状经 command() 单入口后摘要提取不丢字段（白名单键各就各位）", () => {
    const b = bench();
    // 命令均在途被 exit 批量 reject：吞掉 rejection（本用例只观察汇总日志，拒绝语义由意外退出用例覆盖）
    b.client.forCli("pi").adoptSession!({ sessionId: "sa", nativeSessionId: "n1", cwd: "C:\\w" }).catch(() => {});
    // #104：一次性调用的两个命令——目录级 cli 在顶层、取消命令的字符串 payload 是 callId（不是 sessionId）
    b.client.forCli("pi").completeOnce!({ callId: "osc", model: "m/x", messages: [], timeoutMs: 1 }).catch(() => {});
    b.client.forCli("pi").cancelCompleteOnce!("osx").catch(() => {});
    b.proc.emitExit(1);
    const detail = b.logKinds.find(([k]) => k === "worker-exit")?.[1] ?? "";
    expect(detail).toContain("kind=adoptSession sessionId=sa cli=pi");
    expect(detail).toContain("kind=completeOnce cli=pi callId=osc");
    expect(detail).toContain("kind=cancelCompleteOnce callId=osx");
  });
});

describe("buildWorkerEnv（issue #73 env 显式化；#107 移除退役原生 CLI *_BIN 传参）", () => {
  it("base 打底全保留：用户/测试手设 env（KANBAN_TEST_GATEWAY_URL、KANBAN_CODEX_MODEL 等）逐键继承；KANBAN_DATA_DIR 无条件覆盖写入", () => {
    const env = buildWorkerEnv(
      { dataDir: "C:\\ud", magpieDefaultAddr: "127.0.0.1:4200" },
      { PATH: "p1", KANBAN_TEST_GATEWAY_URL: "http://127.0.0.1:9000", KANBAN_CODEX_MODEL: "gpt-6-luna", KANBAN_DATA_DIR: "old" },
    );
    expect(env).toEqual({
      PATH: "p1",
      KANBAN_TEST_GATEWAY_URL: "http://127.0.0.1:9000",
      KANBAN_CODEX_MODEL: "gpt-6-luna",
      KANBAN_DATA_DIR: "C:\\ud",
      KANBAN_MAGPIE_DEFAULT_ADDR: "127.0.0.1:4200",
    });
  });

  it("纯函数不突变 base：Main 进程 env 保持干净", () => {
    const base: NodeJS.ProcessEnv = { KANBAN_DATA_DIR: "user-set" };
    buildWorkerEnv({ dataDir: "C:\\ud", magpieDefaultAddr: "127.0.0.1:4200" }, base);
    expect(base).toEqual({ KANBAN_DATA_DIR: "user-set" });
  });

  it("config magpie.defaultAddr 经 KANBAN_MAGPIE_DEFAULT_ADDR 传给 worker（#101）；未配置时不写该键", () => {
    expect(buildWorkerEnv({ dataDir: "C:\\ud", magpieDefaultAddr: "127.0.0.1:4200" }, {})).toEqual({ KANBAN_DATA_DIR: "C:\\ud", KANBAN_MAGPIE_DEFAULT_ADDR: "127.0.0.1:4200" });
    expect(buildWorkerEnv({ dataDir: "C:\\ud" }, {})).toEqual({ KANBAN_DATA_DIR: "C:\\ud" });
  });
});

describe("CliHostClient worker 退出处置（#54 spec #52 F 节 M2）", () => {
  it("意外退出（非零码）：记一条 worker-exit error；pending 全部 reject 且汇总进同一条（不刷屏）", async () => {
    const b = bench();
    const p1 = b.client.readHistory("s1");
    const p2 = b.client.forCli("pi").completeOnce!({ callId: "r1", model: "m/x", messages: [], timeoutMs: 1000 });
    b.proc.emitExit(1);
    await expect(p1).rejects.toThrow("已退出");
    await expect(p2).rejects.toThrow("已退出");
    const exitLogs = b.logKinds.filter(([k]) => k === "worker-exit" || k === "worker-exit-pending");
    expect(exitLogs.length).toBe(1); // 汇总一条，不逐条刷屏
    expect(exitLogs[0][0]).toBe("worker-exit");
    expect(exitLogs[0][1]).toContain("code=1");
    expect(exitLogs[0][1]).toContain("kind=readHistory sessionId=s1");
    expect(exitLogs[0][1]).toContain("kind=completeOnce cli=pi callId=r1");
  });

  it("由信号终止（code 0 + signal）同样记意外退出", () => {
    const b = bench();
    b.proc.emitExit(0, "SIGTERM");
    expect(b.logKinds.some(([k]) => k === "worker-exit")).toBe(true);
  });

  it("正常停机不误报：dispose() 发 {shutdown} 后 exit 0 → 无 worker-exit error，kill 兜底仍执行", async () => {
    const b = bench();
    const disposeP = b.client.dispose();
    expect(b.proc.posted.some((m) => (m as { shutdown?: unknown }).shutdown !== undefined)).toBe(true);
    b.proc.emitExit(0);
    await disposeP;
    expect(b.proc.killCalls).toBe(1);
    expect(b.logKinds.some(([k]) => k === "worker-exit")).toBe(false);
  });

  it("有序停机超时后的无条件强杀不误报（M2）：kill 引发非零退出仍不记 error", async () => {
    const b = bench(true, 30);
    const disposeP = b.client.dispose();
    await disposeP; // 替身不退出 → fullDisposeWaitMs 超时路径收口并 kill
    expect(b.proc.killCalls).toBe(1);
    b.proc.emitExit(1); // 强杀导致的非零退出
    expect(b.logKinds.some(([k]) => k === "worker-exit")).toBe(false);
  });

  it("停机时残留 pending：汇总一条 worker-exit-pending（warn 级由 Main 映射），不误报崩溃", async () => {
    const b = bench();
    b.client.readHistory("s1").catch(() => {}); // 停机时仍在途的命令（exit 时被批量 reject，本用例只观察汇总）
    const disposeP = b.client.dispose();
    b.proc.emitExit(0);
    await disposeP;
    const pendingLogs = b.logKinds.filter(([k]) => k === "worker-exit-pending");
    expect(pendingLogs.length).toBe(1);
    expect(pendingLogs[0][1]).toContain("kind=readHistory sessionId=s1");
    expect(b.logKinds.some(([k]) => k === "worker-exit")).toBe(false);
  });

  it("意外退出无 pending：仅记退出本身，不产生空汇总条目", () => {
    const b = bench();
    b.proc.emitExit(3);
    expect(b.logKinds.filter(([k]) => k === "worker-exit").length).toBe(1);
    expect(b.logKinds.some(([k]) => k === "worker-exit-pending")).toBe(false);
  });

  it("#99 Worker 单独意外退出：终止其 Job 内残留成员（工具子进程不随 Worker 退出），并记一条 job-guard 结果", async () => {
    const jobTerminator = vi.fn(async (_jobName: string) => true);
    const b = bench(true, undefined, { jobName: "kanban-clihost-test", jobTerminator });
    b.proc.emitExit(1);
    await vi.waitFor(() => expect(jobTerminator).toHaveBeenCalledWith("kanban-clihost-test"));
    await vi.waitFor(() => expect(b.logKinds.some(([k, d]) => k === "job-guard" && d.includes("已终止其 Job 内残留进程"))).toBe(true));
  });

  it("Job 残留终止失败（reject 携带 stderr）：日志记「终止 Worker Job 残留进程失败」而非「无残留」", async () => {
    const jobTerminator = vi.fn(async () => {
      throw new Error("PowerShell 终止 Job 异常输出（code=1：Access is denied）");
    });
    const b = bench(true, undefined, { jobName: "kanban-clihost-fail", jobTerminator });
    b.proc.emitExit(1);
    await vi.waitFor(() =>
      expect(
        b.logKinds.some(([k, d]) => k === "job-guard" && d.includes("终止 Worker Job 残留进程失败") && d.includes("Access is denied")),
      ).toBe(true),
    );
    expect(b.logKinds.some(([, d]) => d.includes("无残留进程"))).toBe(false);
  });

  it("#99 预期停机的 Worker 退出不终止 Job（受控终止已覆盖；超时强杀亦不误触发）", async () => {
    const jobTerminator = vi.fn(async () => true);
    const b = bench(true, 10, { jobName: "kanban-clihost-test", jobTerminator });
    const disposed = b.client.dispose();
    b.proc.emitExit(0);
    await disposed;
    expect(jobTerminator).not.toHaveBeenCalled();
  });

  it("#99 未绑 Job（注入 fork 且未给 jobName）的意外退出不调用终止器", async () => {
    const jobTerminator = vi.fn(async () => true);
    const b = bench(true, undefined, { jobTerminator });
    b.proc.emitExit(1);
    await new Promise((r) => setTimeout(r, 20));
    expect(jobTerminator).not.toHaveBeenCalled();
  });
});

describe("CliHostClient Worker 失联与代次（#100 / ID02）", () => {
  /** 多代次工作台：fork 按序返回 procs 里的替身（不足时补新替身）；收集 onWorkerExit / onWorkerStart / onWorkerLog 调用 */
  function multiBench(extra: { fullDisposeWaitMs?: number } = {}) {
    const procs: FakeProc[] = [];
    const exits: Array<{ code: number; signal: string | null }> = [];
    const starts: number[] = [];
    const workerLogs: string[] = [];
    const client = new CliHostClient({
      workerPath: "unused-with-fake-fork",
      dataDir: "unused",
      ...(extra.fullDisposeWaitMs !== undefined ? { fullDisposeWaitMs: extra.fullDisposeWaitMs } : {}),
      fork: () => {
        const proc = new FakeProc();
        procs.push(proc);
        return proc;
      },
      onWorkerExit: (info) => exits.push({ code: info.code, signal: info.signal ?? null }),
      onWorkerStart: (generation) => {
        starts.push(generation);
      },
      onWorkerLog: (_kind, detail) => workerLogs.push(detail),
    });
    return { client, procs, exits, starts, workerLogs, proc: () => procs.at(-1)! };
  }

  /** 替身 worker 应答一条命令（按 posted 的最后一条回 ok） */
  function replyOk(proc: FakeProc, result: unknown = undefined): void {
    const posted = proc.posted.at(-1) as { id: number };
    proc.emitWorkerMessage({ id: posted.id, ok: true, result });
  }

  it("意外退出通知 Main（onWorkerExit 带退出码 / 信号），且先于在途命令的 reject；预期停机不通知", async () => {
    const b = multiBench();
    const exitsSeenAtReject: number[] = [];
    const pending = b.client.readHistory("s1").catch(() => {
      exitsSeenAtReject.push(b.exits.length);
      return null;
    });
    b.proc().emitExit(1, null);
    await pending;
    expect(b.exits).toEqual([{ code: 1, signal: null }]);
    expect(exitsSeenAtReject).toEqual([1]); // Main 已先于命令 reject 得知失联（可先把受影响会话置断开，再让编排处理回执丢失）

    const b2 = multiBench({ fullDisposeWaitMs: 10 });
    await b2.client.dispose();
    b2.proc().emitExit(0);
    expect(b2.exits).toEqual([]);
  });

  it("非停机期以 code=0 退出同样触发失联处理：调 onWorkerExit、记 worker-exit、受影响会话经 worker-loss 置 disconnected", () => {
    const db = openDatabase(":memory:");
    const sessions = new SessionStore(db);
    sessions.insert({ id: "s-run", kind: "structured", cli: "pi", nativeSessionId: "s-run", projectId: null, title: "t1", cwd: "C:\\repo", permMode: "auto", lastActiveAt: null, archivedAt: null, status: "running" });
    sessions.insert({ id: "s-wait", kind: "structured", cli: "pi", nativeSessionId: "s-wait", projectId: null, title: "t2", cwd: "C:\\repo", permMode: "auto", lastActiveAt: null, archivedAt: null, status: "waiting" });
    const notifications: SessionEventWire[] = [];
    const onWorkerLoss = createWorkerLossHandler({
      sessions,
      notify: (ev) => notifications.push(ev),
      isSupportedCli: (cli) => cli === "pi",
    });
    const proc = new FakeProc();
    const exits: Array<{ code: number; signal: string | null; generation: number }> = [];
    const logs: Array<[string, string]> = [];
    new CliHostClient({
      workerPath: "unused-with-fake-fork",
      dataDir: "unused",
      fork: () => proc,
      log: (kind, detail) => logs.push([kind, detail]),
      onWorkerExit: (info) => {
        exits.push(info);
        onWorkerLoss(info);
      },
    });
    proc.emitExit(0, null);
    expect(exits).toEqual([{ code: 0, signal: null, generation: 1 }]);
    expect(logs.some(([k, d]) => k === "worker-exit" && d.includes("code=0"))).toBe(true);
    expect(sessions.get("s-run")?.status).toBe("disconnected");
    expect(sessions.get("s-wait")?.status).toBe("disconnected");
    expect(notifications.map((n) => [n.type, n.sessionId])).toEqual([
      ["disconnected", "s-run"],
      ["disconnected", "s-wait"],
    ]);
    db.close();
  });

  it("失联后旧代次迟到的消息一律丢弃：事件不进订阅者、日志不进 onWorkerLog（失联前的消息照常）", () => {
    const b = multiBench();
    const events: unknown[] = [];
    b.client.subscribe((e) => events.push(e));
    // 失联前：事件与日志照常送达
    b.proc().emitWorkerMessage({ event: { type: "session_status", sessionId: "s1", seq: 1, at: "x", status: "idle" } });
    b.proc().emitWorkerMessage({ log: { kind: "stderr", detail: "before exit" } });
    b.proc().emitExit(1);
    // 迟到：杀之前已排队的增量 / 审批请求 / 日志
    b.proc().emitWorkerMessage({ event: { type: "message_delta", sessionId: "s1", seq: 9, at: "x", itemId: "m", partId: "text", delta: "late" } });
    b.proc().emitWorkerMessage({ event: { type: "approval_requested", sessionId: "s1", seq: 10, at: "x", requestId: "r", itemId: "t", command: "c", suggestions: [] } });
    b.proc().emitWorkerMessage({ log: { kind: "stderr", detail: "late log" } });
    expect(events).toEqual([{ type: "session_status", sessionId: "s1", seq: 1, at: "x", status: "idle" }]);
    expect(b.workerLogs).toEqual(["before exit"]);
  });

  it("失效 Worker 迟到的 Skill 观察不进证据链：已登记会话（登记守卫会放行）在 Worker 失联后发来的 verified 观察经代次守卫丢弃——不进 tracker、不转发 renderer", () => {
    const b = multiBench();
    const db = openDatabase(":memory:");
    const sessions = new SessionStore(db);
    sessions.insert({ id: "s-reg", kind: "structured", cli: "codex", nativeSessionId: null, projectId: null, title: "t", cwd: "C:\\repo", permMode: "auto", lastActiveAt: null, archivedAt: null });
    const engine = new TrackerEngine(db);
    engine.restore();
    const forwarded: AdapterEvent[] = [];
    b.client.subscribe(createAdapterEventHandler({ sessions, engine, send: (e) => forwarded.push(e) }));
    const observation = (eventId: string): AdapterEvent => ({
      eventId,
      kind: "skill",
      sessionId: "s-reg",
      cli: "codex",
      skill: "design-feature",
      stage: null,
      requirementId: null,
      occurredAt: "2026-12-02T10:00:00.000Z",
      receivedAt: "2026-12-02T10:00:00.000Z",
      seq: 1,
      evidenceLevel: "verified",
      source: "hook-test",
    });
    // 失联前：已登记会话的观察照常进证据链并转发
    b.proc().emitWorkerMessage({ event: observation("sk-before") });
    expect(engine.store.snapshotTables().stageEventCount).toBe(1);
    b.proc().emitExit(1);
    // 迟到：杀之前已排队的 Skill 观察（Worker 已死，这个回合不可能再被确认）
    b.proc().emitWorkerMessage({ event: observation("sk-late") });
    expect(engine.store.snapshotTables().stageEventCount).toBe(1); // 不进证据链
    expect(forwarded.map((e) => (e as { eventId: string }).eventId)).toEqual(["sk-before"]);
    db.close();
  });

  it("失效 Worker 迟到的 ChatEvent 与未登记会话的 ChatEvent 均被拦截（代次守卫 + 登记守卫）", () => {
    const b = multiBench();
    const db = openDatabase(":memory:");
    const sessions = new SessionStore(db);
    sessions.insert({ id: "s-reg", kind: "structured", cli: "pi", nativeSessionId: "s-reg", projectId: null, title: "t", cwd: "C:\\repo", permMode: "auto", lastActiveAt: null, archivedAt: null });
    const engine = new TrackerEngine(db);
    engine.restore();
    const forwarded: AdapterEvent[] = [];
    b.client.subscribe(createAdapterEventHandler({ sessions, engine, send: (e) => forwarded.push(e) }));
    // 在线时：未登记会话的 ChatEvent 被登记守卫丢弃
    b.proc().emitWorkerMessage({ event: { type: "message_delta", sessionId: "s-ghost", seq: 1, at: "2026-12-02T10:00:00.000Z", itemId: "m0", partId: "text", delta: "ghost" } });
    expect(forwarded).toEqual([]);
    // 在线时：已登记会话的 ChatEvent 正常转发并落库
    b.proc().emitWorkerMessage({ event: { type: "session_status", sessionId: "s-reg", seq: 1, at: "2026-12-02T10:00:01.000Z", status: "running" } });
    expect(forwarded).toHaveLength(1);
    expect(sessions.get("s-reg")?.status).toBe("running");
    // 失联后：已登记会话迟到的 ChatEvent 被代次守卫丢弃（不转发、不改状态）
    b.proc().emitExit(1);
    b.proc().emitWorkerMessage({ event: { type: "message_delta", sessionId: "s-reg", seq: 2, at: "2026-12-02T10:00:02.000Z", itemId: "m1", partId: "text", delta: "late" } });
    b.proc().emitWorkerMessage({ event: { type: "session_status", sessionId: "s-reg", seq: 3, at: "2026-12-02T10:00:03.000Z", status: "idle" } });
    expect(forwarded).toHaveLength(1);
    expect(sessions.get("s-reg")?.status).toBe("running");
    db.close();
  });

  it("失联后下一条命令按需重建 Worker（新代次）：先等 onWorkerStart（Main 借此重新收养会话）再投递命令；命令发到新进程，旧进程不再被写入", async () => {
    const b = multiBench();
    const old = b.proc();
    old.emitExit(1);
    const postedToOld = old.posted.length;

    const p = b.client.readHistory("s1");
    await vi.waitFor(() => expect(b.procs).toHaveLength(2));
    await vi.waitFor(() => expect(b.starts).toEqual([2]));
    // 重建后才投递：命令在新进程上，旧进程没有新报文
    const fresh = b.proc();
    expect(fresh).not.toBe(old);
    expect(old.posted).toHaveLength(postedToOld);
    await vi.waitFor(() => expect(fresh.posted).toHaveLength(1));
    replyOk(fresh, []);
    await expect(p).resolves.toEqual([]);
  });

  it("重建后旧代次再发来消息（事件 / 响应）：仍丢弃，不串代；新代次的事件正常送达", async () => {
    const b = multiBench();
    const events: unknown[] = [];
    b.client.subscribe((e) => events.push(e));
    const old = b.proc();
    old.emitExit(1);
    const p = b.client.readHistory("s1");
    await vi.waitFor(() => expect(b.proc().posted).toHaveLength(1));
    old.emitWorkerMessage({ event: { type: "session_status", sessionId: "s1", seq: 1, at: "x", status: "idle" } });
    const posted = b.proc().posted.at(-1) as { id: number };
    b.proc().emitWorkerMessage({ id: posted.id, ok: true, result: [] });
    await expect(p).resolves.toEqual([]);
    b.proc().emitWorkerMessage({ event: { type: "session_status", sessionId: "s1", seq: 2, at: "x", status: "idle" } });
    expect(events).toEqual([{ type: "session_status", sessionId: "s1", seq: 2, at: "x", status: "idle" }]);
  });

  it("失联后 dispose() 立即返回：不向已死进程投递停机报文、不空等超时（退出序列不挂起）", async () => {
    const b = multiBench({ fullDisposeWaitMs: 60_000 }); // 若空等会超时失败
    b.proc().emitExit(1);
    const started = Date.now();
    await b.client.dispose();
    expect(Date.now() - started).toBeLessThan(2_000);
    expect(b.proc().posted.some((m) => (m as { shutdown?: unknown }).shutdown !== undefined)).toBe(false);
    expect(b.procs).toHaveLength(1); // 退出序列不触发重建
  });

  it("应用退出中（全量 dispose 之后）不再重建 Worker：命令立即以「已退出」拒绝", async () => {
    const b = multiBench({ fullDisposeWaitMs: 10 });
    await b.client.dispose();
    await expect(b.client.readHistory("s1")).rejects.toThrow(/已退出/);
    expect(b.procs).toHaveLength(1);
  });

  it("重建过程中新 Worker 又退出：在途命令被拒绝（不悬挂），onWorkerExit 再次通知", async () => {
    const b = multiBench();
    b.proc().emitExit(1);
    const p = b.client.readHistory("s1");
    const rejection = expect(p).rejects.toThrow(/已退出/);
    await vi.waitFor(() => expect(b.procs).toHaveLength(2));
    b.proc().emitExit(1);
    await rejection;
    expect(b.exits).toEqual([
      { code: 1, signal: null },
      { code: 1, signal: null },
    ]);
  });

  it("Worker 失联导致的拒绝不是 AdapterError（回执不可信，与 adapter 明确拒绝区分开）", async () => {
    const b = multiBench();
    const p = b.client.sendTurn({ sessionId: "s1", text: "x" });
    const rejection = p.catch((err: unknown) => err);
    b.proc().emitExit(1);
    const err = await rejection;
    expect(err).toBeInstanceOf(Error);
    expect(err).not.toBeInstanceOf(AdapterError);
  });
});

describe("失联后的退出序列（#100：Worker 被硬杀后应用常规退出不挂起）", () => {
  it("会话已由失联处理置断开 → 退出序列不向已死 Worker 发命令、不重建 Worker、不空等；有限等待上限设得很大也能立即完成", async () => {
    const procs: FakeProc[] = [];
    const client = new CliHostClient({
      workerPath: "unused-with-fake-fork",
      dataDir: "unused",
      fullDisposeWaitMs: 60_000, // 若空等 / 重建会超时失败
      fork: () => {
        const proc = new FakeProc();
        procs.push(proc);
        return proc;
      },
    });
    const sessions = new SessionStore(openDatabase(":memory:"));
    sessions.insert({ id: "s-1", kind: "structured", cli: "pi", nativeSessionId: "s-1", projectId: null, title: "t", cwd: "C:\\repo", permMode: "auto", lastActiveAt: null, archivedAt: null, status: "disconnected" });
    procs[0].emitExit(1); // Worker 失联；失联处理（worker-loss）已把会话置断开
    const postedBefore = procs[0].posted.length;
    const procsSeam = createAdapterSessionProcesses(client, { spawn: () => ({ ok: true, label: "x", shell: "x", cwd: "x" }), write: () => ({ ok: true }), kill: () => undefined, killAll: () => undefined });
    const shutdown = createShutdownOrchestrator({ procs: procsSeam, sessions, graceMs: 60_000, notifyShutdown: () => undefined, sleep: (ms) => new Promise((r) => setTimeout(r, ms)) });
    const started = Date.now();
    await shutdown.begin("test-quit");
    expect(Date.now() - started).toBeLessThan(2_000);
    expect(procs).toHaveLength(1); // 退出序列不触发重建
    expect(procs[0].posted).toHaveLength(postedBefore); // 没有任何命令发向已死 Worker
  });
});

describe("重建等待 Job 残留终止（#100：新 Worker 不得被同名的 Job 终止误杀）", () => {
  it("意外退出后 Job 终止器尚未完成时到达的命令：先等终止器完成再 fork 新 Worker（终止器完成前不重建）", async () => {
    const procs: FakeProc[] = [];
    let releaseTerminate!: () => void;
    const jobTerminator = vi.fn(
      (_jobName: string) =>
        new Promise<boolean>((resolve) => {
          releaseTerminate = () => resolve(true);
        }),
    );
    const client = new CliHostClient({
      workerPath: "unused-with-fake-fork",
      dataDir: "unused",
      jobName: "kanban-clihost-test",
      jobTerminator,
      fork: () => {
        const proc = new FakeProc();
        procs.push(proc);
        return proc;
      },
    });
    procs[0].emitExit(1); // Worker 意外退出 → Job 残留终止器（在途）+ 在途命令被拒
    const p = client.readHistory("s1");
    await vi.waitFor(() => expect(jobTerminator).toHaveBeenCalledTimes(1));
    await new Promise((r) => setTimeout(r, 30));
    expect(procs).toHaveLength(1); // 终止器未完成：不 fork（否则新 Worker 会进入同名 Job 被一并终止）
    releaseTerminate();
    await vi.waitFor(() => expect(procs).toHaveLength(2));
    await vi.waitFor(() => expect(procs[1].posted).toHaveLength(1));
    procs[1].emitWorkerMessage({ id: (procs[1].posted[0] as { id: number }).id, ok: true, result: [] });
    await expect(p).resolves.toEqual([]);
  });
});

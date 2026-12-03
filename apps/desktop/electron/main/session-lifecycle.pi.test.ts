// 用途：Pi 会话三种时序的集成测试（#100 / ID01 / ID02；A 类「经真实生命周期、SQLite、事件回流」）——
// 真 SessionStore（SQLite）+ 真 createSessionLifecycle + 真事件泵 + 真 CliHostClient（注入 fork 替身）+ 真 CliHost + 真 PiAdapter（真实 SDK）
// + 进程内测试网关。Worker 由桥接替身承载：worker→main 的消息经桥转发，可随时「硬杀」（停止转发并触发 exit），
// 用来精确落在「首条尚未写入」「首条已写入但回执丢失」「已收到回执后 Worker 退出」三种时序的边界上。不碰真实模型。
import { mkdirSync, mkdtempSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

// node 测试环境无 Electron 运行时：桩掉 utilityProcess（worker 一律经 fork 注入替身）
vi.mock("electron", () => ({
  utilityProcess: {
    fork: (): never => {
      throw new Error("测试必须注入 fork 替身");
    },
  },
}));

import type { AdapterEvent, ChatEvent, IpcRequest, IpcResult, SessionEventWire } from "@kanban/ipc-schema";
import { TrackerEngine } from "@kanban/tracker";
import { CliHost, createDesktopAdapterFactory, createPortHandler, findPiSessionFile, resolvePiPaths, type HostCommand, type ParentPortLike } from "@kanban/cli-host";
import { DEFAULT_MODEL_ID, hangUntilReleased, scriptSequence, startTestGateway, textStream, usableModelEntry, type ChatScript, type TestGateway } from "@kanban/cli-host/testing";
import { CliHostClient, type UtilityProcessLike } from "./cli-host-client";
import { createAdapterEventHandler } from "./adapter-events";
import { openDatabase, type SqliteDb } from "./db";
import { handleIpc, type IpcDeps } from "./ipc";
import { ProjectStore } from "./project-store";
import { SessionStore } from "./session-store";
import type { PtyHost } from "./pty-host";
import { createHostedSessionProcesses, createSessionLifecycle, type SessionLifecycle } from "./session-lifecycle";
import { createWorkerLossHandler } from "./worker-loss";
import { rmTmpDir } from "../../tests/rm-tmp-dir";

const SAVED_ENV_KEYS = ["KANBAN_TEST_GATEWAY_URL", "KANBAN_DISABLE_CODEX", "KANBAN_DISABLE_CLAUDE", "KANBAN_DISABLE_OPENCODE"] as const;
const savedEnv = Object.fromEntries(SAVED_ENV_KEYS.map((k) => [k, process.env[k]]));
const roots: string[] = [];
const dbs: SqliteDb[] = [];
const gateways: TestGateway[] = [];

afterEach(async () => {
  for (const db of dbs.splice(0)) db.close();
  await Promise.all(gateways.splice(0).map((g) => g.close()));
  for (const root of roots.splice(0)) rmTmpDir(root);
  for (const k of SAVED_ENV_KEYS) {
    if (savedEnv[k] === undefined) delete process.env[k];
    else process.env[k] = savedEnv[k];
  }
});

/** 桥接替身进程：client.postMessage → worker 侧 port 监听器；worker postMessage → client 的 message 监听器；exit 由测试触发 */
class WorkerProc implements UtilityProcessLike {
  readonly posted: unknown[] = [];
  private readonly messageListeners: Array<(msg: unknown) => void> = [];
  private readonly exitListeners: Array<(code: number, signal?: string | null) => void> = [];
  private readonly portListeners = new Set<(e: { data: unknown }) => void>();
  readonly pid = 7000 + Math.floor(Math.random() * 1000);
  postMessage(message: unknown): void {
    this.posted.push(message);
    for (const l of this.portListeners) l({ data: message });
  }
  on(event: "message" | "exit" | "spawn", listener: (...args: never[]) => void): void {
    if (event === "message") this.messageListeners.push(listener as unknown as (msg: unknown) => void);
    else if (event === "exit") this.exitListeners.push(listener as unknown as (code: number, signal?: string | null) => void);
  }
  kill(): void {}
  /** worker→main 方向回发 */
  postToMain(msg: unknown): void {
    for (const l of this.messageListeners) l(msg);
  }
  emitExit(code: number): void {
    for (const l of this.exitListeners) l(code, null);
  }
  /** worker 侧端口视图（createPortHandler 注册目标） */
  asPort(): ParentPortLike {
    return {
      on: (_event, listener) => {
        this.portListeners.add(listener);
      },
      postMessage: (msg) => this.postToMain(msg),
    };
  }
  /** Main 发到这个 Worker 的命令种类 */
  kinds(): string[] {
    return this.posted.map((m) => (m as { cmd?: HostCommand }).cmd?.kind ?? "(shutdown)");
  }
}

/** 一代 Worker：真实 CliHost + 真实 Pi 适配器（真实 SDK，动态加载），经桥接替身接到 Main 的 CliHostClient */
class PiWorker {
  readonly proc = new WorkerProc();
  private alive = true;
  constructor(dataDir: string) {
    const host = new CliHost(createDesktopAdapterFactory({ cacheDir: dataDir }));
    host.subscribe((event) => this.deliver({ event }));
    createPortHandler(host, this.proc.asPort());
  }
  private deliver(msg: unknown): void {
    if (this.alive) this.proc.postToMain(msg);
  }
  /** 硬杀：worker→main 的消息就此停止（在途回执丢失），Main 观察到意外退出 */
  kill(): void {
    this.alive = false;
    this.proc.emitExit(1);
  }
}

/** PTY 宿主替身（本套不触终端，只补齐 IpcDeps 形状） */
const PTY_STUB: PtyHost = {
  spawn: () => ({ ok: true as const, label: "pwsh", shell: "pwsh.exe", cwd: "C:\\" }),
  write: () => ({ ok: true as const }),
  resize: () => undefined,
  kill: () => undefined,
  isRunning: () => false,
  killAll: () => undefined,
};

/** 一套整机接线（Main 侧全部真实装配，仅 Worker 进程用桥接替身） */
async function makeRig(chat: ChatScript, options: { gatewayUrl?: string } = {}) {
  const root = mkdtempSync(join(tmpdir(), "kb-pi-lifecycle-"));
  roots.push(root);
  const dataDir = join(root, "userData");
  const cwd = join(root, "repo");
  mkdirSync(dataDir);
  mkdirSync(cwd);
  const db = openDatabase(join(root, "kanban.db"));
  dbs.push(db);
  db.prepare("INSERT INTO projects (id, name, canonical_path, status, created_at) VALUES ('p-1', 'p-1', ?, 'ok', '2026-12-02T00:00:00.000Z')").run(cwd);
  const sessions = new SessionStore(db);
  const engine = new TrackerEngine(db);
  engine.restore();

  const gw = await startTestGateway({ catalog: [usableModelEntry()], chat });
  gateways.push(gw);
  // 三原生 CLI 回落 Fake（工厂预热不触真实 exe 探测）；网关地址经 env 交给 Worker 侧工厂
  process.env.KANBAN_DISABLE_CODEX = "1";
  process.env.KANBAN_DISABLE_CLAUDE = "1";
  process.env.KANBAN_DISABLE_OPENCODE = "1";
  process.env.KANBAN_TEST_GATEWAY_URL = options.gatewayUrl ?? gw.baseUrl;

  const workers: PiWorker[] = [];
  const forwarded: AdapterEvent[] = [];
  const notifications: SessionEventWire[] = [];
  const pump = createAdapterEventHandler({ sessions, engine, send: (e) => forwarded.push(e) });
  let lifecycle: SessionLifecycle;
  const handleLoss = createWorkerLossHandler({ sessions, notify: (e) => notifications.push(e) });
  const client = new CliHostClient({
    workerPath: "unused-with-fake-fork",
    dataDir,
    fork: () => {
      const worker = new PiWorker(dataDir);
      workers.push(worker);
      return worker.proc;
    },
    onWorkerExit: (info) => {
      handleLoss({ code: info.code, signal: info.signal });
    },
    onWorkerStart: () => lifecycle.adoptRestored(), // 与生产装配一致：重建后把未归档会话重新收养为断开态
  });
  client.subscribe(pump);
  lifecycle = createSessionLifecycle({ sessions, procs: createHostedSessionProcesses(client, PTY_STUB, dataDir) });
  // 真实 IPC 路由（需求关联由 session:create handler 在创建成功后原子落 link，不经 lifecycle）
  const projects = new ProjectStore(db);
  const deps: IpcDeps = {
    adapter: client,
    pty: PTY_STUB,
    projects,
    sessions,
    lifecycle,
    engine,
    pickDirectory: async () => null,
    getCurrentProjectId: () => "p-1",
    setCurrentProjectId: () => undefined,
  };

  const sessionsDir = resolvePiPaths(dataDir).sessionsDir;
  return {
    sessions,
    gw,
    client,
    lifecycle,
    workers,
    forwarded,
    notifications,
    cwd,
    ipc: (req: IpcRequest): Promise<IpcResult> => handleIpc(deps, req),
    chatRequests: () => gw.requests().filter((r) => r.path === "/v1/chat/completions").length,
    /** 会话目录里已落盘的文件（Pi 在首条用户消息落盘时才创建文件） */
    sessionFiles: () => {
      try {
        return readdirSync(sessionsDir).filter((n) => n.endsWith(".jsonl"));
      } catch {
        return [];
      }
    },
    historyFileOf: (nativeSessionId: string) => findPiSessionFile(sessionsDir, nativeSessionId),
  };
}

/** 轮询等待条件成立 */
async function waitFor<T>(probe: () => T | undefined | false, what: string, timeoutMs = 30_000): Promise<T> {
  const start = Date.now();
  for (;;) {
    const value = probe();
    if (value !== undefined && value !== false) return value;
    if (Date.now() - start > timeoutMs) throw new Error(`等待超时（${timeoutMs}ms）：${what}`);
    await new Promise((r) => setTimeout(r, 25));
  }
}

const createInput = (cwd: string) => ({ cli: "pi" as const, cwd, projectId: "p-1", model: DEFAULT_MODEL_ID, firstMessage: "你好，首条消息" });

describe("Pi 会话三种时序（#100 / ID01、ID02；真实生命周期 + SQLite + 事件回流 + 真实 SDK）", () => {
  it("① 首条尚未写入：网关不可用时创建即失败——无落库、无会话文件、无事件转发（草稿由渲染端保留，可继续编辑）", async () => {
    // 没有任何服务在听的回环端口 = 网关未运行
    const rig = await makeRig(textStream(["不应到达"]), { gatewayUrl: "http://127.0.0.1:1" });
    // #101：网关未运行是可区分的来源状态（E_GATEWAY_UNREACHABLE），不再是笼统的 E_INTERNAL
    await expect(rig.lifecycle.createStructuredSession(createInput(rig.cwd))).rejects.toMatchObject({ code: "E_GATEWAY_UNREACHABLE", message: expect.stringContaining("不可达") });
    expect(rig.sessions.list()).toEqual([]);
    expect(rig.sessionFiles()).toEqual([]);
    expect(rig.forwarded).toEqual([]);
    expect(rig.chatRequests()).toBe(0);
  }, 60_000);

  it("② 首条已写入但回执丢失：Worker 在登记后、IPC 响应前死亡——会话行保留并置断开、历史可按登记身份读回、不重跑", async () => {
    // 首个对话请求挂起不放：回合停在流式阶段，直到测试硬杀 Worker
    const rig = await makeRig(hangUntilReleased(["开始"]));
    const creating = rig.lifecycle.createStructuredSession(createInput(rig.cwd));
    // 等 Pi 把首条用户消息落盘（会话文件出现 = 已落盘；此刻 sendTurn 的回执尚未回到 Main——回合还挂着）
    await waitFor(() => rig.sessionFiles().length === 1, "首条消息落盘");
    expect(rig.sessions.list()).toHaveLength(1); // 已登记（登记先于发送生效）
    const registered = rig.sessions.list()[0];

    rig.workers[0].kill(); // 回执在途丢失

    const result = await creating;
    expect(result).toMatchObject({ ok: true, sessionId: registered.id }); // 不回滚：登记的身份就是恢复入口
    expect(rig.sessions.get(registered.id)).toMatchObject({ id: registered.id, cli: "pi", nativeSessionId: registered.nativeSessionId, status: "disconnected" });
    expect(rig.workers[0].proc.kinds().filter((k) => k === "sendTurn")).toHaveLength(1); // 恰发送一次，不重跑
    // 失联处理已通知 renderer（恢复入口）；Main 在 reject 之前完成置断开
    expect(rig.notifications).toEqual([expect.objectContaining({ type: "disconnected", sessionId: registered.id })]);
    // 首条落盘后、被杀前最多发出过一次模型请求（本次可能还没来得及发出）
    const requestsAtLoss = rig.chatRequests();
    expect(requestsAtLoss).toBeLessThanOrEqual(1);

    // 历史可读回：readHistory 触发 Worker 按需重建 → 会话重新收养为断开态 → 按已登记身份只读读回已落盘的首条回合
    const history = await rig.client.readHistory(registered.id);
    expect(rig.workers).toHaveLength(2);
    expect(history[0]).toMatchObject({ type: "turn_started", sessionId: registered.id });
    expect(history.some((e) => e.type === "turn_interrupted")).toBe(true); // 首个回合未完成（运行时在流式阶段被杀）
    expect(rig.historyFileOf(registered.nativeSessionId!)).not.toBeNull();
    // 不重跑：重建 + 重新收养 + 读回历史都没有产生新的发送或模型请求；新 Worker 上也没有 sendTurn
    expect(rig.chatRequests()).toBe(requestsAtLoss);
    expect(rig.workers[1].proc.kinds()).not.toContain("sendTurn");
    expect(rig.workers[1].proc.kinds()).toContain("adoptSession"); // 以断开态重新收养 = 恢复入口
  }, 90_000);

  it("③ 已收到回执后 Worker 退出：两条受影响会话都退出运行并得到恢复入口；不自动重发；恢复后由用户显式续聊", async () => {
    // 第 1、2 个对话请求挂起（两条会话同时在跑），之后的请求回正常文本
    const rig = await makeRig(scriptSequence([hangUntilReleased(["开始"]), hangUntilReleased(["开始"]), textStream(["恢复后的回答"])]));
    const a = await rig.lifecycle.createStructuredSession(createInput(rig.cwd));
    const b = await rig.lifecycle.createStructuredSession({ ...createInput(rig.cwd), firstMessage: "另一条会话的首条" });
    expect(a.ok && b.ok).toBe(true);
    if (!a.ok || !b.ok) return;
    // 两条会话都在流式阶段（已登记、回执已到、回合在跑）
    await waitFor(() => rig.chatRequests() === 2 && rig.forwarded.some((e) => "type" in e && e.type === "message_delta"), "两条会话进入流式阶段");
    expect(rig.sessions.get(a.sessionId)?.status).toBe("running");
    expect(rig.sessions.get(b.sessionId)?.status).toBe("running");

    rig.workers[0].kill();

    expect(rig.sessions.get(a.sessionId)?.status).toBe("disconnected");
    expect(rig.sessions.get(b.sessionId)?.status).toBe("disconnected");
    expect(rig.notifications.filter((n) => n.type === "disconnected").map((n) => n.sessionId).sort()).toEqual([a.sessionId, b.sessionId].sort());
    // 不自动重发：没有任何新命令发向（已死的）Worker，也没有自动重建；对话请求仍是那两条
    await new Promise((r) => setTimeout(r, 300));
    expect(rig.workers).toHaveLength(1);
    expect(rig.workers[0].proc.kinds().filter((k) => k === "sendTurn")).toHaveLength(2);
    expect(rig.chatRequests()).toBe(2);
    // 已落盘内容不受影响
    expect(rig.sessionFiles()).toHaveLength(2);

    // 恢复走已有入口：读回历史 → resume 续接 → 用户显式再发一条（只有这一条产生新的对话请求）
    const historyA = await rig.client.readHistory(a.sessionId);
    expect(historyA.some((e) => e.type === "turn_interrupted")).toBe(true);
    await rig.client.resume(a.sessionId);
    const settled = await waitFor(() => {
      const last = rig.forwarded.filter((e): e is ChatEvent => "type" in e && e.sessionId === a.sessionId).at(-1);
      return last?.type === "session_status" && last.status === "idle" ? last : false;
    }, "恢复后回到空闲");
    expect(settled).toBeDefined();
    expect(rig.chatRequests()).toBe(2); // 恢复本身不发消息
    await rig.client.sendTurn({ sessionId: a.sessionId, text: "恢复后继续" });
    await waitFor(() => rig.chatRequests() === 3, "用户显式发送产生一次新请求");
    await waitFor(() => rig.sessions.get(a.sessionId)?.status === "idle", "续聊回合结束");
    // 另一条会话保持断开（各自独立的恢复入口），没有被顺带恢复
    expect(rig.sessions.get(b.sessionId)?.status).toBe("disconnected");
  }, 120_000);
});

describe("需求卡入口创建 Pi 会话（AC1：真实回读会话列表与需求关联）", () => {
  it("经现有 session:create（携带 requirementId）创建：会话行（应用会话 id / 项目 / Pi 会话身份）与需求关联一一对应；首条回执丢失但已落盘时同样成立", async () => {
    const rig = await makeRig(hangUntilReleased(["开始"]));
    // 需求经看板通道真实落库
    const created = await rig.ipc({ channel: "kanban:create", projectId: "p-1", title: "调研 Pi 会话恢复" });
    expect(created.ok).toBe(true);
    if (!created.ok || !created.requirementId) return;
    const requirementId = created.requirementId;

    // 需求卡入口 = 现有草稿提交接口（session:create + requirementId + firstMessage）
    const creating = rig.ipc({ channel: "session:create", cli: "pi", cwd: rig.cwd, projectId: "p-1", requirementId, model: DEFAULT_MODEL_ID, permMode: "ask", firstMessage: "首条" });
    await waitFor(() => rig.sessionFiles().length === 1, "首条消息落盘");
    rig.workers[0].kill(); // 首条回执丢失（已落盘）

    const r = await creating;
    expect(r).toMatchObject({ ok: true, sessionId: expect.any(String), cli: "pi", linked: true });
    if (!r.ok) return;
    // 回读会话列表：应用会话 id / 项目 / Pi 会话身份一一对应；断开态 = 恢复入口
    const rows = rig.sessions.list("p-1");
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ id: r.sessionId, projectId: "p-1", cli: "pi", status: "disconnected" });
    expect(rows[0].nativeSessionId).toBeTruthy();
    expect(rig.historyFileOf(rows[0].nativeSessionId!)).not.toBeNull(); // 登记的 Pi 会话身份对应专用历史文件
    // 回读需求关联：这条会话只关联这个需求，看板反查映射也只含它
    const board = await rig.ipc({ channel: "kanban:list", projectId: "p-1" });
    expect(board.ok).toBe(true);
    if (board.ok) {
      expect(board.requirements?.map((x) => x.id)).toEqual([requirementId]);
      expect(board.sessionToReq).toEqual({ [String(r.sessionId)]: requirementId });
    }
    expect(rig.chatRequests()).toBeLessThanOrEqual(1); // 不重跑
  }, 90_000);
});

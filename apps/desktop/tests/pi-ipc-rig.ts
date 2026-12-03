// 用途：Pi 聊天 IPC 的 Main 侧全真装配（测试夹具，#102 起）—— 真 SessionStore（SQLite）+ 真 createSessionLifecycle + 真事件泵 + 真 CliHostClient（注入 fork 替身）
// + 真 CliHost + 真 PiAdapter（真实 SDK，动态加载）+ 进程内测试网关。Worker 由桥接替身承载，可随时「硬杀」。
// 供「经真实生命周期 / SQLite / 事件回流 / 聊天 IPC 处理器」的 A 类集成测试使用；测试文件须自行 vi.mock("electron") 并在 afterEach 调 cleanupPiIpcRigs()。
import { mkdirSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AdapterEvent, ChatEvent, IpcRequest, IpcResult, SessionEventWire } from "@kanban/ipc-schema";
import { TrackerEngine } from "@kanban/tracker";
import { CliHost, createDesktopAdapterFactory, createPortHandler, isActiveStructuredCli, type HostCommand, type ParentPortLike } from "@kanban/cli-host";
import { startTestGateway, usableModelEntry, type ChatScript, type TestGateway } from "@kanban/cli-host/testing";
import { CliHostClient, type UtilityProcessLike } from "../electron/main/cli-host-client";
import { createAdapterEventHandler } from "../electron/main/adapter-events";
import { openDatabase, type SqliteDb } from "../electron/main/db";
import { handleIpc, type IpcDeps } from "../electron/main/ipc";
import { ProjectStore } from "../electron/main/project-store";
import { SessionStore } from "../electron/main/session-store";
import type { PtyHost } from "../electron/main/pty-host";
import { createHostedSessionProcesses, createSessionLifecycle, type SessionLifecycle } from "../electron/main/session-lifecycle";
import { createWorkerLossHandler } from "../electron/main/worker-loss";
import { rmTmpDir } from "./rm-tmp-dir";

/** 桥接替身进程：client.postMessage → worker 侧 port 监听器；worker postMessage → client 的 message 监听器；exit 由测试触发 */
export class WorkerProc implements UtilityProcessLike {
  /** Main 发到这个 Worker 的报文（client→worker：{id,cmd} 命令、{shutdown} 停机等） */
  readonly posted: unknown[] = [];
  /** Worker 回给 Main 的报文（worker→main：{id,ok,result} 命令结果、{event} 事件、{log} 日志） */
  readonly replies: unknown[] = [];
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
    this.replies.push(msg);
    for (const l of this.messageListeners) l(msg);
  }
  emitExit(code: number): void {
    for (const l of this.exitListeners) l(code, null);
  }
  /** worker 侧端口视图（createPortHandler 注册目标；port.postMessage 即 worker→main 回发） */
  asPort(): ParentPortLike {
    return {
      on: (_event, listener) => {
        this.portListeners.add(listener);
      },
      postMessage: (msg) => this.postToMain(msg),
    };
  }
  /** Main 发到这个 Worker 的命令种类（按序；非命令报文按形状标注） */
  kinds(): string[] {
    return this.posted.map((m) => {
      const msg = m as { cmd?: HostCommand; shutdown?: unknown };
      return msg?.cmd?.kind ?? (msg?.shutdown ? "(shutdown)" : "(other)");
    });
  }
}

/** 一代 Worker：真实 CliHost + 真实 Pi 适配器（真实 SDK，动态加载），经桥接替身接到 Main 的 CliHostClient */
export class PiWorker {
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

/** PTY 宿主替身（不触终端，只补齐 IpcDeps 形状） */
export const PTY_STUB: PtyHost = {
  spawn: () => ({ ok: true as const, label: "pwsh", shell: "pwsh.exe", cwd: "C:\\" }),
  write: () => ({ ok: true as const }),
  resize: () => undefined,
  kill: () => undefined,
  isRunning: () => false,
  killAll: () => undefined,
};

/** 一套装配（Main 侧全部真实，仅 Worker 进程用桥接替身） */
export interface PiIpcRig {
  /** 会话工作目录（空目录） */
  cwd: string;
  /** 应用数据目录（Pi 会话历史与专属目录的根） */
  dataDir: string;
  /** 会话库文件（应用重启 = 用同一文件新建连接） */
  dbPath: string;
  db: SqliteDb;
  sessions: SessionStore;
  client: CliHostClient;
  lifecycle: SessionLifecycle;
  /** 已拉起的各代 Worker（按创建顺序） */
  workers: PiWorker[];
  /** 事件泵转发给渲染端的全部事件（按到达顺序） */
  forwarded: AdapterEvent[];
  /** Main 侧 Worker 失联通知（session:event disconnected） */
  notifications: SessionEventWire[];
  gw: TestGateway;
  /** 某会话的 ChatEvent（按 seq 顺序） */
  chat(sessionId: string): ChatEvent[];
  /** 真实 IPC 路由（renderer → preload → main 的入站请求形状） */
  ipc(req: IpcRequest): Promise<IpcResult>;
  /** 网关收到的对话请求数 */
  chatRequests(): number;
}

// 测试会改写、afterEach 须还原的 env：网关地址（交给 Worker 侧工厂）与用户级 Skill 目录定位根（需要用户级 Skill 的用例显式指向临时目录）
const SAVED_ENV_KEYS = ["KANBAN_TEST_GATEWAY_URL", "KANBAN_TEST_SKILLS_HOME"] as const;
// 加载时即保存：vitest 按文件隔离模块，运行器配置（scripts/test-skills-env.ts）注入的缺省值在任何用例改写之前就固化在这里
const savedEnv = Object.fromEntries(SAVED_ENV_KEYS.map((k) => [k, process.env[k]]));
const roots: string[] = [];
const dbs: SqliteDb[] = [];
const gateways: TestGateway[] = [];

/** 释放本文件创建的全部装配（测试文件在 afterEach 调用）：关库、关网关、删临时目录、还原 env */
export async function cleanupPiIpcRigs(): Promise<void> {
  for (const db of dbs.splice(0)) db.close();
  await Promise.all(gateways.splice(0).map((g) => g.close()));
  for (const root of roots.splice(0)) rmTmpDir(root);
  for (const k of SAVED_ENV_KEYS) {
    if (savedEnv[k] === undefined) delete process.env[k];
    else process.env[k] = savedEnv[k];
  }
}

/**
 * 登记自建装配的资源（供保留私有 makeRig、但复用桥接替身与清理的测试文件使用）：库连接 / 测试网关 / 临时根目录
 * 交给 cleanupPiIpcRigs 统一释放。env 的保存与还原由本文件的 savedEnv 单点持有。
 */
export function trackPiIpcRigResources(resources: { db?: SqliteDb; gateway?: TestGateway; root?: string }): void {
  if (resources.db) dbs.push(resources.db);
  if (resources.gateway) gateways.push(resources.gateway);
  if (resources.root) roots.push(resources.root);
}

/** 把已在用例内关闭的网关移出清理清单（如「同一地址上关闭网关 = Magpie 未运行」的用例），避免清理时二次关闭 */
export function untrackPiIpcRigGateway(gateway: TestGateway): void {
  const ix = gateways.indexOf(gateway);
  if (ix >= 0) gateways.splice(ix, 1);
}

/** 轮询等待条件成立（真实 SDK / HTTP / 子进程为异步流；intervalMs 供需要更密采样的用例调整） */
export async function waitForRig<T>(probe: () => T | undefined | false, what: string, timeoutMs = 30_000, intervalMs = 25): Promise<T> {
  const start = Date.now();
  for (;;) {
    const value = probe();
    if (value !== undefined && value !== false) return value;
    if (Date.now() - start > timeoutMs) throw new Error(`等待超时（${timeoutMs}ms）：${what}`);
    await new Promise((r) => setTimeout(r, intervalMs));
  }
}

/** 建一套装配：隔离 userData + 空工作目录（登记为项目 p-1）+ 测试网关 + Main 侧全真接线；对话脚本在工作目录建好之后才构造（脚本常要引用会话目录里的文件路径） */
export async function makePiIpcRig(
  buildChat: (paths: { cwd: string; dataDir: string }) => ChatScript,
  options: { gatewayUrl?: string } = {},
): Promise<PiIpcRig> {
  const root = mkdtempSync(join(tmpdir(), "kb-pi-ipc-"));
  roots.push(root);
  const dataDir = join(root, "userData");
  const cwd = join(root, "repo");
  mkdirSync(dataDir);
  mkdirSync(cwd);
  const dbPath = join(root, "kanban.db");
  const db = openDatabase(dbPath);
  dbs.push(db);
  db.prepare("INSERT INTO projects (id, name, canonical_path, status, created_at) VALUES ('p-1', 'p-1', ?, 'ok', '2026-12-02T00:00:00.000Z')").run(cwd);
  const sessions = new SessionStore(db);
  const engine = new TrackerEngine(db);
  engine.restore();

  const gw = await startTestGateway({ catalog: [usableModelEntry()], chat: buildChat({ cwd, dataDir }) });
  gateways.push(gw);
  // 网关地址经 env 交给 Worker 侧工厂
  process.env.KANBAN_TEST_GATEWAY_URL = options.gatewayUrl ?? gw.baseUrl;

  const workers: PiWorker[] = [];
  const forwarded: AdapterEvent[] = [];
  const notifications: SessionEventWire[] = [];
  const pump = createAdapterEventHandler({ sessions, engine, send: (e) => forwarded.push(e) });
  let lifecycle: SessionLifecycle;
  const handleLoss = createWorkerLossHandler({
    sessions,
    notify: (e) => notifications.push(e),
    isSupportedCli: (cli) => isActiveStructuredCli(cli),
  });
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
  // 真实 IPC 路由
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
  return {
    cwd,
    dataDir,
    dbPath,
    db,
    sessions,
    client,
    lifecycle,
    workers,
    forwarded,
    notifications,
    gw,
    chat: (sessionId) => forwarded.filter((e): e is ChatEvent => "type" in e && e.sessionId === sessionId),
    ipc: (req) => handleIpc(deps, req),
    chatRequests: () => gw.requests().filter((r) => r.path === "/v1/chat/completions").length,
  };
}

// 用途：需求经验提取与标题摘要走 Magpie 的集成测试（#104 / ID06 / US12 / ADR 0003；A 类「真实转录入口 + 业务存储读回」）——
// Main 侧全部真实装配（SessionStore / TrackerEngine / CliHostClient / createAdapterEventHandler / createLinkedSessionQueries /
// createExtractionBridges / openMemoryService / handleIpc / handleMemoryIpc），Worker 由桥接替身承载真实 CliHost + 真实 PiAdapter（真实 SDK）
// + 进程内测试网关。
// 需求经验链覆盖：正常生成与审核、部分历史读取失败列缺项、连接错误、取消后的迟到结果、Magpie 不可用、提取用模型不回退；
// 标题摘要链覆盖：摘要成功更新派生标题、手动标题优先、摘要失败沿用派生标题、取消不触发摘要。
// 并核对：提取前后来源历史与项目文件字节一致、摘要不改写会话历史、网关只收到无工具的一次性请求、Worker 没有收到任何原生 CLI 一次性执行命令。不碰真实模型。
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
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

import type { IpcRequest, IpcResult, MemoryEventWire, MemoryOk, MemoryResult, SessionEventWire } from "@kanban/ipc-schema";
import { TrackerEngine } from "@kanban/tracker";
import { CliHost, createDesktopAdapterFactory, createPortHandler, findPiSessionFile, resolvePiPaths, type HostCommand, type ParentPortLike } from "@kanban/cli-host";
import { DEFAULT_MODEL_ID, hangUntilReleased, httpError, isTitleSummaryRequest, lastUserText, routeByPrompt, scriptSequence, startTestGateway, textStream, usableModelEntry, type ChatScript, type GatewayRequest, type TestGateway } from "@kanban/cli-host/testing";
import { CliHostClient, type UtilityProcessLike } from "./cli-host-client";
import { createAdapterEventHandler } from "./adapter-events";
import { createExtractionBridges } from "./extraction-bridges";
import { openDatabase, type SqliteDb } from "./db";
import { handleIpc, handleMemoryIpc, type IpcDeps } from "./ipc";
import { createLinkedSessionQueries } from "./linked-sessions";
import { openMemoryService } from "./memory-service";
import { ProjectStore } from "./project-store";
import type { PtyHost } from "./pty-host";
import { createHostedSessionProcesses, createSessionLifecycle, type SessionLifecycle } from "./session-lifecycle";
import { SessionStore, type SessionRecord } from "./session-store";
import { deriveTitle } from "./title-derive";
import { rmTmpDir } from "../../tests/rm-tmp-dir";

const ENV_KEYS = ["KANBAN_TEST_GATEWAY_URL", "KANBAN_TEST_SKILLS_HOME"] as const;
const savedEnv = Object.fromEntries(ENV_KEYS.map((k) => [k, process.env[k]]));
const roots: string[] = [];
const dbs: SqliteDb[] = [];
const gateways: TestGateway[] = [];

afterEach(async () => {
  for (const db of dbs.splice(0)) db.close();
  await Promise.all(gateways.splice(0).map((g) => g.close()));
  for (const root of roots.splice(0)) rmTmpDir(root);
  for (const k of ENV_KEYS) {
    if (savedEnv[k] === undefined) delete process.env[k];
    else process.env[k] = savedEnv[k];
  }
});

/** 桥接替身进程：client.postMessage → worker 侧 port 监听器；worker 的回发 → client 的 message 监听器 */
class WorkerProc implements UtilityProcessLike {
  /** Main 发到 Worker 的报文（client→worker：{id,cmd} 命令等） */
  readonly posted: unknown[] = [];
  /** Worker 回给 Main 的报文（worker→main：{id,ok,result} 命令结果、{event} 事件、{log} 日志） */
  readonly replies: unknown[] = [];
  private readonly messageListeners: Array<(msg: unknown) => void> = [];
  private readonly portListeners = new Set<(e: { data: unknown }) => void>();
  readonly pid = 7400 + Math.floor(Math.random() * 500);
  postMessage(message: unknown): void {
    this.posted.push(message);
    for (const l of this.portListeners) l({ data: message });
  }
  on(event: "message" | "exit" | "spawn", listener: (...args: never[]) => void): void {
    if (event === "message") this.messageListeners.push(listener as unknown as (msg: unknown) => void);
  }
  kill(): void {}
  /** worker→main 方向回发 */
  postToMain(msg: unknown): void {
    this.replies.push(msg);
    for (const l of this.messageListeners) l(msg);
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

/** 一代 Worker：真实 CliHost + 真实 Pi 适配器（真实 SDK），经桥接替身接到 Main 的 CliHostClient；网关经 env 交给 Worker 侧工厂 */
class PiWorker {
  readonly proc = new WorkerProc();
  constructor(dataDir: string) {
    const host = new CliHost(createDesktopAdapterFactory({ cacheDir: dataDir }));
    host.subscribe((event) => this.proc.postToMain({ event }));
    createPortHandler(host, this.proc.asPort());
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

/** 普通对话回合里网关回给 Pi 的助手文本（标题素材的一部分） */
const CHAT_REPLY = "助手回答：构建脚本已改为 pnpm --filter，验证通过。";

/** 对话脚本按用途分流（共享的 routeByPrompt）：经验提取 / 标题摘要各有脚本，普通对话回合缺省回固定的助手文本 */
function router(parts: { extraction: ChatScript; title?: ChatScript; chat?: ChatScript }): ChatScript {
  return routeByPrompt({ extraction: parts.extraction, ...(parts.title ? { title: parts.title } : {}), chat: parts.chat ?? textStream([CHAT_REPLY]) });
}

/** 段输出 JSON（候选来源指向给定会话） */
function segmentJson(summary: string, sessionIds: string[]): string {
  return JSON.stringify({
    summary,
    candidates: [
      { claim: "构建脚本必须走 pnpm 的 filter 过滤", evidence: "历史中执行了 pnpm --filter", scope: "构建", sourceSessionIds: sessionIds },
      { claim: "验证构建命令可用后再提交", evidence: "助手回答验证通过", scope: "项目级", sourceSessionIds: sessionIds },
    ],
  });
}

/** 目录下全部文件的 SHA-256（相对路径 → 哈希；证明提取前后字节未变） */
function snapshotDir(root: string): Record<string, string> {
  const out: Record<string, string> = {};
  const walk = (dir: string): void => {
    for (const name of readdirSync(dir).sort()) {
      const full = join(dir, name);
      if (statSync(full).isDirectory()) walk(full);
      else out[full.slice(root.length)] = createHash("sha256").update(readFileSync(full)).digest("hex");
    }
  };
  try {
    walk(root);
  } catch {
    /* 目录尚不存在 = 空快照 */
  }
  return out;
}

/** 轮询等待条件成立 */
async function waitFor<T>(probe: () => T | undefined | false, what: string, timeoutMs = 60_000, intervalMs = 25): Promise<T> {
  const start = Date.now();
  for (;;) {
    const value = probe();
    if (value !== undefined && value !== false) return value;
    if (Date.now() - start > timeoutMs) throw new Error(`等待超时（${timeoutMs}ms）：${what}`);
    await new Promise((r) => setTimeout(r, intervalMs));
  }
}

/** 一套整机接线（Main 侧全部真实装配，仅 Worker 进程用桥接替身；提取桥与 index.ts 同一入口） */
async function makeRig(chat: ChatScript, options: { port?: number } = {}) {
  const root = mkdtempSync(join(tmpdir(), "kb-pi-memory-"));
  roots.push(root);
  const dataDir = join(root, "userData");
  const repo = join(root, "repo");
  mkdirSync(dataDir);
  mkdirSync(repo);
  writeFileSync(join(repo, "README.md"), "# 项目说明\n\n提取不得改写项目文件。\n", "utf8");
  const db = openDatabase(join(root, "kanban.db"));
  dbs.push(db);
  db.prepare("INSERT INTO projects (id, name, canonical_path, status, created_at) VALUES ('p-1', 'p-1', ?, 'ok', '2026-12-02T00:00:00.000Z')").run(repo);
  const sessions = new SessionStore(db);
  const engine = new TrackerEngine(db);
  engine.restore();
  const projects = new ProjectStore(db);

  const gw = await startTestGateway({ catalog: [usableModelEntry()], chat, port: options.port });
  gateways.push(gw);
  // 网关地址经 env 交给 Worker 侧工厂；用户级 Skill 目录指向不存在的路径（不加载本机 ~/.agents/skills）
  process.env.KANBAN_TEST_GATEWAY_URL = gw.baseUrl;
  process.env.KANBAN_TEST_SKILLS_HOME = join(root, "no-skills-home");

  const workers: PiWorker[] = [];
  const memoryEvents: MemoryEventWire[] = [];
  const sessionEvents: SessionEventWire[] = [];
  /** 事件泵的诊断日志（[level, scope, detail]；标题摘要失败在此静默留痕） */
  const logs: Array<[string, string, string]> = [];
  let lifecycle: SessionLifecycle;
  const client = new CliHostClient({
    workerPath: "unused-with-fake-fork",
    dataDir,
    fork: () => {
      const worker = new PiWorker(dataDir);
      workers.push(worker);
      return worker.proc;
    },
    onWorkerStart: () => lifecycle.adoptRestored(),
  });
  // 与 index.ts 同款：事件泵带摘要触发面（adapter + 能力位）与 session:event 轻通道（标题生效后通知 renderer）
  client.subscribe(
    createAdapterEventHandler({
      sessions,
      engine,
      send: () => undefined,
      adapter: client,
      sendSessionEvent: (event) => sessionEvents.push(event),
      log: (level, scope, detail) => logs.push([level, scope, detail]),
    }),
  );
  lifecycle = createSessionLifecycle({ sessions, procs: createHostedSessionProcesses(client, PTY_STUB, dataDir) });
  await lifecycle.adoptRestored();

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
  const linkedSessions = createLinkedSessionQueries({ tracker: engine.tracker, sessions });
  // 与 index.ts 生产装配同一入口：提取桥 = 读取历史 + Pi 运行时的一次性无工具模型调用 + 提取用模型解析
  const { service } = openMemoryService({
    db,
    dataRoot: join(dataDir, "memory"),
    listLinkedStructuredSessions: linkedSessions.listLinkedStructuredSessions,
    listLinkedPtySessions: linkedSessions.listLinkedPtySessions,
    getRequirementProjectId: (requirementId) => engine.tracker.req(requirementId)?.projectId ?? null,
    getRequirementTitle: (requirementId) => engine.tracker.req(requirementId)?.title ?? null,
    requirementExists: (requirementId) => engine.tracker.req(requirementId) != null,
    ...createExtractionBridges({ sessions, readTranscript: (sessionId) => client.readTranscript(sessionId), oneShot: client.forCli("pi") }),
    emitMemoryEvent: (event) => memoryEvents.push(event),
  });

  const sessionsDir = resolvePiPaths(dataDir).sessionsDir;
  /** 上一次采到的专用历史快照（等文件停止变化用） */
  let stableHistory: Record<string, string> | null = null;
  const rig = {
    gw,
    client,
    workers,
    sessions,
    service,
    repo,
    dataDir,
    memoryEvents,
    sessionEvents,
    logs,
    ipc: (req: IpcRequest): Promise<IpcResult> => handleIpc(deps, req),
    /** 经真实 memory:ipc 路由发起动作并要求成功（拒绝即抛错，便于直接读取载荷） */
    memory: async (raw: unknown): Promise<MemoryOk> => {
      const r = await handleMemoryIpc({ memory: service }, raw);
      if (!r.ok) throw new Error(`memory:ipc 被拒绝：${r.reason} ${r.detail ?? ""}`);
      return r;
    },
    /** 经真实 memory:ipc 路由发起动作，原样返回结果（断言拒绝形状时用） */
    memoryRaw: (raw: unknown): Promise<MemoryResult> => handleMemoryIpc({ memory: service }, raw),
    /** 建需求（真实 kanban:ipc 通道） */
    createRequirement: async (title: string): Promise<string> => {
      const created = await handleIpc(deps, { channel: "kanban:create", projectId: "p-1", title });
      expect(created.ok).toBe(true);
      if (!created.ok || !created.requirementId) throw new Error("需求创建失败");
      return created.requirementId;
    },
    /** 经现有 session:create 创建一条 Pi 会话（可携 requirementId 完成原子关联），不等待回合结束 */
    startPiSession: async (input: { firstMessage?: string; requirementId?: string }): Promise<string> => {
      const r = await handleIpc(deps, { channel: "session:create", cli: "pi", cwd: repo, projectId: "p-1", model: DEFAULT_MODEL_ID, ...input });
      expect(r).toMatchObject({ ok: true, ...(input.requirementId ? { linked: true } : {}) });
      if (!r.ok || !r.sessionId) throw new Error("Pi 会话创建失败");
      return r.sessionId;
    },
    /** 等会话回到空闲、专用历史文件停止变化（排除 SDK 自身尾随写入的干扰） */
    settleSession: async (sessionId: string): Promise<void> => {
      await waitFor(() => sessions.get(sessionId)?.status === "idle", "Pi 会话回合结束回到空闲");
      await waitFor(() => {
        const now = snapshotDir(sessionsDir);
        if (stableHistory && JSON.stringify(stableHistory) === JSON.stringify(now)) return true;
        stableHistory = now;
        return false;
      }, "专用历史文件停止变化", 30_000, 150);
    },
    /** 经需求卡入口创建一条 Pi 会话（首条消息已落盘、回合已结束） */
    createLinkedPiSession: async (requirementId: string, firstMessage: string): Promise<string> => {
      const sessionId = await rig.startPiSession({ requirementId, firstMessage });
      await rig.settleSession(sessionId);
      return sessionId;
    },
    /** 创建一条不关联需求的 Pi 会话（首条回合已结束） */
    createPiSession: async (firstMessage: string): Promise<string> => {
      const sessionId = await rig.startPiSession({ firstMessage });
      await rig.settleSession(sessionId);
      return sessionId;
    },
    /** 播种一条其它运行时的历史关联会话（模拟旧库残留原生 CLI 会话；生产装配已禁止新建非 Pi 会话） */
    createLinkedFakeSession: async (requirementId: string): Promise<string> => {
      const sessionId = `legacy-claude-${Date.now()}`;
      sessions.insert({
        id: sessionId,
        kind: "structured",
        cli: "claude",
        nativeSessionId: "legacy-native-id",
        projectId: "p-1",
        title: "旧 Claude 会话",
        cwd: repo,
        permMode: "auto",
        status: "disconnected",
        lastActiveAt: null,
        archivedAt: null,
      });
      const r = await handleIpc(deps, { channel: "kanban:link", sessionId, requirementId });
      expect(r).toMatchObject({ ok: true, linked: true });
      return sessionId;
    },
    /** 等批次离开 running */
    waitBatch: (batchId: string) =>
      waitFor(() => {
        const b = service.store.getBatch(batchId);
        return b && b.status !== "running" ? b : false;
      }, `批次 ${batchId} 落定`),
    /** 网关收到的经验提取请求（按 prompt 用途识别） */
    extractionRequests: (): GatewayRequest[] => requestsOf(gw, "需求经验提取器"),
    /** 网关收到的标题摘要请求（按 prompt 用途识别） */
    titleRequests: (): GatewayRequest[] => gw.requests().filter((r) => isTitleSummaryRequest(r)),
    /** 网关收到的普通对话回合请求（既不是经验提取也不是标题摘要） */
    chatRequests: (): GatewayRequest[] =>
      gw.requests().filter((r) => r.path === "/v1/chat/completions" && !isTitleSummaryRequest(r) && !lastUserText(r).includes("需求经验提取器")),
    /** Worker 已回给 Main 的命令结果（worker→main 的 {id, ok, result} 报文；事件与日志报文不在此列） */
    workerReplies: (): Array<{ id?: number; ok?: boolean; result?: unknown }> =>
      workers
        .flatMap((w) => w.proc.replies)
        .filter((m): m is { id?: number; ok?: boolean; result?: unknown } => !!m && typeof m === "object" && "id" in m && !("cmd" in m)),
    /** 专用历史目录快照 */
    snapshotHistory: () => snapshotDir(sessionsDir),
    /** 在「记录全部 fetch URL」下运行一段（Worker 与本测试同进程，SDK 的全部出网请求经 globalThis.fetch） */
    withFetchLog: async <T>(run: () => Promise<T>): Promise<{ result: T; urls: string[] }> => {
      const urls: string[] = [];
      const realFetch = globalThis.fetch;
      globalThis.fetch = (async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
        urls.push(typeof input === "string" ? input : input instanceof URL ? input.href : input.url);
        return realFetch(input, init);
      }) as typeof fetch;
      try {
        return { result: await run(), urls };
      } finally {
        globalThis.fetch = realFetch;
      }
    },
  };
  return rig;
}

/** 网关收到的、prompt 含指定用途字样的对话请求 */
function requestsOf(gw: TestGateway, marker: string): GatewayRequest[] {
  return gw.requests().filter((r) => r.path === "/v1/chat/completions" && lastUserText(r).includes(marker));
}

/** 首个提取请求成功、其后的提取请求按 fallback 应答（驱动「已有知识后再遇连接错误」） */
function extractionOnce(ok: ChatScript, fallback: ChatScript): ChatScript {
  let served = false;
  return (request, nth) => {
    if (!served) {
      served = true;
      return ok(request, nth);
    }
    return fallback(request, nth);
  };
}

describe("需求经验提取走 Magpie（#104 / US12：真实转录入口 + 业务存储读回 + 真实 SDK + 测试网关）", () => {
  it("正常生成：经现有提取入口 → completed；请求无 tools 且 model = 已选完整 ID；候选落库可接受 / 编辑 / 忽略；提取前后来源历史与项目文件字节一致", async () => {
    let sourceIds: string[] = [];
    const rig = await makeRig(router({ extraction: () => ({ kind: "text", chunks: [segmentJson("构建脚本改造完成并验证。", sourceIds)] }) }));
    const requirementId = await rig.createRequirement("需求经验：构建提速");
    const sessionId = await rig.createLinkedPiSession(requirementId, "请优化构建脚本");
    sourceIds = [sessionId];
    const historyBefore = rig.snapshotHistory();
    const projectBefore = snapshotDir(rig.repo);
    expect(Object.keys(historyBefore).length).toBeGreaterThan(0); // 首条回合已落盘（有历史可读）

    // 从现有手动提取入口发起（需求详情按钮 → memory:extract → handleMemoryIpc）
    const { result: started, urls } = await rig.withFetchLog(async () => {
      const r = await rig.memory({ channel: "memory:extract", requirementId });
      expect(r).toMatchObject({ ok: true, started: true });
      return rig.waitBatch(r.batchId!);
    });

    expect(started).toMatchObject({ status: "completed", requirementId, sourceSessionCount: 1, missingSessions: [], modelCallCount: 1, error: null });
    // 网关侧：恰一次经验提取请求；无 tools；model = 该会话已选的完整 ID；prompt 里的历史与来源标签来自 Pi 专用历史（真实 readTranscript 入口）
    const requests = rig.extractionRequests();
    expect(requests).toHaveLength(1);
    expect(requests[0].model).toBe(DEFAULT_MODEL_ID);
    expect(requests[0].body).not.toHaveProperty("tools");
    expect(lastUserText(requests[0])).toContain("请优化构建脚本");
    expect(lastUserText(requests[0])).toContain(CHAT_REPLY);
    expect(lastUserText(requests[0])).toContain(`本段来源 Session：${sessionId}（pi）`);
    // SDK 的全部出网请求只到测试网关（没有其它 provider 请求）；Worker 没有收到任何原生 CLI 一次性执行命令
    expect(urls.length).toBeGreaterThan(0);
    expect(urls.every((u) => u.startsWith(rig.gw.baseUrl))).toBe(true);
    const kinds = rig.workers[0].proc.kinds();
    expect(kinds).toContain("completeOnce");
    expect(kinds).toContain("readTranscript");
    expect(kinds).not.toContain("runOnce");
    expect(kinds).not.toContain("cancelRunOnce");
    // 读取与生成都不改写来源：专用历史与项目文件字节一致；没有进程形态的临时执行目录
    expect(rig.snapshotHistory()).toEqual(historyBefore);
    expect(snapshotDir(rig.repo)).toEqual(projectBefore);
    expect(existsSync(join(rig.dataDir, "memory", "p-1", "extract-tmp"))).toBe(false);

    // 业务存储读回（真实 memory:requirementMemory 通道）：两条 pending 候选，来源收敛到这条 Pi 会话
    const detail = await rig.memory({ channel: "memory:requirementMemory", requirementId });
    expect(detail.candidates).toHaveLength(2);
    expect(detail.candidates!.every((c) => c.status === "pending" && JSON.stringify(c.sourceSessionIds) === JSON.stringify([sessionId]))).toBe(true);
    expect(detail.summary?.content).toContain("构建脚本改造完成并验证。");
    expect(detail.summary?.content).toContain(`- ${sessionId}（pi）— 可读`);
    // 审核入口行为不变（真实 memory:reviewCandidate 通道）：接受 → 知识；编辑后接受 → 已编辑；忽略 → 不进知识
    const [c1, c2] = detail.candidates!;
    expect(await rig.memory({ channel: "memory:reviewCandidate", candidateId: c1.id, action: "accept" })).toMatchObject({ ok: true, candidate: { id: c1.id, status: "accepted" } });
    expect(await rig.memory({ channel: "memory:reviewCandidate", candidateId: c2.id, action: "edit", edit: { scope: "构建脚本" } })).toMatchObject({
      ok: true,
      candidate: { id: c2.id, status: "edited", editedScope: "构建脚本" },
    });
    const knowledge = await rig.memory({ channel: "memory:projectMemory", projectId: "p-1" });
    expect(knowledge.knowledge?.map((k) => k.status).sort()).toEqual(["accepted", "edited"]);
    // 已处置候选不能再流转（终态拒绝，与现有审核入口一致）
    expect(await rig.memoryRaw({ channel: "memory:reviewCandidate", candidateId: c1.id, action: "ignore" })).toMatchObject({ ok: false, reason: "candidate-final" });
  }, 120_000);

  it("部分历史读取失败：其它运行时的关联会话与历史文件损坏的 Pi 会话都列入 missingSessions 带原因，可读会话照常提取，总结声明缺项", async () => {
    let sourceIds: string[] = [];
    const rig = await makeRig(router({ extraction: () => ({ kind: "text", chunks: [segmentJson("仅覆盖可读会话。", sourceIds)] }) }));
    const requirementId = await rig.createRequirement("需求经验：部分历史缺失");
    const good = await rig.createLinkedPiSession(requirementId, "可读会话的问题");
    const broken = await rig.createLinkedPiSession(requirementId, "损坏会话的问题");
    const fake = await rig.createLinkedFakeSession(requirementId);
    sourceIds = [good];
    // 把第二条 Pi 会话的专用历史文件改坏（缺会话头）→ 真实 readTranscript 入口按「不是有效的 Pi 会话文件」拒绝
    const brokenFile = findPiSessionFile(resolvePiPaths(rig.dataDir).sessionsDir, rig.sessions.get(broken)?.nativeSessionId ?? "@@");
    expect(brokenFile).toBeTruthy();
    writeFileSync(brokenFile!, "这不是会话文件\n", "utf8");

    const started = await rig.service.extract(requirementId);
    expect(started.ok).toBe(true);
    if (!started.ok) return;
    const batch = await rig.waitBatch(started.batchId);

    expect(batch).toMatchObject({ status: "completed", sourceSessionCount: 3, modelCallCount: 1 });
    const missing = batch.missingSessions;
    expect(missing).toHaveLength(2);
    expect(missing).toContainEqual(expect.objectContaining({ sessionId: fake, reason: expect.stringContaining("不在提取范围") }));
    expect(missing).toContainEqual(expect.objectContaining({ sessionId: broken, reason: expect.stringContaining("不是有效的 Pi 会话文件") }));
    // 缺项会话的内容不进 prompt；可读会话照常提取
    const prompt = lastUserText(rig.extractionRequests()[0]);
    expect(prompt).toContain("可读会话的问题");
    expect(prompt).not.toContain("损坏会话的问题");
    const detail = await rig.service.requirementMemory(requirementId);
    expect(detail.summary?.content).toContain("缺失历史提示");
    expect(detail.summary?.content).toContain(broken);
    expect(detail.candidates).toHaveLength(2);
  }, 120_000);

  it("连接错误（网关 500）：批次 failed 并显示网关原因，本批无候选；此前已接受的知识与总结仍可读", async () => {
    let sourceIds: string[] = [];
    const rig = await makeRig(
      router({
        extraction: extractionOnce(
          () => ({ kind: "text", chunks: [segmentJson("首批小结。", sourceIds)] }),
          httpError(502, "magpie upstream unavailable"),
        ),
      }),
    );
    const requirementId = await rig.createRequirement("需求经验：连接错误");
    const sessionId = await rig.createLinkedPiSession(requirementId, "先成功一次");
    sourceIds = [sessionId];
    const first = await rig.service.extract(requirementId);
    expect(first.ok).toBe(true);
    if (!first.ok) return;
    expect((await rig.waitBatch(first.batchId)).status).toBe("completed");
    const knowledgeId = rig.service.requirementMemory(requirementId).candidates[0].id;
    expect(rig.service.reviewCandidate(knowledgeId, "accept").ok).toBe(true);

    const second = await rig.service.extract(requirementId);
    expect(second.ok).toBe(true);
    if (!second.ok) return;
    const batch = await rig.waitBatch(second.batchId);
    expect(batch.status).toBe("failed");
    expect(batch.error).toContain("模型调用失败");
    expect(batch.error).toContain("upstream unavailable");
    expect(batch.modelCallCount).toBe(1); // 请求已发出并失败：如实计入，且不重试
    expect(rig.service.requirementMemory(requirementId).batches.map((b) => [b.id, b.status])).toEqual([
      [first.batchId, "completed"],
      [second.batchId, "failed"],
    ]);
    expect(rig.service.requirementMemory(requirementId).candidates.filter((c) => c.batchId === second.batchId)).toEqual([]);
    // 既有知识与总结仍可查看（不依赖 Magpie）
    expect(rig.service.projectMemory("p-1").knowledge.map((k) => k.id)).toEqual([knowledgeId]);
    expect(rig.service.requirementMemory(requirementId).summary?.content).toContain("首批小结。");
    // 终态事件带原因
    expect(rig.memoryEvents.at(-1)).toMatchObject({ type: "batch-status", batchId: second.batchId, status: "failed", error: expect.stringContaining("upstream unavailable") });
  }, 120_000);

  it("取消：memory:cancel 中止在途的一次性调用 → cancelled；之后迟到的应答不改写终态、不落候选与总结", async () => {
    const rig = await makeRig(router({ extraction: hangUntilReleased(["{"]), title: textStream(["取消批次"]) }));
    const requirementId = await rig.createRequirement("需求经验：取消");
    await rig.createLinkedPiSession(requirementId, "提取后取消");
    const started = await rig.service.extract(requirementId);
    expect(started.ok).toBe(true);
    if (!started.ok) return;
    await waitFor(() => rig.extractionRequests().length === 1, "经验提取请求到达网关");

    const t0 = Date.now();
    const cancelled = await rig.memory({ channel: "memory:cancel", requirementId }); // 真实取消通道（详情面板「取消」）
    const cancelMs = Date.now() - t0;
    expect(cancelled).toMatchObject({ ok: true, cancelled: true });
    const batch = await rig.waitBatch(started.batchId);
    expect(batch.status).toBe("cancelled");
    expect(cancelMs).toBeLessThan(10_000); // 请求被中止后立即落定，而不是等网关收尾
    expect(rig.workers[0].proc.kinds()).toContain("cancelCompleteOnce");

    rig.gw.release(); // 迟到的应答此刻才从网关发出
    await new Promise((r) => setTimeout(r, 500));
    expect(rig.service.store.getBatch(started.batchId)).toMatchObject({ status: "cancelled" });
    expect(rig.service.requirementMemory(requirementId).candidates).toEqual([]);
    expect(rig.service.requirementMemory(requirementId).summary).toBeNull();
    expect(rig.memoryEvents.filter((e) => e.type === "batch-status" && e.status !== "running")).toEqual([
      { type: "batch-status", batchId: started.batchId, requirementId, status: "cancelled" },
    ]);
  }, 120_000);

  it("Magpie 不可用（网关未运行）：批次 failed 并说明不可达，零对话请求；此前已接受的知识仍可读", async () => {
    // 固定端口：先起网关建会话并成功提取一次，再关掉它
    const probe = await startTestGateway({ catalog: [usableModelEntry()] });
    const port = probe.port;
    await probe.close();
    let sourceIds: string[] = [];
    const rig = await makeRig(router({ extraction: () => ({ kind: "text", chunks: [segmentJson("网关在线时的小结。", sourceIds)] }) }), { port });
    const requirementId = await rig.createRequirement("需求经验：Magpie 不可用");
    const sessionId = await rig.createLinkedPiSession(requirementId, "网关在线时的会话");
    sourceIds = [sessionId];
    const first = await rig.service.extract(requirementId);
    expect(first.ok).toBe(true);
    if (!first.ok) return;
    expect((await rig.waitBatch(first.batchId)).status).toBe("completed");
    const knowledgeId = rig.service.requirementMemory(requirementId).candidates[0].id;
    expect(rig.service.reviewCandidate(knowledgeId, "accept").ok).toBe(true);

    await rig.gw.close(); // 同一地址上不再有服务 = Magpie 未运行
    gateways.splice(gateways.indexOf(rig.gw), 1);
    const chatBefore = rig.gw.requests().filter((r) => r.path === "/v1/chat/completions").length;

    const second = await rig.service.extract(requirementId);
    expect(second.ok).toBe(true);
    if (!second.ok) return;
    const batch = await rig.waitBatch(second.batchId);
    expect(batch.status).toBe("failed");
    expect(batch.error).toContain("模型调用不可用");
    expect(batch.error).toContain("不可达");
    expect(batch.modelCallCount).toBe(0); // 调用未成立：不计模型调用
    expect(rig.gw.requests().filter((r) => r.path === "/v1/chat/completions").length).toBe(chatBefore);
    // 既有知识与总结仍可查看
    expect(rig.service.projectMemory("p-1").knowledge.map((k) => k.id)).toEqual([knowledgeId]);
    expect(rig.service.requirementMemory(requirementId).summary?.content).toContain("网关在线时的小结。");
    // 阶段依据（看板读回：需求与其关联会话）不依赖 Magpie，网关关闭期间照常读回
    const board = await rig.ipc({ channel: "kanban:list", projectId: "p-1" });
    expect(board.ok).toBe(true);
    if (board.ok) {
      expect(board.requirements?.map((r) => r.id)).toEqual([requirementId]);
      expect(board.sessionToReq).toEqual({ [sessionId]: requirementId });
    }
  }, 120_000);

  it("提取用模型不回退：最近活跃会话所选模型已被移除时，批次 failed 并指明已移除——不借用目录里另一个可用模型", async () => {
    const rig = await makeRig(router({ extraction: () => ({ kind: "text", chunks: ["不应到达"] }), title: textStream(["模型已移除"]) }));
    const requirementId = await rig.createRequirement("需求经验：模型已移除");
    await rig.createLinkedPiSession(requirementId, "所选模型随后被移除");
    // 目录里换上另一个可用模型：原所选完整 ID 不在最新目录 = 已移除
    rig.gw.setCatalog([usableModelEntry("fake/model-b")]);
    const extractionBefore = rig.extractionRequests().length;

    const started = await rig.service.extract(requirementId);
    expect(started.ok).toBe(true);
    if (!started.ok) return;
    const batch = await rig.waitBatch(started.batchId);
    expect(batch.status).toBe("failed");
    expect(batch.error).toContain("已从 Magpie 目录移除");
    expect(batch.error).toContain(DEFAULT_MODEL_ID);
    expect(batch.modelCallCount).toBe(0);
    expect(rig.extractionRequests().length).toBe(extractionBefore); // 零经验提取请求
    expect(rig.gw.requests().filter((r) => r.path === "/v1/chat/completions").every((r) => r.model === DEFAULT_MODEL_ID)).toBe(true);
  }, 120_000);
});

describe("标题摘要走 Magpie（#104 / ADR 0003：真实会话读回 + 真实 SDK + 测试网关）", () => {
  const noExtraction: ChatScript = () => ({ kind: "httpError", status: 500, message: "本组不涉及经验提取" });
  const derived = (firstMessage: string): Pick<SessionRecord, "title" | "titleSource"> => ({ title: deriveTitle(firstMessage), titleSource: "derived" });

  it("摘要成功：首轮结束 → 经同一网关的一次性无工具调用生成标题 → 派生标题更新为 summarized 并经 session:event 通知；会话历史零改写", async () => {
    // 摘要请求到达网关后挂起：先核对请求形状与「此刻仍是派生标题」，再放行
    const rig = await makeRig(router({ extraction: noExtraction, title: hangUntilReleased(["构建脚本", "改造"]) }));
    const sessionId = await rig.startPiSession({ firstMessage: "请优化构建脚本" });

    await waitFor(() => rig.titleRequests().length === 1, "标题摘要请求到达网关");
    expect(rig.sessions.get(sessionId)).toMatchObject(derived("请优化构建脚本"));
    const historyBefore = rig.snapshotHistory();
    // 请求形状：model = 该会话已选的完整 ID；无 tools；素材 = 该会话只读历史的转录（用户 / 助手文本行）+ 既有摘要指令；
    // 与会话的对话回合打到同一网关、带同一应用 key（同一网关配置对象）
    const request = rig.titleRequests()[0];
    expect(request.model).toBe(DEFAULT_MODEL_ID);
    expect(request.body).not.toHaveProperty("tools");
    expect(request.headers.authorization).toBe("Bearer magpie-kanban-desktop");
    expect(rig.chatRequests()[0]?.headers.authorization).toBe("Bearer magpie-kanban-desktop");
    const prompt = lastUserText(request);
    expect(prompt).toContain("生成一个不超过 16 个字的简短中文标题");
    expect(prompt).toContain("用户：请优化构建脚本");
    expect(prompt).toContain(`助手：${CHAT_REPLY}`);
    expect(rig.workers[0].proc.kinds()).toContain("summarizeTitle");

    rig.gw.release();
    const row = await waitFor(() => {
      const r = rig.sessions.get(sessionId);
      return r?.titleSource === "summarized" ? r : false;
    }, "摘要标题生效");
    expect(row.title).toBe("构建脚本改造"); // 流式两块拼成整句后压成单行标题
    expect(rig.sessionEvents).toContainEqual({ type: "title", sessionId, title: "构建脚本改造" });
    // 会话上下文零污染：摘要不写专用历史；每会话本进程只尝试一次
    expect(rig.snapshotHistory()).toEqual(historyBefore);
    expect(rig.titleRequests()).toHaveLength(1);
  }, 120_000);

  it("手动标题优先：摘要进行中用户重命名（session:rename）→ 手动标题保持，迟到的摘要不写入、不推送", async () => {
    const rig = await makeRig(router({ extraction: noExtraction, title: hangUntilReleased(["不应生效的摘要标题"]) }));
    const sessionId = await rig.startPiSession({ firstMessage: "请优化构建脚本" });
    await waitFor(() => rig.titleRequests().length === 1, "标题摘要请求到达网关");

    const renamed = await rig.ipc({ channel: "session:rename", sessionId, title: "我手动起的标题" }); // 真实重命名通道
    expect(renamed).toMatchObject({ ok: true });
    expect(rig.sessions.get(sessionId)).toMatchObject({ title: "我手动起的标题", titleSource: "manual" });

    rig.gw.release(); // 摘要此刻才返回
    // 确定性信号：迟到的摘要结果已从 Worker 回到 Main（门控正是在这里拒绝它）
    await waitFor(() => rig.workerReplies().some((r) => r.ok === true && r.result === "不应生效的摘要标题"), "迟到的摘要结果回到 Main");
    await new Promise((r) => setTimeout(r, 200));
    expect(rig.sessions.get(sessionId)).toMatchObject({ title: "我手动起的标题", titleSource: "manual" });
    expect(rig.sessionEvents.filter((e) => e.type === "title")).toEqual([]);
  }, 120_000);

  it("摘要失败沿用派生标题：网关对摘要请求回 500 → 标题保持 derived、不推送；同进程不重试（下一轮正常结束也不再发摘要请求）", async () => {
    const rig = await makeRig(router({ extraction: noExtraction, title: httpError(500, "title upstream down") }));
    const sessionId = await rig.startPiSession({ firstMessage: "请优化构建脚本" });

    // 失败静默不重试：只在日志留痕
    await waitFor(() => rig.logs.some(([, scope, detail]) => scope === "adapter" && detail.includes("会话标题摘要失败")), "摘要失败留痕");
    expect(rig.sessions.get(sessionId)).toMatchObject(derived("请优化构建脚本"));
    expect(rig.titleRequests()).toHaveLength(1);
    expect(rig.sessionEvents.filter((e) => e.type === "title")).toEqual([]);

    // 下一轮正常结束（再次 idle）：本进程不再尝试摘要，标题仍是派生标题
    await rig.client.sendTurn({ sessionId, text: "继续" });
    await rig.settleSession(sessionId);
    await new Promise((r) => setTimeout(r, 300));
    expect(rig.titleRequests()).toHaveLength(1);
    expect(rig.sessions.get(sessionId)).toMatchObject(derived("请优化构建脚本"));
  }, 120_000);

  it("取消不触发摘要：首轮被用户取消 → interrupted，不发摘要请求、标题保持派生；之后一轮正常结束才触发一次", async () => {
    // 首个对话请求挂起供取消；取消后的下一次对话请求回正常文本
    const rig = await makeRig(
      router({ chat: scriptSequence([hangUntilReleased(["开始"]), textStream([CHAT_REPLY])]), extraction: noExtraction, title: textStream(["后续轮次的标题"]) }),
    );
    const sessionId = await rig.startPiSession({ firstMessage: "请优化构建脚本" }); // 首个回合停在流式阶段
    await waitFor(() => rig.chatRequests().length === 1, "首个回合的对话请求到达网关");

    await rig.client.interruptTurn(sessionId);
    await waitFor(() => rig.sessions.get(sessionId)?.status === "interrupted", "回合以 interrupted 收口");
    rig.gw.release(); // 被取消的请求此刻才在网关侧收尾
    await new Promise((r) => setTimeout(r, 500));
    expect(rig.titleRequests()).toHaveLength(0);
    expect(rig.sessions.get(sessionId)).toMatchObject(derived("请优化构建脚本"));
    expect(rig.sessionEvents.filter((e) => e.type === "title")).toEqual([]);

    await rig.client.sendTurn({ sessionId, text: "继续" });
    await waitFor(() => rig.sessions.get(sessionId)?.titleSource === "summarized", "后续轮次结束后的摘要生效");
    expect(rig.sessions.get(sessionId)?.title).toBe("后续轮次的标题");
    expect(rig.titleRequests()).toHaveLength(1);
  }, 120_000);
});

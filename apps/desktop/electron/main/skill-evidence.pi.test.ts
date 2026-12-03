// 用途：Pi 会话 Skill 观察经真实事件处理器 + Tracker + 业务存储读回的集成测试（#103 / US11 / TD03；A 类「真实业务读回」）——
// 真 SessionStore（SQLite）+ 真 createSessionLifecycle + 真事件泵（登记守卫 + TrackerEngine）+ 真 IPC 路由（session:create/send、kanban:*）
// + 真 CliHostClient（注入 fork 替身）+ 真 CliHost + 真 PiAdapter（真实 SDK）+ 进程内测试网关。
// 覆盖：正例建卡与证据落库、草稿首条即命令、后续有效调用与关联后同步（现有阶段规则）、未登记会话 / 两次重复事件的负例、新旧证据并存与重启重放读回。
// 夹具全部建在临时目录（用户级 Skill 目录经 KANBAN_TEST_SKILLS_HOME 指向临时目录）；不碰真实模型。
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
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

import { adapterEventSchema, trackerChangeSchema, type AdapterEvent, type IpcRequest, type IpcResult, type SkillObservation } from "@kanban/ipc-schema";
import { TrackerEngine, type NormalizedEvent, type TrackerChange } from "@kanban/tracker";
import { CliHost, createDesktopAdapterFactory, createPortHandler, isActiveStructuredCli, type ParentPortLike } from "@kanban/cli-host";
import { DEFAULT_MODEL_ID, startTestGateway, textStream, usableModelEntry, type TestGateway } from "@kanban/cli-host/testing";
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

/** 桥接替身进程：client.postMessage → worker 侧 port 监听器；worker postMessage → client 的 message 监听器；exit 由测试触发 */
class WorkerProc implements UtilityProcessLike {
  private readonly messageListeners: Array<(msg: unknown) => void> = [];
  private readonly exitListeners: Array<(code: number, signal?: string | null) => void> = [];
  private readonly portListeners = new Set<(e: { data: unknown }) => void>();
  readonly pid = 7000 + Math.floor(Math.random() * 1000);
  postMessage(message: unknown): void {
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
  /** worker 侧端口视图（createPortHandler 注册目标） */
  asPort(): ParentPortLike {
    return {
      on: (_event, listener) => {
        this.portListeners.add(listener);
      },
      postMessage: (msg) => this.postToMain(msg),
    };
  }
}

/** 一代 Worker：真实 CliHost + 真实 Pi 适配器（真实 SDK，动态加载），经桥接替身接到 Main 的 CliHostClient */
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

/** 写一份 SKILL.md */
function skill(dir: string, name: string): void {
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "SKILL.md"), `---\nname: ${name}\ndescription: ${name} 的说明\n---\n\n按 ${name} 的流程执行。\n`, "utf8");
}

interface Rig {
  ipc: (req: IpcRequest) => Promise<IpcResult>;
  dbPath: string;
  cwd: string;
  sessions: SessionStore;
  engine: TrackerEngine;
  /** 事件泵转发给 renderer 的全部 AdapterEvent */
  forwarded: AdapterEvent[];
  /** 推送给 renderer 的全部 TrackerChange（出站前过 trackerChangeSchema 校验） */
  changes: TrackerChange[];
  /** 直接向事件泵投递一条事件（模拟 Worker 发来的观察；用于未登记会话 / 重复投递） */
  pump: (event: AdapterEvent) => void;
  /** 已落库的 skill 事件（payload） */
  skillEvents: () => NormalizedEvent[];
  /** stage_events 表的来源 / 证据等级列 */
  stageEventRows: () => Array<{ cli: string | null; skill: string | null; evidence_level: string; source: string | null; session_id: string | null }>;
  /** 等待条件成立 */
  waitFor: <T>(probe: () => T | undefined | false, what: string) => Promise<T>;
}

/** 一套整机接线（Main 侧全部真实装配，仅 Worker 进程用桥接替身）：项目 p-1 = <root>/repo（带 .git 与项目级 design-feature / pr），假 home 带用户级 retro */
async function makeRig(): Promise<Rig> {
  const root = mkdtempSync(join(tmpdir(), "kb-skill-evidence-"));
  roots.push(root);
  const dataDir = join(root, "userData");
  const cwd = join(root, "repo");
  const home = join(root, "home");
  mkdirSync(dataDir);
  mkdirSync(join(cwd, ".git"), { recursive: true });
  skill(join(cwd, ".agents", "skills", "design-feature"), "design-feature");
  skill(join(cwd, ".agents", "skills", "pr"), "pr");
  skill(join(cwd, ".agents", "skills", "implement-spec"), "implement-spec");
  skill(join(home, ".agents", "skills", "retro"), "retro");
  const dbPath = join(root, "kanban.db");
  const db = openDatabase(dbPath);
  dbs.push(db);
  db.prepare("INSERT INTO projects (id, name, canonical_path, status, created_at) VALUES ('p-1', 'p-1', ?, 'ok', '2026-12-03T00:00:00.000Z')").run(cwd);
  const sessions = new SessionStore(db);
  const engine = new TrackerEngine(db);
  engine.restore();

  const gw = await startTestGateway({ catalog: [usableModelEntry()], chat: textStream(["好"]) });
  gateways.push(gw);
  process.env.KANBAN_TEST_GATEWAY_URL = gw.baseUrl;
  process.env.KANBAN_TEST_SKILLS_HOME = home;

  const forwarded: AdapterEvent[] = [];
  const changes: TrackerChange[] = [];
  const pump = createAdapterEventHandler({
    sessions,
    engine,
    send: (e) => forwarded.push(e),
    // 与生产装配一致：tracker 变更出站前过 schema 校验（形状不合法即抛）
    sendChange: (c) => {
      trackerChangeSchema.parse(c);
      changes.push(c);
    },
  });
  let lifecycle: SessionLifecycle;
  const handleLoss = createWorkerLossHandler({
    sessions,
    notify: () => undefined,
    isSupportedCli: (cli) => isActiveStructuredCli(cli),
  });
  const client = new CliHostClient({
    workerPath: "unused-with-fake-fork",
    dataDir,
    fork: () => new PiWorker(dataDir).proc,
    onWorkerExit: (info) => handleLoss({ code: info.code, signal: info.signal }),
    onWorkerStart: () => lifecycle.adoptRestored(),
  });
  client.subscribe(pump);
  lifecycle = createSessionLifecycle({ sessions, procs: createHostedSessionProcesses(client, PTY_STUB, dataDir) });
  const deps: IpcDeps = {
    adapter: client,
    pty: PTY_STUB,
    projects: new ProjectStore(db),
    sessions,
    lifecycle,
    engine,
    pickDirectory: async () => null,
    getCurrentProjectId: () => "p-1",
    setCurrentProjectId: () => undefined,
  };
  const waitFor = async <T>(probe: () => T | undefined | false, what: string): Promise<T> => {
    const start = Date.now();
    for (;;) {
      const value = probe();
      if (value !== undefined && value !== false) return value;
      if (Date.now() - start > 30_000) throw new Error(`等待超时：${what}`);
      await new Promise((r) => setTimeout(r, 25));
    }
  };
  return {
    ipc: (req) => handleIpc(deps, req),
    dbPath,
    cwd,
    sessions,
    engine,
    forwarded,
    changes,
    pump,
    skillEvents: () => engine.store.listEvents({}).filter((e) => e.kind === "skill"),
    stageEventRows: () =>
      db.prepare("SELECT cli, skill, evidence_level, source, session_id FROM stage_events ORDER BY processed_at, rowid").all() as Array<{
        cli: string | null;
        skill: string | null;
        evidence_level: string;
        source: string | null;
        session_id: string | null;
      }>,
    waitFor,
  };
}

/** 经真实 IPC 建一个 Pi 会话（不带首条消息） */
async function createPiSession(rig: Rig): Promise<string> {
  const r = await rig.ipc({ channel: "session:create", cli: "pi", cwd: rig.cwd, projectId: "p-1", model: DEFAULT_MODEL_ID, permMode: "ask" });
  if (!r.ok || !r.sessionId) throw new Error(`session:create 失败：${JSON.stringify(r)}`);
  return r.sessionId;
}

/** 经真实 IPC 发送一条消息（等发送返回；回合在后台跑） */
async function send(rig: Rig, sessionId: string, text: string): Promise<void> {
  const r = await rig.ipc({ channel: "session:send", sessionId, text });
  if (!r.ok) throw new Error(`session:send 失败：${JSON.stringify(r)}`);
}

/** 等到看板出现指定 id 的需求 */
function requirementOf(rig: Rig, id: string) {
  return () => rig.engine.snapshot().find((r) => r.id === id);
}

describe("Pi 会话的可信 Skill 观察 → 真实事件处理器 → Tracker → 业务存储读回", () => {
  it("正例：/design-feature 经 session:send 发送 → verified 证据落 stage_events、自动建 Design 卡（发起会话 = 该会话）、推送 requirement_created；重启重放读回一致", async () => {
    const rig = await makeRig();
    const sessionId = await createPiSession(rig);
    await send(rig, sessionId, "/design-feature 做登录页");
    const card = await rig.waitFor(requirementOf(rig, "REQ-001"), "自动建卡");
    // 证据：恰一条 skill 事件，来源 pi-skill、verified、cli=pi
    expect(rig.skillEvents()).toHaveLength(1);
    expect(rig.skillEvents()[0]).toMatchObject({ kind: "skill", sessionId, cli: "pi", skill: "design-feature", evidenceLevel: "verified", source: "pi-skill", projectId: "p-1" });
    const evidence = rig.skillEvents()[0];
    expect(evidence.eventId).toBe(`pi-skill:${sessionId}:${evidence.eventId.split(":")[2]}:design-feature:${evidence.occurredAt}`);
    // 业务存储读回（stage_events 表列）
    expect(rig.stageEventRows()).toEqual([{ cli: "pi", skill: "design-feature", evidence_level: "verified", source: "pi-skill", session_id: sessionId }]);
    // 看板读回：阶段 Design、依据行、关联会话、发起会话、项目
    expect(card).toEqual({
      id: "REQ-001",
      title: "待命名需求",
      stage: "Design",
      stageBasis: { kind: "skill", skill: "design-feature", cli: "pi", evidenceLevel: "verified", eventId: evidence.eventId, at: evidence.occurredAt },
      uncertain: false,
      sessions: [sessionId],
      projectId: "p-1",
      originSessionId: sessionId,
    });
    const board = await rig.ipc({ channel: "kanban:list", projectId: "p-1" });
    expect(board.ok && board.requirements).toEqual([card]);
    expect(board.ok && board.sessionToReq).toEqual({ [sessionId]: "REQ-001" });
    // 推送与转发：requirement_created 变更、SkillObservation 事件（均过出站契约校验）
    expect(rig.changes).toEqual([{ type: "requirement_created", requirementId: "REQ-001", stage: "Design", sessionId }]);
    const forwardedObservation = rig.forwarded.find((e): e is SkillObservation => !("type" in e));
    expect(adapterEventSchema.parse(forwardedObservation)).toMatchObject({ kind: "skill", cli: "pi", sessionId });
    // 等会话回到空闲后再重放（避免与在途事件竞争）
    await rig.waitFor(() => rig.sessions.get(sessionId)?.status === "idle", "会话空闲");
    // 重启重放：新连接读同一库 → 同一张卡、同一条依据
    const reopened = openDatabase(rig.dbPath);
    dbs.push(reopened);
    const engine2 = new TrackerEngine(reopened);
    engine2.restore();
    expect(engine2.snapshot()).toEqual([card]);
    expect(engine2.store.listEvents({})).toEqual(rig.engine.store.listEvents({}));
  }, 90_000);

  it("草稿首条消息就是 Skill 命令（session:create + firstMessage）：登记先于发送，同样建卡并把发起会话记为这条会话", async () => {
    const rig = await makeRig();
    const r = await rig.ipc({ channel: "session:create", cli: "pi", cwd: rig.cwd, projectId: "p-1", model: DEFAULT_MODEL_ID, permMode: "ask", firstMessage: "/design-feature 首条就是命令" });
    if (!r.ok || !r.sessionId) throw new Error(`session:create 失败：${JSON.stringify(r)}`);
    const card = await rig.waitFor(requirementOf(rig, "REQ-001"), "自动建卡");
    expect(card).toMatchObject({ stage: "Design", sessions: [r.sessionId], originSessionId: r.sessionId, projectId: "p-1" });
    expect(card!.stageBasis).toMatchObject({ kind: "skill", skill: "design-feature", cli: "pi", evidenceLevel: "verified" });
    expect(rig.sessions.get(r.sessionId)).toMatchObject({ cli: "pi", projectId: "p-1" }); // 已登记（登记先于证据）
  }, 90_000);

  it("后续有效调用按现有阶段规则：/pr → PR；未关联会话的 /implement-spec 不建卡，关联后按实际调用时间同步到 Implement；手动修正立即生效", async () => {
    const rig = await makeRig();
    const a = await createPiSession(rig);
    await send(rig, a, "/design-feature 做登录页");
    await rig.waitFor(requirementOf(rig, "REQ-001"), "自动建卡");
    await rig.waitFor(() => rig.sessions.get(a)?.status === "idle", "会话空闲");
    await send(rig, a, "/pr 已实现");
    await rig.waitFor(() => rig.engine.snapshot()[0]?.stage === "PR", "阶段推进到 PR");
    expect(rig.engine.snapshot()[0]).toMatchObject({
      stage: "PR",
      uncertain: false,
      originSessionId: a, // 后续调用不改变发起会话
      stageBasis: { kind: "skill", skill: "pr", cli: "pi", evidenceLevel: "verified" },
    });
    // 推送序：建卡（requirement_created 携带初始阶段）→ 阶段推进（stage_changed）
    expect(rig.changes.map((c) => (c.type === "requirement_created" ? ["requirement_created", c.stage] : c.type === "stage_changed" ? ["stage_changed", c.stage] : [c.type]))).toEqual([
      ["requirement_created", "Design"],
      ["stage_changed", "PR"],
    ]);
    // 另一条会话：未关联时 /implement-spec 只记活动、不建卡；关联后按它实际调用的时间同步
    const b = await createPiSession(rig);
    await send(rig, b, "/implement-spec 开始实现");
    await rig.waitFor(() => rig.skillEvents().some((e) => e.sessionId === b), "B 的观察落库");
    expect(rig.engine.snapshot()).toHaveLength(1);
    expect(rig.engine.tracker.sessionToReq.has(b)).toBe(false);
    const linked = await rig.ipc({ channel: "kanban:link", sessionId: b, requirementId: "REQ-001" });
    expect(linked).toEqual({ ok: true, linked: true });
    // B 的调用晚于 A 的 /pr → 阶段同步为 Implement（以 B 的调用时间与当前依据比较，不以关联时间冒充）
    expect(rig.engine.snapshot()[0]).toMatchObject({ stage: "Implement", sessions: [a, b], originSessionId: a, stageBasis: { kind: "skill", skill: "implement-spec", cli: "pi", evidenceLevel: "verified" } });
    // 手动修正是现有入口，照常生效（manual 依据）
    expect(await rig.ipc({ channel: "kanban:setStage", requirementId: "REQ-001", stage: "Design" })).toEqual({ ok: true });
    expect(rig.engine.snapshot()[0]).toMatchObject({ stage: "Design", uncertain: false, stageBasis: { kind: "manual", source: "gui-manual" } });
  }, 120_000);

  it("未登记会话的 Skill 观察不进证据链（#100 登记守卫）：不落 stage_events、不建卡、不推送、不转发", async () => {
    const rig = await makeRig();
    const ghost: SkillObservation = {
      eventId: "pi-skill:s-ghost:t-1:design-feature:2026-12-03T00:00:00.000Z",
      kind: "skill",
      sessionId: "s-ghost",
      cli: "pi",
      skill: "design-feature",
      stage: null,
      requirementId: null,
      occurredAt: "2026-12-03T00:00:00.000Z",
      receivedAt: "2026-12-03T00:00:01.000Z",
      seq: null,
      evidenceLevel: "verified",
      source: "pi-skill",
    };
    rig.pump(ghost);
    expect(rig.skillEvents()).toEqual([]);
    expect(rig.stageEventRows()).toEqual([]);
    expect(rig.engine.snapshot()).toEqual([]);
    expect(rig.changes).toEqual([]);
    expect(rig.forwarded).toEqual([]);
  }, 30_000);

  it("两次重复事件：同一条观察投递两次只落一条证据、只建一张卡（幂等集 + INSERT OR IGNORE）", async () => {
    const rig = await makeRig();
    const sessionId = await createPiSession(rig);
    await send(rig, sessionId, "/design-feature 做登录页");
    await rig.waitFor(requirementOf(rig, "REQ-001"), "自动建卡");
    await rig.waitFor(() => rig.sessions.get(sessionId)?.status === "idle", "会话空闲");
    const observation = rig.forwarded.find((e): e is SkillObservation => !("type" in e))!;
    expect(observation).toBeDefined();
    const before = rig.engine.snapshot();
    // Worker 重发 / 重放：同一 eventId 再投两次
    rig.pump({ ...observation });
    rig.pump({ ...observation });
    expect(rig.skillEvents()).toHaveLength(1);
    expect(rig.stageEventRows()).toHaveLength(1);
    expect(rig.engine.snapshot()).toEqual(before);
    expect(rig.engine.tracker.log.filter((l) => l.decision === "duplicate_ignored")).toHaveLength(2);
    // 建卡变更只推送过一次
    expect(rig.changes.filter((c) => c.type === "requirement_created")).toHaveLength(1);
  }, 90_000);

  it("新旧证据并存读回：已存的 Claude hook verified 依据原样可读（来源 claude-hook），与新的 Pi 依据同在看板；来源词表只增不删", async () => {
    const rig = await makeRig();
    // 旧证据：已存的 Claude hook verified 归一化事件 → 自动建卡；其会话不在这套登记里（历史会话）
    const old: NormalizedEvent = {
      eventId: "hook:cs-legacy:design-feature:2026-11-05T10:00:00.000Z",
      kind: "skill",
      sessionId: "cs-legacy",
      cli: "claude-code",
      skill: "design-feature",
      stage: null,
      requirementId: null,
      title: null,
      projectId: "p-1",
      occurredAt: "2026-11-05T10:00:00.000Z",
      receivedAt: "2026-11-05T10:00:00.000Z",
      seq: null,
      evidenceLevel: "verified",
      source: "claude-hook",
    };
    const { changes } = rig.engine.process(old);
    expect(changes[0]).toMatchObject({ type: "requirement_created", requirementId: "REQ-001", sessionId: "cs-legacy" });
    // 新证据：Pi 会话
    const sessionId = await createPiSession(rig);
    await send(rig, sessionId, "/design-feature 做登录页");
    await rig.waitFor(requirementOf(rig, "REQ-002"), "Pi 自动建卡");
    const board = await rig.ipc({ channel: "kanban:list", projectId: "p-1" });
    const rows = board.ok ? board.requirements! : [];
    expect(rows.map((r) => [r.id, r.stage, r.stageBasis?.kind === "skill" ? [r.stageBasis.skill, r.stageBasis.cli, r.stageBasis.evidenceLevel] : null, r.originSessionId])).toEqual([
      ["REQ-001", "Design", ["design-feature", "claude-code", "verified"], "cs-legacy"],
      ["REQ-002", "Design", ["design-feature", "pi", "verified"], sessionId],
    ]);
    expect(rig.stageEventRows().map((r) => [r.cli, r.source, r.evidence_level])).toEqual([
      ["claude-code", "claude-hook", "verified"],
      ["pi", "pi-skill", "verified"],
    ]);
    // 重启重放：新旧证据一起读回
    const reopened = openDatabase(rig.dbPath);
    dbs.push(reopened);
    const engine2 = new TrackerEngine(reopened);
    engine2.restore();
    expect(engine2.snapshot()).toEqual(rig.engine.snapshot());
  }, 90_000);
});

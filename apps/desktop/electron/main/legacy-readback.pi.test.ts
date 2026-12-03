// 用途：旧库数据读回与旧原生 CLI 会话隔离集成测试（#107 AC1 / AC4 / DECISIONS §3）——
// 真实 SQLite + TrackerEngine + MemoryService + SessionLifecycle（createHostedSessionProcesses）+ handleIpc + AdapterRouter(createDesktopAdapterFactory) + 测试网关：
// 验证旧 codex/claude/opencode 会话行不被 Fake 收养、不展示为可恢复会话、不被失联/自动归档改写，数据原样留在库内；
// 同时既有项目、旧枚举值阶段依据、需求总结、已保存知识以及新 Pi 会话的历史均可经现有业务接口正常读回。
import { mkdirSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { AdapterRouter, createDesktopAdapterFactory, ENV_TEST_FAKE_ADAPTER } from "@kanban/cli-host";
import { DEFAULT_MODEL_ID, routeByPrompt, startTestGateway, textStream, titleSummaryUnavailable, usableModelEntry, type TestGateway } from "@kanban/cli-host/testing";
import { MemoryStore, SummaryStore } from "@kanban/memory";
import { TrackerEngine, type NormalizedEvent } from "@kanban/tracker";
import { rmTmpDir } from "../../tests/rm-tmp-dir";
import { runAutoArchiveScan } from "./auto-archive";
import { openDatabase, type SqliteDb } from "./db";
import { createExtractionBridges } from "./extraction-bridges";
import { handleIpc, handleMemoryIpc, type IpcDeps } from "./ipc";
import { createLinkedSessionQueries } from "./linked-sessions";
import { openMemoryService } from "./memory-service";
import { ProjectStore } from "./project-store";
import type { PtyHost } from "./pty-host";
import { createHostedSessionProcesses, createSessionLifecycle } from "./session-lifecycle";
import { SessionStore } from "./session-store";
import { createWorkerLossHandler } from "./worker-loss";

const PTY_STUB: PtyHost = {
  spawn: () => ({ ok: true, label: "pwsh", shell: "pwsh", cwd: "C:\\" }),
  write: () => ({ ok: true }),
  resize: () => undefined,
  kill: () => undefined,
  isRunning: () => false,
  killAll: () => undefined,
};

const cleanupDirs: string[] = [];
const openedDbs: SqliteDb[] = [];
const openedGateways: TestGateway[] = [];
const savedEnv = new Map<string, string | undefined>();

function setEnv(key: string, value: string | undefined): void {
  if (!savedEnv.has(key)) savedEnv.set(key, process.env[key]);
  if (value === undefined) delete process.env[key];
  else process.env[key] = value;
}

afterEach(async () => {
  for (const [key, val] of savedEnv) {
    if (val === undefined) delete process.env[key];
    else process.env[key] = val;
  }
  savedEnv.clear();
  for (const db of openedDbs.splice(0)) db.close();
  await Promise.all(openedGateways.splice(0).map((g) => g.close()));
  for (const dir of cleanupDirs.splice(0)) rmTmpDir(dir);
});

function makeLegacyEvent(partial: Partial<NormalizedEvent> & Pick<NormalizedEvent, "eventId" | "kind" | "source">): NormalizedEvent {
  const at = partial.occurredAt ?? "2026-11-05T10:00:00.000Z";
  return {
    eventId: partial.eventId,
    kind: partial.kind,
    sessionId: partial.sessionId ?? null,
    cli: partial.cli ?? null,
    skill: partial.skill ?? null,
    stage: partial.stage ?? null,
    requirementId: partial.requirementId ?? null,
    title: partial.title ?? null,
    projectId: partial.projectId ?? null,
    occurredAt: at,
    receivedAt: at,
    seq: null,
    evidenceLevel: partial.evidenceLevel ?? "verified",
    source: partial.source,
  };
}

describe("生产装配 Pi-only：旧原生 CLI 会话隔离 + 既有业务数据与 Pi 历史读回（#107 AC1 / AC4）", () => {
  it("旧 codex/claude/opencode 会话不被 Fake 收养、不展示为可恢复、不被失联/自动归档改写；既有项目/阶段依据/总结/知识与新 Pi 历史完整读回", async () => {
    setEnv(ENV_TEST_FAKE_ADAPTER, undefined);
    setEnv("KANBAN_TEST_BOOT_DRAFT_CLI", undefined);

    const dataDir = mkdtempSync(join(tmpdir(), "kb-legacy-data-"));
    const repoDir = mkdtempSync(join(tmpdir(), "kb-legacy-repo-"));
    mkdirSync(join(repoDir, ".git"), { recursive: true });
    cleanupDirs.push(dataDir, repoDir);

    const gw = await startTestGateway({
      catalog: [usableModelEntry()],
      chat: routeByPrompt({ title: titleSummaryUnavailable(), chat: textStream(["Pi 会话的真实历史回复。"]) }),
    });
    openedGateways.push(gw);
    setEnv("KANBAN_TEST_GATEWAY_URL", gw.baseUrl);

    const dbPath = join(dataDir, "kanban.db");
    const memoryRoot = join(dataDir, "memory");

    // 1) 在旧库里播种：既有项目 + 旧三 CLI 会话（活跃与已归档）+ PTY 会话 + 旧枚举值阶段依据 + 总结 + 已保存知识
    const seedDb = openDatabase(dbPath);
    let project!: ReturnType<ProjectStore["register"]>["project"];
    let reqId = "";
    let piSessionId = "";
    try {
      const seedProjects = new ProjectStore(seedDb);
      project = seedProjects.register(repoDir).project;
      const seedSessions = new SessionStore(seedDb);
      seedSessions.insert({
        id: "legacy-claude",
        kind: "structured",
        cli: "claude",
        nativeSessionId: "native-claude-1",
        projectId: project.id,
        title: "旧 Claude 会话",
        cwd: repoDir,
        permMode: "auto",
        status: "idle",
        lastActiveAt: "2020-01-01T00:00:00.000Z",
        archivedAt: null,
      });
      seedSessions.insert({
        id: "legacy-codex-arch",
        kind: "structured",
        cli: "codex",
        nativeSessionId: "native-codex-1",
        projectId: project.id,
        title: "旧已归档 Codex 会话",
        cwd: repoDir,
        permMode: "auto",
        status: "disconnected",
        lastActiveAt: "2020-01-01T00:00:00.000Z",
        archivedAt: "2025-01-01T00:00:00.000Z",
      });
      seedSessions.insert({
        id: "legacy-opencode",
        kind: "structured",
        cli: "opencode",
        nativeSessionId: "native-oc-1",
        projectId: project.id,
        title: "旧 OpenCode 会话",
        cwd: repoDir,
        permMode: "auto",
        status: "disconnected",
        lastActiveAt: "2020-01-01T00:00:00.000Z",
        archivedAt: null,
      });
      seedSessions.insert({
        id: "pty-keep",
        kind: "pty",
        cli: "pty",
        nativeSessionId: null,
        projectId: project.id,
        title: "终端 · pwsh",
        cwd: repoDir,
        permMode: null,
        status: "idle",
        lastActiveAt: null,
        archivedAt: null,
      });

      const seedEngine = new TrackerEngine(seedDb);
      seedEngine.restore();
      seedEngine.process(
        makeLegacyEvent({
          eventId: "hook:legacy-claude:design-feature:2026-11-05T10:00:00.000Z",
          kind: "skill",
          sessionId: "legacy-claude",
          cli: "claude-code",
          skill: "design-feature",
          projectId: project.id,
          evidenceLevel: "verified",
          source: "claude-hook",
        }),
      );
      reqId = seedEngine.snapshot()[0]!.id;

      const memStore = new MemoryStore(seedDb, memoryRoot);
      const sumStore = new SummaryStore(seedDb, memoryRoot);
      memStore.createBatch({ id: "B-legacy-1", requirementId: reqId, projectId: project.id, sourceSessionCount: 1 });
      const cands = memStore.appendCandidates("B-legacy-1", [
        { claim: "既有需求已保存的构建规范", scope: "构建", evidence: "历史批次实证", sourceSessionIds: ["legacy-claude"] },
      ]);
      memStore.finishBatch("B-legacy-1", { status: "completed" });
      memStore.reviewCandidate(cands[0]!.id, "accept");
      sumStore.writeSummary({ requirementId: reqId, projectId: project.id, batchId: "B-legacy-1", content: "# 既有需求总结\n\n历史总结正文。" });

      // 额外通过生产工厂建一条真实 Pi 会话并完成一轮，再关闭模拟应用重启
      const bootAdapter = new AdapterRouter(createDesktopAdapterFactory({ cacheDir: dataDir }));
      try {
        const bootLifecycle = createSessionLifecycle({
          sessions: seedSessions,
          procs: createHostedSessionProcesses(bootAdapter, PTY_STUB, dataDir),
        });
        const createdPi = await bootLifecycle.createStructuredSession({
          cli: "pi",
          cwd: repoDir,
          projectId: project.id,
          model: DEFAULT_MODEL_ID,
          firstMessage: "记录一条 Pi 历史",
        });
        expect(createdPi.ok).toBe(true);
        if (!createdPi.ok) throw new Error("Pi 会话创建失败");
        piSessionId = createdPi.sessionId;
        const deadline = Date.now() + 20_000;
        while (Date.now() < deadline) {
          const tr = await bootAdapter.readTranscript(piSessionId);
          if (tr.some((e) => e.role === "assistant" && e.text.includes("Pi 会话的真实历史回复"))) break;
          await new Promise((r) => setTimeout(r, 50));
        }
      } finally {
        await bootAdapter.dispose();
      }
    } finally {
      seedDb.close();
    }

    // 2) 以生产装配重新打开同一数据库（重启）
    const db = openDatabase(dbPath);
    openedDbs.push(db);
    const projects = new ProjectStore(db);
    const sessions = new SessionStore(db);
    const engine = new TrackerEngine(db);
    engine.restore();

    const adapter = new AdapterRouter(createDesktopAdapterFactory({ cacheDir: dataDir }));
    const procs = createHostedSessionProcesses(adapter, PTY_STUB, dataDir);
    const adoptedIds: string[] = [];
    const spyingProcs = {
      ...procs,
      adopt: async (input: Parameters<typeof procs.adopt>[0]) => {
        adoptedIds.push(`${input.cli}:${input.sessionId}`);
        return procs.adopt(input);
      },
    };
    const lifecycle = createSessionLifecycle({ sessions, procs: spyingProcs });
    await lifecycle.adoptRestored();

    const linked = createLinkedSessionQueries({ tracker: engine.tracker, sessions });
    const memory = openMemoryService({
      db,
      dataRoot: memoryRoot,
      listLinkedStructuredSessions: linked.listLinkedStructuredSessions,
      listLinkedPtySessions: linked.listLinkedPtySessions,
      getRequirementProjectId: (id) => engine.tracker.req(id)?.projectId ?? null,
      getRequirementTitle: (id) => engine.tracker.req(id)?.title ?? null,
      requirementExists: (id) => engine.tracker.req(id) != null,
      ...createExtractionBridges({
        sessions,
        readTranscript: (id) => adapter.readTranscript(id),
        oneShot: adapter.forCli("pi"),
      }),
    }).service;

    const deps: IpcDeps = {
      adapter,
      pty: PTY_STUB,
      projects,
      sessions,
      lifecycle,
      engine,
      memory,
      pickDirectory: async () => null,
      getCurrentProjectId: () => project.id,
      setCurrentProjectId: () => undefined,
    };

    try {
      // 断言 A：adoptRestored 只收养 Pi 会话，绝不收养旧 codex/claude/opencode
      expect(adoptedIds).toEqual([`pi:${piSessionId}`]);

      // 断言 B：session:list / session:archivedList 不展示旧原生 CLI 会话，只展示 Pi 与 PTY
      const listed = await handleIpc(deps, { channel: "session:list", projectId: project.id });
      expect(listed.ok).toBe(true);
      if (listed.ok) {
        expect(listed.sessions?.map((s) => s.id).sort()).toEqual([piSessionId, "pty-keep"].sort());
      }
      const archived = await handleIpc(deps, { channel: "session:archivedList" });
      expect(archived.ok).toBe(true);
      if (archived.ok) {
        expect(archived.sessions).toEqual([]);
      }

      // 断言 C：对旧归档 codex 调 session:unarchive、对退役 CLI 调 session:create 均被拒绝
      const unarch = await handleIpc(deps, { channel: "session:unarchive", sessionId: "legacy-codex-arch" });
      expect(unarch.ok).toBe(false);
      expect(sessions.get("legacy-codex-arch")?.archivedAt).toBe("2025-01-01T00:00:00.000Z");
      for (const retired of ["claude", "codex", "opencode", "fake"] as const) {
        const res = await handleIpc(deps, { channel: "session:create", cli: retired, cwd: repoDir, projectId: project.id });
        expect(res.ok, `生产装配下 session:create cli=${retired} 应失败`).toBe(false);
      }

      // 断言 D：失联处理与自动归档扫描均不改写旧原生 CLI 行；DB 存量行原样保留
      const notified: unknown[] = [];
      const onLoss = createWorkerLossHandler({
        sessions,
        notify: (ev) => notified.push(ev),
        isSupportedCli: procs.isSupportedCli,
      });
      const affected = onLoss({ code: 1, signal: null });
      expect(affected.map((r) => r.id)).not.toContain("legacy-claude");
      expect(sessions.get("legacy-claude")?.status).toBe("idle");

      const scan = await runAutoArchiveScan({ sessions, pty: PTY_STUB, lifecycle }, { enabled: true, days: 1 }, new Date("2026-12-04T00:00:00.000Z"));
      expect(scan.failed).toBe(0);
      expect(sessions.get("legacy-opencode")?.archivedAt).toBeNull();
      expect(sessions.get("legacy-claude")?.archivedAt).toBeNull();

      // 断言 E（AC4 读回）：既有项目、旧枚举值阶段依据、总结、已保存知识与新 Pi 历史全部可读回
      const projList = await handleIpc(deps, { channel: "project:list" });
      expect(projList.ok && projList.projects?.some((p) => p.id === project.id)).toBe(true);

      const board = await handleIpc(deps, { channel: "kanban:list", projectId: project.id });
      expect(board.ok).toBe(true);
      if (board.ok) {
        const req = board.requirements?.find((r) => r.id === reqId);
        expect(req).toMatchObject({
          stage: "Design",
          uncertain: false,
          stageBasis: { kind: "skill", skill: "design-feature", cli: "claude-code", evidenceLevel: "verified" },
        });
      }

      const reqMem = await handleMemoryIpc({ memory }, { channel: "memory:requirementMemory", requirementId: reqId });
      expect(reqMem.ok).toBe(true);
      if (reqMem.ok && "summary" in reqMem) {
        expect(reqMem.summary?.content).toContain("历史总结正文");
      }
      const projMem = await handleMemoryIpc({ memory }, { channel: "memory:projectMemory", projectId: project.id });
      expect(projMem.ok).toBe(true);
      if (projMem.ok && "knowledge" in projMem) {
        expect(projMem.knowledge?.some((k) => k.claim === "既有需求已保存的构建规范")).toBe(true);
      }

      const piHist = await handleIpc(deps, { channel: "session:readHistory", sessionId: piSessionId });
      expect(piHist.ok).toBe(true);
      if (piHist.ok) {
        const text = (piHist.events ?? [])
          .filter((e): e is Extract<typeof e, { type: "message_delta" }> => e.type === "message_delta")
          .map((e) => e.delta)
          .join("");
        expect(text).toContain("Pi 会话的真实历史回复");
      }
    } finally {
      await adapter.dispose();
    }
  }, 45_000);
});

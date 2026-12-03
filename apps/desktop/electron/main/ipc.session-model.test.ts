// 用途：会话已选模型在 IPC 路由层的密封测试（#101 / spec #98 US04）—— session:create 随行落库并在 session:list 回带、
// session:setModel 成功后落库 / 失败不落库、断开的 Pi 会话可以重选模型（恢复时用新的选择）而其它 CLI 的断开会话仍拒绝、忙态拒绝且不落库
import { afterEach, describe, expect, it } from "vitest";
import { FakeAdapter, type SetModelInput } from "@kanban/cli-host";
import type { CliKind } from "@kanban/ipc-schema";
import { TrackerEngine } from "@kanban/tracker";
import { openDatabase, type SqliteDb } from "./db";
import { handleIpc, type IpcDeps } from "./ipc";
import type { PtyHost } from "./pty-host";
import { ProjectStore } from "./project-store";
import { createAdapterSessionProcesses, createSessionLifecycle } from "./session-lifecycle";
import { SessionStore, type SessionRecord } from "./session-store";

let db: SqliteDb | null = null;
afterEach(() => {
  db?.close();
  db = null;
});

/** 记录 setModel 调用的 Fake（不要求会话已登记——断开会话的重选由 adapter 侧按「只登记选择」处理，这里只看路由与落库） */
class RecordingAdapter extends FakeAdapter {
  readonly modelCalls: SetModelInput[] = [];
  failNext = false;
  override setModel(input: SetModelInput): Promise<{ model: string }> {
    this.modelCalls.push(input);
    if (this.failNext) {
      this.failNext = false;
      return Promise.reject(new Error("模型不可用（注入）"));
    }
    return Promise.resolve({ model: input.model });
  }
}

function makeDeps(adapter: RecordingAdapter): { deps: IpcDeps; sessions: SessionStore } {
  db = openDatabase(":memory:");
  const pty = { spawn: () => ({ ok: true, label: "pwsh", shell: "pwsh.exe", cwd: "C:\\p" }), write: () => ({ ok: true }), resize: () => undefined, kill: () => undefined, isRunning: () => false, killAll: () => undefined } as unknown as PtyHost;
  const sessions = new SessionStore(db);
  let currentProjectId: string | null = null;
  const deps: IpcDeps = {
    adapter,
    engine: new TrackerEngine(db),
    projects: new ProjectStore(db),
    sessions,
    lifecycle: createSessionLifecycle({ sessions, procs: createAdapterSessionProcesses(adapter, pty) }),
    pickDirectory: async () => null,
    getCurrentProjectId: () => currentProjectId,
    setCurrentProjectId: (id) => {
      currentProjectId = id;
    },
    pty,
  };
  return { deps, sessions };
}

function seededSession(sessions: SessionStore, partial: Partial<SessionRecord>): void {
  sessions.insert({
    id: "s-seeded",
    kind: "structured",
    cli: "claude",
    nativeSessionId: "seeded",
    projectId: null,
    title: "登记的会话",
    cwd: "C:\\repo",
    permMode: "auto",
    status: "idle",
    lastActiveAt: null,
    archivedAt: null,
    ...partial,
  });
}

async function modelOf(deps: IpcDeps, sessionId: string): Promise<string | null | undefined> {
  const r = await handleIpc(deps, { channel: "session:list" });
  return r.ok ? r.sessions?.find((s) => s.id === sessionId)?.model : undefined;
}

describe("会话已选模型的落库与回带（#101）", () => {
  it("session:create 随行落库：session:list 行回带 model（重启恢复据此原样恢复选择）", async () => {
    const adapter = new RecordingAdapter();
    const { deps } = makeDeps(adapter);
    const created = await handleIpc(deps, { channel: "session:create", cli: "fake", cwd: "C:\\p", model: "fake-standard" });
    expect(created.ok).toBe(true);
    if (created.ok) expect(await modelOf(deps, created.sessionId!)).toBe("fake-standard");
  });

  it("session:setModel 成功后落库并回传实际模型；adapter 失败则不落库（DB 保持旧值）", async () => {
    const adapter = new RecordingAdapter();
    const { deps } = makeDeps(adapter);
    const created = await handleIpc(deps, { channel: "session:create", cli: "fake", cwd: "C:\\p", model: "fake-standard" });
    const sessionId = created.ok ? created.sessionId! : "";
    const r = await handleIpc(deps, { channel: "session:setModel", sessionId, model: "fake-lite" });
    expect(r).toMatchObject({ ok: true, model: "fake-lite" });
    expect(await modelOf(deps, sessionId)).toBe("fake-lite");

    adapter.failNext = true;
    const failed = await handleIpc(deps, { channel: "session:setModel", sessionId, model: "fake-other" });
    expect(failed.ok).toBe(false);
    expect(await modelOf(deps, sessionId)).toBe("fake-lite");
  });
});

describe("断开会话的重选（#101 收口 #100 的已接受限制）", () => {
  it("断开的 Pi 会话可以重选模型：adapter 校验目录后只登记选择，DB 更新（恢复时用新的选择）", async () => {
    const adapter = new RecordingAdapter();
    const { deps, sessions } = makeDeps(adapter);
    seededSession(sessions, { id: "s-pi", cli: "pi", nativeSessionId: "s-pi", model: "fake/model-a", status: "disconnected" });
    const r = await handleIpc(deps, { channel: "session:setModel", sessionId: "s-pi", model: "fake/model-b" });
    expect(r).toMatchObject({ ok: true, model: "fake/model-b" });
    expect(adapter.modelCalls).toEqual([{ sessionId: "s-pi", model: "fake/model-b" }]);
    expect(sessions.get("s-pi")?.model).toBe("fake/model-b");
  });

  it.each(["claude", "codex", "opencode", "fake"] as CliKind[])("断开的 %s 会话仍然拒绝（恢复后可切换），不调用 adapter、不落库", async (cli) => {
    const adapter = new RecordingAdapter();
    const { deps, sessions } = makeDeps(adapter);
    seededSession(sessions, { cli, nativeSessionId: `n-${cli}`, model: "old/model", status: "disconnected" });
    const r = await handleIpc(deps, { channel: "session:setModel", sessionId: "s-seeded", model: "new/model" });
    expect(r).toMatchObject({ ok: false, error: { code: "E_INTERNAL", message: expect.stringContaining("会话已断开") } });
    expect(adapter.modelCalls).toEqual([]);
    expect(sessions.get("s-seeded")?.model).toBe("old/model");
  });

  it("忙态（running / waiting）拒绝且不落库", async () => {
    const adapter = new RecordingAdapter();
    const { deps, sessions } = makeDeps(adapter);
    for (const status of ["running", "waiting"] as const) {
      seededSession(sessions, { id: `s-${status}`, cli: "pi", nativeSessionId: `n-${status}`, model: "old/model", status });
      const r = await handleIpc(deps, { channel: "session:setModel", sessionId: `s-${status}`, model: "new/model" });
      expect(r).toMatchObject({ ok: false, error: { message: expect.stringContaining("本轮进行中") } });
      expect(sessions.get(`s-${status}`)?.model).toBe("old/model");
    }
    expect(adapter.modelCalls).toEqual([]);
  });
});

// 用途：会话已选模型在生命周期编排里的密封测试（#101 / spec #98 US04）—— 创建时随行落库 adapter 实际采用的 model；
// 启动收养（adoptRestored）与取消归档（unarchive）把行里登记的 model 传给 adopt（Pi 恢复以它为准）；没有登记的行不传
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { AdoptSessionInput, CreateSessionInput } from "@kanban/cli-host";
import { openDatabase, type SqliteDb } from "./db";
import { createSessionLifecycle, type SessionProcesses } from "./session-lifecycle";
import { SessionStore, type SessionRecord } from "./session-store";
import { rmTmpDir } from "../../tests/rm-tmp-dir";

let tmpRoot = "";
let db: SqliteDb | null = null;
afterEach(() => {
  db?.close();
  db = null;
  if (tmpRoot) {
    rmTmpDir(tmpRoot);
    tmpRoot = "";
  }
});

/** 记录型 procs：只关心 createSession 返回的 model 与 adopt 收到的输入 */
function makeProcs(modelByCreate = "fake/model-a"): { procs: SessionProcesses; adopted: AdoptSessionInput[]; created: CreateSessionInput[] } {
  const adopted: AdoptSessionInput[] = [];
  const created: CreateSessionInput[] = [];
  let seq = 0;
  const procs: SessionProcesses = {
    createSession: async (input) => {
      created.push(input);
      seq += 1;
      return { sessionId: `s-${seq}`, nativeSessionId: `native-${seq}`, model: modelByCreate };
    },
    sendTurn: async () => undefined,
    interrupt: async () => undefined,
    terminate: async () => undefined,
    adopt: async (input) => {
      adopted.push(input);
    },
    spawnTerminal: () => ({ ok: true, label: "pwsh", shell: "pwsh.exe", cwd: "C:\\p" }),
    writeTerminal: () => ({ ok: true }),
    disposeAll: async () => undefined,
    killAll: () => undefined,
    hasPersistedHistory: () => false,
    setPermMode: async () => undefined,
    isSupportedCli: () => true,
  };
  return { procs, adopted, created };
}

function makeStore(): SessionStore {
  tmpRoot = mkdtempSync(join(tmpdir(), "kb-lc-model-"));
  db = openDatabase(join(tmpRoot, "test.db"));
  return new SessionStore(db);
}

function record(partial: Partial<SessionRecord>): SessionRecord {
  return {
    id: "s-1",
    kind: "structured",
    cli: "pi",
    nativeSessionId: "native-1",
    projectId: null,
    title: "会话",
    cwd: "C:\\repo",
    permMode: "auto",
    status: "idle",
    lastActiveAt: null,
    archivedAt: null,
    ...partial,
  };
}

describe("会话已选模型 × 生命周期编排（#101）", () => {
  it("createStructuredSession：adapter 实际采用的 model 随会话行落库", async () => {
    const store = makeStore();
    const { procs } = makeProcs("fake/model-a");
    const r = await createSessionLifecycle({ sessions: store, procs }).createStructuredSession({ cli: "pi", cwd: "C:\\repo", model: "fake/model-a" });
    expect(r).toMatchObject({ ok: true, model: "fake/model-a" });
    expect(store.get((r as { sessionId: string }).sessionId)?.model).toBe("fake/model-a");
  });

  it("adoptRestored：行里登记的 model 传给 adopt；没有登记的行不带 model 键", async () => {
    const store = makeStore();
    store.insert(record({ id: "s-with", nativeSessionId: "native-with", model: "fake/model-b" }));
    store.insert(record({ id: "s-without", nativeSessionId: "native-without" }));
    const { procs, adopted } = makeProcs();
    await createSessionLifecycle({ sessions: store, procs }).adoptRestored();
    expect(adopted.map((a) => [a.sessionId, a.model]).sort()).toEqual([
      ["s-with", "fake/model-b"],
      ["s-without", undefined],
    ]);
  });

  it("unarchive：重新收养时同样带上登记的 model", async () => {
    const store = makeStore();
    store.insert(record({ id: "s-arch", nativeSessionId: "native-arch", model: "fake/model-c", archivedAt: "2026-12-01T00:00:00.000Z" }));
    const { procs, adopted } = makeProcs();
    await createSessionLifecycle({ sessions: store, procs }).unarchive("s-arch");
    expect(adopted).toEqual([{ sessionId: "s-arch", nativeSessionId: "native-arch", cwd: "C:\\repo", permMode: "auto", model: "fake/model-c", cli: "pi" }]);
  });
});

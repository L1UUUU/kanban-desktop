// 用途：Worker 失联处理的密封测试（#100 / ID02、US08）—— 真 SQLite store + 通知收集器：意外退出后受影响的结构化会话统一置断开并逐条通知 renderer
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { SessionEventWire } from "@kanban/ipc-schema";
import { openDatabase, type SqliteDb } from "./db";
import { SessionStore, type SessionRecord } from "./session-store";
import { createWorkerLossHandler } from "./worker-loss";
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

/** 真 SQLite 夹具（预置 p-1 项目行满足外键） */
function makeStore(): SessionStore {
  tmpRoot = mkdtempSync(join(tmpdir(), "kb-worker-loss-"));
  db = openDatabase(join(tmpRoot, "test.db"));
  db.prepare("INSERT INTO projects (id, name, canonical_path, status, created_at) VALUES ('p-1', 'p-1', 'C:\\p-1', 'ok', '2026-12-02T00:00:00.000Z')").run();
  return new SessionStore(db);
}

function row(id: string, partial: Partial<SessionRecord> = {}): SessionRecord {
  return { id, kind: "structured", cli: "pi", nativeSessionId: id, projectId: "p-1", title: id, cwd: "C:\\repo", permMode: "auto", status: "idle", lastActiveAt: null, archivedAt: null, ...partial };
}

describe("handleWorkerLoss（Worker 意外退出后的 Main 侧处理）", () => {
  it("未归档且不是 disconnected 的结构化会话全部置 disconnected（运行 / 等待审批 / 空闲都受影响），逐条通知 renderer；已断开与已归档的不动，PTY 不动", () => {
    const sessions = makeStore();
    sessions.insert(row("s-running", { status: "running" }));
    sessions.insert(row("s-waiting", { status: "waiting" }));
    sessions.insert(row("s-idle", { status: "idle" }));
    sessions.insert(row("s-already", { status: "disconnected" }));
    sessions.insert(row("s-archived", { status: "running" }));
    sessions.archive("s-archived", "2026-12-02T08:00:00.000Z");
    sessions.insert({ ...row("tty-1"), kind: "pty", cli: "pty", nativeSessionId: null, permMode: null, status: "idle" });
    const notifications: SessionEventWire[] = [];
    const handle = createWorkerLossHandler({
      sessions,
      notify: (event) => notifications.push(event),
      isSupportedCli: (cli) => cli === "pi",
    });

    const affected = handle({ code: 1, signal: null });

    expect(affected.map((r) => r.id).sort()).toEqual(["s-idle", "s-running", "s-waiting"]);
    expect(sessions.get("s-running")?.status).toBe("disconnected"); // 退出运行 / 等待态
    expect(sessions.get("s-waiting")?.status).toBe("disconnected");
    expect(sessions.get("s-idle")?.status).toBe("disconnected");
    expect(sessions.get("s-already")?.status).toBe("disconnected");
    expect(sessions.get("s-archived")?.status).toBe("running"); // 已归档行：未归档守卫使其不被改写
    expect(sessions.get("tty-1")?.status).toBe("idle"); // PTY 由宿主管理，不随 Worker 失联
    expect(notifications.map((n) => n.sessionId).sort()).toEqual(["s-idle", "s-running", "s-waiting"]);
    for (const n of notifications) {
      expect(n.type).toBe("disconnected");
      if (n.type === "disconnected") expect(n.message).toContain("1"); // 退出码进入给用户看的原因
    }
    // 恢复入口 = 断开态：会话行保留（不删、不归档），可继续走 readHistory / resume
    expect(sessions.list().map((r) => r.id).sort()).toEqual(["s-already", "s-idle", "s-running", "s-waiting", "tty-1"]);
  });

  it("没有受影响会话时不通知；重复处理幂等（已是断开态的会话不再通知）", () => {
    const sessions = makeStore();
    sessions.insert(row("s-idle"));
    const notifications: SessionEventWire[] = [];
    const handle = createWorkerLossHandler({
      sessions,
      notify: (event) => notifications.push(event),
      isSupportedCli: (cli) => cli === "pi",
    });
    handle({ code: 1, signal: null });
    expect(notifications).toHaveLength(1);
    handle({ code: 1, signal: null }); // 同一批会话再次失联（重建后又退出）
    expect(notifications).toHaveLength(1);
  });

  it("isSupportedCli 过滤退役运行时：旧 CLI 会话行不被置断开也不发通知", () => {
    const sessions = makeStore();
    sessions.insert(row("s-pi", { cli: "pi", status: "running" }));
    sessions.insert(row("s-legacy", { cli: "claude", status: "idle" }));
    const notifications: SessionEventWire[] = [];
    const handle = createWorkerLossHandler({
      sessions,
      notify: (event) => notifications.push(event),
      isSupportedCli: (cli) => cli === "pi",
    });
    const affected = handle({ code: 1, signal: null });
    expect(affected.map((r) => r.id)).toEqual(["s-pi"]);
    expect(sessions.get("s-pi")?.status).toBe("disconnected");
    expect(sessions.get("s-legacy")?.status).toBe("idle");
    expect(notifications.map((n) => n.sessionId)).toEqual(["s-pi"]);
  });
});

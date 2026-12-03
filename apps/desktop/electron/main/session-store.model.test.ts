// 用途：sessions 表「已选模型」列的 store 读写密封测试（#101 / spec #98 US04）—— insert / get / list 往返、updateModel 落库、
// 关闭重开同一库文件后选择仍在（重启后原样恢复、不自动换模型）、不写 model 的行读回 null
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { openDatabase, type SqliteDb } from "./db";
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

function makeRecord(partial: Partial<SessionRecord> = {}): SessionRecord {
  return {
    id: "s-1",
    kind: "structured",
    cli: "pi",
    nativeSessionId: "s-1",
    projectId: null,
    title: "新会话 · Pi",
    cwd: "C:\\repo",
    permMode: "auto",
    status: "idle",
    lastActiveAt: null,
    archivedAt: null,
    ...partial,
  };
}

describe("SessionStore · 已选模型（#101）", () => {
  it("insert 带 model → get / list 读回；不写 model 的行读回 null；archive 后 archivedList 也带 model", () => {
    tmpRoot = mkdtempSync(join(tmpdir(), "kb-sessmodel-"));
    db = openDatabase(":memory:");
    const store = new SessionStore(db);
    store.insert(makeRecord({ id: "s-1", model: "openai/gpt-6-luna" }));
    store.insert(makeRecord({ id: "s-2", nativeSessionId: "s-2" }));
    expect(store.get("s-1")?.model).toBe("openai/gpt-6-luna");
    expect(store.get("s-2")?.model).toBeNull();
    expect(Object.fromEntries(store.list().map((r) => [r.id, r.model]))).toEqual({ "s-1": "openai/gpt-6-luna", "s-2": null });
    store.archive("s-1", "2026-12-03T00:00:00.000Z");
    expect(store.listArchived()[0]).toMatchObject({ id: "s-1", model: "openai/gpt-6-luna" });
  });

  it("updateModel 落库；关闭连接后重开同一库文件，选择原样还在（重启恢复不换模型）", () => {
    tmpRoot = mkdtempSync(join(tmpdir(), "kb-sessmodel-"));
    const path = join(tmpRoot, "kanban.db");
    db = openDatabase(path);
    new SessionStore(db).insert(makeRecord({ id: "s-1", model: "fake/model-a" }));
    db.close();
    db = openDatabase(path);
    const store = new SessionStore(db);
    expect(store.get("s-1")?.model).toBe("fake/model-a");
    store.updateModel("s-1", "fake/model-b");
    expect(store.get("s-1")?.model).toBe("fake/model-b");
    db.close();
    db = openDatabase(path);
    expect(new SessionStore(db).get("s-1")?.model).toBe("fake/model-b");
    // 不存在的行：no-op 不抛
    new SessionStore(db).updateModel("nope", "x");
  });
});

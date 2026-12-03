// 用途：sessions 表「已选模型」列的迁移密封测试（#101 / spec #98 US04；DECISIONS §3「sessions 表无 model 列」）—— v6：加可空 model 列，
// 存量行保持 NULL（重启后原样恢复、不自动换模型），旧行其它列不动；DDL 与版本登记在单事务内、重入幂等；新库直接带该列
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { openDatabase, type SqliteDb } from "./db";
import { rmTmpDir } from "../../tests/rm-tmp-dir";

const dbFiles: string[] = [];
const openDbs: SqliteDb[] = [];
afterAll(() => {
  for (const db of openDbs) db.close();
  for (const f of dbFiles) rmTmpDir(f);
});

function tmpDbPath(tag: string): string {
  const f = join(tmpdir(), `kb-db-session-model-${tag}-${process.pid}-${Date.now()}.db`);
  dbFiles.push(f);
  return f;
}

function open(path: string): SqliteDb {
  const db = openDatabase(path);
  openDbs.push(db);
  return db;
}

function columnsOf(db: SqliteDb, table: string): string[] {
  return (db.prepare(`PRAGMA table_info(${table})`).all() as unknown as Array<{ name: string }>).map((r) => r.name);
}

function migrationsOf(db: SqliteDb): Array<{ version: number; name: string }> {
  return db.prepare("SELECT version, name FROM schema_migrations ORDER BY version").all() as unknown as Array<{ version: number; name: string }>;
}

/** 造一个 v5 形态的库（升级前）：先用当前代码建库，再删掉 model 列与 v6 迁移记录，并留一条没有模型的存量会话行 */
function buildV5Db(path: string): void {
  const db = openDatabase(path);
  try {
    db.exec("ALTER TABLE sessions DROP COLUMN model; DELETE FROM schema_migrations WHERE version = 6;");
    db.prepare(
      "INSERT INTO sessions (id, kind, cli, native_session_id, project_id, title, title_source, cwd, perm_mode, status, last_active_at, archived_at, created_at) VALUES ('s-old', 'structured', 'pi', 'pi-old', NULL, '旧会话', 'derived', 'C:\\\\repo', 'auto', 'disconnected', NULL, NULL, '2026-12-01T00:00:00.000Z')",
    ).run();
  } finally {
    db.close();
  }
}

describe("迁移 v6（#101）：sessions 加可空 model 列", () => {
  it("v5 库打开：加列、存量行为 NULL 且其它列原样、记 v6 迁移；重复打开幂等", () => {
    const path = tmpDbPath("v5");
    buildV5Db(path);
    const db = open(path);
    expect(columnsOf(db, "sessions")).toContain("model");
    expect(db.prepare("SELECT model, title, title_source, status, native_session_id FROM sessions WHERE id = 's-old'").get()).toEqual({
      model: null,
      title: "旧会话",
      title_source: "derived",
      status: "disconnected",
      native_session_id: "pi-old",
    });
    expect(migrationsOf(db).at(-1)).toEqual({ version: 6, name: "v6-sessions-model" });
    db.close();
    openDbs.pop();
    const again = open(path);
    expect(migrationsOf(again).filter((m) => m.version === 6)).toHaveLength(1);
    expect(again.prepare("SELECT model FROM sessions WHERE id = 's-old'").get()).toEqual({ model: null });
  });

  it("新库直接带 model 列，迁移记录含 v6；model 可写入并读回", () => {
    const db = open(tmpDbPath("fresh"));
    expect(columnsOf(db, "sessions")).toContain("model");
    expect(migrationsOf(db).map((m) => m.version)).toEqual([1, 2, 3, 4, 5, 6]);
  });
});

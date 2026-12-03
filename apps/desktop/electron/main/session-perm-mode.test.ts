// 用途：会话级权限档位变更的 Main 侧密封测试（#102 / US07；A 类）—— 经真实 handleIpc + createSessionLifecycle + SessionStore（SQLite）：
// session:setPermMode 把档位下发到 adapter 并落库；运行中（running / waiting）也可切；运行时拒绝时不落库且错误直达调用方（界面可回滚）；
// 关库重开后档位保留，启动收养按库里的档位把会话交给 adapter（重启后读回）；PTY 行与未知会话的拒绝形状。被测 adapter 用 FakeAdapter。
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { AdapterError, FakeAdapter, type AdoptSessionInput, type CliAdapter } from "@kanban/cli-host";
import { TrackerEngine } from "@kanban/tracker";
import { handleIpc, type IpcDeps } from "./ipc";
import { openDatabase, type SqliteDb } from "./db";
import { ProjectStore } from "./project-store";
import { createAdapterSessionProcesses, createSessionLifecycle, type SessionProcesses } from "./session-lifecycle";
import { SessionStore } from "./session-store";
import type { PtyHost } from "./pty-host";
import { rmTmpDir } from "../../tests/rm-tmp-dir";

const roots: string[] = [];
const dbs: SqliteDb[] = [];
afterEach(() => {
  for (const db of dbs.splice(0)) db.close();
  for (const root of roots.splice(0)) rmTmpDir(root);
});

/** 不触终端的 PTY 宿主替身 */
const PTY_STUB: PtyHost = {
  spawn: () => ({ ok: true, label: "pwsh", shell: "pwsh.exe", cwd: "C:\\" }),
  write: () => ({ ok: true }),
  resize: () => undefined,
  kill: () => undefined,
  isRunning: () => false,
  killAll: () => undefined,
};

/** 一套 Main 侧装配：库文件在临时目录（可关库重开模拟重启）；adapter 缺省 FakeAdapter */
function makeDepsPath(adapter: CliAdapter = new FakeAdapter()): { deps: IpcDeps; dbPath: string; sessions: SessionStore } {
  const root = mkdtempSync(join(tmpdir(), "kb-perm-"));
  roots.push(root);
  const dbPath = join(root, "kanban.db");
  const db = openDatabase(dbPath);
  dbs.push(db);
  const sessions = new SessionStore(db);
  let current: string | null = null;
  const deps: IpcDeps = {
    adapter,
    pty: PTY_STUB,
    projects: new ProjectStore(db),
    sessions,
    lifecycle: createSessionLifecycle({ sessions, procs: createAdapterSessionProcesses(adapter, PTY_STUB) }),
    engine: new TrackerEngine(db),
    pickDirectory: async () => null,
    getCurrentProjectId: () => current,
    setCurrentProjectId: (id) => {
      current = id;
    },
  };
  return { deps, dbPath, sessions };
}

/** 建一条结构化会话行（经 IPC 创建）并返回 id */
async function createSession(deps: IpcDeps, permMode: "ask" | "auto" | "full" = "ask"): Promise<string> {
  const r = await handleIpc(deps, { channel: "session:create", cli: "fake", cwd: "C:\\p", permMode });
  if (!r.ok) throw new Error(JSON.stringify(r.error));
  return r.sessionId!;
}

const setPerm = (deps: IpcDeps, sessionId: string, permMode: "ask" | "auto" | "full") => handleIpc(deps, { channel: "session:setPermMode", sessionId, permMode });

describe("session:setPermMode（#102 / US07）", () => {
  it("把档位下发到 adapter 并落库；运行中（running / waiting）也可切——下一个工具动作按新档位判定", async () => {
    const adapter = new FakeAdapter();
    const spy = vi.spyOn(adapter, "setPermMode");
    const { deps, sessions } = makeDepsPath(adapter);
    const sessionId = await createSession(deps, "ask");
    expect(sessions.get(sessionId)?.permMode).toBe("ask");

    expect(await setPerm(deps, sessionId, "full")).toEqual({ ok: true });
    expect(spy).toHaveBeenCalledWith({ sessionId, permMode: "full" });
    expect(sessions.get(sessionId)?.permMode).toBe("full");

    // 运行中（事件泵落库的 running / waiting）不拒绝切换：由运行时在工具执行前按新档位判定
    for (const status of ["running", "waiting"] as const) {
      sessions.updateStatus(sessionId, status);
      expect(await setPerm(deps, sessionId, "auto")).toEqual({ ok: true });
      expect(sessions.get(sessionId)?.permMode).toBe("auto");
    }
  });

  it("运行时拒绝时不落库，错误码直达调用方（界面据此回滚）；adapter 异常同理", async () => {
    const adapter = new FakeAdapter();
    const { deps, sessions } = makeDepsPath(adapter);
    const sessionId = await createSession(deps, "ask");
    vi.spyOn(adapter, "setPermMode").mockRejectedValueOnce(new AdapterError("E_INTERNAL", "运行时拒绝（注入）"));
    expect(await setPerm(deps, sessionId, "full")).toMatchObject({ ok: false, error: { code: "E_INTERNAL", message: expect.stringContaining("运行时拒绝") } });
    expect(sessions.get(sessionId)?.permMode).toBe("ask"); // 库与界面都保持原值

    vi.spyOn(adapter, "setPermMode").mockRejectedValueOnce(new Error("worker 已退出"));
    expect(await setPerm(deps, sessionId, "full")).toMatchObject({ ok: false, error: { code: "E_INTERNAL" } });
    expect(sessions.get(sessionId)?.permMode).toBe("ask");
  });

  it("未知会话 → E_SESSION_NOT_FOUND；PTY 行 → 拒绝；非法档位 → E_SCHEMA", async () => {
    const { deps, sessions } = makeDepsPath();
    const sessionId = await createSession(deps, "auto");
    expect(await setPerm(deps, "nope", "full")).toMatchObject({ ok: false, error: { code: "E_SESSION_NOT_FOUND" } });
    sessions.insert({ id: "term-1", kind: "pty", cli: "pty", nativeSessionId: null, projectId: null, title: "终端", cwd: null, permMode: null, lastActiveAt: null, archivedAt: null });
    expect(await setPerm(deps, "term-1", "full")).toMatchObject({ ok: false, error: { code: "E_INTERNAL", message: expect.stringContaining("PTY") } });
    expect(await handleIpc(deps, { channel: "session:setPermMode", sessionId, permMode: "yolo" as never })).toMatchObject({ ok: false, error: { code: "E_SCHEMA" } });
    expect(sessions.get("term-1")?.permMode).toBeNull();
    expect(sessions.get(sessionId)?.permMode).toBe("auto");
  });

  it("重启后档位保留：关库重开读到切换后的值；启动收养把它连同会话身份一起交给 adapter", async () => {
    const { deps, dbPath } = makeDepsPath();
    const sessionId = await createSession(deps, "ask");
    expect((await setPerm(deps, sessionId, "full")).ok).toBe(true);

    // 应用重启：同一库文件的新连接
    dbs.shift()?.close();
    const reopened = openDatabase(dbPath);
    dbs.push(reopened);
    const fresh = new SessionStore(reopened);
    expect(fresh.get(sessionId)?.permMode).toBe("full");

    // 启动收养：按库里的档位把会话交给 adapter（恢复后按它判定）
    const adopted: AdoptSessionInput[] = [];
    const procs = { adopt: async (input: AdoptSessionInput & { cli: string }) => void adopted.push(input), isSupportedCli: () => true } as unknown as SessionProcesses;
    await createSessionLifecycle({ sessions: fresh, procs }).adoptRestored();
    expect(adopted).toHaveLength(1);
    expect(adopted[0]).toMatchObject({ sessionId, permMode: "full" });
  });
});

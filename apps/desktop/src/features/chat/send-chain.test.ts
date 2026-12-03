// 用途：消息旅程编排密封测试（arch C7；原 slash-dispatch-exec 直测 + use-chat 的 submitDraftChain 直测合并至此）——
// 真 ChatStore + 内存 fake transport 直测：会话态发送（透传/展开/fail-closed、session:send 派生标题回写）、
// 草稿态提交（派发判定 + session:create+firstMessage 原子链：展开文本覆盖草稿原文、守卫、回滚撤销、参数下发），
// 错误回流断言经 store 错误槽（会话 lastError / 草稿 submitError）（无 React 树、无 fs/db/进程）
import { describe, expect, it } from "vitest";
import type { IpcRequest, IpcResult } from "@kanban/ipc-schema";
import type { ChatTransport } from "../../lib/kanban-api";
import { ChatStore, type ChatStoreDeps } from "./chat-store";
import { ComposerCommandSource } from "./composer-command-source";
import { sendSessionText, submitDraftFirstMessage, type SendEnv } from "./send-chain";

/** 最小构造依赖（本套不驱动 PTY 草稿 IPC 链路） */
const MIN_DEPS: ChatStoreDeps = {
  invoke: () => Promise.resolve({ ok: false, error: { code: "E_INTERNAL", message: "stub" } } satisfies IpcResult),
  disposeTerminal: () => undefined,
};

/** 取结构化草稿数据（收窄断言辅助：快照草稿为判别联合，arch C8） */
function structuredDraft(store: ChatStore) {
  const d = store.getSnapshot().draft;
  if (!d || d.kind !== "structured") throw new Error("结构化草稿不在位");
  return d.data;
}

/** 取结构化会话视图（收窄断言：本套用例登记的均为结构化会话） */
function structured(store: ChatStore, id: string) {
  const s = store.getSession(id);
  if (!s || s.kind !== "structured") throw new Error(`会话 ${id} 非结构化视图`);
  return s;
}

/** 记录调用并按通道回放结果的 fake transport */
function makeTransport(results: Partial<Record<string, IpcResult>> = {}): ChatTransport & { calls: IpcRequest[] } {
  const calls: IpcRequest[] = [];
  return {
    calls,
    invoke: async (req) => {
      calls.push(req);
      return results[req.channel] ?? { ok: true };
    },
    onEvent: () => () => undefined,
    onTerminalEvent: () => () => undefined,
    onTrackerEvent: () => () => undefined,
  };
}

/** 空目录命令源 */
function emptySource(): ComposerCommandSource {
  return new ComposerCommandSource(async () => ({ ok: true, commands: [] }));
}

interface EnvHarness {
  env: SendEnv;
  store: ChatStore;
  transport: ReturnType<typeof makeTransport>;
}

describe("sendSessionText（会话态发送编排）", () => {
  it("透传原文：用户气泡与 session:send 载荷均为原文；返回已消费", async () => {
    const store = new ChatStore(MIN_DEPS);
    store.registerSession({ sessionId: "s1", cli: "pi", title: "会话", permMode: "auto", cwd: "C:\\proj", projectId: "p1" });
    store.setActive("s1");
    const transport = makeTransport();
    const env: SendEnv = { store, transport, commands: emptySource() };
    expect(await sendSessionText(env, "s1", "/design-feature 拆分")).toBe("consumed");
    const s = structured(store, "s1");
    expect(s.items.at(-1)).toMatchObject({ kind: "user", text: "/design-feature 拆分" });
    expect(transport.calls).toEqual([{ channel: "session:send", sessionId: "s1", text: "/design-feature 拆分" }]);
  });
});

describe("session:send 响应 title 消费（#94：派生标题即时刷新侧栏）", () => {
  it("响应带 title：本地回写会话标题（无需事件推送）", async () => {
    const store = new ChatStore(MIN_DEPS);
    store.registerSession({ sessionId: "s1", cli: "claude", title: "新会话 · Claude", permMode: "auto", cwd: "C:\\proj", projectId: "p1" });
    store.setActive("s1");
    const transport = makeTransport({ "session:send": { ok: true, title: "第一条正经消息" } });
    const env: SendEnv = { store, transport, commands: emptySource() };
    await sendSessionText(env, "s1", "第一条正经消息");
    expect(store.getSession("s1")?.title).toBe("第一条正经消息");
  });

  it("响应不带 title（已派生/manual 门控未生效）：标题保持不动", async () => {
    const store = new ChatStore(MIN_DEPS);
    store.registerSession({ sessionId: "s1", cli: "claude", title: "我起的名字", permMode: "auto", cwd: "C:\\proj", projectId: "p1" });
    store.setActive("s1");
    const transport = makeTransport({ "session:send": { ok: true } });
    const env: SendEnv = { store, transport, commands: emptySource() };
    await sendSessionText(env, "s1", "第二条消息");
    expect(store.getSession("s1")?.title).toBe("我起的名字");
  });
});

describe("submitDraftFirstMessage（草稿态提交编排：session:create+firstMessage 原子链）", () => {
  /** 装配：结构化草稿 + 可编程 create 应答 */
  function makeClaudeDraftHarness(create: IpcResult): EnvHarness {
    const store = new ChatStore(MIN_DEPS);
    store.openDraft({ cli: "pi", cwd: "C:\\repo", title: "草稿会话", model: "openai/gpt-6-luna" });
    store.updateDraft({ input: "首条消息" });
    const transport = makeTransport({ "session:create": create });
    const env: SendEnv = { store, transport, commands: emptySource() };
    return { env, store, transport };
  }

  it("成功：登记会话并激活 + 首条消息本地回显 + 草稿丢弃", async () => {
    const t = makeClaudeDraftHarness({ ok: true, sessionId: "s-1", cli: "pi", title: "草稿会话" });
    expect(await submitDraftFirstMessage(t.env)).toBe("consumed");
    const snap = t.store.getSnapshot();
    expect(snap.draft).toBeNull(); // 草稿已丢
    expect(snap.activeId).toBe("s-1");
    expect(structured(t.store, "s-1").items).toEqual([{ kind: "user", itemId: expect.stringMatching(/^u-/), text: "首条消息" }]); // 本地回显
    expect(t.transport.calls.filter((r) => r.channel === "session:create")).toHaveLength(1);
  });

  it("成功：create 响应元数据回填（dirIdentity 缺省值）", async () => {
    const t = makeClaudeDraftHarness({ ok: true, sessionId: "s-1" });
    await submitDraftFirstMessage(t.env);
    const s = structured(t.store, "s-1");
    expect(s.cli).toBe("pi"); // 响应缺 cli 回落草稿值
    expect(s.dirIdentity).toBe("none");
  });

  it("失败：草稿与输入保留（可重试）+ submitError 直达失败卡", async () => {
    const t = makeClaudeDraftHarness({ ok: false, error: { code: "E_SPAWN_NOT_FOUND", message: "未找到 claude 可执行文件" } });
    expect(await submitDraftFirstMessage(t.env)).toBe("handled");
    const snap = t.store.getSnapshot();
    expect(structuredDraft(t.store).input).toBe("首条消息"); // 输入保留
    expect(structuredDraft(t.store).submitError).toEqual({ code: "E_SPAWN_NOT_FOUND", message: "未找到 claude 可执行文件" });
    expect(snap.sessions).toHaveLength(0);
    // 可重试：换成功应答重跑同链
    const ok = makeTransport({ "session:create": { ok: true, sessionId: "s-2" } });
    expect(await submitDraftFirstMessage({ ...t.env, transport: ok })).toBe("consumed");
    expect(t.store.getSnapshot().draft).toBeNull();
    expect(t.store.getSession("s-2")).toBeTruthy();
  });

  it("回滚出口：rolledBackSessionId 先至占位行被撤销（不留空会话）", async () => {
    const t = makeClaudeDraftHarness({ ok: false, error: { code: "E_INTERNAL", message: "首条消息发送失败（注入）", rolledBackSessionId: "s-rollback" } });
    // 事件先至：applyEvent 已为回滚 id 建占位行（真实链路中 session_status 先于 create 响应到达）
    t.store.applyEvent({ type: "session_status", sessionId: "s-rollback", seq: 0, at: "2026-01-01T00:00:00Z", status: "running" });
    expect(t.store.getSnapshot().sessions).toHaveLength(1);
    expect(await submitDraftFirstMessage(t.env)).toBe("handled");
    expect(t.store.getSnapshot().sessions).toHaveLength(0); // 占位行按回滚 id 撤销
    expect(structuredDraft(t.store).submitError?.code).toBe("E_INTERNAL"); // 失败仍留草稿
  });

  it("守卫：无草稿/空输入/未选模型直接 handled，不发任何请求", async () => {
    const empty = new ChatStore(MIN_DEPS);
    const transport = makeTransport();
    const env: SendEnv = { store: empty, transport, commands: emptySource() };
    expect(await submitDraftFirstMessage(env)).toBe("handled"); // 无草稿
    empty.openDraft({ cli: "fake", cwd: "C:\\demo", model: "fake-standard" });
    expect(await submitDraftFirstMessage(env)).toBe("handled"); // 空输入
    empty.updateDraft({ input: "有输入但模型未就绪" });
    empty.updateDraft({ model: undefined });
    expect(await submitDraftFirstMessage(env)).toBe("handled"); // 单一就绪态：模型未选（列表未就绪/未手输）不提交
    expect(transport.calls).toHaveLength(0);
  });

  it("参数下发：权限档位/模型/首条文本随 session:create 携带（所见即所发，默认选中项同样下发，issue #77）", async () => {
    const t = makeClaudeDraftHarness({ ok: true, sessionId: "s-p" });
    t.store.updateDraft({ permMode: "full", model: "gpt-6-luna", input: "带参数首条" });
    expect(await submitDraftFirstMessage(t.env)).toBe("consumed");
    const create = t.transport.calls.find((r) => r.channel === "session:create") as IpcRequest & { permMode?: string; model?: string; firstMessage?: string };
    expect(create).toMatchObject({ permMode: "full", model: "gpt-6-luna", firstMessage: "带参数首条" });
  });
});

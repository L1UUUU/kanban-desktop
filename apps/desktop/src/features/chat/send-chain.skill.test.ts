// 用途：Pi 会话「菜单选择与手输命令等价」的发送编排密封测试（#103；US10 / ADR 0004 降级判据）—— 菜单接受只把 /name 置入输入框，
// 之后与手输走同一条发送链：会话态把原文原样交给 session:send、草稿态把原文原样作为 firstMessage 交给 session:create（展开由运行时完成，
// renderer 不读 SKILL.md）；未匹配的斜杠输入与目录不可用时都按普通文本原样发送，不拦截。
import { describe, expect, it } from "vitest";
import type { CliKind, CommandEntry, IpcRequest, IpcResult } from "@kanban/ipc-schema";
import type { ChatTransport } from "../../lib/kanban-api";
import { ChatStore, type ChatStoreDeps } from "./chat-store";
import { ComposerCommandSource } from "./composer-command-source";
import { applySlashCompletion, detectSlashTrigger } from "./components/slash-trigger";
import { sendSessionText, submitDraftFirstMessage, type SendEnv } from "./send-chain";

const MIN_DEPS: ChatStoreDeps = {
  invoke: () => Promise.resolve({ ok: false, error: { code: "E_INTERNAL", message: "stub" } } satisfies IpcResult),
  disposeTerminal: () => undefined,
};

/** 记录调用的 fake transport（session:create 回一个新会话 id） */
function makeTransport(): ChatTransport & { calls: IpcRequest[] } {
  const calls: IpcRequest[] = [];
  return {
    calls,
    invoke: async (req) => {
      calls.push(req);
      return req.channel === "session:create" ? { ok: true, sessionId: "s-new", cli: "pi" } : { ok: true };
    },
    onEvent: () => () => undefined,
    onTerminalEvent: () => () => undefined,
    onTrackerEvent: () => () => undefined,
  };
}

/** Pi 会话的命令目录（项目级 design-feature） */
const PI_COMMANDS: CommandEntry[] = [
  {
    name: "design-feature",
    description: "从需求到设计",
    argsHint: null,
    source: "project",
    cli: "pi",
    sourcePath: "C:\\proj\\.agents\\skills\\design-feature\\SKILL.md",
    sourceRelPath: ".agents/skills/design-feature/SKILL.md",
    userOnly: false,
  },
];

/** 指定目录的命令源（等就绪） */
async function readySource(commands: CommandEntry[] | null): Promise<ComposerCommandSource> {
  if (commands === null) return new ComposerCommandSource(() => new Promise<IpcResult>(() => undefined)); // 永不就绪 = 目录不可用
  const source = new ComposerCommandSource(async () => ({ ok: true, commands }));
  source.ensure("pi", "C:\\proj");
  for (let i = 0; i < 50 && source.getState("pi", "C:\\proj").status === "loading"; i += 1) await new Promise((r) => setTimeout(r, 0));
  return source;
}

/** 登记一条 Pi 会话并返回发送环境 */
async function sessionEnv(commands: CommandEntry[] | null): Promise<{ env: SendEnv; store: ChatStore; transport: ReturnType<typeof makeTransport> }> {
  const store = new ChatStore(MIN_DEPS);
  store.registerSession({ sessionId: "s1", cli: "pi", title: "会话", permMode: "auto", cwd: "C:\\proj", projectId: "p1", model: "fake/model-a" });
  store.setActive("s1");
  const transport = makeTransport();
  return { env: { store, transport, commands: await readySource(commands) }, store, transport };
}

/** 菜单路径产生的输入框文本：输入 / → 选中 design-feature → 置入 /design-feature␠ → 在实参位接着输入 */
function menuPathText(args: string): string {
  const accepted = applySlashCompletion("/", detectSlashTrigger("/", 1)!, "design-feature");
  return accepted.value.slice(0, accepted.cursor) + args + accepted.value.slice(accepted.cursor);
}

describe("会话态发送：菜单选择与手输命令走同一入口（原文原样交给运行时解析）", () => {
  it("菜单选中后补实参 与 手输整句 → session:send 载荷完全相同；用户气泡 = 所发原文", async () => {
    const menu = await sessionEnv(PI_COMMANDS);
    const typed = await sessionEnv(PI_COMMANDS);
    const fromMenu = menuPathText("做登录页");
    expect(fromMenu).toBe("/design-feature 做登录页"); // 菜单置入 /name␠，实参接在后面
    expect(await sendSessionText(menu.env, "s1", fromMenu)).toBe("consumed");
    expect(await sendSessionText(typed.env, "s1", "/design-feature 做登录页")).toBe("consumed");
    expect(menu.transport.calls).toEqual([{ channel: "session:send", sessionId: "s1", text: "/design-feature 做登录页" }]);
    expect(typed.transport.calls).toEqual(menu.transport.calls); // 同一个调用、同一份载荷
    expect(menu.store.getSession("s1")).toMatchObject({ items: [{ kind: "user", text: "/design-feature 做登录页" }] });
    // 没有客户端展开：不读 SKILL.md、不经 composer:expandCommand
    expect(menu.transport.calls.some((c) => c.channel === "composer:expandCommand")).toBe(false);
  });

  it("未匹配的 /foo、大小写不一致的 /Design-Feature：原样按普通文本发送（目录可用与不可用都一样，不拦截）", async () => {
    for (const commands of [PI_COMMANDS, null]) {
      const t = await sessionEnv(commands);
      for (const text of ["/foo 随便", "/Design-Feature 大写"]) {
        expect(await sendSessionText(t.env, "s1", text)).toBe("consumed");
      }
      expect(t.transport.calls.map((c) => (c as { text?: string }).text)).toEqual(["/foo 随便", "/Design-Feature 大写"]);
      const view = t.store.getSession("s1")!;
      expect(view.kind === "structured" && view.lastError).toBeNull(); // 未被拦截、无错误卡
    }
  });
});

describe("草稿态首条提交：首条消息就是 Skill 命令时原文作为 firstMessage 下发（展开同样交给运行时）", () => {
  it("session:create 携 firstMessage=/design-feature 做登录页（不展开、不改写）；首条气泡 = 所发原文", async () => {
    const store = new ChatStore(MIN_DEPS);
    store.openDraft({ cli: "pi" as CliKind, title: "新会话 · Pi", projectId: "p1", cwd: "C:\\proj", model: "fake/model-a", permMode: "auto" });
    store.updateDraft({ input: "/design-feature 做登录页" });
    const transport = makeTransport();
    expect(await submitDraftFirstMessage({ store, transport, commands: await readySource(PI_COMMANDS) })).toBe("consumed");
    expect(transport.calls).toEqual([
      {
        channel: "session:create",
        cli: "pi",
        cwd: "C:\\proj",
        projectId: "p1",
        title: "新会话 · Pi",
        model: "fake/model-a",
        permMode: "auto",
        firstMessage: "/design-feature 做登录页",
      },
    ]);
    expect(store.getSnapshot().draft).toBeNull(); // 草稿已消费
  });
});

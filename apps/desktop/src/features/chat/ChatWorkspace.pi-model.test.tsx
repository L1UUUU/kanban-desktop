// 用途：Pi 会话 / 草稿在聊天工作区里的模型选择与来源状态（#101；US04 / US05，裁决 B / D / E；A 类组件集成）—— 桩 transport + 真控制器 / 中央区：
// 草稿不自动选默认模型、手选后才能发且首条消息带所选完整 ID；网关未启动时状态行 + 重试、已输入草稿保留、重试只刷新目录；
// 所选模型被移除 → chip「（已移除）」+ 禁发，重选后可用；重试恢复后状态行消失、模型未变、草稿未发；恢复的会话原样显示登记的模型
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import type { IpcRequest, IpcResult, ModelEntry, ModelsRequest, ModelsResult, SessionRow, TerminalEvent } from "@kanban/ipc-schema";
import type { ChatTransport } from "../../lib/kanban-api";
import type { ChatController } from "./use-chat";
import { ChatWorkspace } from "./ChatWorkspace";
import { useProjects } from "../projects/use-projects";
import { COMPOSER_PLACEHOLDER } from "./components/ComposerTextarea";

const A: ModelEntry = { id: "fake/model-a", displayName: "Model A", description: "", isDefault: false };
const B: ModelEntry = { id: "fake/model-b", displayName: "Model B", description: "", isDefault: false };
const OFFLINE: ModelsResult = { ok: false, error: { code: "E_GATEWAY_UNREACHABLE", message: "Magpie 网关不可达（已尝试 http://127.0.0.1:3425）：请启动 Magpie 后重试" } };
const READY_AB: ModelsResult = { ok: true, models: [A, B] };
const READY_B: ModelsResult = { ok: true, models: [B] };

const PROJECT = { id: "p-1", name: "demo", canonicalPath: "C:\\demo", status: "ok" as const, createdAt: "2026-12-02T00:00:00.000Z" };

afterEach(cleanup);

/** 桩 transport：invoke 按 channel 编程应答并记录；invokeModels 按调用序给出目录应答并单独计数 */
function makeTransport(replies: Partial<Record<string, IpcResult>> = {}, modelReplies: ModelsResult[] = [READY_AB]) {
  const requests: IpcRequest[] = [];
  const modelCalls: ModelsRequest[] = [];
  const transport: ChatTransport = {
    invoke: (req) => {
      requests.push(req);
      return Promise.resolve(
        replies[req.channel] ??
          (req.channel === "project:list"
            ? ({ ok: true, projects: [PROJECT], currentProjectId: "p-1" } satisfies IpcResult)
            : ({
                ok: true,
                sessionId: "s-new",
                cli: "pi",
                title: "新会话 · Pi",
                model: (req as { model?: string }).model,
                commands: [],
              } satisfies IpcResult)),
      );
    },
    onEvent: () => () => undefined,
    onTerminalEvent: (_h: (event: TerminalEvent) => void) => () => undefined,
    onTrackerEvent: () => () => undefined,
    onSessionEvent: () => () => undefined,
    invokeModels: (req) => {
      modelCalls.push(req);
      return Promise.resolve(modelReplies[Math.min(modelCalls.length, modelReplies.length) - 1]);
    },
  };
  const flush = async (): Promise<void> => {
    await act(async () => {
      await new Promise((r) => setTimeout(r, 0));
    });
  };
  return { transport, requests, modelCalls, flush, channels: () => requests.map((r) => r.channel) };
}

/** 挂载工作区；get() 取最新一帧的控制器（每帧都是新对象，动作闭包引用当帧的项目列表） */
function mount(t: ReturnType<typeof makeTransport>, opts: { bootDraftCli?: "pi" } = {}): { get(): ChatController } {
  let latest: ChatController | null = null;
  function Host() {
    const projects = useProjects(t.transport);
    return (
      <ChatWorkspace
        transport={t.transport}
        projects={projects}
        demoCwd="C:\\demo"
        bootDraftCli={opts.bootDraftCli}
        onController={(c) => void (latest = c)}
      />
    );
  }
  render(<Host />);
  return {
    get: () => {
      if (!latest) throw new Error("控制器尚未暴露");
      return latest;
    },
  };
}

/** 打开 Pi 草稿（cwd = 已注册项目的 canonicalPath；先等项目列表加载完） */
async function openPiDraft(t: ReturnType<typeof makeTransport>): Promise<void> {
  const handle = mount(t);
  await t.flush();
  await t.flush();
  const r = handle.get().openSessionDraft({ kind: "structured", cli: "pi", projectId: "p-1" });
  expect(r.ok).toBe(true);
  await t.flush();
  await t.flush();
}

const chip = () => screen.getByTestId("pi-model-chip");
const statusRow = () => screen.queryByTestId("pi-model-status");
const sendButton = () => screen.getByRole("button", { name: "发送 ➤" }) as HTMLButtonElement;
const textarea = () => screen.getByPlaceholderText(COMPOSER_PLACEHOLDER) as HTMLTextAreaElement;

describe("Pi 草稿：不自动选模型，手选后才能发（裁决 B）", () => {
  it("刚打开：chip「选择模型」、发送禁用；点开面板选一个模型 → chip 显示名称、可发送；首条消息带所选完整 ID", async () => {
    const t = makeTransport();
    await openPiDraft(t);
    expect(chip().textContent).toContain("选择模型");
    expect(sendButton().disabled).toBe(true);
    expect(statusRow()).toBeNull();
    fireEvent.change(textarea(), { target: { value: "你好" } });
    expect(sendButton().disabled).toBe(true); // 有输入但没选模型

    fireEvent.click(chip());
    await t.flush();
    await waitFor(() => expect(screen.getByRole("option", { name: /Model B/ })).toBeTruthy());
    fireEvent.click(screen.getByRole("option", { name: /Model B/ }));
    expect(chip().textContent).toContain("Model B");
    expect(sendButton().disabled).toBe(false);
    fireEvent.click(sendButton());
    await t.flush();
    const create = t.requests.find((r) => r.channel === "session:create");
    expect(create).toMatchObject({ channel: "session:create", cli: "pi", model: "fake/model-b", firstMessage: "你好" });
    expect(screen.queryByTestId("draft-pane")).toBeNull();
  });
});

describe("网关未启动：原因 + 重试，草稿保留（原型 F9 / F12）", () => {
  it("状态行给出原因与「重试」、发送禁用、已输入的草稿保留；重试只刷新目录（不建会话、不换模型）；网关恢复后状态行消失、草稿未发", async () => {
    const t = makeTransport({}, [OFFLINE, OFFLINE, READY_AB]);
    await openPiDraft(t);
    fireEvent.change(textarea(), { target: { value: "还没发出去的草稿" } });
    expect(statusRow()?.textContent).toContain("无法连接 Magpie。请启动 Magpie 后重试。");
    expect(statusRow()?.textContent).toContain("http://127.0.0.1:3425");
    expect(sendButton().disabled).toBe(true);
    expect(chip().textContent).toContain("选择模型");
    expect(chip().getAttribute("aria-disabled")).toBe("true");

    // 重试两次：第一次网关仍没起来（状态行还在），第二次恢复
    const modelCallsBefore = t.modelCalls.length;
    fireEvent.click(screen.getByRole("button", { name: "重试" }));
    await t.flush();
    await t.flush();
    expect(t.modelCalls.length).toBe(modelCallsBefore + 1);
    expect(statusRow()).not.toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "重试" }));
    await t.flush();
    await t.flush();
    expect(t.modelCalls.length).toBe(modelCallsBefore + 2);
    expect(statusRow()).toBeNull(); // 状态行消失
    expect(textarea().value).toBe("还没发出去的草稿"); // 草稿原样保留
    expect(chip().textContent).toContain("选择模型"); // 刷新不替用户选模型
    expect(t.channels()).not.toContain("session:create"); // 没有代发
    expect(sendButton().disabled).toBe(true);
  });
});

describe("所选模型被移除（原型 F11 / F12，裁决 E）", () => {
  it("刷新后 chip「Model A（已移除）」、状态行给出原因、发送禁用、草稿保留；重试恢复后状态行消失、模型未变（不自动换回别的模型）、草稿未发", async () => {
    // 目录序列：首拉 [A, B] → 打开面板刷新得 [A, B]（选 A）→ 点重试见 [B]（A 被移除）→ 再点重试见 [A, B]（恢复）
    const t = makeTransport({}, [READY_AB, READY_AB, READY_B, READY_AB]);
    await openPiDraft(t);
    fireEvent.click(chip());
    await t.flush();
    await waitFor(() => expect(screen.getByRole("option", { name: /Model A/ })).toBeTruthy());
    fireEvent.click(screen.getByRole("option", { name: /Model A/ }));
    fireEvent.change(textarea(), { target: { value: "写给 A 的话" } });
    expect(sendButton().disabled).toBe(false);

    // 打开面板即刷新目录：这次目录里 A 已消失 → chip 标「已移除」、状态行出现
    fireEvent.click(chip());
    await t.flush();
    await t.flush();
    await waitFor(() => expect(statusRow()).not.toBeNull());
    expect(chip().textContent).toContain("Model A（已移除）");
    expect(statusRow()?.textContent).toContain("当前模型已从 Magpie 目录移除。请选择另一个模型，或恢复原模型后重试。");
    expect(sendButton().disabled).toBe(true);
    expect(textarea().value).toBe("写给 A 的话");
    expect(screen.getAllByRole("option").map((o) => o.textContent)).toEqual(["Model Bfake/model-b"]); // 面板里不列被移除项
    fireEvent.keyDown(document, { key: "Escape" });

    fireEvent.click(screen.getByRole("button", { name: "重试" }));
    await t.flush();
    await t.flush();
    expect(statusRow()).toBeNull(); // 目录恢复：状态行消失
    expect(chip().textContent).toContain("Model A"); // 模型未变
    expect(t.channels()).not.toContain("session:create"); // 草稿没有被代发
    expect(textarea().value).toBe("写给 A 的话");
  });
});

describe("测试开关：启动演示草稿改用 Pi（整机走查的入口，KANBAN_TEST_BOOT_DRAFT_CLI）", () => {
  const empty: Partial<Record<string, IpcResult>> = {
    "project:list": { ok: true, projects: [], currentProjectId: null },
    "session:list": { ok: true, sessions: [] },
  };

  it("无项目无会话 + bootDraftCli=pi → 打开 Pi 草稿（不自动选模型，chip「选择模型」，不建会话）", async () => {
    const pi = makeTransport(empty, [READY_AB]);
    mount(pi, { bootDraftCli: "pi" });
    await pi.flush();
    await pi.flush();
    await waitFor(() => expect(screen.getByTestId("draft-pane")).toBeTruthy());
    await waitFor(() => expect(chip().textContent).toContain("选择模型"));
    expect(sendButton().disabled).toBe(true);
    expect(pi.requests.some((r) => r.channel === "session:create")).toBe(false);
  });

  it("不传开关时（生产装配）：无项目无会话保持原型 F0 空态「暂无会话」，不打开 Fake 演示草稿", async () => {
    const prod = makeTransport(empty, [READY_AB]);
    mount(prod);
    await prod.flush();
    await prod.flush();
    expect(screen.queryByTestId("draft-pane")).toBeNull();
    expect(screen.queryByTestId("pi-model-chip")).toBeNull();
    expect(screen.getAllByText("暂无会话").length).toBeGreaterThan(0);
    expect(prod.modelCalls).toEqual([]);
  });
});

describe("已建 Pi 会话：chip 显示会话模型，切换走 session:setModel；恢复的会话原样显示登记的模型", () => {
  it("session:list 行带 model 的 Pi 会话（断开态）：chip 原样显示、可重选；重选走 session:setModel 并回写", async () => {
    const row: SessionRow = {
      id: "s-pi",
      kind: "structured",
      cli: "pi",
      nativeSessionId: "s-pi",
      projectId: null,
      title: "重启前的 Pi 会话",
      cwd: "C:\\demo",
      permMode: "auto",
      model: "fake/model-a",
      status: "disconnected",
      lastActiveAt: null,
      createdAt: "2026-12-02T01:00:00.000Z",
      archivedAt: null,
      dirIdentity: "none",
      worktreeName: null,
    };
    const t = makeTransport({
      "project:list": { ok: true, projects: [PROJECT], currentProjectId: "p-1" },
      "session:list": { ok: true, sessions: [row] },
      "session:readHistory": { ok: true, events: [] },
      "session:setModel": { ok: true, model: "fake/model-b" },
    }, [READY_AB]);
    const handle = mount(t);
    await t.flush();
    await t.flush();
    handle.get().switchTo("s-pi");
    await t.flush();
    await waitFor(() => expect(chip().textContent).toContain("Model A"));
    expect(statusRow()).toBeNull();
    fireEvent.click(chip());
    await t.flush();
    await waitFor(() => expect(screen.getByRole("option", { name: /Model B/ })).toBeTruthy());
    fireEvent.click(screen.getByRole("option", { name: /Model B/ }));
    await t.flush();
    expect(t.requests.find((r) => r.channel === "session:setModel")).toMatchObject({ sessionId: "s-pi", model: "fake/model-b" });
    expect(chip().textContent).toContain("Model B");
  });
});

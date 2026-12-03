// 用途：默认入口切换与独立 PTY 入口组件集成测试（#105；US01 / US03，裁决 I / J / §7）——
// 不传 bootDraftCli（生产默认）：项目行「＋」与需求卡「＋」直接打开 Pi 草稿（不弹 CLI 菜单），首次发送带 cli="pi" 与所选模型（需求卡带 requirementId）；
// 侧栏「＋ 打开终端」直接打开 PTY 草稿（从看板视图切回聊天）；传 bootDraftCli（测试专用开关）时两处「＋」改用该运行时。
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import type { CliKind, IpcRequest, IpcResult, ModelEntry, ModelsRequest, ModelsResult, RequirementCardRow, TerminalEvent } from "@kanban/ipc-schema";
import { AppShell } from "../../App";
import type { ChatTransport } from "../../lib/kanban-api";
import type { ChatController } from "./use-chat";
import { COMPOSER_PLACEHOLDER } from "./components/ComposerTextarea";

// jsdom 缺 ResizeObserver/matchMedia：PTY 草稿挂载 xterm 所需
if (typeof globalThis.ResizeObserver === "undefined") {
  globalThis.ResizeObserver = class {
    observe(): void {}
    unobserve(): void {}
    disconnect(): void {}
  } as unknown as typeof ResizeObserver;
}
if (typeof window.matchMedia !== "function") {
  window.matchMedia = (() => ({
    matches: false,
    media: "",
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
    addListener: () => undefined,
    removeListener: () => undefined,
    onchange: null,
    dispatchEvent: () => false,
  })) as unknown as typeof window.matchMedia;
}

const PROJECT = { id: "p-1", name: "demo", canonicalPath: "C:\\demo", status: "ok" as const, createdAt: "2026-12-04T00:00:00.000Z" };
const CARD: RequirementCardRow = {
  id: "REQ-001",
  title: "测试需求",
  stage: "Design",
  stageBasis: null,
  uncertain: false,
  projectId: "p-1",
  sessions: [],
};
const MODEL_A: ModelEntry = { id: "openai/gpt-6-luna", displayName: "GPT-6 Luna", description: "", isDefault: false };
const READY_CATALOG: ModelsResult = { ok: true, models: [MODEL_A] };

afterEach(cleanup);

/** 桩 transport：返回已注册项目与一条需求卡，记录全部 invoke 与 models:list 请求 */
function makeTransport() {
  const requests: IpcRequest[] = [];
  const modelCalls: ModelsRequest[] = [];
  const transport: ChatTransport = {
    invoke: (req) => {
      requests.push(req);
      if (req.channel === "project:list") return Promise.resolve({ ok: true, projects: [PROJECT], currentProjectId: "p-1" } satisfies IpcResult);
      if (req.channel === "session:list") return Promise.resolve({ ok: true, sessions: [] } satisfies IpcResult);
      if (req.channel === "kanban:list") return Promise.resolve({ ok: true, requirements: [CARD], sessionToReq: {} } satisfies IpcResult);
      if (req.channel === "composer:listCommands") return Promise.resolve({ ok: true, commands: [] } satisfies IpcResult);
      if (req.channel === "session:create") {
        return Promise.resolve({
          ok: true,
          sessionId: "s-created",
          cli: req.cli,
          title: req.firstMessage ?? "新会话",
          model: req.model,
        } satisfies IpcResult);
      }
      return Promise.resolve({ ok: true } satisfies IpcResult);
    },
    invokeModels: (req) => {
      modelCalls.push(req);
      return Promise.resolve(READY_CATALOG);
    },
    onEvent: () => () => undefined,
    onTerminalEvent: (_h: (event: TerminalEvent) => void) => () => undefined,
    onTrackerEvent: () => () => undefined,
    onSessionEvent: () => () => undefined,
  };
  const flush = async (): Promise<void> => {
    await act(async () => {
      await new Promise((r) => setTimeout(r, 0));
    });
  };
  return { transport, requests, modelCalls, flush };
}

/** 挂载 AppShell（含顶栏 / 侧栏 / 看板 / 聊天全接线） */
function mountApp(t: ReturnType<typeof makeTransport>, opts: { bootDraftCli?: CliKind } = {}) {
  let latest: ChatController | null = null;
  render(
    <AppShell
      transport={t.transport}
      demoCwd="C:\\demo"
      bootDraftCli={opts.bootDraftCli}
      onChatController={(c) => void (latest = c)}
    />,
  );
  return {
    get: () => {
      if (!latest) throw new Error("controller 未就绪");
      return latest;
    },
  };
}

describe("默认入口切换（#105）：项目「＋」/ 需求卡「＋」默认打开 Pi 草稿，PTY 独立", () => {
  it("项目行「＋」：生产默认不弹 CLI 菜单，直接打开 Pi 草稿；手选模型后首次发送带 cli=pi", async () => {
    const t = makeTransport();
    const app = mountApp(t);
    await t.flush();
    await t.flush();

    fireEvent.click(screen.getByRole("button", { name: "新建会话" }));
    await t.flush();
    await t.flush();

    // 直接进 Pi 草稿（无 CLI 菜单项、无自动选模型）
    expect(screen.queryByText("Codex")).toBeNull();
    expect(screen.queryByText("Claude")).toBeNull();
    expect(screen.queryByText("OpenCode")).toBeNull();
    const draft = app.get().draft;
    expect(draft?.kind).toBe("structured");
    if (draft?.kind === "structured") expect(draft.data.cli).toBe("pi");
    const chip = screen.getByTestId("pi-model-chip");
    expect(chip.textContent).toContain("选择模型");
    expect(t.requests.some((r) => r.channel === "session:create")).toBe(false);

    // 手选模型 + 输入 → 首条发送走 cli=pi 与完整模型 ID
    fireEvent.click(chip);
    await t.flush();
    await waitFor(() => expect(screen.getByRole("option", { name: /GPT-6 Luna/ })).toBeTruthy());
    fireEvent.click(screen.getByRole("option", { name: /GPT-6 Luna/ }));
    fireEvent.change(screen.getByPlaceholderText(COMPOSER_PLACEHOLDER), { target: { value: "项目入口首条" } });
    fireEvent.click(screen.getByRole("button", { name: "发送 ➤" }));
    await t.flush();

    const create = t.requests.find((r) => r.channel === "session:create");
    expect(create).toMatchObject({
      channel: "session:create",
      cli: "pi",
      projectId: "p-1",
      model: "openai/gpt-6-luna",
      firstMessage: "项目入口首条",
    });
  });

  it("需求卡「＋」：直接切回聊天并打开带 requirementId 的 Pi 草稿；发送首条消息时才带 requirementId 建会话", async () => {
    const t = makeTransport();
    const app = mountApp(t);
    await t.flush();
    await t.flush();

    // 进看板 → 打开需求详情 → 点「＋ 新建会话（自动关联）」
    fireEvent.click(screen.getByTestId("kanban-entry"));
    await waitFor(() => expect(screen.getByText("测试需求")).toBeTruthy());
    fireEvent.click(screen.getByText("测试需求"));
    const cardBtn = screen.getByTestId("card-new-session");
    fireEvent.click(cardBtn);
    await t.flush();
    await t.flush();

    // 已自动切回聊天视图并打开 Pi 草稿，不弹 CLI 菜单，且尚未发 session:create
    expect(screen.queryByTestId("kanban-board")).toBeNull();
    expect(screen.queryByTestId("new-session-item-claude")).toBeNull();
    const draft = app.get().draft;
    expect(draft?.kind).toBe("structured");
    if (draft?.kind === "structured") {
      expect(draft.data.cli).toBe("pi");
      expect(draft.data.requirementId).toBe("REQ-001");
    }
    expect(t.requests.some((r) => r.channel === "session:create")).toBe(false);

    // 选模型并发首条消息 → session:create 带 requirementId 与 cli=pi
    fireEvent.click(screen.getByTestId("pi-model-chip"));
    await t.flush();
    await waitFor(() => expect(screen.getByRole("option", { name: /GPT-6 Luna/ })).toBeTruthy());
    fireEvent.click(screen.getByRole("option", { name: /GPT-6 Luna/ }));
    fireEvent.change(screen.getByPlaceholderText(COMPOSER_PLACEHOLDER), { target: { value: "需求卡首条" } });
    fireEvent.click(screen.getByRole("button", { name: "发送 ➤" }));
    await t.flush();

    const create = t.requests.find((r) => r.channel === "session:create");
    expect(create).toMatchObject({
      channel: "session:create",
      cli: "pi",
      projectId: "p-1",
      requirementId: "REQ-001",
      model: "openai/gpt-6-luna",
      firstMessage: "需求卡首条",
    });
  });

  it("PTY 独立入口：在看板视图点侧栏「＋ 打开终端」直接切回聊天并打开终端草稿", async () => {
    const t = makeTransport();
    const app = mountApp(t);
    await t.flush();
    await t.flush();

    fireEvent.click(screen.getByTestId("kanban-entry"));
    await waitFor(() => expect(screen.getByTestId("kanban-board")).toBeTruthy());

    fireEvent.click(screen.getByTestId("open-pty-button"));
    await t.flush();

    expect(screen.queryByTestId("kanban-board")).toBeNull();
    expect(app.get().draft?.kind).toBe("pty");
    expect(screen.getByText(/终端草稿 · 尚未启动进程/)).toBeTruthy();
  });

  it("测试开关覆盖（DECISIONS §7）：传 bootDraftCli=claude 时两处「＋」改开 claude 草稿（供既有 Fake 用例过渡）", async () => {
    const t = makeTransport();
    const app = mountApp(t, { bootDraftCli: "claude" });
    await t.flush();
    await t.flush();

    fireEvent.click(screen.getByRole("button", { name: "新建会话" }));
    await t.flush();
    const draft = app.get().draft;
    expect(draft?.kind).toBe("structured");
    if (draft?.kind === "structured") expect(draft.data.cli).toBe("claude");
    // 旧 CLI 走 ModelCombobox，不走 PiModelChip
    expect(screen.queryByTestId("pi-model-chip")).toBeNull();
    expect(screen.getByRole("combobox", { name: "模型选择" })).toBeTruthy();
  });
});

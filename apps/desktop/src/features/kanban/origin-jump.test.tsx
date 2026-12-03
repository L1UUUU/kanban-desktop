// 用途：需求卡与详情面板「返回发起会话」的密封测试（#103；DECISIONS H / 原型 F8、F8b）—— 自动建卡的需求带发起会话标识：
// 卡片与详情都能一步回到实际发起会话（不是后来手动关联的会话）；发起会话已解除关联 / 手动建的卡（无标识）不提供该入口，
// 沿用「关联会话」列表（既有逐会话跳转）。
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { RequirementCardRow } from "@kanban/ipc-schema";
import type { SessionView } from "../chat/session-view";
import { RequirementCard } from "./RequirementCard";
import { RelatedSessionsArea, type RelatedSessionActions } from "./RelatedSessionsArea";

afterEach(cleanup);

const CARD: RequirementCardRow = {
  id: "REQ-001",
  title: "待命名需求",
  stage: "Design",
  stageBasis: { kind: "skill", skill: "design-feature", cli: "pi", evidenceLevel: "verified", eventId: "pi-skill:s-origin:t-1:design-feature:2026-12-03T00:00:00.000Z", at: "2026-12-03T00:00:00.000Z" },
  uncertain: false,
  projectId: "P1",
  sessions: ["s-origin", "s-later"],
  originSessionId: "s-origin",
};

const SESSIONS: SessionView[] = [
  { kind: "structured", sessionId: "s-origin", cli: "pi", title: "做登录页", status: "idle", permMode: "auto", model: "fake/model-a", projectId: "P1", cwd: "C:\\p", dirIdentity: "none", worktreeName: null, items: [], pendingApproval: null, lastTurnInterrupted: false, lastError: null, resumeState: { phase: "idle" }, historyState: null, modelChangePending: false },
  { kind: "structured", sessionId: "s-later", cli: "pi", title: "后来关联的会话", status: "idle", permMode: "auto", model: "fake/model-a", projectId: "P1", cwd: "C:\\p", dirIdentity: "none", worktreeName: null, items: [], pendingApproval: null, lastTurnInterrupted: false, lastError: null, resumeState: { phase: "idle" }, historyState: null, modelChangePending: false },
];

describe("需求卡（原型 F8）：可信调用建的卡可返回实际发起会话", () => {
  it("带发起会话标识且该会话仍关联并可见：卡片出现「返回发起会话」，点击回到发起会话（不是后来关联的会话），不触发打开详情", () => {
    const onJumpToSession = vi.fn();
    const onOpen = vi.fn();
    render(<RequirementCard card={CARD} onOpen={onOpen} onJumpToSession={onJumpToSession} originTitle="做登录页" visibleSessionIds={new Set(["s-origin", "s-later"])} />);
    const button = screen.getByTestId("card-jump-origin");
    expect(button.textContent).toBe("↩ 返回发起会话");
    expect(button.getAttribute("title")).toContain("做登录页");
    fireEvent.click(button);
    expect(onJumpToSession).toHaveBeenCalledExactlyOnceWith("s-origin");
    expect(onOpen).not.toHaveBeenCalled();
  });

  it("发起会话不在当前可见会话集合中（如退役 CLI 旧会话）：卡片不渲染「返回发起会话」", () => {
    render(<RequirementCard card={CARD} onJumpToSession={vi.fn()} visibleSessionIds={new Set(["s-later"])} />);
    expect(screen.queryByTestId("card-jump-origin")).toBeNull();
  });

  it("发起会话已解除关联、手动建的卡（无标识）、没有跳转动作上下文：不显示该入口", () => {
    const visible = new Set(["s-origin", "s-later"]);
    const { unmount } = render(<RequirementCard card={{ ...CARD, sessions: ["s-later"] }} onJumpToSession={vi.fn()} visibleSessionIds={visible} />);
    expect(screen.queryByTestId("card-jump-origin")).toBeNull();
    unmount();
    render(<RequirementCard card={{ ...CARD, originSessionId: null, sessions: [] }} onJumpToSession={vi.fn()} visibleSessionIds={visible} />);
    expect(screen.queryByTestId("card-jump-origin")).toBeNull();
    cleanup();
    render(<RequirementCard card={CARD} visibleSessionIds={visible} />);
    expect(screen.queryByTestId("card-jump-origin")).toBeNull();
  });
});

describe("详情面板关联区（原型 F8b）：发起会话有标识，一键返回发起会话", () => {
  const actions = (): RelatedSessionActions => ({
    onUnlink: vi.fn(),
    onLinkExisting: vi.fn(async () => null),
    onJumpToSession: vi.fn(),
    onCreateSession: vi.fn(),
  });

  it("列表里发起会话带「发起会话」标识（后来关联的会话没有）；「返回发起会话」跳到发起会话", () => {
    const a = actions();
    render(<RelatedSessionsArea card={CARD} sessions={SESSIONS} sessionToReq={{ "s-origin": "REQ-001", "s-later": "REQ-001" }} actions={a} />);
    const area = screen.getByTestId("detail-sessions");
    const rows = within(area).getAllByTestId("related-session");
    expect(rows.map((r) => r.textContent)).toEqual([expect.stringContaining("发起会话"), expect.not.stringContaining("发起会话")]);
    const jump = within(area).getByTestId("detail-jump-origin");
    expect(jump.textContent).toBe("↩ 返回发起会话");
    fireEvent.click(jump);
    expect(a.onJumpToSession).toHaveBeenCalledExactlyOnceWith("s-origin");
  });

  it("无发起会话标识（手动建的卡）：没有标识与返回入口，逐会话「跳转」照常", () => {
    const a = actions();
    render(<RelatedSessionsArea card={{ ...CARD, originSessionId: null }} sessions={SESSIONS} actions={a} />);
    expect(screen.queryByTestId("detail-jump-origin")).toBeNull();
    expect(screen.queryAllByTestId("related-origin-badge")).toEqual([]);
    expect(screen.getAllByTestId("related-jump")).toHaveLength(2);
  });

  it("发起会话不在当前可见会话列表（如退役 CLI 旧会话）：不渲染「返回发起会话」，其它可见会话照常可跳", () => {
    const a = actions();
    render(<RelatedSessionsArea card={CARD} sessions={[SESSIONS[1]]} actions={a} />);
    expect(screen.queryByTestId("detail-jump-origin")).toBeNull();
    expect(screen.getAllByTestId("related-jump")).toHaveLength(1);
  });
});

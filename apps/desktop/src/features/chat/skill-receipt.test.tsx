// 用途：时间线 Skill 回执的密封测试（#103；原型 F7）—— 运行时确认的 Skill 调用在时间线上落一条回执（来自 Pi 的 verified 观察），
// 同一条只落一次；其它运行时 / 非可信等级 / 未知会话的观察不落；回执行提供「查看已建需求」入口（需求 id 来自看板的会话→需求映射）。
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { IpcResult, SkillObservation } from "@kanban/ipc-schema";
import { ChatStore, type ChatStoreDeps } from "./chat-store";
import { MessageList } from "./components/MessageList";

afterEach(cleanup);

const MIN_DEPS: ChatStoreDeps = {
  invoke: () => Promise.resolve({ ok: false, error: { code: "E_INTERNAL", message: "stub" } } satisfies IpcResult),
  disposeTerminal: () => undefined,
};

/** Pi 运行时确认的 design-feature 观察 */
function observation(over: Partial<SkillObservation> = {}): SkillObservation {
  return {
    eventId: "pi-skill:s1:t-1:design-feature:2026-12-03T00:00:00.000Z",
    kind: "skill",
    sessionId: "s1",
    cli: "pi",
    skill: "design-feature",
    stage: null,
    requirementId: null,
    occurredAt: "2026-12-03T00:00:00.000Z",
    receivedAt: "2026-12-03T00:00:05.000Z",
    seq: null,
    evidenceLevel: "verified",
    source: "pi-skill",
    ...over,
  };
}

function storeWithSession(): ChatStore {
  const store = new ChatStore(MIN_DEPS);
  store.registerSession({ sessionId: "s1", cli: "pi", title: "会话", permMode: "auto", cwd: "C:\\p", projectId: "p1", model: "fake/model-a" });
  return store;
}
function items(store: ChatStore) {
  const s = store.getSession("s1");
  if (!s || s.kind !== "structured") throw new Error("结构化会话不在位");
  return s.items;
}

describe("ChatStore.applySkillObservation：运行时确认的 Skill 调用 → 时间线回执", () => {
  it("Pi 的 verified 观察落一条回执（按发生顺序追加在助手回复之后）；同一 eventId 再到不重复", () => {
    const store = storeWithSession();
    store.appendUserMessage("s1", "/design-feature 做登录页");
    store.applyEvent({ type: "message_delta", sessionId: "s1", seq: 1, at: "2026-12-03T00:00:02.000Z", itemId: "m1", partId: "text", delta: "好的" });
    store.applySkillObservation(observation());
    store.applySkillObservation(observation());
    expect(items(store).map((i) => i.kind)).toEqual(["user", "assistant", "skill-receipt"]);
    expect(items(store).at(-1)).toEqual({ kind: "skill-receipt", itemId: "skill:pi-skill:s1:t-1:design-feature:2026-12-03T00:00:00.000Z", skill: "design-feature", at: "2026-12-03T00:00:00.000Z" });
  });

  it("其它运行时的观察、非 verified 等级、未知会话的观察：不落回执", () => {
    const store = storeWithSession();
    store.applySkillObservation(observation({ cli: "claude-code", source: "claude-hook" }));
    store.applySkillObservation(observation({ evidenceLevel: "self_reported" }));
    store.applySkillObservation(observation({ sessionId: "s-unknown" }));
    expect(items(store)).toEqual([]);
    expect(store.getSession("s-unknown")).toBeUndefined(); // 不因观察建占位会话
  });
});

describe("MessageList：回执行与「查看已建需求」入口", () => {
  it("回执行显示「运行时已确认使用 <skill>」；有已关联需求时提供「查看已建需求」，点击带入需求 id；没有关联需求时只有回执", () => {
    const onOpen = vi.fn();
    const receipt = { kind: "skill-receipt" as const, itemId: "skill:ev-1", skill: "design-feature", at: "2026-12-03T00:00:00.000Z" };
    const { unmount } = render(<MessageList items={[receipt]} cli="pi" linkedRequirementId="REQ-001" onOpenRequirement={onOpen} />);
    const row = screen.getByTestId("skill-receipt");
    expect(row.textContent).toContain("运行时已确认使用 design-feature");
    fireEvent.click(within(row).getByTestId("skill-receipt-open-requirement"));
    expect(onOpen).toHaveBeenCalledExactlyOnceWith("REQ-001");
    unmount();
    render(<MessageList items={[receipt]} cli="pi" linkedRequirementId={null} onOpenRequirement={onOpen} />);
    expect(screen.getByTestId("skill-receipt").textContent).toContain("运行时已确认使用 design-feature");
    expect(screen.queryByTestId("skill-receipt-open-requirement")).toBeNull();
  });
});

// 用途：需求投影「发起会话」字段的密封测试（#103；DECISIONS H / 原型 F8、F8b）—— 自动建卡时发起会话 = 触发该 Skill 观察的会话；
// 手动建卡无发起会话；之后手动关联 / 解除关联不改变这一事实；重启重放（事件溯源）得到同一结果，已存的旧证据值不迁移也能读回。
import { rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { TrackerEngine } from "./engine";
import { mkCreate, mkLink, mkSkill, mkUnlink, openTestDb, T } from "./event-fixtures";

const dbFile = join(tmpdir(), `kb-tracker-origin-${process.pid}-${Date.now()}.db`);
let engine: TrackerEngine;
afterAll(() => {
  engine?.close();
  rmSync(dbFile, { force: true });
});
beforeAll(() => {
  engine = new TrackerEngine(openTestDb(dbFile));
});

describe("发起会话：自动建卡 = 触发 Skill 观察的会话；手动建卡无", () => {
  it("Pi 会话的可信 design-feature 观察自动建卡 → 发起会话是该会话；手动建卡 → 发起会话为 null", () => {
    engine.process(mkSkill({ sessionId: "pi-1", cli: "pi", skill: "design-feature", at: T.t1, evidence: "verified" }));
    const created = engine.process(mkCreate("REQ-002", "p-test", T.t2, "手动建的卡"));
    expect(created.accepted).toBe(true);
    const snap = engine.snapshot();
    expect(snap.find((r) => r.id === "REQ-001")).toMatchObject({ stage: "Design", originSessionId: "pi-1", sessions: ["pi-1"] });
    expect(snap.find((r) => r.id === "REQ-002")).toMatchObject({ stage: null, originSessionId: null, sessions: [] });
  });

  it("多会话需求：后来手动关联的会话不改变发起会话；解除发起会话的关联后发起会话字段保留（它是历史事实），关联列表里不再有它", () => {
    engine.process(mkLink("pi-2", "REQ-001", T.t3, "pi"));
    let card = engine.snapshot().find((r) => r.id === "REQ-001")!;
    expect(card.sessions).toEqual(["pi-1", "pi-2"]);
    expect(card.originSessionId).toBe("pi-1"); // 与后来关联的会话区分正确
    engine.process(mkUnlink("pi-1", T.t4));
    card = engine.snapshot().find((r) => r.id === "REQ-001")!;
    expect(card.sessions).toEqual(["pi-2"]);
    expect(card.originSessionId).toBe("pi-1");
  });
});

describe("重启重放读回（事件溯源；已存的旧证据值不迁移）", () => {
  let restored: TrackerEngine;
  beforeAll(() => {
    restored = new TrackerEngine(openTestDb(dbFile));
    restored.restore();
  });
  afterAll(() => restored?.close());

  it("重放后发起会话与运行时一致；手动卡的发起会话仍为 null", () => {
    const snap = restored.snapshot();
    expect(snap.find((r) => r.id === "REQ-001")).toMatchObject({ stage: "Design", originSessionId: "pi-1", sessions: ["pi-2"] });
    expect(snap.find((r) => r.id === "REQ-002")).toMatchObject({ originSessionId: null });
  });

  it("重启前就存在的旧证据（Claude hook 的 verified design-feature，payload 里没有发起会话）：旧值原样保留，重放即读出发起会话；依据行形状不变", () => {
    const dbFile2 = join(tmpdir(), `kb-tracker-origin-old-${process.pid}-${Date.now()}.db`);
    const eventId = "hook:cs-9:design-feature:2026-11-05T10:00:01.000Z";
    const live = new TrackerEngine(openTestDb(dbFile2));
    live.process(mkSkill({ sessionId: "cs-9", cli: "claude-code", skill: "design-feature", at: T.t1, evidence: "verified", eventId }));
    // 已存的证据值不被改写（没有迁移步骤）：落库的 payload 不含发起会话字段
    const stored = live.store.listEvents()[0] as unknown as Record<string, unknown>;
    expect(stored).toMatchObject({ cli: "claude-code", evidenceLevel: "verified", eventId });
    expect("originSessionId" in stored).toBe(false);
    live.close();
    const reopened = new TrackerEngine(openTestDb(dbFile2));
    try {
      reopened.restore();
      expect(reopened.snapshot()[0]).toMatchObject({
        originSessionId: "cs-9",
        stageBasis: { kind: "skill", skill: "design-feature", cli: "claude-code", evidenceLevel: "verified", eventId },
      });
    } finally {
      reopened.close();
      rmSync(dbFile2, { force: true });
    }
  });
});

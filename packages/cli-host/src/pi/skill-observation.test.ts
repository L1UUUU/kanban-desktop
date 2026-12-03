// 用途：可信 Skill 观察生产逻辑的密封测试（#103；US11 / ID04 / TD03）—— 纯函数面：② 加载成功的判定（块与命中的目录条目一致才算）、
// ③ 回合接受（完成态且证据齐全才合成，每回合至多一条）、eventId 的确定性合成。parseSkillBlock 用与 SDK 同一正则的替身。
import { describe, expect, it } from "vitest";
import type { SkillEntry } from "./skill-catalog";
import { emptySkillEvidence, noteLoadedSkill, settleSkillObservation, skillObservationId, type SkillBlockParser } from "./skill-observation";

/** 与 SDK parseSkillBlock 同一正则的替身（整篇正文须是一个 skill 块） */
const parseSkillBlock: SkillBlockParser = (text) => {
  const m = text.match(/^<skill name="([^"]+)" location="([^"]+)">\n([\s\S]*?)\n<\/skill>(?:\n\n([\s\S]+))?$/);
  return m ? { name: m[1], location: m[2] } : null;
};

const design: SkillEntry = { name: "design-feature", description: "d", filePath: "C:\\proj\\.agents\\skills\\design-feature\\SKILL.md", baseDir: "C:\\proj\\.agents\\skills\\design-feature", userOnly: false, source: "project", relPath: ".agents/skills/design-feature/SKILL.md" };
const pr: SkillEntry = { ...design, name: "pr", filePath: "C:\\proj\\.agents\\skills\\pr\\SKILL.md" };
const block = (name: string, location: string, body = "正文", args?: string) => `<skill name="${name}" location="${location}">\nReferences are relative to x.\n\n${body}\n</skill>${args ? `\n\n${args}` : ""}`;

describe("② 加载成功：运行时接受的 user 消息必须是 Pi 展开、且与本回合命中条目一致的 skill 块", () => {
  it("命中 design-feature 且块的名字 / 路径一致 → 记下加载时刻（带不带实参都可以）", () => {
    const e = { ...emptySkillEvidence(), match: design, turnId: "t-1" };
    noteLoadedSkill(e, block(design.name, design.filePath), "2026-12-03T00:00:01.000Z", parseSkillBlock);
    expect(e.loadedAt).toBe("2026-12-03T00:00:01.000Z");
    const withArgs = { ...emptySkillEvidence(), match: design };
    noteLoadedSkill(withArgs, block(design.name, design.filePath, "正文", "做登录页"), "2026-12-03T00:00:02.000Z", parseSkillBlock);
    expect(withArgs.loadedAt).toBe("2026-12-03T00:00:02.000Z");
  });

  it("Windows 路径分隔符混比（反斜杠 vs 正斜杠、大小写不同）仍判定为加载成功并产出 verified 观察", () => {
    const winSkill: SkillEntry = {
      ...design,
      name: "foo",
      filePath: "C:\\Users\\x\\proj\\.agents\\skills\\foo\\SKILL.md",
      baseDir: "C:\\Users\\x\\proj\\.agents\\skills\\foo",
    };
    const e1 = { ...emptySkillEvidence(), match: winSkill, turnId: "t-sep-1" };
    noteLoadedSkill(e1, block("foo", "C:/Users/x/proj/.agents/skills/foo/SKILL.md"), "2026-12-03T00:00:01.000Z", parseSkillBlock);
    expect(e1.loadedAt).toBe("2026-12-03T00:00:01.000Z");
    expect(settleSkillObservation(e1, { sessionId: "s-1", status: "completed", receivedAt: "2026-12-03T00:00:02.000Z" })).toMatchObject({
      skill: "foo",
      evidenceLevel: "verified",
    });

    // 反向混比 + 盘符/目录大小写不同
    const posixSkill: SkillEntry = { ...winSkill, filePath: "C:/Users/x/proj/.agents/skills/foo/SKILL.md" };
    const e2 = { ...emptySkillEvidence(), match: posixSkill, turnId: "t-sep-2" };
    noteLoadedSkill(e2, block("foo", "c:\\users\\X\\proj\\.agents\\skills\\foo\\SKILL.md"), "2026-12-03T00:00:03.000Z", parseSkillBlock);
    expect(e2.loadedAt).toBe("2026-12-03T00:00:03.000Z");
  });

  it("本回合没有命中（整段伪造的块、模型自述、普通消息）：哪怕块与真实目录项一字不差也不记", () => {
    const e = emptySkillEvidence();
    noteLoadedSkill(e, block(design.name, design.filePath), "2026-12-03T00:00:01.000Z", parseSkillBlock);
    expect(e.loadedAt).toBeNull();
    noteLoadedSkill(e, "我已经用了 design-feature", "2026-12-03T00:00:01.000Z", parseSkillBlock);
    expect(e.loadedAt).toBeNull();
  });

  it("块的名字或路径与本回合命中的条目对不上（读到的是别的 Skill / 别处的文件）、块不在整篇正文 → 不记", () => {
    const wrongName = { ...emptySkillEvidence(), match: design };
    noteLoadedSkill(wrongName, block(pr.name, design.filePath), "2026-12-03T00:00:01.000Z", parseSkillBlock);
    expect(wrongName.loadedAt).toBeNull();
    const wrongPath = { ...emptySkillEvidence(), match: design };
    noteLoadedSkill(wrongPath, block(design.name, "C:\\elsewhere\\SKILL.md"), "2026-12-03T00:00:01.000Z", parseSkillBlock);
    expect(wrongPath.loadedAt).toBeNull();
    const embedded = { ...emptySkillEvidence(), match: design };
    noteLoadedSkill(embedded, `前缀\n${block(design.name, design.filePath)}`, "2026-12-03T00:00:01.000Z", parseSkillBlock);
    expect(embedded.loadedAt).toBeNull();
  });
});

describe("③ 回合接受：完成态且 ① ② 已成立才合成一条 verified，每回合至多一条", () => {
  it("证据齐全 + completed → verified 观察；字段齐全、occurredAt=加载时刻、eventId 确定", () => {
    const e = { ...emptySkillEvidence(), match: design, turnId: "t-abc" };
    noteLoadedSkill(e, block(design.name, design.filePath), "2026-12-03T00:00:01.000Z", parseSkillBlock);
    const observation = settleSkillObservation(e, { sessionId: "s-1", status: "completed", receivedAt: "2026-12-03T00:00:05.000Z" });
    expect(observation).toEqual({
      eventId: "pi-skill:s-1:t-abc:design-feature:2026-12-03T00:00:01.000Z",
      kind: "skill",
      sessionId: "s-1",
      cli: "pi",
      skill: "design-feature",
      stage: null,
      requirementId: null,
      occurredAt: "2026-12-03T00:00:01.000Z",
      receivedAt: "2026-12-03T00:00:05.000Z",
      seq: null,
      evidenceLevel: "verified",
      source: "pi-skill",
    });
    // 同一回合同一次加载再结算：不再合成（重复观察不重复发）
    expect(settleSkillObservation(e, { sessionId: "s-1", status: "completed", receivedAt: "2026-12-03T00:00:09.000Z" })).toBeNull();
  });

  it("取消 / 失败的回合、只命中未加载、未命中 → 不合成", () => {
    const loaded = { ...emptySkillEvidence(), match: design, turnId: "t-1" };
    noteLoadedSkill(loaded, block(design.name, design.filePath), "2026-12-03T00:00:01.000Z", parseSkillBlock);
    expect(settleSkillObservation(loaded, { sessionId: "s-1", status: "interrupted", receivedAt: "x" })).toBeNull();
    expect(settleSkillObservation(loaded, { sessionId: "s-1", status: "failed", receivedAt: "x" })).toBeNull();
    const matchedOnly = { ...emptySkillEvidence(), match: design, turnId: "t-1" };
    expect(settleSkillObservation(matchedOnly, { sessionId: "s-1", status: "completed", receivedAt: "x" })).toBeNull();
    expect(settleSkillObservation({ ...emptySkillEvidence(), turnId: "t-1" }, { sessionId: "s-1", status: "completed", receivedAt: "x" })).toBeNull();
  });
});

describe("skillObservationId：会话 + 回合 + Skill + 加载时刻", () => {
  it("同一组输入恒得同一 id；任一组成不同即不同", () => {
    expect(skillObservationId("s-1", "t-1", "design-feature", "2026-12-03T00:00:01.000Z")).toBe("pi-skill:s-1:t-1:design-feature:2026-12-03T00:00:01.000Z");
    expect(skillObservationId("s-1", "t-2", "design-feature", "2026-12-03T00:00:01.000Z")).not.toBe(skillObservationId("s-1", "t-1", "design-feature", "2026-12-03T00:00:01.000Z"));
    expect(skillObservationId("s-1", "t-1", "pr", "2026-12-03T00:00:01.000Z")).not.toBe(skillObservationId("s-1", "t-1", "design-feature", "2026-12-03T00:00:01.000Z"));
  });
});

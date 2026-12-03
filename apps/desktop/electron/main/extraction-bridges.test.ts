// 用途：需求经验提取的 Main 侧桥装配密封测试（#104）—— 提取用模型解析（需求下最近活跃且已登记模型选择的关联 Pi 会话的已选模型完整 ID；
// 解析不出给出明确原因，不换别的模型）与读取范围（只放行 Kanban 托管的 Pi 会话；其它运行时的会话不读、直接列为缺项——不启动原生 CLI 进程）
import { describe, expect, it, vi } from "vitest";
import type { TranscriptEvent } from "@kanban/ipc-schema";
import type { CliDirectory, OneShotCall, OneShotOutcome } from "@kanban/cli-host";
import { createExtractionBridges, pickExtractionModel } from "./extraction-bridges";
import type { SessionRecord } from "./session-store";

/** 一条 structured 会话行的最小形状（本套只读 cli / model / 活跃时间） */
function row(id: string, cli: string, model: string | null, active: { lastActiveAt?: string | null; createdAt?: string }): SessionRecord {
  return {
    id,
    kind: "structured",
    cli,
    nativeSessionId: null,
    projectId: "p-1",
    title: null,
    cwd: null,
    permMode: null,
    lastActiveAt: active.lastActiveAt ?? null,
    archivedAt: null,
    model,
    createdAt: active.createdAt ?? "2026-12-01T00:00:00.000Z",
  };
}

/** 行集合 → 会话行查询（内存 map；与 SessionStore.get 同样以 null 表示不存在） */
const lookup = (rows: SessionRecord[]) => (sessionId: string): SessionRecord | null => rows.find((r) => r.id === sessionId) ?? null;
const linked = (rows: SessionRecord[]): Array<{ sessionId: string; cli: string }> => rows.map((r) => ({ sessionId: r.id, cli: r.cli }));

describe("提取用模型解析（DECISIONS §6：最近活跃的关联 Pi 会话的已选模型完整 ID）", () => {
  it("多个关联 Pi 会话：取最近活跃那个的已选模型（不是创建最晚的、也不是列表首个的）", () => {
    const rows = [
      row("s-old", "pi", "fake/model-a", { lastActiveAt: "2026-12-03T10:00:00.000Z" }),
      row("s-new-inactive", "pi", "fake/model-b", { lastActiveAt: null, createdAt: "2026-12-03T12:00:00.000Z" }),
      row("s-recent", "pi", "fake/model-c", { lastActiveAt: "2026-12-03T11:00:00.000Z" }),
    ];
    expect(pickExtractionModel(linked(rows), lookup(rows))).toEqual({ ok: true, model: "fake/model-c" });
  });

  it("从未活跃过的会话按创建时间参与排序（都从未活跃 → 创建最晚的胜出）", () => {
    const rows = [
      row("s-a", "pi", "fake/model-a", { lastActiveAt: null, createdAt: "2026-12-02T00:00:00.000Z" }),
      row("s-b", "pi", "fake/model-b", { lastActiveAt: null, createdAt: "2026-12-03T00:00:00.000Z" }),
    ];
    expect(pickExtractionModel(linked(rows), lookup(rows))).toEqual({ ok: true, model: "fake/model-b" });
  });

  it("关联里没有 Pi 会话（只有旧原生 CLI 会话）→ 解析失败并说明原因，不会拿别的会话当模型来源", () => {
    const rows = [row("s-claude", "claude", "claude-sonnet", { lastActiveAt: "2026-12-03T10:00:00.000Z" })];
    const r = pickExtractionModel(linked(rows), lookup(rows));
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.reason).toContain("没有 Kanban 托管的 Pi 会话");
  });

  it("Pi 会话都没有已登记的模型选择 → 解析失败并说明原因", () => {
    const rows = [row("s-pi", "pi", null, { lastActiveAt: "2026-12-03T10:00:00.000Z" })];
    const r = pickExtractionModel(linked(rows), lookup(rows));
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.reason).toContain("没有已登记的模型选择");
  });

  it("最近活跃的 Pi 会话没有模型选择时，用最近活跃且已登记模型的那一个（会话行已不存在的不参与）", () => {
    const rows = [
      row("s-pi-nomodel", "pi", null, { lastActiveAt: "2026-12-03T11:00:00.000Z" }),
      row("s-pi-model", "pi", "fake/model-b", { lastActiveAt: "2026-12-03T10:00:00.000Z" }),
    ];
    const withGhost = [...linked(rows), { sessionId: "s-deleted", cli: "pi" }];
    expect(pickExtractionModel(withGhost, lookup(rows))).toEqual({ ok: true, model: "fake/model-b" });
  });
});

describe("提取桥装配：读取范围与一次性调用面", () => {
  const transcript: TranscriptEvent[] = [{ role: "user", text: "甲" }];

  it("读取桥：Pi 会话原样经 readTranscript 读取", async () => {
    const rows = [row("s-pi", "pi", "fake/model-a", {})];
    const readTranscript = vi.fn(async () => transcript);
    const bridges = createExtractionBridges({ sessions: { get: lookup(rows) }, readTranscript, oneShot: {} });
    await expect(bridges.readTranscriptBridge!("s-pi")).resolves.toEqual(transcript);
    expect(readTranscript).toHaveBeenCalledTimes(1);
  });

  it("读取桥：其它运行时的会话（旧原生 CLI / 演示 Fake）不读、直接以明确原因拒绝 → 管线列为缺项；readTranscript 零调用（不启动原生 CLI）", async () => {
    const rows = [row("s-claude", "claude", null, {}), row("s-codex", "codex", null, {}), row("s-fake", "fake", null, {})];
    const readTranscript = vi.fn(async () => transcript);
    const bridges = createExtractionBridges({ sessions: { get: lookup(rows) }, readTranscript, oneShot: {} });
    for (const id of ["s-claude", "s-codex", "s-fake"]) {
      await expect(bridges.readTranscriptBridge!(id)).rejects.toThrow(/不在提取范围/);
    }
    await expect(bridges.readTranscriptBridge!("s-deleted")).rejects.toThrow(/不在提取范围/);
    expect(readTranscript).not.toHaveBeenCalled();
  });

  it("一次性调用面：completeOnce / cancelCompleteOnce 原样转发到 Pi 运行时的目录面；取消桥把 callId 传给同门命令", async () => {
    const call: OneShotCall = { callId: "c-1", model: "fake/model-a", messages: [{ role: "user", content: "x" }], timeoutMs: 1_000 };
    const done: OneShotOutcome = { status: "completed", text: "ok" };
    const oneShot: Pick<CliDirectory, "completeOnce" | "cancelCompleteOnce"> = {
      completeOnce: vi.fn(async () => done),
      cancelCompleteOnce: vi.fn(async () => undefined),
    };
    const bridges = createExtractionBridges({ sessions: { get: lookup([]) }, readTranscript: async () => [], oneShot });
    await expect(bridges.completeOnceBridge!(call)).resolves.toEqual(done);
    expect(oneShot.completeOnce).toHaveBeenCalledWith(call);
    await bridges.cancelCompleteOnceBridge!("c-1");
    expect(oneShot.cancelCompleteOnce).toHaveBeenCalledWith("c-1");
  });

  it("运行时没有一次性调用能力（目录面缺席）：两个桥都缺席 → extract 按 cli-unavailable 拒绝", () => {
    const bridges = createExtractionBridges({ sessions: { get: lookup([]) }, readTranscript: async () => [], oneShot: {} });
    expect(bridges.completeOnceBridge).toBeUndefined();
    expect(bridges.cancelCompleteOnceBridge).toBeUndefined();
  });

  it("提取用模型解析接到会话行查询（装配后 pickExtractionModel 与 sessions 表同一口径）", () => {
    const rows = [row("s-pi", "pi", "fake/model-a", { lastActiveAt: "2026-12-03T10:00:00.000Z" })];
    const bridges = createExtractionBridges({ sessions: { get: lookup(rows) }, readTranscript: async () => [], oneShot: {} });
    expect(bridges.pickExtractionModel!(linked(rows))).toEqual({ ok: true, model: "fake/model-a" });
  });
});

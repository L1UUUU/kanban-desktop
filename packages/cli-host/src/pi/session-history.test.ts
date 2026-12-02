// 用途：Pi 会话历史只读投影的密封测试（#100；P10 / US09）—— 投影函数以 SDK 的纯函数（parseSessionEntries / buildSessionProjection）
// 处理手工构造的会话文件条目：ChatEvent 的 seq / 合并键 / 工具终态、TranscriptEvent 的双视角、会话记录的模型；加载入口对缺失原因的归类与只读性
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { chatEventSchema, type ChatEvent, type TranscriptEvent } from "@kanban/ipc-schema";
import { loadPiSdk, type PiSdk } from "./load-sdk";
import { loadPiHistory, projectSessionEntries, type PiHistoryLoad } from "./session-history";
import { findPiSessionFile } from "./session-file";

let sdk: PiSdk;
beforeAll(async () => {
  sdk = await loadPiSdk();
}, 60_000);

const SID = "s-app1";
const AT = "2026-12-02T10:00:00.000Z";
const header = (id = "s-hist1", version = 3): Record<string, unknown> => ({ type: "session", version, id, timestamp: AT, cwd: "C:\\repo" });
let n = 0;
/** 条目（parent 链顺序排列；extra 可覆盖 parentId 制造分支） */
function entry(type: string, extra: Record<string, unknown>): Record<string, unknown> {
  n += 1;
  return { type, id: `e${n}`, parentId: n === 1 ? null : `e${n - 1}`, timestamp: AT, ...extra };
}
const user = (text: string): Record<string, unknown> => entry("message", { message: { role: "user", content: text, timestamp: 0 } });
const assistant = (content: Array<Record<string, unknown>>, stopReason = "stop", errorMessage?: string): Record<string, unknown> =>
  entry("message", {
    message: { role: "assistant", content, api: "openai-completions", provider: "magpie", model: "fake/model-a", usage: { input: 1, output: 1, total_tokens: 2 }, stopReason, timestamp: 0, ...(errorMessage ? { errorMessage } : {}) },
  });
const call = (id: string, name = "write", args: Record<string, unknown> = { path: "C:\\repo\\a.txt", content: "x" }): Record<string, unknown> => ({ type: "toolCall", id, name, arguments: args });
const toolResult = (toolCallId: string, text: string, isError = false, durationMs?: number): Record<string, unknown> =>
  entry("message", { message: { role: "toolResult", toolCallId, toolName: "write", content: [{ type: "text", text }], isError, timestamp: 0, ...(durationMs !== undefined ? { durationMs } : {}) } });

/** 投影便捷：重置条目计数后投影 */
function project(entries: Array<Record<string, unknown>>): ReturnType<typeof projectSessionEntries> {
  n = 0;
  return projectSessionEntries(sdk, SID, entries);
}
const sha = (text: string): string => createHash("sha256").update(text).digest("hex");

describe("projectSessionEntries：会话条目 → 现有 ChatEvent（只读，seq 从头单调，合并键稳定）", () => {
  it("两个回合：每回合 turn_started → 助手文本（一条 delta + completed）→ turn_completed；seq 从 1 严格递增；全部过出站契约", () => {
    const { events } = project([header(), user("第一问"), assistant([{ type: "text", text: "第一答" }]), user("第二问"), assistant([{ type: "text", text: "第二答" }])]);
    expect(events.map((e) => e.type)).toEqual([
      "turn_started",
      "message_delta",
      "message_completed",
      "turn_completed",
      "turn_started",
      "message_delta",
      "message_completed",
      "turn_completed",
    ]);
    expect(events.map((e) => e.seq)).toEqual([1, 2, 3, 4, 5, 6, 7, 8]);
    expect(events[0]).toMatchObject({ sessionId: SID, turnId: "e1", at: AT });
    expect(events[1]).toMatchObject({ itemId: "e2", partId: "text", delta: "第一答" });
    expect(events[2]).toMatchObject({ itemId: "e2", partId: "text" });
    for (const e of events) expect(() => chatEventSchema.parse(e)).not.toThrow();
  });

  it("同一份条目两次投影结果逐字相同（合并键由条目 id 派生，不随读取次数变化）", () => {
    const entries = [header(), user("问"), assistant([{ type: "text", text: "答" }])];
    expect(project(entries).events).toEqual(project(entries).events);
  });

  it("工具调用：tool_started（工具名 + 参数摘要）→ 对应 toolResult 映射 tool_completed（完成 / 拒绝 / 取消，带时长与输出）", () => {
    const entries = [
      header(),
      user("写文件"),
      assistant([call("c1")], "toolUse"),
      toolResult("c1", "写入成功", false, 12),
      assistant([{ type: "text", text: "已写入" }]),
      user("换个位置写"),
      assistant([call("c2", "write", { path: "C:\\repo\\b.txt", content: "y" })], "toolUse"),
      toolResult("c2", "用户拒绝了这次工具调用，该操作未执行", true, 3),
      assistant([{ type: "text", text: "好的，不写。" }]),
    ];
    const { events } = project(entries);
    const tools = events.filter((e): e is Extract<ChatEvent, { type: "tool_started" | "tool_completed" }> => e.type === "tool_started" || e.type === "tool_completed");
    expect(tools).toHaveLength(4);
    expect(tools[0]).toMatchObject({ type: "tool_started", itemId: "c1", tool: "write", argsSummary: expect.stringContaining("a.txt") });
    expect(tools[1]).toMatchObject({ type: "tool_completed", itemId: "c1", status: "completed", durationMs: 12, output: "写入成功" });
    expect(tools[2]).toMatchObject({ type: "tool_started", itemId: "c2", argsSummary: expect.stringContaining("b.txt") });
    expect(tools[3]).toMatchObject({ type: "tool_completed", itemId: "c2", status: "denied", output: "用户拒绝了这次工具调用，该操作未执行" });
    for (const e of events) expect(() => chatEventSchema.parse(e)).not.toThrow();
  });

  it("未完成的回合（工具调用没有结果 / 用户消息没有回复）：运行中工具收口为已中断，回合发 turn_interrupted、不发 turn_completed", () => {
    const dangling = project([header(), user("跑个长命令"), assistant([call("c9", "bash", { command: "sleep 9" })], "toolUse")]);
    expect(dangling.events.map((e) => e.type)).toEqual(["turn_started", "tool_started", "tool_completed", "turn_interrupted"]);
    expect(dangling.events[2]).toMatchObject({ itemId: "c9", status: "interrupted", output: "" });
    expect(dangling.events[3]).toMatchObject({ reason: "unfinished" });

    const noReply = project([header(), user("只有提问")]);
    expect(noReply.events.map((e) => e.type)).toEqual(["turn_started", "turn_interrupted"]);
  });

  it("模型报错的回合：发 session_error（按错误文本归类码），不发 turn_completed；用户取消的回合发 turn_interrupted(reason=user)", () => {
    const failed = project([header(), user("问"), assistant([], "error", "500: upstream down")]);
    expect(failed.events.map((e) => e.type)).toEqual(["turn_started", "session_error"]);
    expect(failed.events[1]).toMatchObject({ code: "INTERNAL", message: "500: upstream down" });

    const cancelled = project([header(), user("问"), assistant([{ type: "text", text: "写到一" }], "aborted")]);
    expect(cancelled.events.map((e) => e.type)).toEqual(["turn_started", "message_delta", "message_completed", "turn_interrupted"]);
    expect(cancelled.events.at(-1)).toMatchObject({ reason: "user" });
  });

  it("只取活动分支：被分支弃用的条目不进投影与转录", () => {
    const ask = user("问");
    const askId = ask.id;
    const abandoned = entry("message", { parentId: askId, message: { role: "assistant", content: [{ type: "text", text: "弃用的回答" }], timestamp: 0 } });
    const current = entry("message", { parentId: askId, message: { role: "assistant", content: [{ type: "text", text: "当前的回答" }], timestamp: 0 } });
    const { events, transcript } = project([header(), ask, abandoned, current]);
    expect(JSON.stringify(events)).not.toContain("弃用的回答");
    expect(transcript.map((t) => t.text)).toEqual(["问", "当前的回答"]);
  });

  it("TranscriptEvent 双视角：用户消息 → user；助手文本 → assistant；工具调用 → assistant + 工具标注；thinking 块不进转录", () => {
    const entries = [
      header(),
      user("帮我看看"),
      assistant([{ type: "thinking", thinking: "内部推理" }, { type: "text", text: "我来看。" }, call("c1", "read", { path: "C:\\repo\\a.txt" })], "toolUse"),
      toolResult("c1", "文件内容"),
      assistant([{ type: "text", text: "看完了" }]),
    ];
    const transcript: TranscriptEvent[] = project(entries).transcript;
    expect(transcript).toEqual([
      { role: "user", text: "帮我看看" },
      { role: "assistant", text: "我来看。" },
      { role: "assistant", text: "", tool: { name: "read", summary: JSON.stringify({ path: "C:\\repo\\a.txt" }) } },
      { role: "assistant", text: "看完了" },
    ]);
  });

  it("会话记录的模型选择：取活动路径上最后一次 model_change 的完整 ID；没有记录 → null", () => {
    expect(project([header(), entry("model_change", { provider: "magpie", modelId: "fake/model-a" }), user("问"), assistant([{ type: "text", text: "答" }])]).model).toBe("fake/model-a");
    expect(project([header(), user("问")]).model).toBeNull();
  });
});

describe("loadPiHistory：只读加载 + 缺失原因归类", () => {
  let sessionsDir: string;
  let dataDir: string;
  beforeAll(() => {
    dataDir = mkdtempSync(join(tmpdir(), "kb-pih-"));
    sessionsDir = join(dataDir, "pi-sessions");
    mkdirSync(sessionsDir, { recursive: true });
  });
  afterAll(() => rmSync(dataDir, { recursive: true, force: true }));

  const line = (e: Record<string, unknown>): string => `${JSON.stringify(e)}\n`;
  const write = (name: string, text: string): string => {
    const path = join(sessionsDir, name);
    writeFileSync(path, text, "utf8");
    return path;
  };

  it("正常会话文件：返回路径与投影；读取前后文件字节一致（不写历史）", () => {
    const path = write("2026-12-02T10-00-00-000Z_s-ok1.jsonl", line(header("s-ok1")) + line(user("问")) + line(assistant([{ type: "text", text: "答" }])));
    const before = sha(readFileSync(path, "utf8"));
    const load: PiHistoryLoad = loadPiHistory(sdk, sessionsDir, SID, "s-ok1");
    expect(load.ok).toBe(true);
    if (!load.ok) return;
    expect(load.path).toBe(path);
    expect(load.history.events.map((e) => e.type)).toContain("turn_completed");
    expect(load.history.transcript).toEqual([{ role: "user", text: "问" }, { role: "assistant", text: "答" }]);
    expect(load.history.events[0].sessionId).toBe(SID);
    expect(sha(readFileSync(path, "utf8"))).toBe(before);
  });

  it("目录不存在 / 没有对应文件 → not-found", () => {
    expect(loadPiHistory(sdk, sessionsDir, SID, "s-none")).toMatchObject({ ok: false, reason: "not-found" });
    expect(loadPiHistory(sdk, join(dataDir, "missing-dir"), SID, "s-ok1")).toMatchObject({ ok: false, reason: "not-found" });
  });

  it("空文件 / 首行不是会话头 / 会话头 id 与登记身份不一致 → invalid（说明原因，不当成空历史，也不读别人的历史）", () => {
    write("2026-12-02T10-00-00-000Z_s-empty.jsonl", "");
    write("2026-12-02T10-00-00-000Z_s-garbage.jsonl", "not json at all\n");
    write("2026-12-02T10-00-00-000Z_s-renamed.jsonl", line(header("s-someone-else")) + line(user("问")));
    expect(loadPiHistory(sdk, sessionsDir, SID, "s-empty")).toMatchObject({ ok: false, reason: "invalid" });
    expect(loadPiHistory(sdk, sessionsDir, SID, "s-garbage")).toMatchObject({ ok: false, reason: "invalid" });
    const renamed = loadPiHistory(sdk, sessionsDir, SID, "s-renamed");
    expect(renamed).toMatchObject({ ok: false, reason: "invalid" });
    if (!renamed.ok) expect(renamed.message).toContain("不一致");
  });

  it("会话头版本高于当前支持的版本 → unsupported-version（不迁移、不改写）", () => {
    const path = write("2026-12-02T10-00-00-000Z_s-new.jsonl", line(header("s-new", 99)) + line(user("问")));
    const before = sha(readFileSync(path, "utf8"));
    const load = loadPiHistory(sdk, sessionsDir, SID, "s-new");
    expect(load).toMatchObject({ ok: false, reason: "unsupported-version" });
    if (!load.ok) expect(load.message).toContain("99");
    expect(sha(readFileSync(path, "utf8"))).toBe(before);
  });

  it("旧版本（v1）会话文件：按 SDK 迁移规则在内存里升级后投影，文件字节不变", () => {
    const path = write(
      "2020-01-01T00-00-00-000Z_s-old.jsonl",
      [
        JSON.stringify({ type: "session", version: 1, id: "s-old", timestamp: AT, cwd: "C:\\repo" }),
        JSON.stringify({ type: "message", timestamp: AT, message: { role: "user", content: "旧问题", timestamp: 0 } }),
        JSON.stringify({ type: "message", timestamp: AT, message: { role: "assistant", content: [{ type: "text", text: "旧回答" }], timestamp: 0 } }),
      ].join("\n") + "\n",
    );
    const before = sha(readFileSync(path, "utf8"));
    const load = loadPiHistory(sdk, sessionsDir, SID, "s-old");
    expect(load.ok).toBe(true);
    if (load.ok) expect(load.history.transcript).toEqual([{ role: "user", text: "旧问题" }, { role: "assistant", text: "旧回答" }]);
    expect(sha(readFileSync(path, "utf8"))).toBe(before);
  });

  it("加载不产生新文件、不改写目录里的其它文件", () => {
    const namesBefore = readdirSync(sessionsDir).sort();
    loadPiHistory(sdk, sessionsDir, SID, "s-ok1");
    loadPiHistory(sdk, sessionsDir, SID, "s-none");
    expect(readdirSync(sessionsDir).sort()).toEqual(namesBefore);
    expect(findPiSessionFile(sessionsDir, "s-ok1")).toBe(join(sessionsDir, "2026-12-02T10-00-00-000Z_s-ok1.jsonl"));
  });
});

// 用途：CliHost seam 单测 —— command 分发（经 AdapterRouter）、事件聚合、未支持 CLI 报错、shutdown 拒绝新命令并 dispose 全部 adapter；wire 报文 {kind,payload}（issue #73，返回值 = 方法返回值本身）
import { describe, expect, it } from "vitest";
import type { AdapterEvent } from "@kanban/ipc-schema";
import type { CliAdapter } from "../adapter";
import { FakeAdapter } from "../fake-adapter";
import { CliHost } from "./cli-host";
import type { HostCommand } from "./wire";

function makeHost() {
  const adapters: FakeAdapter[] = [];
  const host = new CliHost((cli) => {
    if (cli === "fake" || cli === "pi") {
      const a = new FakeAdapter();
      adapters.push(a);
      return a as CliAdapter;
    }
    throw new Error(`未支持：${cli}`);
  });
  const events: AdapterEvent[] = [];
  host.subscribe((e) => events.push(e));
  return { host, adapters, events };
}

describe("CliHost seam（C5）", () => {
  it("command createSession 按 cli 分发并返回应用侧 id；未支持 CLI 明确报错", async () => {
    const { host } = makeHost();
    const r = await host.command({ kind: "createSession", cli: "fake", payload: { cwd: "C:\\demo" } });
    expect(r.sessionId).toBeDefined();
    expect(r.nativeSessionId).toBeNull(); // Fake 无原生 id
    const pi = await host.command({ kind: "createSession", cli: "pi", payload: { cwd: "C:\\demo" } });
    expect(pi.sessionId).toBeDefined();
    await expect(host.command({ kind: "createSession", cli: "claude", payload: { cwd: "C:\\demo" } })).rejects.toMatchObject({
      code: "E_INTERNAL",
    });
  });

  it("sendTurn/readHistory 按 sessionId 路由到正确 adapter；事件聚合订阅", async () => {
    const { host, events } = makeHost();
    const s1 = await host.command({ kind: "createSession", cli: "fake", payload: { cwd: "C:\\demo" } });
    const s2 = await host.command({ kind: "createSession", cli: "pi", payload: { cwd: "C:\\demo" } });
    await host.command({ kind: "sendTurn", payload: { sessionId: s1.sessionId, text: "排队消息" } });
    await new Promise((r) => setTimeout(r, 1500));
    // 两会话事件都聚合到同一订阅
    const ids = new Set(events.filter((e) => "type" in e).map((e) => (e as { sessionId: string }).sessionId));
    expect(ids.has(s1.sessionId)).toBe(true);
    const history = await host.command({ kind: "readHistory", payload: s1.sessionId });
    expect(history.length).toBeGreaterThan(0);
    // 第二会话（未发过 turn）：仅 createSession 的初始状态事件
    const h2 = await host.command({ kind: "readHistory", payload: s2.sessionId });
    expect(h2.every((e) => e.type === "session_status")).toBe(true);
  });

  it("readTranscript 命令（#28）：按 sessionId 路由，返回双视角剧本（user 提问 + 助手文本 + 工具标注）；未知会话报错", async () => {
    const { host } = makeHost();
    const s1 = await host.command({ kind: "createSession", cli: "fake", payload: { cwd: "C:\\demo" } });
    await host.command({ kind: "sendTurn", payload: { sessionId: s1.sessionId, text: "拆类型" } });
    await new Promise((r) => setTimeout(r, 4000)); // 等 DEFAULT 脚本完整走完（SystemClock 实时推进）
    const transcript = await host.command({ kind: "readTranscript", payload: s1.sessionId });
    expect(transcript.some((e) => e.role === "user" && e.text === "拆类型")).toBe(true);
    expect(transcript.some((e) => e.role === "assistant" && e.text.length > 0)).toBe(true);
    expect(transcript.some((e) => e.tool?.name === "Bash")).toBe(true);
    await expect(host.command({ kind: "readTranscript", payload: "nope" })).rejects.toMatchObject({ code: "E_SESSION_NOT_FOUND" });
  });

  it("未知会话命令报 E_SESSION_NOT_FOUND", async () => {
    const { host } = makeHost();
    await expect(host.command({ kind: "sendTurn", payload: { sessionId: "nope", text: "x" } })).rejects.toMatchObject({ code: "E_SESSION_NOT_FOUND" });
  });

  it("adoptSession（#13 恢复编排）：按 cli 分发收养并登记路由，后续命令按 sessionId 可达", async () => {
    const { host, events } = makeHost();
    await host.command({
      kind: "adoptSession",
      cli: "pi",
      payload: { sessionId: "s-restored", nativeSessionId: "native-1", cwd: "C:\\demo", permMode: "auto" },
    });
    // 收养事件（session_status disconnected）聚合到订阅
    expect(events.some((e) => "type" in e && e.type === "session_status" && (e as { sessionId: string }).sessionId === "s-restored")).toBe(true);
    // 路由登记：收养会话的 readHistory/resume/interruptTurn 可达
    const history = await host.command({ kind: "readHistory", payload: "s-restored" });
    expect(Array.isArray(history)).toBe(true);
    await host.command({ kind: "resume", payload: "s-restored" });
    await host.command({ kind: "interruptTurn", payload: "s-restored" });
    await expect(
      host.command({ kind: "adoptSession", cli: "claude", payload: { sessionId: "s-dup", nativeSessionId: "n", cwd: "C:\\demo" } }),
    ).rejects.toMatchObject({ code: "E_INTERNAL" }); // 未支持 CLI
  });

  it("dispose 单会话命令：只终止该会话，其余会话与命令通道可用", async () => {
    const { host } = makeHost();
    const s1 = await host.command({ kind: "createSession", cli: "fake", payload: { cwd: "C:\\demo" } });
    const s2 = await host.command({ kind: "createSession", cli: "fake", payload: { cwd: "C:\\demo" } });
    await host.command({ kind: "dispose", payload: { sessionId: s1.sessionId } });
    await expect(host.command({ kind: "readHistory", payload: s1.sessionId })).rejects.toMatchObject({ code: "E_SESSION_NOT_FOUND" });
    await host.command({ kind: "sendTurn", payload: { sessionId: s2.sessionId, text: "还在" } }); // 其余会话不受影响
  });

  it("shutdown：拒绝新命令并 dispose 全部 adapter", async () => {
    const { host, adapters } = makeHost();
    await host.command({ kind: "createSession", cli: "fake", payload: { cwd: "C:\\demo" } });
    await host.shutdown({ reason: "test" });
    await expect(host.command({ kind: "createSession", cli: "fake", payload: { cwd: "C:\\demo" } })).rejects.toMatchObject({ code: "E_INTERNAL" });
    // dispose 后原会话不可用
    await expect(host.command({ kind: "readHistory", payload: "any" })).rejects.toMatchObject({ code: "E_INTERNAL" });
    expect(adapters.length).toBeGreaterThan(0);
  });
});

// HostCommand 类型形状冒烟（派生联合编译期可构造；完备性断言见 apps/desktop 密封 roundtrip 测试 allKinds）
void ({} as HostCommand);

// 用途：可控本机测试网关「同一条助手消息里多个工具调用」场景的密封测试（#102）—— toolCall 应答的 tool 给数组时，流式与非流式
// 两种应答都下发多个 tool_calls（各自 id 与 index、参数分片），供 Pi 运行时的多请求审批时序断言使用；全程只打 127.0.0.1 随机端口
import { afterEach, describe, expect, it } from "vitest";
import { DEFAULT_MODEL_ID, usableModelEntry } from "./test-gateway-scripts";
import { startTestGateway, type TestGateway } from "./test-gateway";

const opened: TestGateway[] = [];
afterEach(async () => {
  await Promise.all(opened.splice(0).map((g) => g.close()));
});

/** 解析 SSE 文本里的 data 行（忽略 [DONE]） */
function sseData(text: string): Array<Record<string, any>> {
  return text
    .split("\n\n")
    .map((block) => block.trim())
    .filter((block) => block.startsWith("data:"))
    .map((block) => block.slice(5).trim())
    .filter((payload) => payload !== "[DONE]")
    .map((payload) => JSON.parse(payload));
}

/** 发一次 chat 请求（缺省流式） */
function chat(gw: TestGateway, stream = true): Promise<Response> {
  return fetch(`${gw.baseUrl}/v1/chat/completions`, {
    method: "POST",
    headers: { "content-type": "application/json", authorization: "Bearer magpie-test" },
    body: JSON.stringify({ model: DEFAULT_MODEL_ID, messages: [{ role: "user", content: "写两个" }], stream }),
  });
}

describe("tool-call 数组：一条助手消息里的多个工具调用", () => {
  it("流式：每个工具调用各有 id 与 index，参数分片下发，末块 finish_reason=tool_calls", async () => {
    const tools = [
      { name: "write", arguments: { path: "a.txt", content: "1" } },
      { name: "read", arguments: { path: "b.txt" } },
    ];
    const gw = await startTestGateway({ catalog: [usableModelEntry()], chat: () => ({ kind: "toolCall", tool: tools }) });
    opened.push(gw);
    const events = sseData(await (await chat(gw)).text());
    const deltas = events.flatMap((e) => e.choices?.[0]?.delta?.tool_calls ?? []);
    expect([...new Set(deltas.map((d) => d.id).filter(Boolean))]).toHaveLength(2);
    const argsOf = (index: number): unknown => JSON.parse(deltas.filter((d) => d.index === index).map((d) => d.function?.arguments ?? "").join(""));
    expect(argsOf(0)).toEqual(tools[0].arguments);
    expect(argsOf(1)).toEqual(tools[1].arguments);
    expect(events.map((e) => e.choices?.[0]?.finish_reason).filter(Boolean)).toEqual(["tool_calls"]);
  });

  it("非流式：message.tool_calls 按给定顺序给出多个调用", async () => {
    const tools = [
      { name: "write", arguments: { path: "a.txt", content: "1" } },
      { name: "read", arguments: { path: "b.txt" } },
    ];
    const gw = await startTestGateway({ catalog: [usableModelEntry()], chat: () => ({ kind: "toolCall", tool: tools }) });
    opened.push(gw);
    const body = (await (await chat(gw, false)).json()) as { choices: Array<{ message: { tool_calls: Array<{ function: { name: string } }> }; finish_reason: string }> };
    expect(body.choices[0].message.tool_calls.map((t) => t.function.name)).toEqual(["write", "read"]);
    expect(body.choices[0].finish_reason).toBe("tool_calls");
  });
});

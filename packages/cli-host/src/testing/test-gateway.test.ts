// 用途：可控本机测试网关的密封测试（#99）—— 只经它的公共 HTTP 面断言：Magpie 协议子集的 URL 布局、SSE 线格式（必须带 finish_reason）、
// 各场景（纯文本 / 工具调用 / HTTP 错误 / 中途断流 / 挂起直到释放）、请求记录与测试辅助端点；全程只打 127.0.0.1 随机端口
import { afterEach, describe, expect, it } from "vitest";
import {
  DEFAULT_MODEL_ID,
  hangUntilReleased,
  httpError,
  insufficientMetadataEntry,
  isTitleSummaryRequest,
  lastUserText,
  routeByPrompt,
  routingGroupEntry,
  scriptSequence,
  streamBreak,
  textStream,
  titleSummaryUnavailable,
  toolCallThenText,
  usableModelEntry,
} from "./test-gateway-scripts";
import { startTestGateway, type ChatReply, type GatewayRequest, type TestGateway } from "./test-gateway";

const opened: TestGateway[] = [];
async function start(options: Parameters<typeof startTestGateway>[0] = {}): Promise<TestGateway> {
  const gw = await startTestGateway({ catalog: [usableModelEntry()], ...options });
  opened.push(gw);
  return gw;
}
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

describe("身份与目录（Magpie 协议子集）", () => {
  it("GET /api/hello 返回 Magpie 形态；GET /v1/models 返回场景目录（OpenAI list 形态）并带 Etag", async () => {
    const gw = await start();
    const hello = await fetch(`${gw.baseUrl}/api/hello`);
    expect(await hello.json()).toEqual({ name: "magpie", version: "fake-1" });

    const models = await fetch(`${gw.baseUrl}/v1/models`);
    expect(models.status).toBe(200);
    expect(models.headers.get("etag")).toBeTruthy();
    const list = (await models.json()) as { object: string; data: Array<{ id: string }> };
    expect(list.object).toBe("list");
    expect(list.data.map((m) => m.id)).toEqual([DEFAULT_MODEL_ID]);
  });

  it("目录由场景给定：空目录、资料不足条目、路由组条目都原样出现在 /v1/models", async () => {
    const empty = await start({ catalog: [] });
    expect(((await (await fetch(`${empty.baseUrl}/v1/models`)).json()) as { data: unknown[] }).data).toEqual([]);

    const gw = await start({ catalog: [insufficientMetadataEntry("fake/thin"), routingGroupEntry()] });
    const data = (await (await fetch(`${gw.baseUrl}/v1/models`)).json()) as { data: Array<Record<string, unknown>> };
    expect(data.data.map((m) => m.id)).toEqual(["fake/thin", "group/smart"]);
    expect(data.data[0]).not.toHaveProperty("context_window");
    expect(data.data[1].magpie_label).toContain("routing group");
  });

  it("GET /v1/models/{id}：存在返回条目；不存在返回 404 与真实网关同形的错误体", async () => {
    const gw = await start();
    const hit = await fetch(`${gw.baseUrl}/v1/models/${encodeURIComponent(DEFAULT_MODEL_ID)}`);
    expect(((await hit.json()) as { id: string }).id).toBe(DEFAULT_MODEL_ID);

    const miss = await fetch(`${gw.baseUrl}/v1/models/does-not-exist`);
    expect(miss.status).toBe(404);
    expect(await miss.json()).toEqual({ error: { code: null, message: "unknown model does-not-exist", param: null, type: "not_found_error" } });
  });

  it("hello 可被场景覆盖（wrong-service：连到的不是 Magpie）", async () => {
    const gw = await start({ hello: { status: 200, body: { name: "something-else" } } });
    const res = await fetch(`${gw.baseUrl}/api/hello`);
    expect(await res.json()).toEqual({ name: "something-else" });
  });
});

describe("对话端点 POST /v1/chat/completions", () => {
  const chat = (gw: TestGateway, messages: Array<Record<string, unknown>> = [{ role: "user", content: "你好" }], stream = true) =>
    fetch(`${gw.baseUrl}/v1/chat/completions`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: "Bearer magpie-test" },
      body: JSON.stringify({ model: DEFAULT_MODEL_ID, messages, stream, stream_options: stream ? { include_usage: true } : undefined }),
    });

  it("text-stream：SSE 增量逐块下发，末块 finish_reason=stop，随后 usage 块与 [DONE]", async () => {
    const gw = await start({ chat: textStream(["你好", "，世界"]) });
    const res = await chat(gw);
    expect(res.headers.get("content-type")).toContain("text/event-stream");
    const text = await res.text();
    expect(text.trimEnd().endsWith("data: [DONE]")).toBe(true);
    const events = sseData(text);
    expect(events.map((e) => e.choices?.[0]?.delta?.content ?? "").join("")).toBe("你好，世界");
    expect(events.map((e) => e.choices?.[0]?.finish_reason).filter((v) => v !== undefined && v !== null)).toEqual(["stop"]);
    expect(events.at(-1)?.usage).toEqual({ prompt_tokens: 10, completion_tokens: 2, total_tokens: 12 });
  });

  it("非流式请求返回 chat.completion JSON（finish_reason=stop）", async () => {
    const gw = await start({ chat: textStream(["完整回复"]) });
    const body = (await (await chat(gw, undefined, false)).json()) as {
      object: string;
      model: string;
      choices: Array<{ message: { content: string }; finish_reason: string }>;
    };
    expect(body.object).toBe("chat.completion");
    expect(body.model).toBe(DEFAULT_MODEL_ID);
    expect(body.choices[0]).toMatchObject({ message: { role: "assistant", content: "完整回复" }, finish_reason: "stop" });
  });

  it("tool-call：先文本后工具调用增量（参数分片），finish_reason=tool_calls；工具结果回来后由脚本决定收尾", async () => {
    const tool = { name: "write", arguments: { path: "C:/tmp/a.txt", content: "hi" } };
    const gw = await start({ chat: toolCallThenText(tool, ["已写入。"], ["我先写文件。"]) });
    const first = sseData(await (await chat(gw)).text());
    const toolDeltas = first.flatMap((e) => e.choices?.[0]?.delta?.tool_calls ?? []);
    expect(toolDeltas[0]).toMatchObject({ index: 0, type: "function", function: { name: "write" } });
    expect(toolDeltas.map((t) => t.function?.arguments ?? "").join("")).toBe(JSON.stringify(tool.arguments));
    expect(toolDeltas.length).toBeGreaterThan(2); // 起始块 + 参数被拆成多片，验证客户端能拼回
    expect(first.map((e) => e.choices?.[0]?.delta?.content ?? "").join("")).toBe("我先写文件。");
    expect(first.map((e) => e.choices?.[0]?.finish_reason).filter(Boolean)).toEqual(["tool_calls"]);

    const second = sseData(
      await (
        await chat(gw, [
          { role: "user", content: "写文件" },
          { role: "assistant", content: null, tool_calls: [{ id: "call_1", type: "function", function: { name: "write", arguments: "{}" } }] },
          { role: "tool", tool_call_id: "call_1", content: "ok" },
        ])
      ).text(),
    );
    expect(second.map((e) => e.choices?.[0]?.delta?.content ?? "").join("")).toBe("已写入。");
    expect(second.map((e) => e.choices?.[0]?.finish_reason).filter(Boolean)).toEqual(["stop"]);
  });

  it("http-error：返回状态码与真实网关同形的错误体", async () => {
    const gw = await start({ chat: httpError(500, "boom") });
    const res = await chat(gw);
    expect(res.status).toBe(500);
    expect(await res.json()).toEqual({ error: { code: null, message: "boom", param: null, type: "server_error" } });
  });

  it("stream-break：发若干增量后直接断开，没有 finish_reason 也没有 [DONE]", async () => {
    const gw = await start({ chat: streamBreak(["半截"]) });
    // 增量送达后连接被对端断开：fetch 的响应体以错误收场（而不是「正常结束的半截文本」），已收到的字节仍可读出
    const reader = (await chat(gw)).body!.getReader();
    let received = "";
    await expect(
      (async () => {
        for (;;) {
          const { value, done } = await reader.read();
          if (done) return;
          received += new TextDecoder().decode(value);
        }
      })(),
    ).rejects.toThrow(TypeError);
    expect(received).toContain("半截");
    expect(received).not.toContain("finish_reason\":\"stop");
    expect(received).not.toContain("[DONE]");
  });

  it("hang-until-released：先发首块后保持连接，release() 后才按正常收尾结束", async () => {
    const gw = await start({ chat: hangUntilReleased(["开始"]) });
    const res = await chat(gw);
    const reader = res.body!.getReader();
    const firstChunk = await reader.read();
    expect(new TextDecoder().decode(firstChunk.value)).toContain("开始");
    // 未释放前不应结束：观察 300ms 内没有后续块（这次在途的 read 之后继续复用，不丢弃它将收到的数据）
    let pending = reader.read();
    const quiet = await Promise.race([pending, new Promise((r) => setTimeout(() => r("timeout"), 300))]);
    expect(quiet).toBe("timeout");

    gw.release();
    let rest = "";
    for (;;) {
      const { value, done } = await pending;
      if (done) break;
      rest += new TextDecoder().decode(value);
      pending = reader.read();
    }
    expect(rest).toContain("finish_reason\":\"stop");
    expect(rest.trimEnd().endsWith("data: [DONE]")).toBe(true);
  });

  it("记录每个入站请求（方法、路径、头部、请求体、model），辅助端点不计入", async () => {
    const gw = await start({ chat: textStream(["ok"]) });
    await (await chat(gw)).text();
    await fetch(`${gw.baseUrl}/v1/models`);
    await fetch(`${gw.baseUrl}/__requests`);
    const requests = gw.requests();
    expect(requests.map((r) => `${r.method} ${r.path}`)).toEqual(["POST /v1/chat/completions", "GET /v1/models"]);
    const post = requests[0] as GatewayRequest;
    expect(post.model).toBe(DEFAULT_MODEL_ID);
    expect(post.headers.authorization).toBe("Bearer magpie-test");
    expect((post.body as { stream: boolean }).stream).toBe(true);
  });

  it("chat 脚本可读到第几个 chat 请求（nth），便于按回合编排多步响应", async () => {
    const seen: number[] = [];
    const gw = await start({
      chat: (_req, nth) => {
        seen.push(nth);
        return { kind: "text", chunks: [`第${nth}次`] } satisfies ChatReply;
      },
    });
    await (await chat(gw)).text();
    await (await chat(gw)).text();
    expect(seen).toEqual([1, 2]);
  });
});

describe("测试辅助端点", () => {
  it("GET /__requests 返回记录；POST /__reset 清空并重新计数；POST /__release 释放挂起流", async () => {
    const gw = await start({ chat: textStream(["ok"]) });
    await (await fetch(`${gw.baseUrl}/v1/models`)).text();
    const listed = (await (await fetch(`${gw.baseUrl}/__requests`)).json()) as Array<{ seq: number; path: string }>;
    expect(listed.map((r) => [r.seq, r.path])).toEqual([[1, "/v1/models"]]);

    await fetch(`${gw.baseUrl}/__reset`, { method: "POST" });
    expect(gw.requests()).toEqual([]);
    await (await fetch(`${gw.baseUrl}/v1/models`)).text();
    expect(gw.requests().map((r) => r.seq)).toEqual([1]);

    // 挂起的流经 HTTP /__release 释放后正常收尾
    const hangGw = await start({ chat: hangUntilReleased(["开始"]) });
    const res = await fetch(`${hangGw.baseUrl}/v1/chat/completions`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ model: DEFAULT_MODEL_ID, messages: [{ role: "user", content: "x" }], stream: true }),
    });
    const reader = res.body!.getReader();
    await reader.read(); // 首块（role）或首段增量
    await new Promise((r) => setTimeout(r, 200)); // 给服务端一点时间进入挂起状态
    await fetch(`${hangGw.baseUrl}/__release`, { method: "POST" });
    let rest = "";
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      rest += new TextDecoder().decode(value);
    }
    expect(rest).toContain("finish_reason\":\"stop");
  });
});

describe("指定端口启动（#100：模拟网关在同一地址重启）", () => {
  it("port 选项：在给定端口监听；关闭后可在同一端口重新启动（应用侧的网关地址不变即可恢复）", async () => {
    const first = await start();
    const port = first.port;
    await first.close();
    const again = await start({ port });
    opened.splice(opened.indexOf(first), 1);
    expect(again.port).toBe(port);
    expect(again.baseUrl).toBe(first.baseUrl);
    expect(((await (await fetch(`${again.baseUrl}/v1/models`)).json()) as { data: unknown[] }).data).toHaveLength(1);
  });
});

describe("按用途分流的脚本（#104：标题摘要在对话请求之外多出的一类请求）", () => {
  /** 发一条非流式 chat 请求，返回 { status, content } */
  async function post(gw: TestGateway, userText: string): Promise<{ status: number; content: string }> {
    const res = await fetch(`${gw.baseUrl}/v1/chat/completions`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ model: DEFAULT_MODEL_ID, messages: [{ role: "user", content: userText }], stream: false }),
    });
    if (!res.ok) return { status: res.status, content: "" };
    const body = (await res.json()) as { choices: Array<{ message: { content: string } }> };
    return { status: res.status, content: body.choices[0].message.content };
  }
  const summaryPrompt = "请根据下面的对话内容生成一个不超过 16 个字的简短中文标题，直接输出标题文字本身";

  it("标题摘要请求走 title 脚本、不占用对话回合的序号（scriptSequence 按对话回合自己计数）；isTitleSummaryRequest 只认摘要 prompt", async () => {
    const gw = await start({
      chat: routeByPrompt({ title: titleSummaryUnavailable(), chat: scriptSequence([textStream(["第一回合"]), textStream(["第二回合"])]) }),
    });
    // 对话 → 标题摘要 → 对话 → 标题摘要：标题请求插在中间，两次对话仍按各自的序号拿到「第一 / 第二回合」
    expect(await post(gw, "你好")).toEqual({ status: 200, content: "第一回合" });
    expect(await post(gw, summaryPrompt)).toEqual({ status: 500, content: "" });
    expect(await post(gw, "继续")).toEqual({ status: 200, content: "第二回合" });
    expect(await post(gw, summaryPrompt)).toEqual({ status: 500, content: "" });

    const requests = gw.requests().filter((r) => r.path === "/v1/chat/completions");
    expect(requests.map((r) => isTitleSummaryRequest(r))).toEqual([false, true, false, true]);
    expect(requests.map((r) => lastUserText(r))).toEqual(["你好", summaryPrompt, "继续", summaryPrompt]);
    // 记录里的 model 字段照常可读（标题请求用的也是会话已选模型的完整 ID）
    expect(requests.every((r) => r.model === DEFAULT_MODEL_ID)).toBe(true);
  });
});

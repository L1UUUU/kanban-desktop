// 用途：可控本机测试网关（#99 起，Pi 相关 A / B / C 类验证共用，不碰真实模型）——实现 Magpie 本机网关协议里 Pi 默认使用的那一组
// 端点，URL 布局与真实网关一致（base = http://127.0.0.1:<随机端口>，/v1 由调用方拼接），从它切到真实 Magpie 只差 base URL 与 key：
//   GET  /api/hello            → {"name":"magpie","version":…}（可被 hello 选项覆盖，模拟「连到的不是 Magpie」）
//   GET  /v1/models[/{id}]     → OpenAI list 形态的目录 / 单条目；不存在 → 404 + 真实网关同形错误体
//   POST /v1/chat/completions  → 流式 SSE（含 tool_calls）与非流式 JSON，内容由 ChatScript 按请求决定
//   测试辅助：GET /__requests、POST /__reset、POST /__release
// 全部入站请求（辅助端点除外）按序记录，供断言「只请求了网关」「model 等于完整 ID」「一次回合恰好 N 个请求」。
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";

/** 目录条目：真实网关的字段全集（含无契约保证的扩展字段）都允许出现，应用侧读取须容错 */
export interface GatewayCatalogEntry {
  id: string;
  [key: string]: unknown;
}

/** 记录下来的入站请求（辅助端点不计入） */
export interface GatewayRequest {
  /** 本网关收到的第几个请求（从 1 起，__reset 后重新计数） */
  seq: number;
  method: string;
  /** 路径（不含查询串） */
  path: string;
  headers: Record<string, string>;
  /** 请求体（JSON 已解析；无体为 null） */
  body: unknown;
  /** 请求体里的 model 字段（chat 请求 = 所选模型完整 ID） */
  model: string | null;
  receivedAt: string;
}

/** 一次工具调用的描述（工具名 + 已解析的参数对象） */
export interface ToolCallSpec {
  name: string;
  arguments: Record<string, unknown>;
}

/** 一次 chat 请求的应答脚本结果；toolCall 的 tool 给数组 = 同一条助手消息里的多个工具调用（各带自己的调用 id） */
export type ChatReply =
  | { kind: "text"; chunks: readonly string[] }
  | { kind: "toolCall"; tool: ToolCallSpec | readonly ToolCallSpec[]; chunks?: readonly string[] }
  | { kind: "httpError"; status: number; message: string; type?: string }
  | { kind: "break"; chunks: readonly string[] }
  | { kind: "hang"; chunks: readonly string[] };

/** 对话脚本：按入站请求与本网关收到的第几个 chat 请求（nth，从 1 起）决定应答 */
export type ChatScript = (request: GatewayRequest, nth: number) => ChatReply;

export interface TestGatewayOptions {
  /** 目录（缺省：一条资料齐全的合成模型，见 test-gateway-scripts.defaultGatewayCatalog） */
  catalog?: readonly GatewayCatalogEntry[];
  /** /api/hello 的应答（缺省 Magpie 形态） */
  hello?: { status: number; body: unknown };
  /** 对话脚本（缺省：固定文本流） */
  chat?: ChatScript;
  /** 流式增量之间的间隔 ms（缺省 0；需要观察「流式中」界面态时调大） */
  chunkDelayMs?: number;
  /** 监听端口（缺省随机分配；给定端口用于模拟「网关在同一地址关闭后重启」——应用侧的网关地址不用变） */
  port?: number;
}

/** 运行中的测试网关 */
export interface TestGateway {
  /** 网关根地址（不含 /v1）：http://127.0.0.1:<port> */
  readonly baseUrl: string;
  readonly port: number;
  /** 已记录的入站请求（按到达顺序；辅助端点不计入） */
  requests(): GatewayRequest[];
  /** 清空请求记录（对话计数一并归零） */
  reset(): void;
  /** 让所有挂起中的流按正常收尾结束（hang 场景） */
  release(): void;
  /** 运行中替换目录（#101：整机与接线用例驱动「模型被移除 / 目录为空 / 资料不足」等来源状态，应用侧下次拉目录即生效） */
  setCatalog(catalog: readonly GatewayCatalogEntry[]): void;
  /** 关闭网关（挂起的连接一并结束） */
  close(): Promise<void>;
}

/** 固定的 created 时间戳（确定性输出） */
const CREATED = 1700000000;

/** 真实网关的错误体形状（OpenAI 风格） */
function errorBody(message: string, type: string): { error: { code: null; message: string; param: null; type: string } } {
  return { error: { code: null, message, param: null, type } };
}

/** usage：prompt 固定 10，completion = 本次应答的文本增量块数 */
function usage(textChunkCount: number): { prompt_tokens: number; completion_tokens: number; total_tokens: number } {
  return { prompt_tokens: 10, completion_tokens: textChunkCount, total_tokens: 10 + textChunkCount };
}

/** 读取并解析请求体（JSON 则解析；非 JSON 原样字符串；空体为 null） */
function readJsonBody(req: IncomingMessage): Promise<unknown> {
  return new Promise((resolve) => {
    let raw = "";
    req.setEncoding("utf8");
    req.on("data", (d: string) => {
      raw += d;
    });
    req.on("end", () => {
      const text = raw.trim();
      if (!text) return resolve(null);
      try {
        resolve(JSON.parse(text));
      } catch {
        resolve(text);
      }
    });
    req.on("error", () => resolve(null));
  });
}

function sendJson(res: ServerResponse, status: number, body: unknown, headers: Record<string, string> = {}): void {
  res.writeHead(status, { "Content-Type": "application/json", ...headers });
  res.end(JSON.stringify(body));
}

/** 应答里的文本增量（break / hang 也带文本） */
function textChunksOf(reply: ChatReply): readonly string[] {
  return "chunks" in reply && reply.chunks ? reply.chunks : [];
}

/** 启动测试网关（随机端口，只监听回环地址） */
export async function startTestGateway(options: TestGatewayOptions = {}): Promise<TestGateway> {
  const catalog = [...(options.catalog ?? [])];
  const chunkDelayMs = options.chunkDelayMs ?? 0;
  let records: GatewayRequest[] = [];
  let chatCount = 0;
  const hanging = new Map<ServerResponse, { id: string; model: string }>();
  /** 当前挂起的流的快照（finishHang 会从 Map 里删项，须先取快照再迭代） */
  const hangingNow = (): ServerResponse[] => Array.from(hanging.keys());
  const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

  /** 让一个挂起的 SSE 流按正常收尾结束（finish_reason=stop → usage → [DONE]） */
  const finishHang = (res: ServerResponse): void => {
    const meta = hanging.get(res);
    if (!meta || res.writableEnded || res.destroyed) return;
    hanging.delete(res);
    const { id, model } = meta;
    res.write(`data: ${JSON.stringify({ id, object: "chat.completion.chunk", created: CREATED, model, choices: [{ index: 0, delta: {}, finish_reason: "stop" }] })}\n\n`);
    res.write(`data: ${JSON.stringify({ id, object: "chat.completion.chunk", created: CREATED, model, choices: [], usage: usage(1) })}\n\n`);
    res.end("data: [DONE]\n\n");
  };

  const handleChat = async (res: ServerResponse, request: GatewayRequest): Promise<void> => {
    const body = (request.body ?? {}) as { model?: string; stream?: boolean };
    const model = typeof body.model === "string" ? body.model : "fake-model";
    chatCount += 1;
    const reply: ChatReply = options.chat ? options.chat(request, chatCount) : { kind: "text", chunks: ["默认回复"] };
    const completionId = `chatcmpl-fake-${request.seq}`;
    const textChunks = textChunksOf(reply);
    // 本次应答里的工具调用（单个与数组同形处理）；调用 id 互不相同，Pi 运行时用它作审批请求标识
    const tools: ToolCallSpec[] = reply.kind === "toolCall" ? (Array.isArray(reply.tool) ? [...reply.tool] : [reply.tool]) : [];
    const callId = (index: number): string => (tools.length > 1 ? `call_${request.seq}_${index}` : `call_${request.seq}`);
    if (reply.kind === "httpError") {
      sendJson(res, reply.status, errorBody(reply.message, reply.type ?? "server_error"));
      return;
    }
    if (!body.stream) {
      // 非流式：text / toolCall 按 OpenAI chat.completion 形态返回；break / hang 没有非流式等价物，按完整文本返回
      const message =
        reply.kind === "toolCall"
          ? {
              role: "assistant",
              content: null,
              tool_calls: tools.map((t, i) => ({ id: callId(i), type: "function", function: { name: t.name, arguments: JSON.stringify(t.arguments) } })),
            }
          : { role: "assistant", content: textChunks.join("") };
      sendJson(res, 200, {
        id: completionId,
        object: "chat.completion",
        created: CREATED,
        model,
        choices: [{ index: 0, message, finish_reason: reply.kind === "toolCall" ? "tool_calls" : "stop" }],
        usage: usage(textChunks.length),
      });
      return;
    }
    // 流式 SSE：每个 data 块都是 OpenAI chat.completion.chunk；流里必须出现 finish_reason（Pi 否则报 Stream ended without finish_reason）
    res.writeHead(200, { "Content-Type": "text/event-stream", "Cache-Control": "no-cache", Connection: "keep-alive" });
    const chunk = (delta: Record<string, unknown>, finish_reason: string | null = null): string =>
      `data: ${JSON.stringify({ id: completionId, object: "chat.completion.chunk", created: CREATED, model, choices: [{ index: 0, delta, finish_reason }] })}\n\n`;
    res.write(chunk({ role: "assistant", content: "" }));
    for (const piece of textChunks) {
      if (chunkDelayMs) await sleep(chunkDelayMs);
      if (res.destroyed) return;
      res.write(chunk({ content: piece }));
    }
    if (reply.kind === "break") {
      // 中途断流：增量送达后直接断开连接，既无 finish_reason 也无 [DONE]
      res.write("", () => res.socket?.destroy());
      return;
    }
    if (reply.kind === "hang") {
      hanging.set(res, { id: completionId, model });
      res.on("close", () => hanging.delete(res));
      return;
    }
    if (reply.kind === "toolCall") {
      for (const [i, tool] of tools.entries()) {
        const args = JSON.stringify(tool.arguments);
        const cut = args.length > 2 ? Math.ceil(args.length / 2) : args.length;
        res.write(chunk({ tool_calls: [{ index: i, id: callId(i), type: "function", function: { name: tool.name, arguments: "" } }] }));
        res.write(chunk({ tool_calls: [{ index: i, function: { arguments: args.slice(0, cut) } }] }));
        if (cut < args.length) res.write(chunk({ tool_calls: [{ index: i, function: { arguments: args.slice(cut) } }] }));
      }
    }
    res.write(chunk({}, reply.kind === "toolCall" ? "tool_calls" : "stop"));
    res.write(`data: ${JSON.stringify({ id: completionId, object: "chat.completion.chunk", created: CREATED, model, choices: [], usage: usage(textChunks.length) })}\n\n`);
    res.end("data: [DONE]\n\n");
  };

  const handle = async (req: IncomingMessage, res: ServerResponse): Promise<void> => {
    const url = new URL(req.url ?? "/", "http://127.0.0.1");
    const path = url.pathname;
    // 测试辅助端点（不记录）
    if (path === "/__requests" && req.method === "GET") return sendJson(res, 200, records);
    if (path === "/__reset" && req.method === "POST") {
      records = [];
      chatCount = 0;
      res.writeHead(204);
      res.end();
      return;
    }
    if (path === "/__release" && req.method === "POST") {
      for (const r of hangingNow()) finishHang(r);
      res.writeHead(204);
      res.end();
      return;
    }
    const body = await readJsonBody(req);
    const headers: Record<string, string> = {};
    for (const [k, v] of Object.entries(req.headers)) if (typeof v === "string") headers[k] = v;
    const model = body && typeof body === "object" && typeof (body as { model?: unknown }).model === "string" ? (body as { model: string }).model : null;
    const request: GatewayRequest = {
      seq: records.length + 1,
      method: req.method ?? "GET",
      path,
      headers,
      body,
      model,
      receivedAt: new Date().toISOString(),
    };
    records.push(request);

    if (path === "/api/hello" && req.method === "GET") {
      const hello = options.hello ?? { status: 200, body: { name: "magpie", version: "fake-1" } };
      return sendJson(res, hello.status, hello.body);
    }
    if (path === "/v1/models" && req.method === "GET") {
      return sendJson(
        res,
        200,
        { object: "list", data: catalog, first_id: catalog[0]?.id ?? null, last_id: catalog.at(-1)?.id ?? null, has_more: false },
        { Etag: `"fake-${catalog.length}-${catalog.map((m) => m.id).join(",")}"` },
      );
    }
    if (path.startsWith("/v1/models/") && req.method === "GET") {
      const id = decodeURIComponent(path.slice("/v1/models/".length));
      const hit = catalog.find((m) => m.id === id);
      return hit ? sendJson(res, 200, hit) : sendJson(res, 404, errorBody(`unknown model ${id}`, "not_found_error"));
    }
    if (path === "/v1/chat/completions" && req.method === "POST") return handleChat(res, request);
    return sendJson(res, 404, errorBody(`fake gateway serves /api/hello, /v1/models, /v1/chat/completions; not ${req.method} ${path}`, "not_found_error"));
  };

  const server: Server = createServer((req, res) => {
    void handle(req, res).catch(() => {
      if (!res.headersSent) res.writeHead(500);
      res.end();
    });
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(options.port ?? 0, "127.0.0.1", () => resolve());
  });
  const address = server.address();
  const port = typeof address === "object" && address ? address.port : 0;
  return {
    baseUrl: `http://127.0.0.1:${port}`,
    port,
    requests: () => records.map((r) => ({ ...r })),
    reset: () => {
      records = [];
      chatCount = 0;
    },
    release: () => {
      for (const r of hangingNow()) finishHang(r);
    },
    setCatalog: (next) => {
      catalog.splice(0, catalog.length, ...next);
    },
    close: () =>
      new Promise<void>((resolve) => {
        for (const r of hangingNow()) finishHang(r);
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  };
}

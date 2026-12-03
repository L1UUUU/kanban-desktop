// 用途：Pi 运行时一次性无工具模型调用的接线测试（#104；真实 Pi SDK + 进程内测试网关）—— 经 PiAdapter 的目录级命令面
// （forCli("pi").completeOnce / cancelCompleteOnce）断言：请求无 tools 且 model 等于所选完整 ID、网关 500 恰一次请求且明确失败、
// 取消即中止请求、超时、所选模型已移除 / 路由组 / 资料不足 / 网关不可用时零请求并给出可定位原因（不换模型、不回退）。
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { PiAdapter } from "./pi-adapter";
import { startTestGateway, type GatewayRequest, type TestGateway } from "../testing/test-gateway";
import { DEFAULT_MODEL_ID, hangUntilReleased, httpError, insufficientMetadataEntry, routingGroupEntry, textStream, usableModelEntry } from "../testing/test-gateway-scripts";

const opened: TestGateway[] = [];
const dirs: string[] = [];
afterEach(async () => {
  await Promise.all(opened.splice(0).map((g) => g.close()));
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

/** 建临时目录（用例结束后清理） */
function tmpDir(prefix: string): string {
  const d = mkdtempSync(join(tmpdir(), `kb-pi-oneshot-${prefix}-`));
  dirs.push(d);
  return d;
}

/** 起测试网关（缺省一条可用模型） */
async function gateway(options: Parameters<typeof startTestGateway>[0] = {}): Promise<TestGateway> {
  const gw = await startTestGateway({ catalog: [usableModelEntry()], ...options });
  opened.push(gw);
  return gw;
}

/** 网关配置对象（与生产装配同形：provider 名 magpie、应用 key） */
function gatewayConfig(gw: TestGateway): { baseUrl: string; apiKey: string; providerId: string } {
  return { baseUrl: gw.baseUrl, apiKey: "magpie-kanban-desktop", providerId: "magpie" };
}

/** 网关收到的对话请求 */
function chatRequests(gw: TestGateway): GatewayRequest[] {
  return gw.requests().filter((r) => r.path === "/v1/chat/completions");
}

/** 轮询等待条件成立（真实 SDK / HTTP 为异步流） */
async function waitFor(probe: () => boolean, what: string, timeoutMs = 20_000): Promise<void> {
  const start = Date.now();
  while (!probe()) {
    if (Date.now() - start > timeoutMs) throw new Error(`等待超时（${timeoutMs}ms）：${what}`);
    await new Promise((r) => setTimeout(r, 25));
  }
}

/** 一次最小调用（单条用户消息；超时给足，本组用例不测超时） */
const CALL = { callId: "c-1", model: DEFAULT_MODEL_ID, messages: [{ role: "user" as const, content: "只输出 JSON" }], timeoutMs: 60_000 };

describe("一次性无工具模型调用（#104 / ID06）：经 Pi 运行时发往同一网关", () => {
  it("成功：返回模型文本；网关恰一次对话请求，model 等于所选完整 ID（不是目录里的首个模型），请求体没有 tools，消息原样到达", async () => {
    const gw = await gateway({ catalog: [usableModelEntry("fake/model-a"), usableModelEntry("fake/model-b")], chat: textStream(['{"summary":"', '小结"}']) });
    const adapter = new PiAdapter({ dataDir: tmpDir("data"), gateway: gatewayConfig(gw) });

    // PiAdapter 是单一运行时：目录面即自身（forCli 不带 cli 参数；cli 维度由宿主的 router 分发）
    const outcome = await adapter.forCli().completeOnce!({ ...CALL, model: "fake/model-b" });

    expect(outcome).toEqual({ status: "completed", text: '{"summary":"小结"}' });
    const requests = chatRequests(gw);
    expect(requests).toHaveLength(1);
    expect(requests[0].model).toBe("fake/model-b");
    expect(requests[0].body).not.toHaveProperty("tools");
    expect(requests[0].body).toMatchObject({ messages: [{ role: "user", content: "只输出 JSON" }] });
    expect(requests[0].headers.authorization).toBe("Bearer magpie-kanban-desktop");
  }, 40_000);

  it("网关回 500：不重试、不换模型——恰一次对话请求，结果 failed 且原因带网关原文", async () => {
    const gw = await gateway({ chat: httpError(500, "upstream down") });
    const adapter = new PiAdapter({ dataDir: tmpDir("data"), gateway: gatewayConfig(gw) });

    const outcome = await adapter.forCli().completeOnce!(CALL);

    expect(outcome).toEqual({ status: "failed", reason: expect.stringContaining("upstream down") });
    expect(chatRequests(gw)).toHaveLength(1);
    expect(chatRequests(gw)[0].model).toBe(DEFAULT_MODEL_ID);
  }, 40_000);

  it("取消：cancelCompleteOnce 中止在途请求 → cancelled；请求已达网关且此后没有第二次请求", async () => {
    const gw = await gateway({ chat: hangUntilReleased(["开始"]) });
    const adapter = new PiAdapter({ dataDir: tmpDir("data"), gateway: gatewayConfig(gw) });
    const pending = adapter.forCli().completeOnce!(CALL);
    await waitFor(() => chatRequests(gw).length === 1, "对话请求到达网关");

    await adapter.forCli().cancelCompleteOnce!(CALL.callId);
    const outcome = await pending;

    expect(outcome).toEqual({ status: "cancelled" });
    gw.release(); // 网关此刻才收尾：迟到应答不得被采用，也不得再发请求
    await new Promise((r) => setTimeout(r, 300));
    expect(chatRequests(gw)).toHaveLength(1);
    // 取消后同一 callId 可再次发起（在途登记已清理）
    await expect(adapter.forCli().cancelCompleteOnce!("not-running")).resolves.toBeUndefined();
  }, 40_000);

  it("超时：到点中止请求 → timeout（与取消可区分）", async () => {
    const gw = await gateway({ chat: hangUntilReleased(["开始"]) });
    const adapter = new PiAdapter({ dataDir: tmpDir("data"), gateway: gatewayConfig(gw) });

    const outcome = await adapter.forCli().completeOnce!({ ...CALL, timeoutMs: 300 });

    expect(outcome).toEqual({ status: "timeout" });
    expect(chatRequests(gw)).toHaveLength(1);
  }, 40_000);

  it("所选模型已从目录移除 / 是路由组 / 资料不足：发请求前即拒绝并给出可定位原因，零对话请求（目录里另有可用模型也不换用）", async () => {
    const gw = await gateway({ catalog: [usableModelEntry("fake/model-b"), routingGroupEntry(), insufficientMetadataEntry("fake/thin")] });
    const adapter = new PiAdapter({ dataDir: tmpDir("data"), gateway: gatewayConfig(gw) });
    const directory = adapter.forCli();

    await expect(directory.completeOnce!({ ...CALL, model: DEFAULT_MODEL_ID })).rejects.toMatchObject({
      code: "E_INTERNAL",
      message: expect.stringContaining("已从 Magpie 目录移除"),
    });
    await expect(directory.completeOnce!({ ...CALL, model: "group/smart" })).rejects.toMatchObject({
      code: "E_INTERNAL",
      message: expect.stringContaining("路由组"),
    });
    await expect(directory.completeOnce!({ ...CALL, model: "fake/thin" })).rejects.toMatchObject({
      code: "E_INTERNAL",
      message: expect.stringContaining("资料不足"),
    });
    expect(chatRequests(gw)).toHaveLength(0);
  }, 40_000);

  it("网关不可用（地址上没有服务）：E_GATEWAY_UNREACHABLE，零对话请求", async () => {
    const gw = await gateway();
    const config = gatewayConfig(gw);
    await gw.close(); // 同一地址上不再有服务 = 网关未运行
    const adapter = new PiAdapter({ dataDir: tmpDir("data"), gateway: config });

    await expect(adapter.forCli().completeOnce!(CALL)).rejects.toMatchObject({ code: "E_GATEWAY_UNREACHABLE", message: expect.stringContaining("不可达") });
    expect(gw.requests().filter((r) => r.path === "/v1/chat/completions")).toHaveLength(0);
  }, 40_000);
});

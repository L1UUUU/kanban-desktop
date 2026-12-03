// 用途：Magpie 本机网关发现的密封测试（#101；DECISIONS D-05 第 6 条、裁决 S）—— 候选地址归一（只连本机）、
// 发现顺序（gateway.json 的 addr → 回退默认地址 → 测试 env 唯一候选）、身份校验（/api/hello 且 name === "magpie"）、
// 两种可区分的来源状态（未运行 / 连到的不是 Magpie）、不读 settings.json。全程用进程内测试网关，不碰真实 Magpie
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { startTestGateway, type TestGateway } from "../testing/test-gateway";
import { createGatewaySource, discoverGateway, resolveMagpieConfigDir, toLoopbackBaseUrl } from "./gateway-discovery";
import { ENV_TEST_GATEWAY_URL } from "./gateway-config";

const opened: TestGateway[] = [];
const dirs: string[] = [];
afterEach(async () => {
  await Promise.all(opened.splice(0).map((g) => g.close()));
  for (const d of dirs.splice(0)) await rm(d, { recursive: true, force: true });
});

/** 起一个随即关闭的测试网关：拿到一个确定没有服务在听的回环地址 */
async function deadBaseUrl(): Promise<string> {
  const gw = await startTestGateway();
  const url = gw.baseUrl;
  await gw.close();
  return url;
}

/** 临时 Magpie 配置目录（可写入 gateway.json / settings.json 夹具） */
async function configDir(files: Record<string, unknown> = {}): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "kb-magpie-cfg-"));
  dirs.push(dir);
  for (const [name, body] of Object.entries(files)) await writeFile(join(dir, name), typeof body === "string" ? body : JSON.stringify(body), "utf8");
  return dir;
}

/** 记录读过的文件路径的 readFile 替身（证明发现流程不读 settings.json） */
function recordingReadFile(read: string[]): (path: string) => Promise<string> {
  return async (path) => {
    read.push(path);
    return readFile(path, "utf8");
  };
}

describe("候选地址归一：只连本机回环（ID03）", () => {
  it("回环地址原样采用；通配绑定地址归一到 127.0.0.1；非本机地址与缺端口的地址不采用", () => {
    expect(toLoopbackBaseUrl("127.0.0.1:3425")).toBe("http://127.0.0.1:3425");
    expect(toLoopbackBaseUrl("http://127.0.0.1:3425/")).toBe("http://127.0.0.1:3425");
    expect(toLoopbackBaseUrl("localhost:3425")).toBe("http://localhost:3425");
    expect(toLoopbackBaseUrl("[::1]:3425")).toBe("http://[::1]:3425");
    expect(toLoopbackBaseUrl("0.0.0.0:3425")).toBe("http://127.0.0.1:3425");
    expect(toLoopbackBaseUrl("192.168.1.9:3425")).toBeNull();
    expect(toLoopbackBaseUrl("example.com:3425")).toBeNull();
    expect(toLoopbackBaseUrl("127.0.0.1")).toBeNull();
    expect(toLoopbackBaseUrl("")).toBeNull();
  });

  it("配置目录：$XDG_CONFIG_HOME/magpie，否则 <home>/.config/magpie", () => {
    expect(resolveMagpieConfigDir({ XDG_CONFIG_HOME: "C:/xdg" }, "C:/home")).toBe(join("C:/xdg", "magpie"));
    expect(resolveMagpieConfigDir({}, "C:/home")).toBe(join("C:/home", ".config", "magpie"));
  });
});

describe("发现顺序与身份校验", () => {
  it("gateway.json 的 addr 上是 Magpie → 采用（来源 gateway.json），默认地址不被探测", async () => {
    const real = await startTestGateway();
    opened.push(real);
    const deadDefault = await deadBaseUrl();
    const dir = await configDir({ "gateway.json": { addr: real.baseUrl.replace("http://", ""), pid: 1, serves: "app" } });
    const r = await discoverGateway({ env: {}, defaultAddr: deadDefault.replace("http://", ""), configDir: dir });
    expect(r).toEqual({ ok: true, source: "gateway-json", config: { baseUrl: real.baseUrl, apiKey: "magpie-kanban-desktop", providerId: "magpie", source: "gateway-json" } });
    expect(real.requests().map((q) => q.path)).toEqual(["/api/hello"]);
  });

  it("gateway.json 的 addr 连不上（陈旧文件）→ 回退默认地址；默认地址上是 Magpie → 采用（来源 default）", async () => {
    const dead = await deadBaseUrl();
    const real = await startTestGateway();
    opened.push(real);
    const dir = await configDir({ "gateway.json": { addr: dead.replace("http://", ""), pid: 1 } });
    const r = await discoverGateway({ env: {}, defaultAddr: real.baseUrl.replace("http://", ""), configDir: dir });
    expect(r).toMatchObject({ ok: true, source: "default", config: { baseUrl: real.baseUrl } });
  });

  it("gateway.json 缺失或损坏 → 不报错，直接试默认地址", async () => {
    const real = await startTestGateway();
    opened.push(real);
    const missing = await configDir();
    expect(await discoverGateway({ env: {}, defaultAddr: real.baseUrl.replace("http://", ""), configDir: missing })).toMatchObject({ ok: true, source: "default" });
    const broken = await configDir({ "gateway.json": "{not json" });
    expect(await discoverGateway({ env: {}, defaultAddr: real.baseUrl.replace("http://", ""), configDir: broken })).toMatchObject({ ok: true, source: "default" });
  });

  it("gateway.json 的 addr 不是 Magpie、默认地址是 → 采用默认地址（不因错误服务失败）", async () => {
    const wrong = await startTestGateway({ hello: { status: 200, body: { name: "ollama" } } });
    opened.push(wrong);
    const real = await startTestGateway();
    opened.push(real);
    const dir = await configDir({ "gateway.json": { addr: wrong.baseUrl.replace("http://", "") } });
    const r = await discoverGateway({ env: {}, defaultAddr: real.baseUrl.replace("http://", ""), configDir: dir });
    expect(r).toMatchObject({ ok: true, source: "default", config: { baseUrl: real.baseUrl } });
  });

  it("gateway.json 指向非本机地址 → 不采用，只试默认地址（只连本机）", async () => {
    const real = await startTestGateway();
    opened.push(real);
    const dir = await configDir({ "gateway.json": { addr: "192.168.1.9:3425" } });
    const r = await discoverGateway({ env: {}, defaultAddr: real.baseUrl.replace("http://", ""), configDir: dir });
    expect(r).toMatchObject({ ok: true, source: "default" });
  });
});

describe("来源状态：未运行 / 连到的不是 Magpie 可区分", () => {
  it("两个候选都连不上 → gateway-not-running（E_GATEWAY_UNREACHABLE），消息列出尝试过的地址", async () => {
    const deadA = await deadBaseUrl();
    const deadB = await deadBaseUrl();
    const dir = await configDir({ "gateway.json": { addr: deadA.replace("http://", "") } });
    const r = await discoverGateway({ env: {}, defaultAddr: deadB.replace("http://", ""), configDir: dir });
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.kind).toBe("gateway-not-running");
    expect(r.code).toBe("E_GATEWAY_UNREACHABLE");
    expect(r.message).toContain("不可达");
    expect(r.message).toContain(deadA);
    expect(r.message).toContain(deadB);
  });

  it("地址上有服务应答但 /api/hello 不是 Magpie → wrong-service（E_GATEWAY_MISMATCH），不落到目录请求", async () => {
    const wrong = await startTestGateway({ hello: { status: 200, body: { name: "ollama" } } });
    opened.push(wrong);
    const dir = await configDir();
    const r = await discoverGateway({ env: {}, defaultAddr: wrong.baseUrl.replace("http://", ""), configDir: dir });
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.kind).toBe("wrong-service");
    expect(r.code).toBe("E_GATEWAY_MISMATCH");
    expect(r.message).toContain(wrong.baseUrl);
    expect(wrong.requests().map((q) => q.path)).toEqual(["/api/hello"]);
  });

  it("一个候选连不上、另一个不是 Magpie → wrong-service（有服务应答就不是「未运行」）", async () => {
    const dead = await deadBaseUrl();
    const wrong = await startTestGateway({ hello: { status: 404, body: "nope" } });
    opened.push(wrong);
    const dir = await configDir({ "gateway.json": { addr: dead.replace("http://", "") } });
    const r = await discoverGateway({ env: {}, defaultAddr: wrong.baseUrl.replace("http://", ""), configDir: dir });
    expect(r).toMatchObject({ ok: false, kind: "wrong-service" });
  });

  it("网关来源对象 resolve()：成功给配置对象；失败抛 AdapterError（码与消息来自来源状态）", async () => {
    const dead = await deadBaseUrl();
    const dir = await configDir();
    const source = createGatewaySource({ env: {}, defaultAddr: dead.replace("http://", ""), configDir: dir });
    await expect(source.resolve()).rejects.toMatchObject({ code: "E_GATEWAY_UNREACHABLE" });
    const real = await startTestGateway();
    opened.push(real);
    const ok = createGatewaySource({ env: {}, defaultAddr: real.baseUrl.replace("http://", ""), configDir: dir });
    expect(await ok.resolve()).toMatchObject({ baseUrl: real.baseUrl, apiKey: "magpie-kanban-desktop", providerId: "magpie" });
  });
});

describe("测试 env 与文件读取边界", () => {
  it("KANBAN_TEST_GATEWAY_URL 设了即唯一候选：不读 gateway.json、不试默认地址（测试永不触碰真实 Magpie）", async () => {
    const test = await startTestGateway();
    opened.push(test);
    const viaJson = await startTestGateway();
    opened.push(viaJson);
    const viaDefault = await startTestGateway();
    opened.push(viaDefault);
    const read: string[] = [];
    const dir = await configDir({ "gateway.json": { addr: viaJson.baseUrl.replace("http://", "") } });
    const r = await discoverGateway({
      env: { [ENV_TEST_GATEWAY_URL]: test.baseUrl },
      defaultAddr: viaDefault.baseUrl.replace("http://", ""),
      configDir: dir,
      readFile: recordingReadFile(read),
    });
    expect(r).toMatchObject({ ok: true, source: "test-env", config: { baseUrl: test.baseUrl } });
    expect(read).toEqual([]);
    expect(viaJson.requests()).toEqual([]);
    expect(viaDefault.requests()).toEqual([]);
  });

  it("测试 env 指向的地址上不是 Magpie → 同样 wrong-service，不回退到任何其它地址", async () => {
    const wrong = await startTestGateway({ hello: { status: 200, body: { name: "other" } } });
    opened.push(wrong);
    const fallback = await startTestGateway();
    opened.push(fallback);
    const r = await discoverGateway({ env: { [ENV_TEST_GATEWAY_URL]: wrong.baseUrl }, defaultAddr: fallback.baseUrl.replace("http://", ""), configDir: await configDir() });
    expect(r).toMatchObject({ ok: false, kind: "wrong-service" });
    expect(fallback.requests()).toEqual([]);
  });

  it("只读 <配置目录>/gateway.json，不读 settings.json（含敏感字段）", async () => {
    const real = await startTestGateway();
    opened.push(real);
    const read: string[] = [];
    const dir = await configDir({ "gateway.json": { addr: real.baseUrl.replace("http://", "") }, "settings.json": { lanKey: "secret" } });
    const r = await discoverGateway({ env: {}, defaultAddr: "127.0.0.1:1", configDir: dir, readFile: recordingReadFile(read) });
    expect(r).toMatchObject({ ok: true });
    expect(read).toEqual([join(dir, "gateway.json")]);
  });
});

// 用途：模型目录控制器的「重试 = 只刷新目录」密封测试（#101；裁决 D / E）—— refresh 强制重拉（就绪后目录变化能被发现：模型被移除 / 恢复）、
// 在途去重、返回的 Promise 在拉取结束时 resolve；错误后 refresh 重试；knownModel 记住本进程见过的条目（条目从目录消失后仍能查到名称）；
// 刷新只换目录数据，控制器本身不持有任何「已选模型」（不会自行换模型）
import { describe, expect, it } from "vitest";
import type { ModelEntry, ModelsRequest, ModelsResult } from "@kanban/ipc-schema";
import { ModelCatalog } from "./model-catalog";

const A: ModelEntry = { id: "fake/model-a", displayName: "Model A", description: "", isDefault: false };
const B: ModelEntry = { id: "fake/model-b", displayName: "Model B", description: "", isDefault: false };

async function flush(): Promise<void> {
  await new Promise((r) => setTimeout(r, 0));
}

/** 可编程 fetcher：每次调用按序取应答（超出范围沿用最后一个）；可挂起以观察在途 */
function makeFetcher(replies: Array<ModelsResult | "hang">) {
  const calls: ModelsRequest[] = [];
  const pending: Array<(r: ModelsResult) => void> = [];
  const fetcher = (req: ModelsRequest): Promise<ModelsResult> => {
    calls.push(req);
    const reply = replies[Math.min(calls.length - 1, replies.length - 1)];
    if (reply === "hang") return new Promise<ModelsResult>((res) => pending.push(res));
    return Promise.resolve(reply);
  };
  return { calls, fetcher, release: (r: ModelsResult) => pending.shift()?.(r) };
}

describe("ModelCatalog.refresh（只刷新目录）", () => {
  it("就绪后 refresh 强制重拉：目录变化（A 被移除 / 恢复）被看到；就绪期间状态保持旧目录（刷新中的界面不闪空）", async () => {
    const { calls, fetcher } = makeFetcher([{ ok: true, models: [A, B] }, { ok: true, models: [B] }, { ok: true, models: [A, B] }]);
    const catalog = new ModelCatalog(fetcher);
    catalog.prefetch("pi", "C:\\repo");
    await flush();
    const seen: string[] = [];
    catalog.subscribe("pi", "C:\\repo", () => seen.push(catalog.getState("pi", "C:\\repo").status));
    await catalog.refresh("pi", "C:\\repo");
    expect(calls).toHaveLength(2);
    expect(catalog.getState("pi", "C:\\repo")).toEqual({ status: "ready", models: [B] });
    await catalog.refresh("pi", "C:\\repo");
    expect(catalog.getState("pi", "C:\\repo")).toEqual({ status: "ready", models: [A, B] });
    // 刷新不经过 loading（旧目录在途保留），状态引用每次都是新对象
    expect(seen).toEqual(["ready", "ready"]);
  });

  it("在途去重：连续两次 refresh 只发一次请求，两个 Promise 都在那一次拉取结束时 resolve；未预取过的键 refresh 也会拉", async () => {
    const { calls, fetcher, release } = makeFetcher(["hang"]);
    const catalog = new ModelCatalog(fetcher);
    let settled = 0;
    const p1 = catalog.refresh("pi", "C:\\repo").then(() => void settled++);
    const p2 = catalog.refresh("pi", "C:\\repo").then(() => void settled++);
    await flush();
    expect(calls).toHaveLength(1);
    expect(catalog.getState("pi", "C:\\repo")).toEqual({ status: "loading" });
    expect(settled).toBe(0);
    release({ ok: true, models: [A] });
    await Promise.all([p1, p2]);
    expect(settled).toBe(2);
    expect(catalog.getState("pi", "C:\\repo")).toEqual({ status: "ready", models: [A] });
  });

  it("错误后 refresh 重试成功；再次失败时状态换成新的错误（原因文案随之更新）", async () => {
    const { fetcher } = makeFetcher([
      { ok: false, error: { code: "E_GATEWAY_UNREACHABLE", message: "不可达（第一次）" } },
      { ok: false, error: { code: "E_GATEWAY_UNREACHABLE", message: "不可达（第二次）" } },
      { ok: true, models: [A] },
    ]);
    const catalog = new ModelCatalog(fetcher);
    await catalog.refresh("pi", "C:\\repo");
    expect(catalog.getState("pi", "C:\\repo")).toEqual({ status: "error", code: "E_GATEWAY_UNREACHABLE", message: "不可达（第一次）" });
    await catalog.refresh("pi", "C:\\repo");
    expect(catalog.getState("pi", "C:\\repo")).toEqual({ status: "error", code: "E_GATEWAY_UNREACHABLE", message: "不可达（第二次）" });
    await catalog.refresh("pi", "C:\\repo");
    expect(catalog.getState("pi", "C:\\repo")).toEqual({ status: "ready", models: [A] });
  });
});

describe("ModelCatalog.knownModel（已移除模型的名称查表）", () => {
  it("记住本进程见过的条目：条目从目录消失后仍能查到；没见过的返回 undefined；按 (cli, cwd) 键隔离", async () => {
    const { fetcher } = makeFetcher([{ ok: true, models: [A, B] }, { ok: true, models: [B] }]);
    const catalog = new ModelCatalog(fetcher);
    await catalog.refresh("pi", "C:\\repo");
    expect(catalog.knownModel("pi", "C:\\repo", A.id)).toEqual(A);
    await catalog.refresh("pi", "C:\\repo");
    expect(catalog.getState("pi", "C:\\repo")).toEqual({ status: "ready", models: [B] });
    expect(catalog.knownModel("pi", "C:\\repo", A.id)).toEqual(A); // 目录里已没有它，名称仍在
    expect(catalog.knownModel("pi", "C:\\repo", "someone/else")).toBeUndefined();
    expect(catalog.knownModel("pi", "C:\\other", A.id)).toBeUndefined();
    expect(catalog.knownModel("codex", "C:\\repo", A.id)).toBeUndefined();
  });
});

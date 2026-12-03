// 用途：会话级权限档位变更编排的密封测试（#102 / US07；A 类）—— 真 ChatStore + 内存 fake transport 直测 setPermChain：
// 乐观更新后经 session:setPermMode 下发；失败（ok:false / 抛异常）回滚为切换前值并落会话内既有错误形态；同值幂等不下发；PTY 行不可达
import { describe, expect, it } from "vitest";
import type { IpcRequest, IpcResult } from "@kanban/ipc-schema";
import type { ChatTransport } from "../../lib/kanban-api";
import { ChatStore, type ChatStoreDeps } from "./chat-store";
import { setPermChain } from "./perm-chain";

/** 最小构造依赖（PTY 草稿 IPC 链路 stub） */
const MIN_DEPS: ChatStoreDeps = {
  invoke: () => Promise.resolve({ ok: false, error: { code: "E_INTERNAL", message: "stub" } } satisfies IpcResult),
  disposeTerminal: () => undefined,
};

/** 内存 fake transport：按 channel 编程应答（缺省通用成功），记录全部出站请求 */
function makeTransport(replies: Partial<Record<string, IpcResult | Error>> = {}): { transport: ChatTransport; requests: IpcRequest[] } {
  const requests: IpcRequest[] = [];
  return {
    requests,
    transport: {
      invoke: (req) => {
        requests.push(req);
        const reply = replies[req.channel];
        if (reply instanceof Error) return Promise.reject(reply);
        return Promise.resolve(reply ?? ({ ok: true } satisfies IpcResult));
      },
      onEvent: () => () => undefined,
      onTerminalEvent: () => () => undefined,
      onTrackerEvent: () => () => undefined,
    },
  };
}

function makeStore(): ChatStore {
  const store = new ChatStore(MIN_DEPS);
  store.registerSession({ sessionId: "s-1", cli: "pi", title: "t", permMode: "ask" });
  return store;
}

const permOf = (store: ChatStore, id = "s-1"): string | undefined => {
  const s = store.getSession(id);
  return s?.kind === "structured" ? s.permMode : undefined;
};

describe("setPermChain（#102：session:setPermMode 会话级权限档位变更编排）", () => {
  it("乐观更新 chip → 下发 session:setPermMode；成功后保持新档位", async () => {
    const store = makeStore();
    const { transport, requests } = makeTransport();
    const p = setPermChain(store, transport, "s-1", "full");
    expect(permOf(store)).toBe("full"); // chip 立即显示新档位
    await expect(p).resolves.toBe(true);
    expect(requests).toEqual([{ channel: "session:setPermMode", sessionId: "s-1", permMode: "full" }]);
    expect(permOf(store)).toBe("full");
  });

  it("下发失败（ok:false）：回滚为切换前的档位，错误以会话内既有形态展示", async () => {
    const store = makeStore();
    const { transport } = makeTransport({ "session:setPermMode": { ok: false, error: { code: "E_SESSION_NOT_FOUND", message: "会话不存在" } } });
    await expect(setPermChain(store, transport, "s-1", "auto")).resolves.toBe(false);
    expect(permOf(store)).toBe("ask");
    const s = store.getSession("s-1");
    expect(s?.kind === "structured" ? s.lastError : undefined).toEqual({ code: "E_SESSION_NOT_FOUND", message: "会话不存在" });
  });

  it("invoke 抛异常：同样回滚并落错误槽", async () => {
    const store = makeStore();
    const { transport } = makeTransport({ "session:setPermMode": new Error("桥断了") });
    await expect(setPermChain(store, transport, "s-1", "full")).resolves.toBe(false);
    expect(permOf(store)).toBe("ask");
    const s = store.getSession("s-1");
    expect(s?.kind === "structured" ? s.lastError : undefined).toEqual({ code: "E_INTERNAL", message: "桥断了" });
  });

  it("同值幂等不下发；PTY 行没有权限档位，不可达", async () => {
    const store = makeStore();
    const { transport, requests } = makeTransport();
    await expect(setPermChain(store, transport, "s-1", "ask")).resolves.toBe(true);
    store.registerSession({ sessionId: "term-1", cli: "pty", title: "终端", permMode: "auto" });
    await expect(setPermChain(store, transport, "term-1", "full")).resolves.toBe(false);
    expect(requests).toEqual([]);
  });
});

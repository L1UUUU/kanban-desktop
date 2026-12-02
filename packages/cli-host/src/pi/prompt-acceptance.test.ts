// 用途：回合「已接受 / 已落盘」判定点的密封测试（#100；ID01）—— submitPrompt 只依赖 SDK 会话面的三个成员（prompt / preflightResult / subscribe），
// 用脚本化会话替身覆盖：用户消息落盘后放行、接受前被拒、被当内部命令处理、排入运行时队列、未落盘即结束
import { describe, expect, it } from "vitest";
import type { AgentSessionEvent } from "@earendil-works/pi-coding-agent";
import { submitPrompt, type PromptSession } from "./prompt-acceptance";

/** 脚本化 SDK 会话替身：记录 prompt 调用，测试侧发事件 / 触发 preflight / 让在途的 prompt 失败 */
function makeSession(options: { rejectWith?: Error } = {}) {
  let listener: ((ev: AgentSessionEvent) => void) | null = null;
  const prompts: Array<{ text: string; preflight?: (disposition: "handled" | "queued" | "started") => void }> = [];
  let rejectPrompt: ((err: Error) => void) | null = null;
  const session: PromptSession = {
    subscribe: (l) => {
      listener = l;
      return () => {
        listener = null;
      };
    },
    prompt: (text, opts) => {
      prompts.push({ text, preflight: opts?.preflightResult });
      if (options.rejectWith) return Promise.reject(options.rejectWith);
      // 回合在途（与流式期间一致）：测试侧经 fail() 让它失败
      return new Promise<void>((_resolve, reject) => {
        rejectPrompt = reject;
      });
    },
  };
  const emit = (ev: AgentSessionEvent): void => {
    listener?.(ev);
  };
  return { session, prompts, emit, fail: (err: Error) => rejectPrompt?.(err) };
}

const userMessageEnd: AgentSessionEvent = {
  type: "message_end",
  message: { role: "user", content: "先落盘", timestamp: 0 },
} as AgentSessionEvent;

/** 等宏任务队列清空（落盘放行经 setImmediate） */
const flushImmediate = (): Promise<void> => new Promise((r) => setImmediate(r));

describe("submitPrompt：sendTurn 的「已提交」= 运行时已接受且用户消息已落盘", () => {
  it("prompt 一被调用不放行；用户消息 message_end 之后才放行（accepted），prompt 带 preflightResult 回调", async () => {
    const s = makeSession();
    let settled = false;
    const p = submitPrompt(s.session, "先落盘").then((r) => {
      settled = true;
      return r;
    });
    await flushImmediate();
    expect(settled).toBe(false); // 已调用 prompt、尚未落盘：不放行
    expect(s.prompts).toHaveLength(1);
    expect(s.prompts[0].text).toBe("先落盘");
    expect(typeof s.prompts[0].preflight).toBe("function");

    s.prompts[0].preflight?.("started");
    await flushImmediate();
    expect(settled).toBe(false); // 仅被接受、尚未落盘：仍不放行

    s.emit(userMessageEnd);
    await expect(p).resolves.toEqual({ accepted: true });
  });

  it("接受前 prompt 抛错：不放行，返回失败原因；此后到达的事件不再影响结果", async () => {
    const s = makeSession({ rejectWith: new Error("No model selected") });
    await expect(submitPrompt(s.session, "x")).resolves.toEqual({ accepted: false, reason: "No model selected" });
    s.emit(userMessageEnd); // 迟到事件：结果已定
  });

  it("运行时把它当内部命令处理（preflight=handled，不开回合）：不放行", async () => {
    const s = makeSession();
    const p = submitPrompt(s.session, "/cmd");
    s.prompts[0].preflight?.("handled");
    await expect(p).resolves.toMatchObject({ accepted: false });
  });

  it("排入运行时队列（preflight=queued）：运行时已接受，放行", async () => {
    const s = makeSession();
    const p = submitPrompt(s.session, "排队");
    s.prompts[0].preflight?.("queued");
    await expect(p).resolves.toEqual({ accepted: true });
  });

  it("本条已被接受（started）后回合未落盘即结束（agent_settled）：不放行，不悬挂", async () => {
    const s = makeSession();
    const p = submitPrompt(s.session, "x");
    s.prompts[0].preflight?.("started");
    s.emit({ type: "agent_settled", aborted: true } as AgentSessionEvent);
    await expect(p).resolves.toMatchObject({ accepted: false });
  });

  it("在上一回合的 agent_settled 派发期间提交（SDK 延迟执行这条 prompt）：该 settled 不属于本条消息，仍等到本条用户消息落盘才放行", async () => {
    const s = makeSession();
    let settled = false;
    const p = submitPrompt(s.session, "第二").then((r) => {
      settled = true;
      return r;
    });
    s.emit({ type: "agent_settled", aborted: false } as AgentSessionEvent); // 排队续发：监听器在派发期间加入，会收到同一个事件
    await flushImmediate();
    await flushImmediate();
    expect(settled).toBe(false);
    s.prompts[0].preflight?.("started");
    await flushImmediate();
    expect(settled).toBe(false);
    s.emit(userMessageEnd);
    await expect(p).resolves.toEqual({ accepted: true });
  });

  it("结果只结算一次并退订：用户消息落盘后回合才失败 / 结束，不改变已放行的结果", async () => {
    const s = makeSession();
    const p = submitPrompt(s.session, "x");
    s.emit(userMessageEnd);
    await flushImmediate();
    await expect(p).resolves.toEqual({ accepted: true });
    s.fail(new Error("late failure"));
    // 退订后监听器已被移除：再发事件不应抛错
    expect(() => s.emit({ type: "agent_settled", aborted: false } as AgentSessionEvent)).not.toThrow();
  });
});

// 用途：回合「已接受 / 已落盘」判定点（#100；ID01）—— sendTurn 的「已提交」定义为：运行时接受了这条消息（SDK 的 prompt() 选项
// preflightResult 回调 "started" / "queued"），且用户消息已写入会话文件（SDK 在该用户消息的 message_end 监听器返回后同步落盘；
// 会话文件只在首条 user/assistant 消息落盘时才创建）。据此：sendTurn 返回 ⇒ 首条已落盘（回执丢失也不会重跑）；
// 返回「未接受」⇒ 尚未落盘、也尚未发出任何模型请求（SDK 先持久化用户消息再发首个请求），回滚重发是安全的。
import type { AgentSessionEvent } from "@earendil-works/pi-coding-agent";

/** 本模块依赖的 SDK 会话面（AgentSession 的结构性子集；测试注入替身） */
export interface PromptSession {
  prompt(text: string, options?: { preflightResult?: (disposition: "handled" | "queued" | "started") => void }): Promise<void>;
  subscribe(listener: (event: AgentSessionEvent) => void): () => void;
}

/** 一条消息的处置结果 */
export type PromptOutcome = { accepted: true } | { accepted: false; reason: string };

/**
 * 发送一条消息并等运行时的处置（纯等待，不改回合状态）：
 * 用户消息落盘 → accepted；接受前 prompt 抛错 / 被当内部命令处理（不开回合）/ 回合未落盘即结束 → 不接受并给出原因。
 * 结果只结算一次，结算后即退订。
 */
export function submitPrompt(session: PromptSession, text: string): Promise<PromptOutcome> {
  return new Promise<PromptOutcome>((resolve) => {
    let done = false;
    /** 本条消息是否已被运行时接受开跑（preflight "started"）：只有此后的 agent_settled 才属于本条的回合 */
    let started = false;
    /** 经宏任务结算：SDK 在 message_end 监听器返回之后才同步落盘，此刻读文件才是「已落盘」；先排队的结算先执行 */
    const finish = (outcome: PromptOutcome): void => {
      if (done) return;
      done = true;
      setImmediate(() => {
        unsubscribe();
        resolve(outcome);
      });
    };
    const unsubscribe = session.subscribe((event) => {
      if (event.type === "message_end" && event.message.role === "user") finish({ accepted: true });
      // 排队续发时 prompt 在上一回合 agent_settled 的派发期间被调用（SDK 延迟执行）：监听器会收到那个 settled，它不属于本条回合
      else if (event.type === "agent_settled" && started) finish({ accepted: false, reason: "回合在消息落盘前已结束" });
    });
    session
      .prompt(text, {
        preflightResult: (disposition) => {
          if (disposition === "queued") finish({ accepted: true }); // 运行时已接受并排入其队列
          else if (disposition === "handled") finish({ accepted: false, reason: "运行时没有把这条消息作为对话回合接受（被当作内部命令处理）" });
          else if (disposition === "started") started = true;
        },
      })
      .catch((err: unknown) => {
        finish({ accepted: false, reason: err instanceof Error ? err.message : String(err) });
      });
  });
}

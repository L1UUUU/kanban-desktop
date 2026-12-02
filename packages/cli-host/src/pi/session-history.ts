// 用途：Pi 会话历史的只读投影（#100；P10 / US09）—— 自己读会话文件，用 SDK 的纯函数 parseSessionEntries + buildSessionProjection
// 取活动分支，投影为现有 ChatEvent（助手文本 / 工具卡；seq 从 1 单调编号、合并键由条目 id 派生因而稳定）与 TranscriptEvent
//（user / assistant 双视角，供经验提取），并读出会话记录的模型选择（恢复用）。
// 不对历史文件调用 SessionManager.open()：它不是严格只读（空文件补会话头、旧版本重写、末行缺换行时追加）。旧版本文件只在内存里按
// SDK 迁移规则升级，不写回。ChatEvent 是 13 成员冻结契约（ADR 0003），没有用户消息事件——用户文本只在 TranscriptEvent 里。
import { readFileSync } from "node:fs";
import type { ChatEvent, ChatEventSeed, SessionErrorCode, TranscriptEvent } from "@kanban/ipc-schema";
import type { PiSdk } from "./load-sdk";
import { PI_ABORTED_TOOL_TEXT, classifyPiError, summarizeArgs, truncate } from "./pi-events";
import { findPiSessionFile } from "./session-file";
import { TOOL_ABORTED_REASON, TOOL_DENIED_REASON } from "./tool-gate";

/** 历史无法读取的原因（US09：显示具体原因，不建空历史冒充恢复结果） */
export type PiHistoryReason = "not-found" | "invalid" | "unsupported-version" | "unreadable";

/** 一份已保存会话的只读投影 */
export interface PiHistory {
  /** 时间线事件（与实时流同一套 ChatEvent；不含 session_status 等运行态事件） */
  events: ChatEvent[];
  /** 双视角转录：用户消息与助手文本 / 工具调用标注 */
  transcript: TranscriptEvent[];
  /** 会话记录的最后一次模型选择（完整 ID；Kanban 总是显式指定模型，这里就是用户在该会话里最后选的模型）；无记录为 null */
  model: string | null;
}

/** 加载结果：成功带文件路径与投影；失败带原因码与可读说明 */
export type PiHistoryLoad = { ok: true; path: string; history: PiHistory } | { ok: false; reason: PiHistoryReason; message: string };

type Json = Record<string, unknown>;

/** 助手文本增量 / 完成事件的条目 partId（一条助手消息一个文本段） */
const TEXT_PART = "text";

/** 工具结果输出上限（与实时流 tool_completed.output 同上限；完整结果留在 Pi 会话历史里） */
const TOOL_OUTPUT_MAX = 4000;

/** 未完成的回合在 turn_interrupted 里的原因（用户取消的回合沿用实时流的 "user"） */
const REASON_UNFINISHED = "unfinished";

/**
 * 会话文件条目（含首行会话头）→ ChatEvent + TranscriptEvent + 模型选择。
 * 回合 = 一条用户消息到下一条用户消息之前；回合收口：全部工具都有结果且有助手回复 → turn_completed；
 * 工具没有结果 / 用户消息没有回复 / 助手停在工具调用上 → 运行中工具收口为 interrupted 并发 turn_interrupted(unfinished)；
 * 助手消息 stopReason=aborted（用户取消）→ turn_interrupted(user)；stopReason=error → session_error。model_change 等状态条目不进时间线。
 */
export function projectSessionEntries(sdk: PiSdk, sessionId: string, fileEntries: Json[]): PiHistory {
  const projection = sdk.buildSessionProjection(fileEntries.slice(1) as unknown as Parameters<PiSdk["buildSessionProjection"]>[0]);
  const events: ChatEvent[] = [];
  const transcript: TranscriptEvent[] = [];
  let seq = 0;
  const emit = (seed: ChatEventSeed, at: string): void => {
    seq += 1;
    events.push({ ...seed, sessionId, seq, at } as ChatEvent);
  };

  /** 当前回合的收口依据 */
  let turnOpen = false;
  let replied = false;
  let lastStopReason: string | null = null;
  let userCancelled = false;
  let failure: { code: SessionErrorCode; message: string } | null = null;
  /** 已发出 tool_started、尚无结果的工具调用 id */
  const pendingTools = new Set<string>();
  const closeTurn = (at: string): void => {
    if (!turnOpen) return;
    turnOpen = false;
    for (const id of pendingTools) emit({ type: "tool_completed", itemId: id, status: "interrupted", durationMs: 0, output: "" }, at);
    const unfinished = pendingTools.size > 0 || !replied || lastStopReason === "toolUse" || lastStopReason === "pending";
    pendingTools.clear();
    if (unfinished) emit({ type: "turn_interrupted", reason: REASON_UNFINISHED }, at);
    else if (userCancelled) emit({ type: "turn_interrupted", reason: "user" }, at);
    else if (failure) emit({ type: "session_error", code: failure.code, message: failure.message }, at);
    else emit({ type: "turn_completed" }, at);
  };

  for (const raw of projection.entries) {
    const entry = raw.sourceEntry as unknown as Json;
    if (entry.type !== "message") continue;
    const message = entry.message as Json;
    const at = typeof entry.timestamp === "string" ? entry.timestamp : "";
    if (message.role === "user") {
      closeTurn(at);
      turnOpen = true;
      replied = false;
      lastStopReason = null;
      userCancelled = false;
      failure = null;
      emit({ type: "turn_started", turnId: String(entry.id) }, at);
      const text = textOf(message.content);
      if (text) transcript.push({ role: "user", text });
    } else if (message.role === "assistant") {
      replied = true;
      lastStopReason = typeof message.stopReason === "string" ? message.stopReason : null;
      if (lastStopReason === "aborted") userCancelled = true;
      if (lastStopReason === "error") failure = { code: classifyPiError(String(message.errorMessage ?? "模型请求失败")), message: String(message.errorMessage ?? "模型请求失败") };
      let text = "";
      for (const block of Array.isArray(message.content) ? (message.content as Json[]) : []) {
        if (block.type === "text" && typeof block.text === "string") {
          text += block.text;
          if (block.text) transcript.push({ role: "assistant", text: block.text });
        } else if (block.type === "toolCall" && typeof block.id === "string") {
          pendingTools.add(block.id);
          emit({ type: "tool_started", itemId: block.id, tool: String(block.name ?? "tool"), argsSummary: summarizeArgs(block.arguments) }, at);
          transcript.push({ role: "assistant", text: "", tool: { name: String(block.name ?? "tool"), summary: summarizeArgs(block.arguments) } });
        }
      }
      if (text) {
        emit({ type: "message_delta", itemId: String(entry.id), partId: TEXT_PART, delta: text }, at);
        emit({ type: "message_completed", itemId: String(entry.id), partId: TEXT_PART }, at);
      }
    } else if (message.role === "toolResult" && typeof message.toolCallId === "string") {
      pendingTools.delete(message.toolCallId);
      // 会话文件里的工具结果是 ToolResultMessage（content 为 text / image 块），不是 SDK 事件里的 AgentToolResult：直接取 text 块
      const output = truncate(textOf(message.content), TOOL_OUTPUT_MAX);
      // 被拦截点拦下 / 被取消的工具结果带固定理由文本（tool-gate 的两个常量与 SDK 的 Operation aborted）→ 对应 denied / interrupted 终态
      const blocked = message.isError === true && (output === TOOL_DENIED_REASON || output === TOOL_ABORTED_REASON || output === PI_ABORTED_TOOL_TEXT);
      const status = output === TOOL_DENIED_REASON ? "denied" : blocked ? "interrupted" : "completed";
      const duration = Number(message.durationMs);
      emit(
        {
          type: "tool_completed",
          itemId: message.toolCallId,
          status,
          durationMs: Number.isFinite(duration) && duration > 0 ? Math.round(duration) : 0,
          output,
        },
        at,
      );
    }
  }
  closeTurn(events.at(-1)?.at ?? "");
  return { events, transcript, model: projection.model?.modelId ?? null };
}

/** 用户消息文本（字符串内容或 text 块拼接） */
function textOf(content: unknown): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return (content as Json[]).filter((b) => b.type === "text" && typeof b.text === "string").map((b) => b.text).join("");
}

/**
 * 只读加载一个已登记 Pi 会话的历史：按 Pi 会话 id 在专用目录定位文件 → 读全文 → 校验会话头（有效性与版本、id 与登记身份一致）
 * → 投影。不启动 Agent、不调用模型、不写文件。
 */
export function loadPiHistory(sdk: PiSdk, sessionsDir: string, sessionId: string, piSessionId: string): PiHistoryLoad {
  const path = findPiSessionFile(sessionsDir, piSessionId);
  if (!path) return { ok: false, reason: "not-found", message: `会话历史文件不存在（Pi 会话 ${piSessionId}）：这条会话还没有保存过对话，或历史文件已被移走` };
  let text: string;
  try {
    text = readFileSync(path, "utf8");
  } catch (err) {
    return { ok: false, reason: "unreadable", message: `无法读取会话历史文件（${path}）：${err instanceof Error ? err.message : String(err)}` };
  }
  const entries = sdk.parseSessionEntries(text) as unknown as Json[];
  const header = entries[0];
  if (!header || header.type !== "session" || typeof header.id !== "string") {
    return { ok: false, reason: "invalid", message: `会话历史文件不是有效的 Pi 会话文件（内容为空或缺少会话头）：${path}` };
  }
  if (header.id !== piSessionId) {
    return { ok: false, reason: "invalid", message: `会话历史文件与登记的身份不一致（文件记录 ${header.id}，登记 ${piSessionId}）：${path}` };
  }
  const version = typeof header.version === "number" ? header.version : 1;
  if (version > sdk.CURRENT_SESSION_VERSION) {
    return { ok: false, reason: "unsupported-version", message: `会话历史文件版本（v${version}）高于当前支持的版本（v${sdk.CURRENT_SESSION_VERSION}），请升级应用后重试：${path}` };
  }
  // 旧版本按 SDK 迁移规则在内存里升级（只动内存条目，不写回文件）
  sdk.migrateSessionEntries(entries as unknown as Parameters<PiSdk["migrateSessionEntries"]>[0]);
  return { ok: true, path, history: projectSessionEntries(sdk, sessionId, entries) };
}

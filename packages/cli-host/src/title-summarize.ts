// 用途：一次性标题摘要纯函数基建（#95 / ADR 0003 决策 3；#104 起由 PiAdapter 经 Magpie 无工具一次性调用消费，#107 移除旧 CLI spawn 执行器）—— 摘要 prompt 构造 + 产出整形纯函数
import type { TranscriptEvent } from "@kanban/ipc-schema";

/** 摘要一次性调用超时缺省（轻量单轮任务，60s 真实模型裕量） */
export const DEFAULT_SUMMARIZE_TIMEOUT_MS = 60_000;

/** 喂给摘要模型的最近对话文本上限（字符；超长截尾——最近上下文最能代表会话主题） */
const MAX_TRANSCRIPT_CHARS = 4_000;

/** 摘要标题单行码点数上限（防御模型 disobey：多行/超长压成单行短标题；按 Unicode 码点计，review S3） */
const TITLE_MAX_CHARS = 48;

/** 喂给摘要模型的最近对话文本：user/assistant 文本行（工具调用折叠为一行标注）；超长截尾 */
export function buildSummaryTranscript(transcript: TranscriptEvent[]): string {
  const lines: string[] = [];
  for (const ev of transcript) {
    if (ev.role === "user") {
      if (ev.text.trim()) lines.push(`用户：${ev.text.trim()}`);
    } else if (ev.tool) {
      lines.push(`（工具 ${ev.tool.name}）`);
    } else if (ev.text.trim()) {
      lines.push(`助手：${ev.text.trim()}`);
    }
  }
  const joined = lines.join("\n");
  if (joined.length <= MAX_TRANSCRIPT_CHARS) return joined;
  return joined.slice(joined.length - MAX_TRANSCRIPT_CHARS);
}

/** 摘要指令（#95：写死控成本——单行短标题、无解释） */
const SUMMARY_INSTRUCTION = "请根据下面的对话内容生成一个不超过 16 个字的简短中文标题，直接输出标题文字本身：不要引号、不要结尾标点、不要换行、不要任何解释。";

/** 完整摘要 prompt：指令 + 截断的最近对话文本 */
export function buildSummaryPrompt(transcript: TranscriptEvent[]): string {
  return `${SUMMARY_INSTRUCTION}\n\n${buildSummaryTranscript(transcript)}`;
}

/** 摘要产出整形：压成单行（空白折叠）、去首尾、按 Unicode 码点限长截断（review S3：与 main title-derive 同型语义——Array.from 迭代码点，增补平面 emoji 不截半；超长截断不加省略号——标题自短） */
export function toTitleLine(raw: string): string {
  const line = raw.replace(/\s+/g, " ").trim();
  const chars = Array.from(line);
  if (chars.length <= TITLE_MAX_CHARS) return line;
  return chars.slice(0, TITLE_MAX_CHARS).join("");
}

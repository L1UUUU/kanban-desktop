// 用途：title-summarize 纯函数基建密封测试（#95；#107 移除旧 CLI spawn 路径，保留 prompt 构造与整形纯函数）
import { describe, expect, it } from "vitest";
import type { TranscriptEvent } from "@kanban/ipc-schema";
import { buildSummaryPrompt, buildSummaryTranscript, toTitleLine } from "./title-summarize";

describe("buildSummaryTranscript / buildSummaryPrompt / toTitleLine（纯函数）", () => {
  const t = (role: "user" | "assistant", text: string): TranscriptEvent => ({ role, text });

  it("user/assistant 双视角成行；工具调用折叠为一行标注", () => {
    const out = buildSummaryTranscript([
      t("user", "帮我拆类型"),
      { role: "assistant", text: "", tool: { name: "Bash", summary: "npm test" } },
      t("assistant", "好的，先跑测试"),
    ]);
    expect(out).toBe("用户：帮我拆类型\n（工具 Bash）\n助手：好的，先跑测试");
    expect(buildSummaryPrompt([t("user", "你好")])).toContain("用户：你好");
  });

  it("空文本事件跳过；超长截尾（保最近上下文）", () => {
    const events: TranscriptEvent[] = [t("user", "x".repeat(3_000)), t("assistant", "y".repeat(3_000)), t("assistant", "tail结论")];
    const out = buildSummaryTranscript(events);
    expect(out.length).toBe(4_000);
    expect(out.endsWith("tail结论")).toBe(true);
    expect(buildSummaryTranscript([t("user", "  "), t("assistant", "")])).toBe("");
  });

  it("toTitleLine：空白压单行、去首尾、限长 48", () => {
    expect(toTitleLine("  标题\n第二行\t缩进  ")).toBe("标题 第二行 缩进");
    expect(toTitleLine("x".repeat(80))).toHaveLength(48);
    expect(toTitleLine("   ")).toBe("");
  });

  it("toTitleLine：按 Unicode 码点截断（review S3：增补平面 emoji 不截半，与 title-derive 同型语义）", () => {
    // 第 48 个码点是 astral emoji（占 2 个 UTF-16 单元）：码点截断保留完整 emoji（49 单元），UTF-16 slice 会截出孤立代理项
    const boundary = "x".repeat(47) + "😀";
    expect(toTitleLine(boundary)).toBe(boundary);
    expect(toTitleLine(boundary)).toHaveLength(49); // 47 BMP + 1 完整 emoji 的 UTF-16 长度
    // 全 emoji 串：截到 48 个码点（96 单元），无孤立代理项
    const emojiOnly = "😀".repeat(60);
    const cut = toTitleLine(emojiOnly);
    expect(Array.from(cut)).toHaveLength(48);
    expect(cut.endsWith("😀")).toBe(true);
    // 界内不截：恰 48 个码点原样返回
    expect(toTitleLine("y".repeat(48))).toHaveLength(48);
  });
});

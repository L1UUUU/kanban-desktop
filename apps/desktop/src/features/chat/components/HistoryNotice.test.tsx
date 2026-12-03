// 用途：只读历史读回提示条的密封测试（#100 / US09）—— 读回中 / 读不回（具体原因 + 重试）
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { HistoryNotice } from "./HistoryNotice";

afterEach(cleanup);

describe("HistoryNotice（断开 Pi 会话的只读历史读回状态）", () => {
  it("读回中：提示正在读取已保存的历史，无按钮", () => {
    render(<HistoryNotice state="loading" onRetry={() => undefined} />);
    expect(screen.getByTestId("history-notice").textContent).toContain("正在读取已保存的会话历史");
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("读不回：显示 Main 给的具体原因（原文）与「重试」；点击重试触发 onRetry", () => {
    const onRetry = vi.fn();
    render(<HistoryNotice state={{ failed: "会话历史文件不存在（Pi 会话 s-1）" }} onRetry={onRetry} />);
    const notice = screen.getByTestId("history-notice");
    expect(notice.textContent).toContain("无法读取会话历史");
    expect(notice.textContent).toContain("会话历史文件不存在（Pi 会话 s-1）");
    fireEvent.click(screen.getByRole("button", { name: "重试" }));
    expect(onRetry).toHaveBeenCalledTimes(1);
  });
});

// 聊天 · 运行中：用户消息、助手正文、工具卡（完成带输出 / 运行中 spinner）、流式光标；composer 禁用态 + 停止输出
export const frame = { width: 1440, height: 900, title: "聊天 · 运行中" };

import { AssistantMsg, ChatHead, CHAT_COL, Code, Composer, UserMsg } from "../components/chat";
import { ToolRow } from "../components/ui";

export default function Chat() {
  return (
    <div className="flex h-full flex-col">
      <ChatHead cli="codex" title="侧栏宽度拖拽与偏好持久化" status="running" req="REQ-021" model="Codex · gpt-5.6-luna" />
      <div className="min-h-0 flex-1 overflow-y-auto pb-5 pt-4">
        <div className={CHAT_COL}>
          <UserMsg time="14:02">
            侧栏拖拽到窗口右缘后，重启应用宽度会回到 240。确认一下偏好是否真的写进了 localStorage，再补上视口缩小时的宽度钳制。
          </UserMsg>
          <AssistantMsg cli="codex" time="14:02">
            先看宽度偏好的读写链路：拖拽结束时由 <Code>use-panel-size</Code> 提交，落盘走 <Code>localStorage</Code>，启动时由 <Code>usePanelSize</Code> 读取初值。
          </AssistantMsg>
          <ToolRow state="done" name="read_file" args="apps/desktop/src/lib/use-panel-size.ts" dur="完成 · 0.2s" output={["const stored = readSize(key);", "if (stored === null) return defaultSize;", "return clampToBounds(stored, bounds);"]} />
          <AssistantMsg cli="codex" time="14:03">
            问题在启动时序：初值读取发生在 <Code>bounds</Code> 就绪之前，已存的 412px 被 <Code>clampToBounds</Code> 用临时上限（视口宽 0）夹回了默认值，随后这个结果又覆盖写回存储。修复是读取阶段只做数值合法性校验，钳制推迟到首次 layout effect。
          </AssistantMsg>
          <ToolRow state="running" name="apply_patch" args="apps/desktop/src/lib/use-panel-size.ts" dur="运行中" />
          <AssistantMsg cli="codex" time="14:04" streaming>
            改动已落到读取逻辑，接下来跑一遍面板尺寸的单测
          </AssistantMsg>
        </div>
      </div>
      <Composer mode="running" perm="auto" model="gpt-5.6-luna" />
    </div>
  );
}

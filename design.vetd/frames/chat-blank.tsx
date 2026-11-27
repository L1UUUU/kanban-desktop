// 聊天 · 无会话空态 + 禁用 composer
export const frame = { width: 1440, height: 900, title: "聊天 · 空态" };

import { ChatHead, Composer } from "../components/chat";
import { Btn } from "../components/ui";

export default function ChatBlank() {
  return (
    <div className="flex h-full flex-col">
      <ChatHead title="聊天" blank />
      <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-1 text-center">
        <span className="icon-[lucide--message-square] size-7 text-muted-dim" />
        <h3 className="mt-2 text-[14px] font-semibold text-surface-foreground">暂无会话</h3>
        <p className="text-[12px] text-muted-dim">在左侧项目行点「＋」选择 CLI 新建会话，或从会话列表选择已有会话</p>
        <Btn className="mt-3">
          <span className="icon-[lucide--plus] size-3.5" />
          新建会话
        </Btn>
      </div>
      <Composer mode="blank" model="选择模型" />
    </div>
  );
}

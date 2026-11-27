// 聊天 · 新会话草稿：黄色草稿提示行 + 空白正文 + 可用 composer（首条消息前不落库）
export const frame = { width: 1440, height: 900, title: "聊天 · 新会话草稿" };

import { ChatHead, CHAT_COL, Composer } from "../components/chat";
import { Bar } from "../components/ui";
import { DRAFT_HINT } from "../components/data";

export default function ChatDraft() {
  return (
    <div className="flex h-full flex-col">
      <ChatHead cli="claude" title="新会话 · Claude" draft model="kanban-desktop" />
      <Bar tone="warn" icon="icon-[lucide--pencil]">
        <b className="font-medium">{DRAFT_HINT}</b>
      </Bar>
      <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-1 text-center">
        <h3 className="text-[14px] font-semibold text-surface-foreground">发第一条消息开始</h3>
        <p className="text-[12px] text-muted-dim">会话在首条消息发出后创建，并归属项目 kanban-desktop</p>
      </div>
      <Composer
        mode="draft"
        perm="auto"
        model="sonnet-4.8"
        text="帮我看一下 docs/acceptance 下哪些归档截图在这次侧栏改动后会失效，先列清单不要动文件"
      />
    </div>
  );
}

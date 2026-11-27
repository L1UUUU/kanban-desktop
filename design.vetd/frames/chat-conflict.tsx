// 聊天 · 两条会话级提示条叠放：主仓库并行冲突 + 同名 skill
export const frame = { width: 1440, height: 900, title: "聊天 · 并行冲突" };

import { AssistantMsg, ChatHead, CHAT_COL, Code, Composer, UserMsg } from "../components/chat";
import { Bar, ToolRow } from "../components/ui";

export default function ChatConflict() {
  return (
    <div className="flex h-full flex-col">
      <ChatHead cli="claude" title="梳理 Diff 视图的截断保护" status="running" worktree="diff-guard" model="Claude · sonnet-4.8" />
      <Bar tone="warn" icon="icon-[lucide--triangle-alert]" actions={<span className="icon-[lucide--x] size-3.5 cursor-pointer opacity-70" />}>
        主仓库并行会话（2 个）：模型列表加载失败的手输兜底 正在同一目录运行，注意文件冲突
      </Bar>
      <Bar tone="warn" icon="icon-[lucide--triangle-alert]" actions={<span className="cursor-pointer text-[12px] opacity-70">知道了</span>}>
        检测到同名 skill：implement-spec（项目级与用户级同名，项目级将优先生效；同名可能使模型行为不稳定）
      </Bar>
      <div className="min-h-0 flex-1 overflow-y-auto pb-5 pt-4">
        <div className={CHAT_COL}>
          <UserMsg time="15:10">Diff 超出 maxFiles 之后只列文件名，用户看不出是被截断了。看看 #47 当时的处理。</UserMsg>
          <ToolRow
            state="done"
            name="read_file"
            args="apps/desktop/src/features/diff/DiffWorkspace.tsx"
            dur="完成 · 0.1s"
            output={['{state.status === "ok" && state.truncated ? (', '  <div data-testid="diff-truncated" ...>⚠ 已截断：变更超出展示上限</div>', ') : null}']}
          />
          <AssistantMsg cli="claude" time="15:11" streaming>
            已有 <Code>truncated</Code> 提示条，但没有说明是哪一类上限触发的。主进程返回体里带了 <Code>truncatedKind</Code> 吗？我去 main 侧确认一下
          </AssistantMsg>
        </div>
      </div>
      <Composer mode="running" perm="auto" model="sonnet-4.8" />
    </div>
  );
}

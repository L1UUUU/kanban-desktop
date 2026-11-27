// 聊天 · 已断开：顶部恢复引导条 + CLI_EXIT 错误卡（原因/原始信息/动作）+ 空闲 composer（权限「请求」黄）
export const frame = { width: 1440, height: 900, title: "聊天 · 已断开" };

import { AssistantMsg, ChatHead, CHAT_COL, Code, Composer, UserMsg } from "../components/chat";
import { Bar, Btn } from "../components/ui";

export default function ChatDisconnected() {
  return (
    <div className="flex h-full flex-col">
      <ChatHead cli="codex" title="看板卡片行内重命名" status="disconnected" model="Codex · gpt-5.6-luna" />
      <Bar tone="info" icon="icon-[lucide--refresh-cw]" actions={<Btn sm>读取原生历史并恢复</Btn>}>
        会话「看板卡片行内重命名」来自上次运行（CLI 已退出）。缓存消息不替代原生历史。
      </Bar>
      <div className="min-h-0 flex-1 overflow-y-auto pb-5 pt-4">
        <div className={CHAT_COL}>
          <UserMsg time="昨天 18:40">卡片标题现在只能进详情面板改，加一个悬浮铅笔做行内重命名，Enter 提交 Esc 还原。</UserMsg>
          <AssistantMsg cli="codex" time="昨天 18:41">
            可以复用侧栏会话行的 <Code>useInlineRename</Code>，卡片只需要接 <Code>editing</Code> 上升沿和提交回调。先改 RequirementCard。
          </AssistantMsg>
          {/* 错误卡：红描边 + 原因 + 原始信息 + 动作 */}
          <div className="overflow-hidden rounded-lg border border-danger/40 bg-surface-raised">
            <div className="flex items-center gap-2 border-b border-border px-3 py-2.5 text-[13px] font-medium text-danger">
              <span className="icon-[lucide--triangle-alert] size-4" />
              CLI 进程异常退出
              <code className="ml-auto font-mono text-[11px] font-normal text-muted-dim">CLI_EXIT</code>
            </div>
            <div className="px-3 py-2.5 text-[13px]">
              会话「看板卡片行内重命名」的 CLI 进程已退出，会话已断开。已产生的对话与文件修改不受影响。
              <p className="mt-1.5 text-[12px] text-muted">
                原始信息：exit code 137。常见原因：CLI 自身崩溃、被系统终止、或机器资源不足。不会自动重放任何未完成的操作。
              </p>
            </div>
            <div className="flex justify-end gap-1.5 px-3 pb-3">
              <Btn sm>知道了</Btn>
              <Btn sm variant="danger">
                读取原生历史并恢复
              </Btn>
            </div>
          </div>
        </div>
      </div>
      <Composer mode="idle" perm="ask" model="gpt-5.6-luna" />
    </div>
  );
}

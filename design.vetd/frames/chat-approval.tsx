// 聊天 · 等待审批：审批卡（命令等宽 + 建议行 + 允许一次/总是允许/拒绝 + 1/2/3 键）；composer 空闲
export const frame = { width: 1440, height: 900, title: "聊天 · 等待审批" };

import { AssistantMsg, ChatHead, CHAT_COL, Composer, Keys, UserMsg } from "../components/chat";
import { ToolRow } from "../components/ui";

export default function ChatApproval() {
  return (
    <div className="flex h-full flex-col">
      <ChatHead cli="opencode" title="模型列表加载失败的手输兜底" status="waiting" model="OpenCode · opus-4.5" />
      <div className="min-h-0 flex-1 overflow-y-auto pb-5 pt-4">
        <div className={CHAT_COL}>
          <UserMsg time="14:31">把 model-catalog 里拉取失败的分支补一个手输兜底，顺便看看现有的 e2e 夹具能不能复用。</UserMsg>
          <ToolRow state="done" name="grep" args={'"模型列表获取失败" apps/desktop/src apps/desktop/e2e'} dur="完成 · 0.1s" />
          <AssistantMsg cli="opencode" time="14:31">
            命中 2 处，都在 ModelCombobox。我想先在仓库里跑一次真实的模型目录探测，拿到失败时的原始响应再写兜底。
          </AssistantMsg>
          {/* 审批卡：唯一允许的黄色强调块 */}
          <div className="mb-4 overflow-hidden rounded-lg border border-warn/40 bg-warn/7">
            <div className="flex items-center gap-2 px-3 pt-2.5 text-[13px] font-medium">
              <span className="icon-[lucide--triangle-alert] size-4 text-warn" />
              需要审批
              <code className="font-mono text-[12px] text-surface-foreground">pnpm opencode models --json</code>
            </div>
            <div className="px-3 pt-1 text-[12px] text-muted">
              建议：<b className="font-medium text-surface-foreground">仅本次</b> 工作目录内命令 · <b className="font-medium text-surface-foreground">总是允许</b> pnpm 开头的命令
            </div>
            <div className="flex items-center gap-1.5 px-3 py-2.5">
              <button type="button" className="h-[26px] rounded-md border border-ok/60 px-2 text-[12px] font-medium text-ok transition-colors hover:bg-ok/10">
                允许一次
              </button>
              <button type="button" className="h-[26px] rounded-md border border-ok/60 px-2 text-[12px] font-medium text-ok transition-colors hover:bg-ok/10">
                总是允许
              </button>
              <button type="button" className="h-[26px] rounded-md border border-danger/60 px-2 text-[12px] font-medium text-danger transition-colors hover:bg-danger/10">
                拒绝
              </button>
              <span className="ml-auto">
                <Keys keys={["1", "2", "3"]} />
              </span>
            </div>
          </div>
        </div>
      </div>
      <Composer mode="idle" perm="auto" model="opus-4.5" note="OpenCode 权限档位为 server 级（同项目下会话共享）；切换后新会话生效" />
    </div>
  );
}

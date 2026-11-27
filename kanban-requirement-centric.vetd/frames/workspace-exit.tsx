// 工作区 · 已断开：REQ-017，顶部恢复条 + CLI_EXIT 错误块；composer 空闲（权限「请求」琥珀）
export const frame = { width: 1440, height: 900, title: "工作区 · 已断开" };

import { REQUIREMENTS, TIMELINE_EXIT } from "../components/data";
import { Btn } from "../components/ui";
import { Composer, ReqHead, SessionChips, Timeline } from "../components/workspace";

export default function WorkspaceExit() {
  const r = REQUIREMENTS.find((x) => x.id === "REQ-017")!;
  return (
    <div className="flex h-full flex-col">
      <ReqHead r={r} />
      <div className="flex h-7 flex-none items-center gap-2 border-b border-seam bg-raised px-4 text-[11.5px] text-ink-2">
        <span className="icon-[lucide--history] size-3.5 text-sky" />
        会话「行内重命名」来自上次运行（CLI 已退出）。缓存消息不替代原生历史。
        <span className="flex-1" />
        <Btn tone="primary" className="h-6">
          读取原生历史并恢复
        </Btn>
      </div>
      <div className="flex h-7 flex-none items-center gap-2 border-b border-seam px-4">
        <span className="text-[11px] text-ink-3">会话</span>
        <SessionChips r={r} />
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto pb-4 pt-3">
        <div className="mx-auto w-full max-w-[820px] px-6">
          <Timeline events={TIMELINE_EXIT} />
        </div>
      </div>
      <Composer mode="idle" perm="请求" model="gpt-5.6-luna" />
    </div>
  );
}

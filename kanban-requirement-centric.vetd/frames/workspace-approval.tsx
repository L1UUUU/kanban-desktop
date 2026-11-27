// 工作区 · 等待审批：REQ-022，时间线停在审批卡；composer 空闲可继续输入
export const frame = { width: 1440, height: 900, title: "工作区 · 等待审批" };

import { REQUIREMENTS, TIMELINE_APPROVAL } from "../components/data";
import { Composer, ReqHead, SessionChips, Timeline } from "../components/workspace";

export default function WorkspaceApproval() {
  const r = REQUIREMENTS.find((x) => x.id === "REQ-022")!;
  return (
    <div className="flex h-full flex-col">
      <ReqHead r={r} />
      <div className="flex h-7 flex-none items-center gap-2 border-b border-seam px-4">
        <span className="text-[11px] text-ink-3">会话</span>
        <SessionChips r={r} />
        <span className="flex-1" />
        <span className={`${"font-mono"} text-[11px] text-amber`}>等待你的决定 · 已阻塞 2m</span>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto pb-4 pt-3">
        <div className="mx-auto w-full max-w-[820px] px-6">
          <Timeline events={TIMELINE_APPROVAL} />
        </div>
      </div>
      <Composer mode="idle" perm="自动" model="opus-4.5" note="OpenCode 权限档位为 server 级（同项目下会话共享）；切换后新会话生效" />
    </div>
  );
}

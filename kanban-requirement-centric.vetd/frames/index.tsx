// 工作区主屏：需求 REQ-019 运行中（合并时间线：阶段线 / 用户块 / 助手正文 / 工具行 / 运行中 spinner / 流式光标）
export const frame = { width: 1440, height: 900, title: "工作区 · 运行中" };

import { ACTIVE, REQUIREMENTS, TIMELINE } from "../components/data";
import { Composer, ReqHead, SessionChips, Timeline } from "../components/workspace";

export default function Workspace() {
  const r = REQUIREMENTS.find((x) => x.id === ACTIVE)!;
  return (
    <div className="flex h-full flex-col">
      <ReqHead r={r} />
      <div className="flex h-7 flex-none items-center gap-2 border-b border-seam px-4">
        <span className="text-[11px] text-ink-3">会话</span>
        <SessionChips r={r} />
        <span className="flex-1" />
        <span className={`${"font-mono"} text-[11px] text-ink-3`}>4 文件触及 · +99 −15</span>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto pb-4 pt-3">
        <div className="mx-auto w-full max-w-[820px] px-6">
          <Timeline events={TIMELINE} />
        </div>
      </div>
      <Composer mode="running" model="gpt-5.6-luna" />
    </div>
  );
}

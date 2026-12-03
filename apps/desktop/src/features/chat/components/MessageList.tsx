// 用途：消息流 —— 用户气泡 / 助手流式文本（▍ 光标）/ 工具卡混排（原型一致项 5；内容列 860px 居中）；#103：运行时确认的 Skill 调用回执行（原型 F7）
import type { ChatItem } from "../chat-store";
import { sessionCliLabel } from "../../../lib/cli-catalog";
import { ToolCard } from "./ToolCard";

export function MessageList({
  items,
  cli,
  linkedRequirementId = null,
  onOpenRequirement,
}: {
  items: ChatItem[];
  cli: string;
  /** #103：本会话当前关联的需求（看板的会话→需求映射）；有值时回执行提供「查看已建需求」 */
  linkedRequirementId?: string | null;
  /** #103：回执行「查看已建需求」→ 进入看板并选中该需求（侧栏 REQ 徽标同一动作） */
  onOpenRequirement?(requirementId: string): void;
}) {
  return (
    <>
      {items.map((item) => {
        if (item.kind === "user") {
          return (
            <div key={item.itemId} className="mx-auto mb-3.5 max-w-[860px]">
              <div className="mb-0.5 text-[11px] text-muted-foreground">你</div>
              <div className="inline-block max-w-full whitespace-pre-wrap rounded-[10px] border border-border bg-muted px-3 py-2">
                {item.text}
              </div>
            </div>
          );
        }
        if (item.kind === "assistant") {
          return (
            <div key={`${item.itemId}:${item.partId}`} className="mx-auto mb-3.5 max-w-[860px]">
              <div className="mb-0.5 text-[11px] text-muted-foreground">{sessionCliLabel(cli)}</div>
              <div className="whitespace-pre-wrap">
                {item.text}
                {item.streaming ? <span className="stream-cursor">▍</span> : null}
              </div>
            </div>
          );
        }
        if (item.kind === "skill-receipt") {
          // 原型 F7：回执 = 运行时确认的证据（不是模型自述）；需求卡建好/关联后给出入口
          return (
            <div key={item.itemId} data-testid="skill-receipt" className="mx-auto mb-3.5 max-w-[860px] text-[11.5px] text-muted-foreground">
              <span className="text-ok">✓</span> 运行时已确认使用 <b>{item.skill}</b>
              {linkedRequirementId && onOpenRequirement ? (
                <button
                  type="button"
                  data-testid="skill-receipt-open-requirement"
                  className="ml-2 rounded-md border border-border px-1.5 py-0.5 text-[11px] text-muted-foreground hover:border-primary hover:text-primary"
                  onClick={() => onOpenRequirement(linkedRequirementId)}
                >
                  查看已建需求
                </button>
              ) : null}
            </div>
          );
        }
        return <ToolCard key={item.itemId} item={item} />;
      })}
    </>
  );
}

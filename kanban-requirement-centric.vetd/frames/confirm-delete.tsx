// 删除需求二次确认 440：说明保留什么、删除什么、不可撤销
export const frame = { width: 1440, height: 900, title: "删除需求" };

import { Btn, Dialog } from "../components/ui";

export default function ConfirmDelete() {
  return (
    <div className="relative h-full">
      <Dialog
        width={440}
        title="删除需求"
        footer={
          <>
            <Btn>取消</Btn>
            <Btn tone="danger" className="bg-rose text-ground hover:bg-rose/90">
              确认删除
            </Btn>
          </>
        }
      >
        <p className="text-[12.5px] text-ink">删除「Diff 截断保护的三类上限提示」？</p>
        <div className="mt-2 flex flex-col gap-1 text-[12px] leading-relaxed text-ink-2">
          <span className="flex gap-2">
            <span className="text-rose">−</span>需求卡片与全部会话关联
          </span>
          <span className="flex gap-2">
            <span className="text-rose">−</span>需求总结与待审候选
          </span>
          <span className="flex gap-2">
            <span className="text-moss">✓</span>会话本身、聊天历史与事件日志保留
          </span>
          <span className="flex gap-2">
            <span className="text-moss">✓</span>已接受 / 已编辑的项目知识保留
          </span>
        </div>
        <p className="mt-3 text-[11px] text-ink-3">此操作不可撤销。</p>
      </Dialog>
    </div>
  );
}

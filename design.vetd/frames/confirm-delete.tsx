// 删除会话二次确认（420，说明不可撤销）
export const frame = { width: 1440, height: 900, title: "删除确认" };

import { Dialog, Btn } from "../components/ui";

export default function ConfirmDelete() {
  return (
    <div className="relative h-full">
      <Dialog
        width={420}
        title="删除会话"
        footer={
          <>
            <Btn sm>取消</Btn>
            <Btn sm variant="primary" className="border-danger bg-danger text-surface hover:bg-danger/90">
              删除
            </Btn>
          </>
        }
      >
        <p className="text-[13px]">确定删除『看板卡片行内重命名』吗？</p>
        <p className="mt-2 text-[12px] leading-relaxed text-muted">
          将终止该会话的 CLI 进程、移除本地会话记录与看板关联，并切换当前激活会话。CLI 原生历史文件不删除。此操作不可撤销。
        </p>
      </Dialog>
    </div>
  );
}

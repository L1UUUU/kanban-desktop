// 用途：输入框下方的 Skill 识别提示行（#103；DECISIONS G / 原型 F5、F6）—— 首词命中 Skill 目录时显示「已识别 <name>，发送后等待运行时确认。」；
// 未命中不渲染。只提示，不改变发送形态（证据以运行时确认的回执为准）。
export function SkillRecognitionNote({ name }: { name: string | null }) {
  if (!name) return null;
  return (
    <div data-testid="skill-recognition-note" role="status" className="px-1 pb-0.5 text-[11.5px] text-muted-foreground">
      已识别 {name}，发送后等待运行时确认。
    </div>
  );
}

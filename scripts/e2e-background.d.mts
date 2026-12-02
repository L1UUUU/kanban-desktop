// 用途：scripts/e2e-background.mjs 的类型声明 —— 实现是零依赖的 .mjs，这里只为 apps/desktop/tests 的 A 类测试导入提供类型
/** 当前线程桌面与输入桌面的关系（Win32 探测结果） */
export type DesktopKind = "input" | "other" | "unknown";

/** 判定规则的全部输入 */
export interface BackgroundFacts {
  isWindows: boolean;
  ci: boolean;
  disabled: boolean;
  desktop: DesktopKind;
}

/** 判定结果 */
export interface BackgroundMode {
  background: boolean;
  reason: string | null;
}

export function decideBackgroundMode(facts: BackgroundFacts): BackgroundMode;

/** 把单个参数按 Windows 命令行规则转义（加引号、双引号与相邻反斜杠的处理；cmd 元字符靠加引号保护） */
export function quoteWindowsArg(arg: string): string;

/** 把 argv 数组拼成一条命令行：逐参数转义后以单个空格连接 */
export function buildCommandLine(args: readonly string[]): string;

/** 给命令行套上 cmd.exe 的执行尾巴（/d /s /c + 整体一层引号） */
export function cmdTail(commandLine: string): string;

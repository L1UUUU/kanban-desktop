// 用途：Pi 会话目录与历史（#99；ADR 0005 实施记录、D-04、ID01/ID03）—— Pi 的一切落盘（会话历史 JSONL、Pi 专属配置目录）都收在
// Kanban 自有目录 <userData>/pi-sessions 与 <userData>/pi/agent，不读不写用户主目录下的 ~/.pi；Pi 是会话历史文件的唯一写者，
// Kanban 只登记 Pi 的会话标识（nativeSessionId）不解析其内容。路径由调用方传入的 dataDir（= userData / KANBAN_DATA_DIR）派生，不硬编码。
import { join } from "node:path";

/** Pi 会话历史根目录名（<userData>/pi-sessions/，D-04） */
const SESSIONS_DIR_NAME = "pi-sessions";

/** Pi 专属数据根目录名（<userData>/pi/，其下 agent/ 作为传给 SDK 的 agentDir） */
const PI_ROOT_DIR_NAME = "pi";

/** Pi 运行时专属目录集合 */
export interface PiPaths {
  /** <userData>/pi */
  root: string;
  /** <userData>/pi/agent —— 传给 SDK 的 agentDir；Kanban 不向其中写任何 Pi 配置，仅用于把 SDK 的相对路径兜底收进自有目录 */
  agentDir: string;
  /** <userData>/pi-sessions —— Pi 会话历史（JSONL）根目录 */
  sessionsDir: string;
}

/** 由应用数据目录派生 Pi 专属目录（纯函数，不创建目录） */
export function resolvePiPaths(dataDir: string): PiPaths {
  const root = join(dataDir, PI_ROOT_DIR_NAME);
  return { root, agentDir: join(root, "agent"), sessionsDir: join(dataDir, SESSIONS_DIR_NAME) };
}

/** Pi 会话 ID 合法性规则（SDK assertValidSessionId：字母数字开头结尾，中间允许 . _ -） */
export const PI_SESSION_ID_RE = /^[A-Za-z0-9](?:[A-Za-z0-9._-]*[A-Za-z0-9])?$/;

/**
 * 应用会话 ID → Pi 会话 ID（P5）：满足 Pi 规则时原样使用（Pi 会话 id 即 Kanban 登记的会话身份，恢复入口一致）；
 * 不满足时确定性派生一个合规 ID（utf8 十六进制，同一应用 ID 恒得同一 Pi ID）并经 nativeSessionId 对应，不改既有会话行主键。
 */
export function toPiSessionId(appSessionId: string): string {
  if (PI_SESSION_ID_RE.test(appSessionId)) return appSessionId;
  return `k-${Buffer.from(appSessionId, "utf8").toString("hex")}`;
}

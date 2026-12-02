// 用途：Pi 会话文件的定位与存在性判定（#100；ADR 0005 实施记录「会话目录与身份」）—— 不依赖 SDK，Main（首条落盘探针）与
// Worker（历史投影 / 恢复）共用同一规则。文件名约定取自 SDK SessionManager.newSession 的落盘规则：
// <ISO 时间戳（: 与 . 换成 -）>_<Pi 会话 id>.jsonl，位于 <dataDir>/pi-sessions（resolvePiPaths().sessionsDir）。
import { readdirSync } from "node:fs";
import { join } from "node:path";

/** SDK 的会话文件名：<时间戳>_<会话 id>.jsonl */
const SESSION_FILE_RE = /^\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}-\d{3}Z_(.+)\.jsonl$/;

/** 由文件名取 Pi 会话 id（不符合 SDK 命名约定的文件返回 null） */
export function piSessionIdOf(fileName: string): string | null {
  const hit = SESSION_FILE_RE.exec(fileName);
  return hit ? hit[1] : null;
}

/** 在会话目录里定位指定 Pi 会话的文件（目录不存在 / 没有对应文件 → null） */
export function findPiSessionFile(sessionsDir: string, piSessionId: string): string | null {
  let names: string[];
  try {
    names = readdirSync(sessionsDir);
  } catch {
    return null; // 目录尚不存在 = 还没有任何会话落盘
  }
  const hit = names.find((name) => piSessionIdOf(name) === piSessionId);
  return hit ? join(sessionsDir, hit) : null;
}

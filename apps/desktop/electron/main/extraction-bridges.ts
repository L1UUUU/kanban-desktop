// 用途：需求经验提取的 Main 侧桥装配（#104；ID06、DECISIONS §6）—— 纯装配、可在密封测试里复用（index.ts 生产装配与本文件同一入口）：
// 读取桥只放行 Kanban 托管的 Pi 会话（其它运行时的会话不读、直接以明确原因拒绝 → 管线列为缺项：不启动原生 CLI 进程、不提取旧会话历史）；
// 生成桥 = Pi 运行时的一次性无工具模型调用面（托管形态经 cli-host wire 到 Worker，进程内回退形态直达 adapter）；
// 提取用模型 = 需求下最近活跃且已登记模型选择的关联 Pi 会话的已选模型完整 ID（解析不出即明确原因，不换别的模型）。
import { CLI_LABELS, type TranscriptEvent } from "@kanban/ipc-schema";
import type { CliDirectory } from "@kanban/cli-host";
import type { ExtractionModelResolution } from "./memory-pipeline";
import type { MemoryServiceDeps } from "./memory-service";
import type { SessionRecord, SessionStore } from "./session-store";

/** 提取桥依赖面（openMemoryService 的四个注入口） */
export type ExtractionBridgeDeps = Pick<MemoryServiceDeps, "readTranscriptBridge" | "completeOnceBridge" | "cancelCompleteOnceBridge" | "pickExtractionModel">;

/** 历史可提取的运行时（Kanban 托管的 Pi 会话：专用历史由 Pi 独占写入）；其它运行时的会话不在提取范围 */
const EXTRACTABLE_CLI = "pi";

/** 活跃排序键：有活跃记录的会话排在从未活跃的会话之前；同类内取时间晚者（活跃时间，或从未活跃时的创建时间） */
function activityRank(row: SessionRecord): [number, number] {
  const active = Date.parse(row.lastActiveAt ?? "");
  return Number.isFinite(active) ? [1, active] : [0, Date.parse(row.createdAt ?? "") || 0];
}

/** 按活跃度降序比较（最近活跃者优先） */
function byMostRecent(a: SessionRecord, b: SessionRecord): number {
  const [rankA, timeA] = activityRank(a);
  const [rankB, timeB] = activityRank(b);
  return rankB - rankA || timeB - timeA;
}

/**
 * 提取用模型（DECISIONS §6）：需求下最近活跃、且已登记模型选择的关联 Pi 会话的已选模型完整 ID。
 * 只在 Pi 会话之间选择并只取它们的已选模型——解析不出即给出原因（调用方据此让批次 failed），不拿别的运行时会话顶替、不换模型。
 */
export function pickExtractionModel(
  linked: readonly { sessionId: string; cli: string }[],
  getSession: (sessionId: string) => SessionRecord | null,
): ExtractionModelResolution {
  const piRows = linked
    .map((s) => getSession(s.sessionId))
    .filter((row): row is SessionRecord => row?.cli === EXTRACTABLE_CLI);
  if (piRows.length === 0) return { ok: false, reason: "该需求关联的会话里没有 Kanban 托管的 Pi 会话" };
  const withModel = piRows.filter((row) => row.model);
  if (withModel.length === 0) return { ok: false, reason: "该需求关联的 Pi 会话都没有已登记的模型选择" };
  const [mostRecent] = withModel.sort(byMostRecent);
  return { ok: true, model: mostRecent.model! };
}

/** 不可提取会话的缺项原因（列进 missingSessions，直达用户） */
function outOfScopeReason(cli: string | undefined): string {
  if (!cli) return "会话已不存在，历史不在提取范围";
  const label = (CLI_LABELS as Record<string, string | undefined>)[cli] ?? cli;
  return `${label} 会话的历史不在提取范围（只提取 Kanban 托管的 Pi 会话的历史）`;
}

/**
 * 装配提取桥：读取桥先按会话行判定范围再转交 readTranscript；生成桥取 Pi 运行时目录面的一次性调用（能力缺席即桥缺席）；
 * 提取用模型解析接到同一会话行查询。
 */
export function createExtractionBridges(deps: {
  /** 会话行查询（读取范围判定与提取用模型解析共用） */
  sessions: Pick<SessionStore, "get">;
  /** 双视角历史读取（CliAdapter.readTranscript：按 sessionId 路由到所属运行时） */
  readTranscript(sessionId: string): Promise<TranscriptEvent[]>;
  /** Pi 运行时的目录面（adapter.forCli("pi")）：一次性无工具模型调用与它的取消命令 */
  oneShot: Pick<CliDirectory, "completeOnce" | "cancelCompleteOnce">;
}): ExtractionBridgeDeps {
  const { sessions, readTranscript, oneShot } = deps;
  return {
    readTranscriptBridge: async (sessionId) => {
      // 不在范围的会话在读之前就拒绝：读取旧原生 CLI 会话历史可能拉起其进程（app-server / server），本期不提取
      const cli = sessions.get(sessionId)?.cli;
      if (cli !== EXTRACTABLE_CLI) throw new Error(outOfScopeReason(cli));
      return readTranscript(sessionId);
    },
    completeOnceBridge: oneShot.completeOnce ? (input) => oneShot.completeOnce!(input) : undefined,
    cancelCompleteOnceBridge: oneShot.cancelCompleteOnce ? (callId) => oneShot.cancelCompleteOnce!(callId) : undefined,
    pickExtractionModel: (linked) => pickExtractionModel(linked, (sessionId) => sessions.get(sessionId)),
  };
}

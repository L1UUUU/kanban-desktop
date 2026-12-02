// 用途：Pi 运行时 Adapter（#99 隔离入口，CliKind "pi"）——把 Kanban 统一的 CliAdapter/CliDirectory 契约落到内嵌的 Pi SDK 上；
// 本提交为打包探针切片：只接通「Worker 内动态加载 SDK 并经日志上报版本」这一条，会话/工具/取消等能力由后续提交落地（各方法以明确的未接通错误占位，不假实现）
import type { AdapterEvent, ChatEvent, CommandEntry, LogKind, ModelEntry, TranscriptEvent } from "@kanban/ipc-schema";
import {
  AdapterError,
  type AdapterCapabilities,
  type CliAdapter,
  type CliDirectory,
  type CreateSessionInput,
  type CreateSessionResult,
  type DisposeInput,
  type ListCommandsInput,
  type ListModelsInput,
  type ResolveApprovalInput,
  type SendTurnInput,
  type SetModelInput,
} from "../adapter";
import { PI_SDK_PACKAGE, loadPiSdk } from "./load-sdk";

/** Pi 运行时专属目录 */
export interface PiAdapterOptions {
  /** 应用数据目录（userData）：Pi 会话历史与 Pi 专属目录的根 */
  dataDir: string;
  /** 诊断日志（worker 形态经 {log} 上报 Main） */
  log?: (kind: LogKind, detail: string) => void;
}

/** 能力面（#99 探针切片的诚实声明）：会话能力未接通前一律不声明 */
const PROBE_CAPABILITIES: AdapterCapabilities = {
  approval: false,
  interrupt: false,
  resume: false,
  readHistory: false,
  skillSignal: false,
  adoptSession: false,
  runOnce: false,
  listChildPids: false,
  summarizeTitle: false,
};

/** 未接通方法的统一占位错误（E_INTERNAL：调用方按内部错误呈现，不静默） */
const NOT_WIRED = "Pi 会话能力尚未接通（#99 打包探针切片，仅验证 SDK 可在 Worker 内加载）";

export class PiAdapter implements CliAdapter, CliDirectory {
  readonly capabilities = PROBE_CAPABILITIES;

  constructor(private readonly options: PiAdapterOptions) {}

  /** 目录级句柄：Pi 是单一运行时，任何 cli 身份都落到自身目录面 */
  forCli(): CliDirectory {
    return this;
  }

  /** 模型目录（探针阶段：只负责触发 SDK 加载并上报版本，目录来源由后续提交接入） */
  async listModels(_input: ListModelsInput): Promise<ModelEntry[]> {
    await this.loadSdk();
    return [];
  }

  /** 斜杠命令目录（#103 Skill 接入前的占位：Pi 会话暂无命令源，恒空集） */
  async listCommands(_input: ListCommandsInput): Promise<CommandEntry[]> {
    return [];
  }

  async createSession(_init: CreateSessionInput): Promise<CreateSessionResult> {
    throw new AdapterError("E_INTERNAL", NOT_WIRED);
  }

  async sendTurn(_input: SendTurnInput): Promise<void> {
    throw new AdapterError("E_INTERNAL", NOT_WIRED);
  }

  async interruptTurn(_sessionId: string): Promise<void> {
    throw new AdapterError("E_INTERNAL", NOT_WIRED);
  }

  async resolveApproval(_input: ResolveApprovalInput): Promise<void> {
    throw new AdapterError("E_INTERNAL", NOT_WIRED);
  }

  async readHistory(_sessionId: string): Promise<ChatEvent[]> {
    throw new AdapterError("E_INTERNAL", NOT_WIRED);
  }

  async readTranscript(_sessionId: string): Promise<TranscriptEvent[]> {
    throw new AdapterError("E_INTERNAL", NOT_WIRED);
  }

  async resume(_sessionId: string): Promise<void> {
    throw new AdapterError("E_INTERNAL", NOT_WIRED);
  }

  async dispose(_input?: DisposeInput): Promise<void> {}

  async setModel(_input: SetModelInput): Promise<{ model: string }> {
    throw new AdapterError("E_INTERNAL", NOT_WIRED);
  }

  async summarizeTitle(_sessionId: string): Promise<string | null> {
    return null;
  }

  subscribe(_handler: (event: AdapterEvent) => void): () => void {
    return () => {};
  }

  /** 加载 SDK 并上报版本（打包产物能否载入 Pi 的可检索证据：日志 kind=pi-runtime）；失败归一为 AdapterError */
  private async loadSdk(): Promise<Awaited<ReturnType<typeof loadPiSdk>>> {
    try {
      const sdk = await loadPiSdk();
      this.options.log?.("pi-runtime", `Pi SDK 已加载：${PI_SDK_PACKAGE}@${sdk.VERSION}（加载方式：Worker 内动态 import；Node ${process.versions.node}）`);
      return sdk;
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      this.options.log?.("init-error", `Pi SDK 加载失败（${PI_SDK_PACKAGE}）：${message}`);
      throw new AdapterError("E_INTERNAL", `Pi SDK 加载失败：${message}`);
    }
  }
}

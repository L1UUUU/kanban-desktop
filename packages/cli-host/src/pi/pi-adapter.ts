// 用途：Pi 运行时 Adapter（#99 隔离入口，CliKind "pi"）—— 把 Kanban 统一的 CliAdapter / CliDirectory 契约落到内嵌的 Pi SDK：
// 会话 = 一个 Pi AgentSession（历史落 Kanban 自有目录）；回合状态机 = TurnKernel（kernel.emit 是 ChatEvent 唯一出口）；
// 工具执行前的单一拦截点 = ToolGate（经资源加载器的内联扩展挂到 SDK 的 tool_call）；模型来源 = PiGatewayConfig（唯一 provider）。
// 本票范围外的能力是显式的「未实现」语义：listCommands 恒空、summarizeTitle 恒 null、readTranscript 恒空、resume 明确报未接通（#100/#103/#104）。
import { mkdirSync } from "node:fs";
import type { AgentSession, AgentSessionEvent, ModelRuntime } from "@earendil-works/pi-coding-agent";
import type { AdapterEvent, ChatEvent, ChatEventSeed, CommandEntry, LogKind, ModelEntry, PermMode, TranscriptEvent } from "@kanban/ipc-schema";
import {
  AdapterError,
  type AdoptSessionInput,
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
import {
  fetchGatewayCatalog,
  createPiModelRuntime,
  registerGatewayProvider,
  toModelEntries,
  toPiModel,
  type PiChatModelConfig,
  type PiGatewayConfig,
} from "./gateway-config";
import { PI_SDK_PACKAGE, loadPiSdk, type PiSdk } from "./load-sdk";
import { PI_ABORTED_TOOL_TEXT, classifyPiError, describeToolCall, summarizeArgs, toolResultText } from "./pi-events";
import { resolvePiPaths, toPiSessionId, type PiPaths } from "./session-store";
import { createPiResourceLoader, createPiSettings } from "./session-resources";
import { ToolGate, createAskAlwaysPolicy, operationKey, type ToolCallRequest, type ToolPolicy } from "./tool-gate";
import { KernelApproval, TurnKernel, type TurnState } from "../turn-kernel";

/** 启用的 Pi 工具集（P6）：read / edit / write / bash，Windows 另加 powershell；不启用 grep / find（执行期会联网下载二进制）与 ls */
const PI_TOOL_NAMES: string[] = process.platform === "win32" ? ["read", "edit", "write", "bash", "powershell"] : ["read", "edit", "write", "bash"];

/** 能力面（#99 的诚实声明）：resume 未接通（#100）、Skill 信号未接（#103）、一次性摘要未接（#104）、无法枚举工具子进程 pid */
const PI_CAPABILITIES: AdapterCapabilities = {
  approval: true,
  interrupt: true,
  resume: false,
  readHistory: true,
  skillSignal: false,
  adoptSession: true,
  runOnce: false,
  listChildPids: false,
  summarizeTitle: false,
};

/** 待决审批条目：内核审批基类 + 工具调用与放行回调（审批桥用） */
interface PiApproval extends KernelApproval {
  call: ToolCallRequest;
  resolve: (allowed: boolean) => void;
}

/** 会话状态：TurnState 回合字段（内核单源持有）+ Pi 会话专属字段 */
interface SessionState extends TurnState<PiApproval> {
  cwd: string;
  model: string;
  permMode: PermMode;
  /** Pi 会话句柄（adoptSession 登记的断开会话为 null） */
  pi: AgentSession | null;
  unsubscribe: () => void;
  /** 本会话的工具拦截点（记忆「总是允许」操作） */
  gate: ToolGate | null;
  /** 流式中的助手消息（一个 Pi assistant 消息 ↔ 一个 itemId / partId=text） */
  stream: { itemId: string; started: boolean } | null;
  /** 本回合的失败信息（助手消息 stopReason=error 的 errorMessage，或 prompt 被拒的原因） */
  failure: string | null;
  /** 被拦截点拦下的工具调用 id（tool_execution_end 映射为 denied） */
  blocked: Set<string>;
}

export interface PiAdapterOptions {
  /** 应用数据目录（userData）：Pi 会话历史与 Pi 专属目录的根 */
  dataDir: string;
  /** 模型网关 = 唯一 provider；缺省时拒绝创建 Pi 会话（不自动选默认模型、不回退到其它 provider） */
  gateway: PiGatewayConfig | null;
  /** 诊断日志（worker 形态经 {log} 上报 Main） */
  log?: (kind: LogKind, detail: string) => void;
  /** 档位判定策略（#102 的扩展入口）；缺省「每个工具调用都询问」 */
  policy?: ToolPolicy;
}

/** SDK 加载失败的日志 kind */
const LOAD_ERROR_KIND: LogKind = "init-error";

export class PiAdapter implements CliAdapter, CliDirectory {
  readonly capabilities = PI_CAPABILITIES;
  private readonly paths: PiPaths;
  private readonly kernel: TurnKernel<PiApproval>;
  private readonly sessions = new Map<string, SessionState>();
  private readonly handlers = new Set<(event: AdapterEvent) => void>();
  private sdk: PiSdk | null = null;
  private runtime: ModelRuntime | null = null;

  constructor(private readonly options: PiAdapterOptions) {
    this.paths = resolvePiPaths(options.dataDir);
    this.kernel = new TurnKernel<PiApproval>({
      broadcast: (ev) => {
        for (const h of this.handlers) h(ev);
      },
    });
  }

  /** 目录级句柄：Pi 是单一运行时，任何 cli 身份都落到自身目录面 */
  forCli(): CliDirectory {
    return this;
  }

  /** 模型目录：网关目录里资料齐全的模型（不标记默认项） */
  async listModels(_input: ListModelsInput): Promise<ModelEntry[]> {
    const gateway = this.requireGateway();
    const sdk = await this.loadSdk();
    void sdk;
    return toModelEntries(await fetchGatewayCatalog(gateway));
  }

  /** 斜杠命令目录（#103 Skill 接入前的占位：Pi 会话暂无命令源，恒空集） */
  async listCommands(_input: ListCommandsInput): Promise<CommandEntry[]> {
    return [];
  }

  async createSession(init: CreateSessionInput): Promise<CreateSessionResult> {
    const gateway = this.requireGateway();
    if (!init.model) {
      throw new AdapterError("E_INTERNAL", "Pi 会话必须显式选择模型（不会自动选择默认模型，也不回退到其它模型）");
    }
    const sdk = await this.loadSdk();
    const models = await this.refreshCatalog(sdk, gateway);
    if (!models.some((m) => m.id === init.model)) {
      throw new AdapterError("E_INTERNAL", `模型不可用：${init.model}（目录里没有这个完整 ID，或资料不足）`);
    }
    const piModel = this.runtime!.getModel(gateway.providerId, init.model);
    if (!piModel) throw new AdapterError("E_INTERNAL", `模型不可用：${init.model}`);
    const sessionId = `s-${globalThis.crypto.randomUUID().slice(0, 8)}`;
    const s: SessionState = {
      sessionId,
      cwd: init.cwd,
      model: init.model,
      permMode: init.permMode ?? "auto",
      pi: null,
      unsubscribe: () => {},
      gate: null,
      stream: null,
      failure: null,
      blocked: new Set(),
      seq: 0,
      log: [],
      queue: [],
      turnActive: false,
      interruptRequested: false,
      pendingApprovals: new Map(),
    };
    mkdirSync(this.paths.sessionsDir, { recursive: true });
    await this.openPiSession(s, sdk, piModel);
    this.sessions.set(sessionId, s);
    this.emit(s, { type: "session_status", status: "idle" });
    return { sessionId, nativeSessionId: s.pi!.sessionId, model: init.model };
  }

  async sendTurn(input: SendTurnInput): Promise<void> {
    const s = this.requireLive(input.sessionId);
    // 不变量 1：立即返回「已提交」，内容一律经事件流；不变量 6：忙态由内核排队，当前回合结束后续发
    if (this.kernel.enqueueIfBusy(s, input.text)) return;
    this.startTurn(s, input.text);
  }

  async interruptTurn(sessionId: string): Promise<void> {
    const s = this.requireLive(sessionId);
    // 不变量 6：幂等 —— 无活动回合 / 无待决审批时为 no-op；首次请求才真正取消
    if (!this.kernel.requestInterrupt(s)) return;
    if (s.pi) {
      await s.pi.abort(); // 等待 SDK 回到空闲（审批拦截点监听 abort 信号立即 settle，不会卡住）
      s.pi.clearQueue(); // SDK 的 abort 不清队列：残留的 steer/followUp 会在下一回合被投递
    }
    this.settle(s, "interrupted");
  }

  async resolveApproval(input: ResolveApprovalInput): Promise<void> {
    const s = this.requireSession(input.sessionId);
    // 非法时序：无待决审批或 requestId 不匹配（已决 / 已取消 / 已过期）→ 明确错误码，不放行
    const entry = s.pendingApprovals.get(input.requestId);
    if (!entry || entry.decided) throw new AdapterError("E_APPROVAL_EXPIRED", `审批请求不存在或已终结：${input.requestId}`);
    s.pendingApprovals.delete(input.requestId);
    if (input.decision === "deny") s.blocked.add(entry.itemId);
    else if (input.decision === "allow-always") s.gate?.alwaysAllowed.add(operationKey(entry.call)); // 有效范围 = 本会话的同一实际操作
    this.emit(s, { type: "session_status", status: "running" });
    entry.resolve(input.decision !== "deny");
  }

  /** 历史快照 = 本进程内的事件日志（与实时流同键同 seq，不变量 4）；跨重启的历史读回由 #100 接入 */
  async readHistory(sessionId: string): Promise<ChatEvent[]> {
    const s = this.requireSession(sessionId);
    return [...s.log];
  }

  /** 双视角转录（#104 的经验提取用）：#99 未接通，恒空 */
  async readTranscript(sessionId: string): Promise<TranscriptEvent[]> {
    this.requireSession(sessionId);
    return [];
  }

  /** 恢复（重启后续聊）：#100 接入，这里以明确错误占位，不假实现 */
  async resume(sessionId: string): Promise<void> {
    this.requireSession(sessionId);
    throw new AdapterError("E_INTERNAL", "Pi 会话的跨重启恢复尚未接通（历史已保存在应用目录，恢复入口由后续版本提供）");
  }

  /** 应用重启收养：登记断开会话（无 Pi 句柄；readHistory 为空日志，resume 见上） */
  async adoptSession(input: AdoptSessionInput): Promise<void> {
    if (this.sessions.has(input.sessionId)) throw new AdapterError("E_INTERNAL", `会话已存在：${input.sessionId}`);
    const s: SessionState = {
      sessionId: input.sessionId,
      cwd: input.cwd,
      model: input.model ?? "",
      permMode: input.permMode ?? "auto",
      pi: null,
      unsubscribe: () => {},
      gate: null,
      stream: null,
      failure: null,
      blocked: new Set(),
      seq: 0,
      log: [],
      queue: [],
      turnActive: false,
      interruptRequested: false,
      pendingApprovals: new Map(),
    };
    this.sessions.set(input.sessionId, s);
    this.emit(s, { type: "session_status", status: "disconnected" });
  }

  async dispose(input?: DisposeInput): Promise<void> {
    if (input?.sessionId) {
      this.closeSession(this.sessions.get(input.sessionId));
      return;
    }
    for (const s of this.sessions.values()) this.closeSession(s);
    this.sessions.clear();
  }

  /** 会话中途切换模型：重新拉目录确认该完整 ID 仍可用，再切 SDK 会话模型（下一轮生效；忙态由 main 侧校验拒绝） */
  async setModel(input: SetModelInput): Promise<{ model: string }> {
    const s = this.requireLive(input.sessionId);
    const gateway = this.requireGateway();
    const models = await this.refreshCatalog(await this.loadSdk(), gateway);
    if (!models.some((m) => m.id === input.model)) {
      throw new AdapterError("E_INTERNAL", `模型不可用：${input.model}（目录里没有这个完整 ID，或资料不足）`);
    }
    const piModel = this.runtime!.getModel(gateway.providerId, input.model);
    if (!piModel) throw new AdapterError("E_INTERNAL", `模型不可用：${input.model}`);
    await s.pi!.setModel(piModel);
    s.model = input.model;
    return { model: input.model };
  }

  /** 一次性标题摘要（#104 接入）：能力位为 false，这里恒 null 作防御兜底 */
  async summarizeTitle(_sessionId: string): Promise<string | null> {
    return null;
  }

  subscribe(handler: (event: AdapterEvent) => void): () => void {
    this.handlers.add(handler);
    return () => {
      this.handlers.delete(handler);
    };
  }

  /* ---------------- 内部：装配 ---------------- */

  private requireGateway(): PiGatewayConfig {
    if (!this.options.gateway) throw new AdapterError("E_INTERNAL", "Pi 运行时未配置模型网关，无法使用");
    return this.options.gateway;
  }

  /** 加载 SDK 并上报版本（打包产物能否载入 Pi 的可检索证据：日志 kind=pi-runtime，每个 Adapter 实例一次）；失败归一为 AdapterError */
  private async loadSdk(): Promise<PiSdk> {
    if (this.sdk) return this.sdk;
    try {
      this.sdk = await loadPiSdk();
      this.options.log?.("pi-runtime", `Pi SDK 已加载：${PI_SDK_PACKAGE}@${this.sdk.VERSION}（加载方式：Worker 内动态 import；Node ${process.versions.node}）`);
      return this.sdk;
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      this.options.log?.(LOAD_ERROR_KIND, `Pi SDK 加载失败（${PI_SDK_PACKAGE}）：${message}`);
      throw new AdapterError("E_INTERNAL", `Pi SDK 加载失败：${message}`);
    }
  }

  /** 拉目录 → 可用模型 → （重新）注册网关 provider（目录刷新后整体替换模型列表）；运行时按需创建 */
  private async refreshCatalog(sdk: PiSdk, gateway: PiGatewayConfig): Promise<PiChatModelConfig[]> {
    const catalog = await fetchGatewayCatalog(gateway);
    const models = catalog.flatMap((entry) => {
      const result = toPiModel(entry);
      return result.usable ? [result.model] : [];
    });
    if (!this.runtime) this.runtime = await createPiModelRuntime(sdk, gateway, models);
    else registerGatewayProvider(this.runtime, gateway, models);
    return models;
  }

  /** 建隔离的 Pi 会话：内存设置 + 限定资源加载器（内联工具拦截点）+ 专用会话目录 + 显式模型（不做初始回退） */
  private async openPiSession(s: SessionState, sdk: PiSdk, piModel: ReturnType<ModelRuntime["getModel"]> & object): Promise<void> {
    const settingsManager = createPiSettings(sdk);
    const gate = new ToolGate({
      policy: this.options.policy ?? createAskAlwaysPolicy(),
      bridge: { request: (call, signal) => this.requestApproval(s, call, signal) },
      getMode: () => s.permMode,
    });
    const resourceLoader = createPiResourceLoader(sdk, {
      cwd: s.cwd,
      agentDir: this.paths.agentDir,
      settingsManager,
      extensionFactories: [gate.extension()],
    });
    await resourceLoader.reload();
    const sessionManager = sdk.SessionManager.create(s.cwd, this.paths.sessionsDir, { id: toPiSessionId(s.sessionId) });
    const { session } = await sdk.createAgentSession({
      cwd: s.cwd,
      agentDir: this.paths.agentDir,
      model: piModel,
      modelRuntime: this.runtime!,
      settingsManager,
      resourceLoader,
      sessionManager,
      tools: PI_TOOL_NAMES,
    });
    await session.bindExtensions({ onError: (e) => this.options.log?.("pi-error", `Pi 扩展事件处理失败：${JSON.stringify(e)}`) });
    s.gate = gate;
    s.pi = session;
    s.unsubscribe = session.subscribe((ev) => this.onPiEvent(s, ev));
  }

  /** 审批桥：发 approval_requested + waiting，挂起直到 resolveApproval 或本轮取消 */
  private requestApproval(s: SessionState, call: ToolCallRequest, signal: AbortSignal | undefined): Promise<boolean> {
    return new Promise<boolean>((resolve) => {
      const entry: PiApproval = {
        requestId: call.toolCallId,
        itemId: call.toolCallId,
        decided: false,
        call,
        resolve: (allowed) => {
          entry.decided = true;
          resolve(allowed);
        },
      };
      s.pendingApprovals.set(call.toolCallId, entry);
      signal?.addEventListener("abort", () => s.pendingApprovals.delete(call.toolCallId), { once: true });
      this.emit(s, { type: "approval_requested", requestId: call.toolCallId, itemId: call.toolCallId, command: describeToolCall(call), suggestions: [] });
      this.emit(s, { type: "session_status", status: "waiting" });
    });
  }

  /* ---------------- 内部：回合与事件映射 ---------------- */

  private startTurn(s: SessionState, text: string): void {
    this.kernel.beginTurn(s);
    s.failure = null;
    this.emit(s, { type: "session_status", status: "running" });
    this.emit(s, { type: "turn_started", turnId: `t-${globalThis.crypto.randomUUID().slice(0, 8)}` });
    // prompt 在回合结束时 resolve；被 SDK 拒绝（模型 / 鉴权校验失败）时以明确失败收口，不重放
    void s.pi!.prompt(text).catch((err: unknown) => {
      s.failure = err instanceof Error ? err.message : String(err);
      this.settle(s, "failed");
    });
  }

  /** Pi 事件 → ChatEvent（经内核 emit：seq 单调、写日志、广播） */
  private onPiEvent(s: SessionState, ev: AgentSessionEvent): void {
    switch (ev.type) {
      case "message_start":
        if (ev.message.role === "assistant") s.stream = { itemId: `m-${globalThis.crypto.randomUUID().slice(0, 8)}`, started: false };
        return;
      case "message_update":
        // 只流出助手文本增量（thinking 增量不进时间线）；system / user / toolResult 消息不流式
        if (ev.message.role !== "assistant" || ev.assistantMessageEvent.type !== "text_delta" || !s.stream) return;
        s.stream.started = true;
        this.emit(s, { type: "message_delta", itemId: s.stream.itemId, partId: "text", delta: ev.assistantMessageEvent.delta });
        return;
      case "message_end":
        if (ev.message.role !== "assistant" || !s.stream) return;
        if (s.stream.started) this.emit(s, { type: "message_completed", itemId: s.stream.itemId, partId: "text" });
        if (ev.message.stopReason === "error") s.failure = ev.message.errorMessage ?? "模型请求失败";
        s.stream = null;
        return;
      case "tool_execution_start":
        this.emit(s, { type: "tool_started", itemId: ev.toolCallId, tool: ev.toolName, argsSummary: summarizeArgs(ev.args) });
        return;
      case "tool_execution_end": {
        const text = toolResultText(ev.result);
        const status = s.blocked.has(ev.toolCallId) ? "denied" : s.interruptRequested || text === PI_ABORTED_TOOL_TEXT ? "interrupted" : "completed";
        s.blocked.delete(ev.toolCallId);
        this.emit(s, { type: "tool_completed", itemId: ev.toolCallId, status, durationMs: Math.max(0, Math.round(ev.durationMs ?? 0)), output: text });
        return;
      }
      case "agent_settled":
        // 宿主判定「本轮彻底结束」的事件：取消 → interrupted；助手消息出错 → failed（不宣称 turn_completed）；否则 completed
        this.settle(s, ev.aborted ? "interrupted" : s.failure ? "failed" : "completed");
        return;
      default:
    }
  }

  /** 回合终态收口（幂等）：失败先发 session_error 再回空闲；流式中的助手消息补 message_completed；挂起审批由内核清空（迟到回复 → E_APPROVAL_EXPIRED） */
  private settle(s: SessionState, status: "completed" | "interrupted" | "failed"): void {
    if (!s.turnActive) return;
    if (status === "failed") {
      const message = s.failure ?? "模型请求失败";
      this.emit(s, { type: "session_error", code: classifyPiError(message), message });
    }
    this.kernel.finishTurn(s, status, {
      onResidue: () => {
        if (s.stream?.started) this.emit(s, { type: "message_completed", itemId: s.stream.itemId, partId: "text" });
        s.stream = null;
        s.blocked.clear();
      },
      sendQueuedTurn: (next) => this.startTurn(s, next),
    });
  }

  private closeSession(s: SessionState | undefined): void {
    if (!s) return;
    this.sessions.delete(s.sessionId);
    s.unsubscribe();
    s.pendingApprovals.clear();
    s.pi?.dispose();
  }

  private emit(s: SessionState, seed: ChatEventSeed): void {
    this.kernel.emit(s, seed);
  }

  private requireSession(sessionId: string): SessionState {
    const s = this.sessions.get(sessionId);
    if (!s) throw new AdapterError("E_SESSION_NOT_FOUND", `会话不存在：${sessionId}`);
    return s;
  }

  /** 活性查证：不存在 → E_SESSION_NOT_FOUND；已断开（adopt 的占位会话）→ E_INTERNAL */
  private requireLive(sessionId: string): SessionState {
    const s = this.requireSession(sessionId);
    if (!s.pi) throw new AdapterError("E_INTERNAL", "Pi 会话已断开（恢复尚未接通），请新建会话");
    return s;
  }
}

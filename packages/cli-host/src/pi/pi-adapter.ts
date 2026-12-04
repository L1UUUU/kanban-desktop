// 用途：Pi 运行时 Adapter（CliKind "pi"）—— 把 Kanban 统一的 CliAdapter / CliDirectory 契约落到内嵌的 Pi SDK：
// 会话 = Pi AgentSession（历史落 <dataDir>/pi-sessions，Pi 是唯一写者）；回合状态机 = TurnKernel；
// 工具单一拦截点 = ToolGate + threeModePolicy；模型来源 = PiGatewayConfig；一次性无工具调用 = OneShotCompleter；Skill 目录与可信观察见 skill-*。
import { mkdirSync } from "node:fs";
import type { AgentSession, AgentSessionEvent, DefaultResourceLoader, ModelRuntime, SessionManager } from "@earendil-works/pi-coding-agent";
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
  type SetPermModeInput,
} from "../adapter";
import {
  fetchGatewayCatalog,
  createPiModelRuntime,
  mapGatewayCatalog,
  registerGatewayProvider,
  toModelEntries,
  type PiGatewayConfig,
  type PiGatewaySource,
} from "./gateway-config";
import { requireUsableModel } from "./model-selection";
import { PI_SDK_PACKAGE, loadPiSdk, type PiSdk } from "./load-sdk";
import { PI_ABORTED_TOOL_TEXT, classifyPiError, describeToolCall, summarizeArgs, toolResultText } from "./pi-events";
import { submitPrompt } from "./prompt-acceptance";
import { resolvePiPaths, toPiSessionId, type PiPaths } from "./session-store";
import { loadPiHistory, type PiHistoryLoad } from "./session-history";
import { OneShotCompleter, settleOneShot, type OneShotCall, type OneShotOutcome } from "./one-shot-completion";
import { openPiSession, type PiModel } from "./session-runtime";
import { catalogFromSkills, listSkillEntries, toSkillCommandEntries, type SkillEntry } from "./skill-catalog";
import { orderedSkillRoots, resolveSkillDirs, type SkillDirs } from "./skill-dirs";
import { resolveSkillCommand, unreadableSkillFile } from "./skill-command";
import { emptySkillEvidence, noteLoadedSkill, settleSkillObservation, skillBlockText, type SkillTurnEvidence, type SkillTurnStatus } from "./skill-observation";
import { ToolGate, type ApprovalBridge, type ToolCallRequest } from "./tool-gate";
import { permissionKey, threeModePolicy, type ToolPolicyFactory, type ToolScope } from "./tool-policy";
import { DEFAULT_SUMMARIZE_TIMEOUT_MS, buildSummaryPrompt, buildSummaryTranscript, toTitleLine } from "../title-summarize";
import { KernelApproval, TurnKernel, type TurnState } from "../turn-kernel";

/** Pi 运行时能力面 */
const PI_CAPABILITIES: AdapterCapabilities = {
  approval: true,
  interrupt: true,
  resume: true,
  readHistory: true,
  skillSignal: true,
  adoptSession: true,
  summarizeTitle: true,
};

/** 待决审批条目：内核审批基类 + 工具调用与放行回调 */
interface PiApproval extends KernelApproval {
  call: ToolCallRequest;
  resolve: (allowed: boolean) => void;
}

/** 会话状态：TurnState 回合字段 + Pi 会话专属字段 */
interface SessionState extends TurnState<PiApproval> {
  cwd: string;
  /** 已登记的模型选择（完整 ID）；未登记为 null */
  model: string | null;
  permMode: PermMode;
  /** Pi 会话 id（= sessions.native_session_id；专用历史文件按它定位） */
  nativeSessionId: string | null;
  /** Pi 会话句柄（adoptSession 登记的断开会话为 null） */
  pi: AgentSession | null;
  /** 本会话的资源加载器（运行时展开 /skill:<name> 与系统提示可加载清单的同一份目录） */
  resourceLoader: DefaultResourceLoader | null;
  unsubscribe: () => void;
  /** 本会话的工具拦截点（记忆「总是允许」操作） */
  gate: ToolGate | null;
  /** 流式中的助手消息（一个 Pi assistant 消息 ↔ 一个 itemId / partId=text） */
  stream: { itemId: string; started: boolean } | null;
  /** 本回合的失败信息 */
  failure: string | null;
  /** 被拦截点拦下的工具调用 id（tool_execution_end 映射为 denied） */
  blocked: Set<string>;
  /** 会话的 Skill 根（项目各级 + 用户级） */
  skillDirs: SkillDirs;
  /** 本会话当前加载的 Skill 目录表（发送时刻刷新，与菜单同源） */
  skills: SkillEntry[];
  /** 本回合的 Skill 证据（每回合开启时复位） */
  skill: SkillTurnEvidence;
}

export interface PiAdapterOptions {
  /** 应用数据目录（userData）：Pi 会话历史与 Pi 专属目录的根 */
  dataDir: string;
  /** 模型网关 = 唯一 provider（发现源或固定配置）；null 时拒绝创建会话 */
  gateway: PiGatewaySource | PiGatewayConfig | null;
  /** 用户级 Skill 目录的定位 home（<home>/.agents/skills）；缺省不加载用户级 */
  homeDir?: string;
  /** 诊断日志（worker 形态经 {log} 上报 Main） */
  log?: (kind: LogKind, detail: string) => void;
  /** 三档策略工厂：按会话范围构造判定策略；缺省 threeModePolicy */
  policy?: ToolPolicyFactory;
}

const LOAD_ERROR_KIND: LogKind = "init-error";

const GATEWAY_SOURCE_LABEL: Record<NonNullable<PiGatewayConfig["source"]> | "fixed", string> = {
  "test-env": "测试 env",
  "gateway-json": "gateway.json",
  default: "配置的默认地址",
  fixed: "固定配置",
};

/** 构造一条初始 SessionState（新建与收养共用，避免 20+ 字段两处手写漂移） */
function createSessionState(fields: {
  sessionId: string;
  cwd: string;
  model: string | null;
  permMode: PermMode;
  nativeSessionId: string | null;
}): SessionState {
  return {
    ...fields,
    pi: null,
    resourceLoader: null,
    unsubscribe: () => {},
    gate: null,
    stream: null,
    failure: null,
    blocked: new Set(),
    skillDirs: { project: [], user: null },
    skills: [],
    skill: emptySkillEvidence(),
    seq: 0,
    log: [],
    queue: [],
    turnActive: false,
    interruptRequested: false,
    pendingApprovals: new Map(),
  };
}

export class PiAdapter implements CliAdapter, CliDirectory {
  readonly capabilities = PI_CAPABILITIES;
  private readonly paths: PiPaths;
  private readonly kernel: TurnKernel<PiApproval>;
  private readonly sessions = new Map<string, SessionState>();
  private readonly handlers = new Set<(event: AdapterEvent) => void>();
  private sdk: PiSdk | null = null;
  private runtime: ModelRuntime | null = null;
  /** 上次采用的网关（地址或来源变化时记一条日志） */
  private lastGateway: PiGatewayConfig | null = null;
  /** 一次性无工具模型调用：标题摘要与需求经验提取共用同一网关与模型运行时 */
  private readonly oneShot = new OneShotCompleter(
    {
      prepare: async () => {
        const gateway = await this.resolveGateway();
        const entries = await this.refreshCatalog(await this.loadSdk(), gateway);
        return { gateway, runtime: this.runtime!, catalog: entries };
      },
    },
    (kind, detail) => this.options.log?.(kind, detail),
  );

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

  /** 模型目录：网关目录里的全部条目（含资料不足 / 路由组等不可用条目与原因） */
  async listModels(_input: ListModelsInput): Promise<ModelEntry[]> {
    const gateway = await this.resolveGateway();
    await this.loadSdk();
    return toModelEntries(await fetchGatewayCatalog(gateway));
  }

  /** 斜杠命令目录：项目各级 .agents/skills + 用户级目录（与运行时解析同源） */
  async listCommands(input: ListCommandsInput): Promise<CommandEntry[]> {
    const dirs = resolveSkillDirs(input.cwd, this.options.homeDir ?? null);
    if (orderedSkillRoots(dirs).length === 0) return [];
    return toSkillCommandEntries(listSkillEntries(await this.loadSdk(), dirs));
  }

  /** 创建 Pi 会话：必须显式选择可用完整模型 ID；创建阶段零事件（登记先于一切，ID01） */
  async createSession(init: CreateSessionInput): Promise<CreateSessionResult> {
    const gateway = await this.resolveGateway();
    if (!init.model) {
      throw new AdapterError("E_INTERNAL", "Pi 会话必须显式选择模型（不会自动选择默认模型，也不回退到其它模型）");
    }
    const { sdk, piModel } = await this.resolveUsableModel(init.model, undefined, gateway);
    const sessionId = `s-${globalThis.crypto.randomUUID().slice(0, 8)}`;
    const s = createSessionState({
      sessionId,
      cwd: init.cwd,
      model: init.model,
      permMode: init.permMode ?? "auto",
      nativeSessionId: toPiSessionId(sessionId),
    });
    mkdirSync(this.paths.sessionsDir, { recursive: true });
    await this.attachPiSession(s, sdk, piModel, sdk.SessionManager.create(s.cwd, this.paths.sessionsDir, { id: s.nativeSessionId! }));
    this.sessions.set(sessionId, s);
    return { sessionId, nativeSessionId: s.nativeSessionId, model: init.model };
  }

  /** 发送一轮消息：忙态入队，空闲态经 prompt-acceptance 等运行时接受且用户消息落盘后返回 */
  async sendTurn(input: SendTurnInput): Promise<void> {
    const s = this.requireLive(input.sessionId);
    if (this.kernel.enqueueIfBusy(s, input.text)) return;
    await this.startTurn(s, input.text);
  }

  /** 中断当前回合（幂等）：abort 后清 SDK 队列，以 interrupted 收口 */
  async interruptTurn(sessionId: string): Promise<void> {
    const s = this.requireLive(sessionId);
    if (!this.kernel.requestInterrupt(s)) return;
    if (s.pi) {
      await s.pi.abort(); // 等待 SDK 回到空闲（审批拦截点监听 abort 信号立即 settle）
      s.pi.clearQueue(); // SDK 的 abort 不清队列：避免残留的 steer/followUp 在下一回合被投递
    }
    this.settle(s, "interrupted");
  }

  /** 会话级权限档位变更（US07）：下一次工具调用即读到；断开会话亦可切档 */
  async setPermMode(input: SetPermModeInput): Promise<void> {
    this.requireSession(input.sessionId).permMode = input.permMode;
  }

  /** 审批决策：按 requestId 结算待决审批，allow-always 记住本会话同目标操作 */
  async resolveApproval(input: ResolveApprovalInput): Promise<void> {
    const s = this.requireSession(input.sessionId);
    const entry = s.pendingApprovals.get(input.requestId);
    if (!entry || entry.decided) throw new AdapterError("E_APPROVAL_EXPIRED", `审批请求不存在或已终结：${input.requestId}`);
    s.pendingApprovals.delete(input.requestId);
    if (input.decision === "deny") s.blocked.add(entry.itemId);
    else if (input.decision === "allow-always") s.gate?.remember(entry.call);
    this.emit(s, { type: "session_status", status: "running" });
    entry.resolve(input.decision !== "deny");
  }

  /** 历史快照：在线会话返回内存事件日志；断开会话按已登记身份只读读回专用历史（不启动 Agent、不写历史） */
  async readHistory(sessionId: string): Promise<ChatEvent[]> {
    const s = this.requireSession(sessionId);
    if (s.pi) return [...s.log];
    const { load } = await this.loadSessionHistory(s);
    if (!load.ok) throw new AdapterError("E_INTERNAL", load.message);
    return load.history.events;
  }

  /** 双视角转录（经验提取的数据源）：只读自专用历史文件；无文件返回空数组，损坏/不支持明确拒绝 */
  async readTranscript(sessionId: string): Promise<TranscriptEvent[]> {
    const { load } = await this.loadSessionHistory(this.requireSession(sessionId));
    if (load.ok) return load.history.transcript;
    if (load.reason === "not-found") return [];
    throw new AdapterError("E_INTERNAL", load.message);
  }

  /** 恢复会话（US09）：在线会话复位回空闲；断开会话校验目录并续接同一历史文件（不发消息、不重做工具） */
  async resume(sessionId: string): Promise<void> {
    const s = this.requireSession(sessionId);
    if (s.pi) {
      this.kernel.resetForResume(s);
      this.emit(s, { type: "session_status", status: "idle" });
      return;
    }
    const { sdk, load } = await this.loadSessionHistory(s);
    if (!load.ok) throw new AdapterError("E_INTERNAL", `无法恢复会话：${load.message}`);
    const model = s.model ?? load.history.model;
    if (!model) throw new AdapterError("E_INTERNAL", "无法恢复会话：没有已登记的模型选择，会话历史里也没有记录");
    const { piModel } = await this.resolveUsableModel(model, "无法恢复会话", undefined, sdk);
    // 续接既有会话文件；只读投影作为事件日志前缀，此后的实时事件与快照同键、seq 续接
    await this.attachPiSession(s, sdk, piModel, sdk.SessionManager.open(load.path, this.paths.sessionsDir, s.cwd));
    s.model = model;
    s.log = load.history.events;
    s.seq = load.history.events.at(-1)?.seq ?? 0;
    this.emit(s, { type: "session_status", status: "idle" });
  }

  /** 应用重启 / Worker 失联后收养：登记断开会话（无 Pi 句柄、不发模型请求、不重发消息） */
  async adoptSession(input: AdoptSessionInput): Promise<void> {
    if (this.sessions.has(input.sessionId)) throw new AdapterError("E_INTERNAL", `会话已存在：${input.sessionId}`);
    const s = createSessionState({
      sessionId: input.sessionId,
      cwd: input.cwd,
      model: input.model ?? null,
      permMode: input.permMode ?? "auto",
      nativeSessionId: input.nativeSessionId || null,
    });
    this.sessions.set(input.sessionId, s);
    this.emit(s, { type: "session_status", status: "disconnected" });
  }

  /** 释放单会话或全部会话并取消在途一次性调用 */
  async dispose(input?: DisposeInput): Promise<void> {
    if (input?.sessionId) {
      this.closeSession(this.sessions.get(input.sessionId));
      return;
    }
    for (const s of this.sessions.values()) this.closeSession(s);
    this.sessions.clear();
    this.oneShot.cancelAll();
  }

  /** 切换会话模型：校验目录可用后再切 SDK 模型（下一轮生效）；断开会话只登记选择，恢复时生效 */
  async setModel(input: SetModelInput): Promise<{ model: string }> {
    const s = this.requireSession(input.sessionId);
    const { piModel } = await this.resolveUsableModel(input.model);
    if (s.pi) await s.pi.setModel(piModel);
    s.model = input.model;
    return { model: input.model };
  }

  /** 一次性标题摘要（ADR 0003 决策 3）：素材取自只读历史转录，模型用该会话自己的已选完整 ID（不换模型） */
  async summarizeTitle(sessionId: string): Promise<string | null> {
    const s = this.requireSession(sessionId);
    const { load } = await this.loadSessionHistory(s);
    if (!load.ok && load.reason !== "not-found") throw new AdapterError("E_INTERNAL", load.message);
    const transcript = load.ok ? load.history.transcript : [];
    if (!buildSummaryTranscript(transcript)) return null;
    const model = s.model ?? (load.ok ? load.history.model : null);
    if (!model) throw new AdapterError("E_INTERNAL", `无法生成会话标题：会话 ${sessionId} 没有已登记的模型选择，会话历史里也没有记录`);
    const raw = await this.oneShot.complete({
      callId: `title:${sessionId}`,
      model,
      messages: [{ role: "user", content: buildSummaryPrompt(transcript) }],
      timeoutMs: DEFAULT_SUMMARIZE_TIMEOUT_MS,
    });
    return toTitleLine(raw) || null;
  }

  /** 目录级一次性无工具模型调用（需求经验提取生成桥） */
  async completeOnce(input: OneShotCall): Promise<OneShotOutcome> {
    return settleOneShot(() => this.oneShot.complete(input));
  }

  /** 取消进行中的一次性调用（未在执行则 no-op） */
  async cancelCompleteOnce(callId: string): Promise<void> {
    this.oneShot.cancel(callId);
  }

  subscribe(handler: (event: AdapterEvent) => void): () => void {
    this.handlers.add(handler);
    return () => {
      this.handlers.delete(handler);
    };
  }

  /* ---------------- 内部：装配 ---------------- */

  /** 发现并校验网关；地址变化与失败各记日志（只记地址，不记配置内容） */
  private async resolveGateway(): Promise<PiGatewayConfig> {
    const source = this.options.gateway;
    if (!source) throw new AdapterError("E_INTERNAL", "Pi 运行时未配置模型网关，无法使用");
    try {
      const config = "resolve" in source ? await source.resolve() : source;
      if (config.baseUrl !== this.lastGateway?.baseUrl || config.source !== this.lastGateway?.source) {
        this.lastGateway = config;
        this.options.log?.("pi-runtime", `Magpie 网关：${config.baseUrl}（来源：${GATEWAY_SOURCE_LABEL[config.source ?? "fixed"]}）`);
      }
      return config;
    } catch (err) {
      this.options.log?.("pi-error", `Magpie 网关不可用：${err instanceof Error ? err.message : String(err)}`);
      throw err;
    }
  }

  /** 加载 SDK 并上报版本（每个 Adapter 实例一次）；失败归一为 AdapterError */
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

  /** 拉目录并把可用模型注册进网关 provider；返回含不可用条目的统一目录供校验 */
  private async refreshCatalog(sdk: PiSdk, gateway: PiGatewayConfig): Promise<ModelEntry[]> {
    const { entries, models } = mapGatewayCatalog(await fetchGatewayCatalog(gateway));
    if (!this.runtime) this.runtime = await createPiModelRuntime(sdk, gateway, models);
    else registerGatewayProvider(this.runtime, gateway, models);
    return entries;
  }

  /** 刷目录、校验模型可用性并取出 PiModel（createSession / resume / setModel 共用） */
  private async resolveUsableModel(
    modelId: string,
    context?: string,
    existingGateway?: PiGatewayConfig,
    existingSdk?: PiSdk,
  ): Promise<{ sdk: PiSdk; piModel: PiModel }> {
    const gateway = existingGateway ?? (await this.resolveGateway());
    const sdk = existingSdk ?? (await this.loadSdk());
    requireUsableModel(await this.refreshCatalog(sdk, gateway), modelId, context);
    const piModel = this.runtime!.getModel(gateway.providerId, modelId);
    if (!piModel) throw new AdapterError("E_INTERNAL", context ? `${context}，模型不可用：${modelId}` : `模型不可用：${modelId}`);
    return { sdk, piModel };
  }

  /** 按已登记的 nativeSessionId 只读加载专用会话历史 */
  private async loadSessionHistory(s: SessionState): Promise<{ sdk: PiSdk; load: PiHistoryLoad }> {
    const sdk = await this.loadSdk();
    return { sdk, load: loadPiHistory(sdk, this.paths.sessionsDir, s.sessionId, s.nativeSessionId ?? "") };
  }

  /** 把装配好的 Pi 会话接到 SessionState 上（新建与续接共用），延迟读取当前已加载 Skill 目录作为自动档范围 */
  private async attachPiSession(s: SessionState, sdk: PiSdk, piModel: PiModel, sessionManager: SessionManager): Promise<void> {
    const bridge: ApprovalBridge = { request: (call, signal) => this.requestApproval(s, call, signal) };
    const resolveRoots = (): readonly string[] => {
      s.skillDirs = resolveSkillDirs(s.cwd, this.options.homeDir ?? null);
      return orderedSkillRoots(s.skillDirs).map((r) => r.dir);
    };
    const policyFactory = this.options.policy ?? threeModePolicy;
    const currentScope = (): ToolScope => ({ cwd: s.cwd, skillDirs: s.skills.map((e) => e.baseDir) });
    const handle = await openPiSession(sdk, {
      cwd: s.cwd,
      agentDir: this.paths.agentDir,
      model: piModel,
      modelRuntime: this.runtime!,
      sessionManager,
      getMode: () => s.permMode,
      policy: { decide: (call, mode) => policyFactory(currentScope()).decide(call, mode) },
      keyOf: (call) => permissionKey(call, currentScope()),
      bridge,
      skillDirs: resolveRoots,
      ...(this.options.log ? { log: this.options.log } : {}),
    });
    s.gate = handle.gate;
    s.pi = handle.session;
    s.resourceLoader = handle.resourceLoader;
    s.skills = this.skillCatalogOf(s);
    s.unsubscribe = handle.session.subscribe((ev) => this.onPiEvent(s, ev));
  }

  /** 刷新本会话的 Skill 目录到发送时刻的磁盘（ID04：经 session.reload() 同步刷新资源加载器与 s.skills，ToolGate 实例保持有效） */
  private async refreshSkills(s: SessionState): Promise<void> {
    await s.pi!.reload();
    s.skills = this.skillCatalogOf(s);
  }

  /** 宿主可信目录表：取自资源加载器当前加载的 Skill（与运行时展开同一份） */
  private skillCatalogOf(s: SessionState): SkillEntry[] {
    return s.resourceLoader ? catalogFromSkills(s.resourceLoader.getSkills().skills, s.skillDirs) : [];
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

  /** 开启回合：刷新 Skill 目录 → 解析首词 → 等运行时接受并落盘用户消息；接受前被拒立即失败收口并抛 AdapterError */
  private async startTurn(s: SessionState, text: string): Promise<void> {
    this.kernel.beginTurn(s);
    s.failure = null;
    await this.refreshSkills(s);
    // ① 匹配：本回合的 Skill 证据从这里开始记
    const invocation = resolveSkillCommand(text, s.skills);
    s.skill = { ...emptySkillEvidence(), match: invocation?.skill ?? null };
    this.emit(s, { type: "session_status", status: "running" });
    s.skill.turnId = `t-${globalThis.crypto.randomUUID().slice(0, 8)}`;
    this.emit(s, { type: "turn_started", turnId: s.skill.turnId });
    const unreadable = invocation ? unreadableSkillFile(invocation.skill) : null;
    if (unreadable) this.failTurn(s, unreadable);
    const outcome = await submitPrompt(s.pi!, invocation?.command ?? text);
    if (!outcome.accepted) this.failTurn(s, outcome.reason);
  }

  /** 回合在被接受前失败的统一收口 */
  private failTurn(s: SessionState, reason: string): never {
    s.failure = reason;
    this.settle(s, "failed");
    throw new AdapterError("E_INTERNAL", reason);
  }

  /** Pi 事件 → ChatEvent（经内核 emit：seq 单调、写日志、广播） */
  private onPiEvent(s: SessionState, ev: AgentSessionEvent): void {
    switch (ev.type) {
      case "message_start":
        if (ev.message.role === "assistant") s.stream = { itemId: `m-${globalThis.crypto.randomUUID().slice(0, 8)}`, started: false };
        return;
      case "message_update":
        if (ev.message.role !== "assistant" || ev.assistantMessageEvent.type !== "text_delta" || !s.stream) return;
        s.stream.started = true;
        this.emit(s, { type: "message_delta", itemId: s.stream.itemId, partId: "text", delta: ev.assistantMessageEvent.delta });
        return;
      case "message_end":
        if (ev.message.role === "user") {
          // ② 加载成功：运行时接受的 user 消息 = Pi 展开的 skill 块，且与本回合命中的目录条目一致
          noteLoadedSkill(s.skill, skillBlockText(ev.message.content), new Date(ev.message.timestamp).toISOString(), this.sdk!.parseSkillBlock);
          return;
        }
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
      case "agent_settled": {
        const status: SkillTurnStatus = ev.aborted ? "interrupted" : s.failure ? "failed" : "completed";
        // ③ 回合接受：完成态且 ① ② 已成立 → 发可信观察（先于 turn_completed：Main 先落证据、看板先建卡）
        this.emitSkillObservation(s, status);
        this.settle(s, status);
        return;
      }
      default:
    }
  }

  /** 回合收口前的可信 Skill 观察：完成态且证据齐全才直发一条 verified（不进 ChatEvent 日志、无 seq） */
  private emitSkillObservation(s: SessionState, status: SkillTurnStatus): void {
    if (!s.turnActive) return;
    const observation = settleSkillObservation(s.skill, { sessionId: s.sessionId, status, receivedAt: new Date().toISOString() });
    if (observation) for (const h of this.handlers) h(observation);
  }

  /** 回合终态收口（幂等）：失败先发 session_error 再回空闲；残留流式文本补完成；挂起审批清空 */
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
      sendQueuedTurn: (next) => {
        void this.startTurn(s, next).catch(() => undefined);
      },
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

  private requireLive(sessionId: string): SessionState {
    const s = this.requireSession(sessionId);
    if (!s.pi) throw new AdapterError("E_INTERNAL", "Pi 会话已断开，请先恢复会话再发送");
    return s;
  }
}

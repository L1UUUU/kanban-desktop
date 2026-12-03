// 用途：Pi 运行时 Adapter（#99 隔离入口，CliKind "pi"）—— 把 Kanban 统一的 CliAdapter / CliDirectory 契约落到内嵌的 Pi SDK：
// 会话 = 一个 Pi AgentSession（历史落 Kanban 自有目录 <dataDir>/pi-sessions，Pi 是唯一写者）；回合状态机 = TurnKernel（kernel.emit 是 ChatEvent 唯一出口）；
// 工具执行前的单一拦截点 = ToolGate（经资源加载器的内联扩展挂到 SDK 的 tool_call）；模型来源 = PiGatewayConfig（唯一 provider）。
// 会话身份 / 历史 / 恢复（#100，ID01）：创建阶段不发事件（登记先于一切）；sendTurn 返回 = 运行时已接受且用户消息已落盘（prompt-acceptance）；
// 断开会话的历史按已登记的 Pi 会话 id 只读读回（session-history），resume 续接同一会话文件（session-runtime）。
// 模型目录（#101，US04 / US05）：网关经发现与身份校验得到（gateway-discovery）；目录含不可用条目（资料不足 / 路由组），选择必须是目录里的可用完整 ID
//（model-selection）——已移除 / 资料不足 / 路由组各自明确拒绝，不换模型、不回退；断开的会话可以重选模型，恢复时用新的选择。
// 一次性无工具模型调用（#104，ID06）：标题摘要与需求经验提取共用 OneShotCompleter——与聊天同一网关配置对象与模型运行时，
// 所选模型不可用即以明确原因失败、不换模型；不启动任何 CLI 进程（需求经验提取经目录级命令 completeOnce / cancelCompleteOnce 供 Main 调用）。
// Skill 目录与运行时确认的 Skill 调用见 #103（skill-* 模块）；工具三档判定见 #102（tool-policy）。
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
import { loadPiHistory } from "./session-history";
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

/** 能力面：Skill 信号自 #103 起接通（运行时确认的 Skill 调用 → 可信观察）、一次性摘要自 #104 起接通（一次性无工具模型调用）；resume / readHistory 自 #100 起接通 */
const PI_CAPABILITIES: AdapterCapabilities = {
  approval: true,
  interrupt: true,
  resume: true,
  readHistory: true,
  skillSignal: true,
  adoptSession: true,
  summarizeTitle: true,
};

/** 待决审批条目：内核审批基类 + 工具调用与放行回调（审批桥用） */
interface PiApproval extends KernelApproval {
  call: ToolCallRequest;
  resolve: (allowed: boolean) => void;
}

/** 会话状态：TurnState 回合字段（内核单源持有）+ Pi 会话专属字段 */
interface SessionState extends TurnState<PiApproval> {
  cwd: string;
  /** 已登记的模型选择（完整 ID）；未登记为 null（断开会话恢复时取会话文件记录的最后一次选择） */
  model: string | null;
  permMode: PermMode;
  /** Pi 会话 id（= sessions.native_session_id；专用历史文件按它定位） */
  nativeSessionId: string | null;
  /** Pi 会话句柄（adoptSession 登记的断开会话为 null） */
  pi: AgentSession | null;
  /** 本会话的资源加载器（其 getSkills() 是运行时展开 /skill:<name> 与系统提示可加载清单的同一份目录；断开会话为 null） */
  resourceLoader: DefaultResourceLoader | null;
  unsubscribe: () => void;
  /** 本会话的工具拦截点（记忆「总是允许」操作） */
  gate: ToolGate | null;
  /** 流式中的助手消息（一个 Pi assistant 消息 ↔ 一个 itemId / partId=text） */
  stream: { itemId: string; started: boolean } | null;
  /** 本回合的失败信息（助手消息 stopReason=error 的 errorMessage，或 prompt 被拒的原因） */
  failure: string | null;
  /** 被拦截点拦下的工具调用 id（tool_execution_end 映射为 denied） */
  blocked: Set<string>;
  /** 会话的 Skill 根（项目各级 + 用户级；#103） */
  skillDirs: SkillDirs;
  /** 本会话运行时实际加载的 Skill（与资源加载器同一份；首词解析与可信观察的「匹配」依据） */
  skills: SkillEntry[];
  /** 本回合的 Skill 证据（匹配 / 加载成功 / 回合接受；每回合开启时复位） */
  skill: SkillTurnEvidence;
}

export interface PiAdapterOptions {
  /** 应用数据目录（userData）：Pi 会话历史与 Pi 专属目录的根 */
  dataDir: string;
  /**
   * 模型网关 = 唯一 provider：发现流程（gateway-discovery，#101）或固定的配置对象（测试 / 既有接线用例）；
   * 缺省（null）时拒绝创建 Pi 会话（不自动选默认模型、不回退到其它 provider）
   */
  gateway: PiGatewaySource | PiGatewayConfig | null;
  /** 用户级 Skill 目录的定位 home（<home>/.agents/skills，#103 / US10）；缺省不加载用户级（测试隔离），生产装配经 skillHomeFromEnv 给定 */
  homeDir?: string;
  /** 诊断日志（worker 形态经 {log} 上报 Main） */
  log?: (kind: LogKind, detail: string) => void;
  /** 三档策略工厂（#102）：按会话范围（工作目录 + 已加载 Skill 目录）构造判定策略；缺省三档策略，测试可注入固定判定 */
  policy?: ToolPolicyFactory;
}

/** SDK 加载失败的日志 kind */
const LOAD_ERROR_KIND: LogKind = "init-error";

/** 网关地址来源的日志用词 */
const GATEWAY_SOURCE_LABEL: Record<NonNullable<PiGatewayConfig["source"]> | "fixed", string> = {
  "test-env": "测试 env",
  "gateway-json": "gateway.json",
  default: "配置的默认地址",
  fixed: "固定配置",
};

export class PiAdapter implements CliAdapter, CliDirectory {
  readonly capabilities = PI_CAPABILITIES;
  private readonly paths: PiPaths;
  private readonly kernel: TurnKernel<PiApproval>;
  private readonly sessions = new Map<string, SessionState>();
  private readonly handlers = new Set<(event: AdapterEvent) => void>();
  private sdk: PiSdk | null = null;
  private runtime: ModelRuntime | null = null;
  /** 上次采用的网关（地址或来源变化时记一条日志，便于定位连到了哪里） */
  private lastGateway: PiGatewayConfig | null = null;
  /** 一次性无工具模型调用（#104）：标题摘要与需求经验提取的生成来源，与聊天共用同一网关配置对象与模型运行时 */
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

  /** 模型目录：网关目录里的全部条目（可用的 + 资料不足 / 路由组等不可用条目，带原因；不标记默认项） */
  async listModels(_input: ListModelsInput): Promise<ModelEntry[]> {
    const gateway = await this.resolveGateway();
    const sdk = await this.loadSdk();
    void sdk;
    return toModelEntries(await fetchGatewayCatalog(gateway));
  }

  /** 斜杠命令目录（#103）：会话实际工作目录的项目各级 .agents/skills + 用户级目录（同一组目录也是会话运行时解析 Skill 命令的来源）；没有 Skill 目录时为空集 */
  async listCommands(input: ListCommandsInput): Promise<CommandEntry[]> {
    const dirs = resolveSkillDirs(input.cwd, this.options.homeDir ?? null);
    if (orderedSkillRoots(dirs).length === 0) return [];
    return toSkillCommandEntries(listSkillEntries(await this.loadSdk(), dirs));
  }

  async createSession(init: CreateSessionInput): Promise<CreateSessionResult> {
    const gateway = await this.resolveGateway();
    if (!init.model) {
      throw new AdapterError("E_INTERNAL", "Pi 会话必须显式选择模型（不会自动选择默认模型，也不回退到其它模型）");
    }
    const sdk = await this.loadSdk();
    requireUsableModel(await this.refreshCatalog(sdk, gateway), init.model);
    const piModel = this.runtime!.getModel(gateway.providerId, init.model);
    if (!piModel) throw new AdapterError("E_INTERNAL", `模型不可用：${init.model}`);
    const sessionId = `s-${globalThis.crypto.randomUUID().slice(0, 8)}`;
    const s: SessionState = {
      sessionId,
      cwd: init.cwd,
      model: init.model,
      permMode: init.permMode ?? "auto",
      nativeSessionId: toPiSessionId(sessionId),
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
    mkdirSync(this.paths.sessionsDir, { recursive: true });
    // 新建：会话管理器指定 Pi 会话 id（= nativeSessionId），历史文件由 Pi 在首条消息落盘时创建
    await this.attachPiSession(s, sdk, piModel, sdk.SessionManager.create(s.cwd, this.paths.sessionsDir, { id: s.nativeSessionId! }));
    this.sessions.set(sessionId, s);
    // 登记先于一切（ID01）：创建阶段不发任何事件——会话行由应用生命周期登记后才对外生效，第一条事件来自登记后的发送
    return { sessionId, nativeSessionId: s.nativeSessionId, model: init.model };
  }

  async sendTurn(input: SendTurnInput): Promise<void> {
    const s = this.requireLive(input.sessionId);
    // 不变量 1：只表达「已提交」（= 运行时已接受且用户消息已落盘，判定点见 prompt-acceptance），内容一律经事件流；不变量 6：忙态由内核排队，当前回合结束后续发
    if (this.kernel.enqueueIfBusy(s, input.text)) return;
    await this.startTurn(s, input.text);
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

  /** 会话级权限档位变更（#102 / US07）：只改本会话的档位，工具拦截点在下一次调用时读到——断开（收养）的会话同样可切，恢复后按新档位判定 */
  async setPermMode(input: SetPermModeInput): Promise<void> {
    this.requireSession(input.sessionId).permMode = input.permMode;
  }

  async resolveApproval(input: ResolveApprovalInput): Promise<void> {
    const s = this.requireSession(input.sessionId);
    // 非法时序：无待决审批或 requestId 不匹配（已决 / 已取消 / 已过期）→ 明确错误码，不放行
    const entry = s.pendingApprovals.get(input.requestId);
    if (!entry || entry.decided) throw new AdapterError("E_APPROVAL_EXPIRED", `审批请求不存在或已终结：${input.requestId}`);
    s.pendingApprovals.delete(input.requestId);
    if (input.decision === "deny") s.blocked.add(entry.itemId);
    else if (input.decision === "allow-always") s.gate?.remember(entry.call); // 有效范围 = 本会话的同一实际操作（工具名 + 规范化后的目标）
    this.emit(s, { type: "session_status", status: "running" });
    entry.resolve(input.decision !== "deny");
  }

  /**
   * 历史快照：在线会话 = 本进程内的事件日志（与实时流同键同 seq，不变量 4）；
   * 断开会话（重启收养 / Worker 失联后重新收养）= 按已登记身份（Pi 会话 id）只读读回专用历史（session-history），
   * 不启动 Agent、不调模型、不写历史；读不到按具体原因拒绝，不返回空历史冒充。
   */
  async readHistory(sessionId: string): Promise<ChatEvent[]> {
    const s = this.requireSession(sessionId);
    if (s.pi) return [...s.log];
    const load = loadPiHistory(await this.loadSdk(), this.paths.sessionsDir, s.sessionId, s.nativeSessionId ?? "");
    if (!load.ok) throw new AdapterError("E_INTERNAL", load.message);
    return load.history.events;
  }

  /**
   * 双视角转录（经验提取的数据源）：同样只读自已保存的会话文件（在线会话也是——用户消息只落在历史里）。
   * 尚无历史文件返回空数组（没保存过对话的诚实结果）；文件损坏 / 版本不支持明确拒绝，不冒充完整。
   */
  async readTranscript(sessionId: string): Promise<TranscriptEvent[]> {
    const s = this.requireSession(sessionId);
    const load = loadPiHistory(await this.loadSdk(), this.paths.sessionsDir, s.sessionId, s.nativeSessionId ?? "");
    if (load.ok) return load.history.transcript;
    if (load.reason === "not-found") return [];
    throw new AdapterError("E_INTERNAL", load.message);
  }

  /**
   * 恢复（US09：模型可用后从这条 Kanban 会话继续）。在线会话只复位回空闲；断开会话按已登记身份读回历史，
   * 以会话里记录的模型（或已登记的选择）续接同一会话文件——Pi 继续作为唯一写者往后追加。恢复本身不发任何消息、不重做任何工具动作
   *（SDK 对没有结果的工具调用只在下一次请求里补「No result provided」，不重新执行）；网关不可用 / 模型已不可用 / 历史读不回 → 明确拒绝。
   */
  async resume(sessionId: string): Promise<void> {
    const s = this.requireSession(sessionId);
    if (s.pi) {
      this.kernel.resetForResume(s);
      this.emit(s, { type: "session_status", status: "idle" });
      return;
    }
    const sdk = await this.loadSdk();
    const load = loadPiHistory(sdk, this.paths.sessionsDir, s.sessionId, s.nativeSessionId ?? "");
    if (!load.ok) throw new AdapterError("E_INTERNAL", `无法恢复会话：${load.message}`);
    const model = s.model ?? load.history.model;
    if (!model) throw new AdapterError("E_INTERNAL", "无法恢复会话：没有已登记的模型选择，会话历史里也没有记录");
    const gateway = await this.resolveGateway();
    requireUsableModel(await this.refreshCatalog(sdk, gateway), model, "无法恢复会话");
    const piModel = this.runtime!.getModel(gateway.providerId, model);
    if (!piModel) throw new AdapterError("E_INTERNAL", `无法恢复会话，模型不可用：${model}`);
    // 续接既有会话文件；只读投影作为事件日志前缀——此后的实时事件与快照同键、seq 续接（不变量 4）
    await this.attachPiSession(s, sdk, piModel, sdk.SessionManager.open(load.path, this.paths.sessionsDir, s.cwd));
    s.model = model;
    s.log = load.history.events;
    s.seq = load.history.events.at(-1)?.seq ?? 0;
    this.emit(s, { type: "session_status", status: "idle" });
  }

  /** 应用重启收养 / Worker 失联后重新收养：登记断开会话（无 Pi 句柄；历史可只读读回，resume 续接）——不发任何模型请求，不重发任何消息 */
  async adoptSession(input: AdoptSessionInput): Promise<void> {
    if (this.sessions.has(input.sessionId)) throw new AdapterError("E_INTERNAL", `会话已存在：${input.sessionId}`);
    const s: SessionState = {
      sessionId: input.sessionId,
      cwd: input.cwd,
      model: input.model ?? null,
      permMode: input.permMode ?? "auto",
      nativeSessionId: input.nativeSessionId || null,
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
    this.oneShot.cancelAll();
  }

  /**
   * 会话中途切换模型：重新拉目录确认该完整 ID 仍可用，再切 SDK 会话模型（下一轮生效；忙态由 main 侧校验拒绝）。
   * 断开的会话（重启收养 / Worker 失联后重新收养）没有 Pi 句柄：只登记选择、不发任何请求，恢复时用新的选择（#101）。
   */
  async setModel(input: SetModelInput): Promise<{ model: string }> {
    const s = this.requireSession(input.sessionId);
    const gateway = await this.resolveGateway();
    requireUsableModel(await this.refreshCatalog(await this.loadSdk(), gateway), input.model);
    const piModel = this.runtime!.getModel(gateway.providerId, input.model);
    if (!piModel) throw new AdapterError("E_INTERNAL", `模型不可用：${input.model}`);
    if (s.pi) await s.pi.setModel(piModel);
    s.model = input.model;
    return { model: input.model };
  }

  /**
   * 一次性标题摘要（#104 / ADR 0003 决策 3 的 Pi 实现）：素材 = 该会话只读历史的双视角转录，模型 = 该会话的已选模型完整 ID
   *（已登记的选择，否则会话历史记录的最后一次选择）——不可用以明确原因失败，不换模型；没有保存过对话或没有文本素材返回 null。
   * 与需求经验提取共用一次性无工具调用（同一网关配置对象）：不进会话上下文、不写历史。
   */
  async summarizeTitle(sessionId: string): Promise<string | null> {
    const s = this.requireSession(sessionId);
    const load = loadPiHistory(await this.loadSdk(), this.paths.sessionsDir, s.sessionId, s.nativeSessionId ?? "");
    if (!load.ok && load.reason !== "not-found") throw new AdapterError("E_INTERNAL", load.message);
    const transcript = load.ok ? load.history.transcript : [];
    if (!buildSummaryTranscript(transcript)) return null; // 没有保存过对话，或只有无文本的事件：无素材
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

  /**
   * 目录级命令（#104）：一次性无工具模型调用——按调用方解析好的完整模型 ID 发一次无工具请求，与聊天同一网关。
   * 调用级结果按终态返回；发请求前的失败（网关不可用 / 所选模型已移除、资料不足或为路由组）抛 AdapterError，不换模型、不回退。
   */
  async completeOnce(input: OneShotCall): Promise<OneShotOutcome> {
    return settleOneShot(() => this.oneShot.complete(input));
  }

  /** 取消进行中的一次性调用（终结为 cancelled；未在执行则 no-op） */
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

  /**
   * 解析网关：未配置 → 明确拒绝；来源对象 → 发现 + 身份校验（每次重新发现，Magpie 重启换端口后照常连上），
   * 失败按来源状态上抛（E_GATEWAY_UNREACHABLE 未运行 / E_GATEWAY_MISMATCH 连到的不是 Magpie）。地址变化与每次失败各留一条日志（只记地址，不记配置内容）。
   */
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

  /** 拉目录 → 可用模型注册进网关 provider（目录刷新后整体替换模型列表；运行时按需创建）；返回含不可用条目的统一目录供校验与展示 */
  private async refreshCatalog(sdk: PiSdk, gateway: PiGatewayConfig): Promise<ModelEntry[]> {
    const { entries, models } = mapGatewayCatalog(await fetchGatewayCatalog(gateway));
    if (!this.runtime) this.runtime = await createPiModelRuntime(sdk, gateway, models);
    else registerGatewayProvider(this.runtime, gateway, models);
    return entries;
  }

  /** 把装配好的 Pi 会话接到本会话状态上（新建与续接共用；装配细节见 session-runtime），并订阅事件流；
   *  Skill 只从会话工作目录的项目各级 .agents/skills 与用户级目录加载（#103），运行时目录表取自资源加载器的同一份 */
  private async attachPiSession(s: SessionState, sdk: PiSdk, piModel: PiModel, sessionManager: SessionManager): Promise<void> {
    const bridge: ApprovalBridge = { request: (call, signal) => this.requestApproval(s, call, signal) };
    const resolveRoots = (): readonly string[] => {
      s.skillDirs = resolveSkillDirs(s.cwd, this.options.homeDir ?? null);
      return orderedSkillRoots(s.skillDirs).map((r) => r.dir);
    };
    // 三档权限的作用范围 = 本会话的工作目录 + 本会话已加载 Skill 的目录（延迟读当前 s.skills，US07：
    // 自动档只放行项目目录和已加载 Skill 目录内可确认的只读操作，Skill 根目录内未加载的文件仍进审批）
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
      // 「总是允许」的操作键 = 工具名 + 规范化后的目标（见 tool-policy.permissionKey），与会话范围同源解析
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

  /**
   * 刷新本会话的 Skill 目录到发送时刻的磁盘（ID04：菜单、手输命令与运行时解析同一目录）。
   * 运行时展开 /skill:<name> 与系统提示的可加载清单读的都是资源加载器的缓存，所以经会话公开的 reload() 触发
   * skillsOverride 重新发现当前全部 Skill 根并经 SDK loadSkills 加载，宿主目录表再取自同一份结果——三处始终同源。
   * 拦截点是同一个 ToolGate 实例，reload 后仍生效、「总是允许」的记忆保留。
   */
  private async refreshSkills(s: SessionState): Promise<void> {
    await s.pi!.reload();
    s.skills = this.skillCatalogOf(s);
  }

  /** 宿主可信目录表：取自本会话资源加载器当前加载的 Skill（与运行时展开同一份），不属于自有根的条目丢弃 */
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

  /**
   * 开启回合：发 running / turn_started，等运行时接受本条消息并把用户消息落盘后返回（「已接受 / 已落盘」判定点，ID01）。
   * 接受前被拒（SDK 校验失败 / 被当内部命令处理 / 未落盘即结束 / 命中的 Skill 文件读不到）：回合以明确失败收口并 reject——
   * 首条消息据此回滚登记，不留空壳会话；不重放。
   * 斜杠命令（#103 / US10）：首个 token 命中本会话运行时目录里的 Skill → 应用自己改写成 /skill:<name> [args] 再交给运行时展开，
   * 菜单置入与手输入口在这里合流；未命中 → 原样文本（ADR 0004 未知输入降级）。
   */
  private async startTurn(s: SessionState, text: string): Promise<void> {
    this.kernel.beginTurn(s);
    s.failure = null;
    // 目录刷新到发送时刻的磁盘（会话建立后新增的 Skill 与菜单一致地可被手输命中，ID04）
    await this.refreshSkills(s);
    // ① 匹配：本回合的 Skill 证据从这里开始记
    const invocation = resolveSkillCommand(text, s.skills);
    s.skill = { ...emptySkillEvidence(), match: invocation?.skill ?? null };
    this.emit(s, { type: "session_status", status: "running" });
    s.skill.turnId = `t-${globalThis.crypto.randomUUID().slice(0, 8)}`;
    this.emit(s, { type: "turn_started", turnId: s.skill.turnId });
    // 目录已在发送时刻刷新：命中的 Skill 此刻在磁盘上；读不到（目录扫描到运行时读取之间文件被移走）则明确失败，不把未展开的命令文本发给模型、不计证据
    const unreadable = invocation ? unreadableSkillFile(invocation.skill) : null;
    if (unreadable) {
      s.failure = unreadable;
      this.settle(s, "failed");
      throw new AdapterError("E_INTERNAL", unreadable);
    }
    const outcome = await submitPrompt(s.pi!, invocation?.command ?? text);
    if (outcome.accepted) return;
    s.failure = outcome.reason;
    this.settle(s, "failed");
    throw new AdapterError("E_INTERNAL", outcome.reason);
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
        // 宿主判定「本轮彻底结束」的事件：取消 → interrupted；助手消息出错 → failed（不宣称 turn_completed）；否则 completed
        const status: SkillTurnStatus = ev.aborted ? "interrupted" : s.failure ? "failed" : "completed";
        // ③ 回合接受：完成态且 ① ② 已成立 → 发可信观察（先于 turn_completed：Main 先落证据、看板先建卡）
        this.emitSkillObservation(s, status);
        this.settle(s, status);
        return;
      }
      default:
    }
  }

  /** 回合收口前的可信 Skill 观察（#103）：完成态且本回合证据齐全才直发一条 verified（不经内核：SkillObservation 不进 ChatEvent 日志、无 seq）；每回合至多一条 */
  private emitSkillObservation(s: SessionState, status: SkillTurnStatus): void {
    if (!s.turnActive) return;
    const observation = settleSkillObservation(s.skill, { sessionId: s.sessionId, status, receivedAt: new Date().toISOString() });
    if (observation) for (const h of this.handlers) h(observation);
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
      // 续发的排队消息：失败已经 session_error 收口，这里只吞掉 startTurn 的 reject（不产生未处理的拒绝）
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

  /** 活性查证：不存在 → E_SESSION_NOT_FOUND；已断开（收养的会话尚未 resume）→ E_INTERNAL */
  private requireLive(sessionId: string): SessionState {
    const s = this.requireSession(sessionId);
    if (!s.pi) throw new AdapterError("E_INTERNAL", "Pi 会话已断开，请先恢复会话再发送");
    return s;
  }
}

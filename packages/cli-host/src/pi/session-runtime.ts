// 用途：Pi AgentSession 的装配（#99 的隔离装配；#100 起新建与续接共用）—— 内存设置（关闭 SDK 隐式自动行为）+ 限定资源加载器
//（内联工具拦截点，不加载磁盘扩展 / 包 / 上下文文件；#103 起 Skill 只从宿主给定的目录加载）+ 显式模型（不做初始回退）+ 调用方给定的会话管理器。
// 新建与续接的差别只在会话管理器：新建 = SessionManager.create（指定会话 id），续接 = SessionManager.open（既有会话文件，此后继续追加）。
import type { AgentSession, DefaultResourceLoader, ModelRuntime, SessionManager } from "@earendil-works/pi-coding-agent";
import type { LogKind, PermMode } from "@kanban/ipc-schema";
import type { PiSdk } from "./load-sdk";
import { createPiResourceLoader, createPiSettings } from "./session-resources";
import { ToolGate, createAskAlwaysPolicy, type ApprovalBridge, type ToolCallRequest, type ToolPolicy } from "./tool-gate";

/** 启用的 Pi 工具集（P6）：read / edit / write / bash，Windows 另加 powershell；不启用 grep / find（执行期会联网下载二进制）与 ls */
export const PI_TOOL_NAMES: string[] = process.platform === "win32" ? ["read", "edit", "write", "bash", "powershell"] : ["read", "edit", "write", "bash"];

/** Pi 模型对象（ModelRuntime.getModel 的非空返回） */
export type PiModel = ReturnType<ModelRuntime["getModel"]> & object;

export interface PiSessionOptions {
  /** 会话工作目录 */
  cwd: string;
  /** Pi 专属目录（传给 SDK 的 agentDir；Kanban 自有） */
  agentDir: string;
  /** 显式模型（唯一 provider 上的目录完整 ID 对应对象） */
  model: PiModel;
  /** 模型运行时（内存凭据库 + 网关 provider） */
  modelRuntime: ModelRuntime;
  /** 会话管理器：新建或既有会话 */
  sessionManager: SessionManager;
  /** 会话当前权限档位（运行中切档后下次工具调用即生效） */
  getMode(): PermMode;
  /** 档位判定策略（#102 的三档策略经 PiAdapter 按会话范围构造后传入）；缺省「每个工具调用都询问」 */
  policy?: ToolPolicy;
  /** 「总是允许」的操作键算法（#102：工具名 + 规范化后的目标）；缺省「工具名 + 规范化参数」 */
  keyOf?: (call: ToolCallRequest) => string;
  /** 宿主审批桥 */
  bridge: ApprovalBridge;
  /** Skill 目录（静态列表或每次 reload 时重算的函数；#103 / US10）：只从这些目录加载 Skill，顺序即同名优先级（项目近 → 远，用户级最后）；缺省不加载任何 Skill */
  skillDirs?: readonly string[] | (() => readonly string[]);
  /** 诊断日志 */
  log?: (kind: LogKind, detail: string) => void;
}

/** 装配结果：SDK 会话句柄 + 本会话的工具拦截点 + 资源加载器（其 getSkills() 是运行时解析 Skill 命令的同一份目录） */
export interface PiSessionHandle {
  session: AgentSession;
  gate: ToolGate;
  resourceLoader: DefaultResourceLoader;
}

/** 建隔离的 Pi 会话（调用方随后 subscribe 事件流） */
export async function openPiSession(sdk: PiSdk, options: PiSessionOptions): Promise<PiSessionHandle> {
  const settingsManager = createPiSettings(sdk);
  const gate = new ToolGate({
    policy: options.policy ?? createAskAlwaysPolicy(),
    bridge: options.bridge,
    getMode: options.getMode,
    ...(options.keyOf ? { keyOf: options.keyOf } : {}),
  });
  const resourceLoader = createPiResourceLoader(sdk, {
    cwd: options.cwd,
    agentDir: options.agentDir,
    settingsManager,
    extensionFactories: [gate.extension()],
    skillDirs: options.skillDirs ?? [],
  });
  await resourceLoader.reload();
  const { session } = await sdk.createAgentSession({
    cwd: options.cwd,
    agentDir: options.agentDir,
    model: options.model,
    modelRuntime: options.modelRuntime,
    settingsManager,
    resourceLoader,
    sessionManager: options.sessionManager,
    tools: PI_TOOL_NAMES,
  });
  await session.bindExtensions({ onError: (e) => options.log?.("pi-error", `Pi 扩展事件处理失败：${JSON.stringify(e)}`) });
  return { session, gate, resourceLoader };
}

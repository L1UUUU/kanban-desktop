// 用途：Main 侧 CliHost 托管客户端 —— utilityProcess fork worker（ADR-0001 形态）+ Windows Job Object 绑定（t0-01 验证策略）+ CliAdapter 远程代理（Renderer/路由无感托管形态）+ run-once 一次性执行桥（#29 C5 演进）；命令面经 wire.ts 派生的 {kind,payload} 报文往返（目录级四命令顶层携带 cli，arch D2），返回值直传（issue #73）
import { spawn } from "node:child_process";
import { writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import type { AdapterEvent, ChatEvent, LogKind, TranscriptEvent } from "@kanban/ipc-schema";
import { utilityProcess } from "electron";
import {
  AdapterError,
  JOB_GUARD_PS,
  terminateNamedJob,
  type AdapterCapabilities,
  type CliAdapter,
  type CliDirectory,
  type DisposeInput,
  type HostCommand,
  type ResolveApprovalInput,
  type ReturnOf,
  type RunOnceInput,
  type RunOnceResult,
  type SendTurnInput,
  type SetModelInput,
  type SetPermModeInput,
} from "@kanban/cli-host";

export interface CliHostClientOptions {
  /** worker bundle 绝对路径（out/main/cli-host-worker.js） */
  workerPath: string;
  /** 模型探测缓存目录（userData，经 fork env 显式传给 worker） */
  dataDir: string;
  /** config cliExe.codex 手动覆盖（经 fork env 显式传给 worker） */
  codexExe?: string | null;
  /** config cliExe.claude 手动覆盖（经 fork env 显式传给 worker） */
  claudeExe?: string | null;
  /** config cliExe.opencode 手动覆盖（经 fork env 显式传给 worker） */
  opencodeExe?: string | null;
  /** config magpie.defaultAddr：Magpie 回退默认地址（#101，经 fork env KANBAN_MAGPIE_DEFAULT_ADDR 显式传给 worker 的 Pi 发现流程） */
  magpieDefaultAddr?: string;
  /** 全量 dispose 后等 worker 自行退出的上限 ms（超时 kill 兜底；与退出序列 graceMs 对齐，缺省 3000） */
  fullDisposeWaitMs?: number;
  /** 诊断日志（main 进程内生产者，kind 联合编译期收窄；index.ts 装配传入的 (kind: string) 宽签名天然兼容） */
  log?: (kind: LogKind, detail: string) => void;
  /** worker {log} 消息分派目标（#54 spec #52 B 节）：worker 经 parentPort 上报的 (kind, detail) 2 参回调，Main 装配侧强制 source=worker；入参保持 string——跨进程 wire 输入不可信，级别兜底由 resolveKindLog safeParse 守卫；缺省丢弃（Logger 未就绪不抛错） */
  onWorkerLog?: (kind: string, detail: string) => void;
  /** fork 替身注入（#54 A 类测试 seam）：缺省走真实 utilityProcess.fork（fork env 选项显式传参，issue #73）；注入替身时不绑 Job Object（无 OS 进程可绑） */
  fork?: (options: CliHostClientOptions) => UtilityProcessLike;
  /** Worker Job 名（缺省：win32 且未注入 fork 时为 kanban-clihost-<main pid>，否则 null = 不绑 Job；A 类测试注入假名以驱动退出收尾分支） */
  jobName?: string | null;
  /** Worker 意外退出后终止其 Job 内残留进程的执行器（#99：工具子进程在 Worker 单独死亡时会活到应用退出）；缺省 terminateNamedJob */
  jobTerminator?: (jobName: string) => Promise<boolean>;
  /** Worker 意外退出（崩溃 / 被外杀）时的 Main 侧通知（#100 / ID02：失联处理——受影响会话置断开并给出恢复入口）；在在途命令被 reject 之前同步调用；预期停机不通知 */
  onWorkerExit?: (info: WorkerExitInfo) => void;
  /** Worker 启动 / 失联后重建完成时的回调（#100：Main 借此把未归档结构化会话重新收养为断开态，恢复入口才可用）；触发重建的那条命令等它完成后再投递 */
  onWorkerStart?: (generation: number) => void | Promise<void>;
}

/** Worker 意外退出的描述（onWorkerExit 载荷） */
export interface WorkerExitInfo {
  /** 退出码 */
  code: number;
  /** 终止信号（无则 null） */
  signal: string | null;
  /** 退出的 Worker 代次（从 1 起，每次 fork 递增） */
  generation: number;
}

/** utilityProcess 结构面（#54：真实 UtilityProcess 结构兼容；测试注入替身实现同一接口） */
export interface UtilityProcessLike {
  postMessage(message: unknown): boolean | void;
  on(event: "message", listener: (msg: unknown) => void): unknown;
  /** 真实 utilityProcess 只回 code（electron dts）；signal 位供替身/信号终止场景观察 */
  on(event: "exit", listener: (code: number, signal?: string | null) => void): unknown;
  /** 进程 spawn 成功事件（pid 自此保证就绪——Electron 44 fork 返回瞬间 pid 尚未赋值） */
  on(event: "spawn", listener: () => void): unknown;
  kill(): boolean | void;
  readonly pid?: number;
}

/** Worker Job 名（宿主 main pid 派生；e2e 的命名 Job 查询用同一规则） */
export function jobNameForPid(mainPid: number): string {
  return `kanban-clihost-${mainPid}`;
}

/**
 * Worker 不可用导致的命令拒绝（#100）：普通 Error 而非 AdapterError——「回执不可信，命令可能已执行」要与 adapter 的明确拒绝
 *（AdapterError：运行时已判定未接受）区分开；首条消息的回滚判定据此决定回滚还是按已登记身份读回。
 */
function workerExitedError(detail: string): Error {
  return new Error(`CliHost worker 已退出：${detail}`);
}

/**
 * worker env 构造（issue #73 纯函数）：以 base（缺省 Main 进程 env）打底叠加 config 传参键。
 * config 覆盖用户手设 env（与旧 process.env 突变语义一致）；KANBAN_DATA_DIR 无条件写、三个 _BIN 仅在 config 有值时写。
 */
export function buildWorkerEnv(
  options: Pick<CliHostClientOptions, "dataDir" | "codexExe" | "claudeExe" | "opencodeExe" | "magpieDefaultAddr">,
  base: NodeJS.ProcessEnv = process.env,
): NodeJS.ProcessEnv {
  return {
    ...base,
    KANBAN_DATA_DIR: options.dataDir,
    ...(options.codexExe ? { KANBAN_CODEX_BIN: options.codexExe } : {}),
    ...(options.claudeExe ? { KANBAN_CLAUDE_BIN: options.claudeExe } : {}),
    ...(options.opencodeExe ? { KANBAN_OPENCODE_BIN: options.opencodeExe } : {}),
    ...(options.magpieDefaultAddr ? { KANBAN_MAGPIE_DEFAULT_ADDR: options.magpieDefaultAddr } : {}),
  };
}

/** 缺省 fork：env 显式传参（worker 侧 createDesktopAdapterFactory 读取；Main 进程 env 不再突变，issue #73）→ 真实 utilityProcess.fork（utilityProcess 须在 app ready 后使用，由装配时机保证） */
function forkUtilityProcess(options: CliHostClientOptions): UtilityProcessLike {
  return utilityProcess.fork(options.workerPath, [], { serviceName: "cli-host", env: buildWorkerEnv(options) });
}

/** pending 命令白名单摘要（#54 spec #52 G 节 M5 + issue #73 {kind,payload} 报文）：只取 kind/sessionId/cli/runId/callId（目录级命令的 cli 取自顶层参数，runOnce 的取自 payload）；禁止整包 JSON.stringify（runOnce 的 stdin 与一次性调用的 messages 含 chunk 正文，Q8） */
function summarizeCommand(cmd: HostCommand): string {
  const parts = [`kind=${String(cmd.kind)}`];
  // 字符串 payload：cancelRunOnce 为 runId，cancelCompleteOnce 为 callId，interruptTurn/readHistory 等为 sessionId
  if (typeof cmd.payload === "string") {
    const label = cmd.kind === "cancelRunOnce" ? "runId" : cmd.kind === "cancelCompleteOnce" ? "callId" : "sessionId";
    parts.push(`${label}=${cmd.payload}`);
    return parts.join(" ");
  }
  // 目录级命令（arch D2）：cli 顶层参数；会话级命令（runOnce）：cli 在 payload 内
  const cli = "cli" in cmd ? cmd.cli : undefined;
  const p = cmd.payload as Record<string, unknown> | undefined;
  if (p !== undefined) {
    if (p.sessionId !== undefined) parts.push(`sessionId=${String(p.sessionId)}`);
    if (cli !== undefined) parts.push(`cli=${String(cli)}`);
    else if (p.cli !== undefined) parts.push(`cli=${String(p.cli)}`);
    if (p.runId !== undefined) parts.push(`runId=${String(p.runId)}`);
    if (p.callId !== undefined) parts.push(`callId=${String(p.callId)}`);
  }
  return parts.join(" ");
}

/**
 * CliHost 的 main 侧代理：CliAdapter 接口经 utilityProcess MessagePort 往返（ADR-0001 实测 p95 亚毫秒）。
 * fork 失败（构建产物缺失等）时抛错由调用方决定回退进程内 AdapterRouter。
 */
export class CliHostClient implements CliAdapter {
  /**
   * 托管形态静态能力面（arch C13）：可选面经 wire 恒可达——worker 内 router 所辖 Fake/三 CLI adapter 全实现
   * adoptSession/listChildPids（能力并集 true），runOnce/cancelRunOnce 由 worker CliHost 的 RunOnceRunner 提供。
   * summarizeTitle 并集 true（fake/codex/claude 有能力；opencode 缺席由 worker 内 router 按所属 adapter 能力位短路，arch D3）。
   * wire 侧不往返能力查询，main 消费点按本声明统一门控降级。
   */
  readonly capabilities: AdapterCapabilities = {
    approval: true,
    interrupt: true,
    resume: true,
    readHistory: true,
    skillSignal: false,
    adoptSession: true,
    runOnce: true,
    listChildPids: true,
    summarizeTitle: true,
  };
  private proc: UtilityProcessLike;
  private nextId = 1;
  private readonly fullDisposeWaitMs: number;
  /** #54（spec #52 F 节 M2）：dispose() 起始置位——此后的 worker 退出（含超时 kill 强杀）均为预期停机，不按崩溃误报 */
  private expectingShutdown = false;
  /** Worker 代次（每次 fork 递增）：消息只接受当前代次且 Worker 在线时的；已退出代次迟到的消息一律丢弃 */
  private generation = 0;
  /** 当前代次 Worker 是否在线（exit 之后为 false；下一条命令触发按需重建） */
  private live = false;
  /** 进行中的重建（多个并发命令共用同一次） */
  private starting: Promise<void> | null = null;
  /** 进行中的 Job 残留终止（Worker 意外退出后触发）；重建 Worker 前等它完成，新 Worker 才不会被同名 Job 的终止误杀 */
  private terminating: Promise<void> | null = null;
  private readonly pending = new Map<number | string, { resolve: (v: unknown) => void; reject: (e: Error) => void; summary: string }>();
  private readonly handlers = new Set<(event: AdapterEvent) => void>();
  private readonly log: (kind: LogKind, detail: string) => void;
  private readonly workerLog: (kind: string, detail: string) => void;
  /** Worker 的 Job 名（绑了 Job 才有；Worker 意外退出时据此终止其 Job 内残留的工具子进程） */
  private readonly jobName: string | null;
  private readonly jobTerminator: (jobName: string) => Promise<boolean>;

  constructor(private readonly options: CliHostClientOptions) {
    this.log = options.log ?? (() => {});
    this.workerLog = options.onWorkerLog ?? (() => {});
    this.fullDisposeWaitMs = options.fullDisposeWaitMs ?? 3000;
    // Job 只绑真实 utilityProcess：注入 fork 替身时不绑（无 OS 进程、也免测试拉起 powershell），除非测试显式给定 jobName 以驱动退出收尾分支
    this.jobName = options.jobName !== undefined ? options.jobName : process.platform === "win32" && !options.fork ? jobNameForPid(process.pid) : null;
    this.jobTerminator = options.jobTerminator ?? terminateNamedJob;
    this.proc = this.startWorker(); // fork 注入 seam（#54）：缺省 env 传参 + 真实 utilityProcess（与重构前行为一致）
  }

  /**
   * 目录级命令句柄（arch D2）：cli 经 wire 顶层参数原样透传（含 undefined），
   * 「cli 缺省 → fake」兜底单点在 worker 内 AdapterRouter.forCli——client 不再二次兜底。
   */
  forCli(cli?: string): CliDirectory {
    return {
      createSession: (init) => this.send({ kind: "createSession", cli, payload: init }),
      listModels: (input) => this.send({ kind: "listModels", cli, payload: input }),
      listCommands: (input) => this.send({ kind: "listCommands", cli, payload: input }),
      adoptSession: (input) => this.send({ kind: "adoptSession", cli, payload: input }),
      // #104：一次性无工具模型调用（需求经验提取的生成桥）；取消经 callId 同门命令
      completeOnce: (input) => this.send({ kind: "completeOnce", cli, payload: input }),
      cancelCompleteOnce: (callId) => this.send({ kind: "cancelCompleteOnce", cli, payload: callId }),
    };
  }

  async sendTurn(input: SendTurnInput): Promise<void> {
    return this.send({ kind: "sendTurn", payload: input });
  }

  async interruptTurn(sessionId: string): Promise<void> {
    return this.send({ kind: "interruptTurn", payload: sessionId });
  }

  /** 会话中途切换模型（issue #79）：返回下一轮实际生效的模型名（claude 为 set_model 响应实际名，其余回显请求值） */
  async setModel(input: SetModelInput): Promise<{ model: string }> {
    return this.send({ kind: "setModel", payload: input });
  }

  /** 会话级权限档位变更（#102）：worker 内 router → 所属 adapter；下一次工具调用即按新档位判定 */
  async setPermMode(input: SetPermModeInput): Promise<void> {
    return this.send({ kind: "setPermMode", payload: input });
  }

  /** #95 / ADR 0003：一次性标题摘要（worker 内 router → adapter；返回值经命令往返，不入 ChatEvent 事件流；null = 无摘要能力） */
  async summarizeTitle(sessionId: string): Promise<string | null> {
    return this.send({ kind: "summarizeTitle", payload: sessionId });
  }

  async resolveApproval(input: ResolveApprovalInput): Promise<void> {
    return this.send({ kind: "resolveApproval", payload: input });
  }

  async readHistory(sessionId: string): Promise<ChatEvent[]> {
    return this.send({ kind: "readHistory", payload: sessionId });
  }

  async readTranscript(sessionId: string): Promise<TranscriptEvent[]> {
    // #28：双视角历史经 worker 命令往返（Main → cli-host adapter，记忆提取管线的读取入口）
    return this.send({ kind: "readTranscript", payload: sessionId });
  }

  /** 上报 worker 管理的全部活跃 CLI 子进程 pid（#44 C5 演进，spec #40 C 节；残留治理 #49 的本应用活跃集合基准） */
  async listChildPids(): Promise<number[]> {
    return this.send({ kind: "listChildPids", payload: undefined });
  }

  async resume(sessionId: string): Promise<void> {
    return this.send({ kind: "resume", payload: sessionId });
  }

  async dispose(input?: DisposeInput): Promise<void> {
    // Session 粒度：走命令往返（worker 内 router.dispose({sessionId})——只终止单会话，进程/其他会话保留，t0-01 T3）
    if (input?.sessionId) {
      await this.send({ kind: "dispose", payload: input });
      return;
    }
    // 全量有序停机：worker 内 shutdown（停止新命令→dispose 全部→有限等待）→ 等 worker 实际退出，超时 kill 兜底（Job Object 覆盖强杀场景）
    this.expectingShutdown = true; // #54（spec #52 F 节 M2）：预期停机置位在先——超时后的无条件强杀非零退出不误报
    // Worker 已退出（#100）：没有可发的停机报文、也没有可等的退出——直接完成，退出序列不挂在已死的进程上
    if (!this.live) return;
    const proc = this.proc;
    try {
      proc.postMessage({ shutdown: { reason: "dispose" } });
      await new Promise<void>((resolve) => {
        const done = (): void => {
          clearTimeout(timer);
          resolve();
        };
        const timer = setTimeout(done, this.fullDisposeWaitMs);
        proc.on("exit", done);
      });
    } finally {
      // 停机序列之后 Worker 不再可用：不等 exit 事件到达就置为离线（kill 与 exit 事件之间到达的命令不得再投递）
      this.live = false;
      proc.kill();
    }
  }

  /** 一次性执行（#29 C5 演进，spec #27 C 节）：worker 内 spawn 直连 CLI 进程（自动落入 Job Object；提取引擎的 Claude headless 临时进程载体） */
  async runOnce(input: RunOnceInput): Promise<RunOnceResult> {
    return this.send({ kind: "runOnce", payload: input });
  }

  /** 取消进行中的一次性执行（终结为 cancelled；未在执行则 no-op） */
  async cancelRunOnce(runId: string): Promise<void> {
    return this.send({ kind: "cancelRunOnce", payload: runId });
  }

  subscribe(handler: (event: AdapterEvent) => void): () => void {
    this.handlers.add(handler);
    return () => {
      this.handlers.delete(handler);
    };
  }

  /* ---------------- 内部 ---------------- */

  /**
   * 命令往返单入口（issue #73）：wire 报文 {kind,payload}，按 kind 返回 ReturnOf<K>（worker 回传方法返回值本身，无解包 cast）。
   * 旧 `Parameters<typeof Object>[0] extends never` 绕行 hack 随 wire 类型化删除。
   * Worker 在线：同步投递（wire 往返的既有时序不变）；已退出：下一条命令触发按需重建，重建完成后投递；应用退出中不重建。
   */
  private send<K extends HostCommand["kind"]>(cmd: HostCommand & { kind: K }): Promise<ReturnOf<K>> {
    const id = this.nextId++;
    const p = new Promise<unknown>((resolve, reject) => {
      // #54：pending 存白名单摘要（全部命令形状经此单入口，提取不丢字段）
      this.pending.set(id, { resolve, reject, summary: summarizeCommand(cmd) });
      if (this.live) this.proc.postMessage({ id, cmd });
      else void this.dispatchAfterRestart(id, cmd);
    });
    return p as Promise<ReturnOf<K>>;
  }

  /** Worker 已退出时的投递：等按需重建完成（含 Main 的会话重新收养）后再发；退出中 / 重建中又退出 → 以「已退出」拒绝 */
  private async dispatchAfterRestart(id: number, cmd: HostCommand): Promise<void> {
    if (!this.expectingShutdown) {
      try {
        await this.ensureWorker();
      } catch (err) {
        this.rejectCommand(id, err instanceof Error ? err : new Error(String(err)));
        return;
      }
    }
    if (!this.live) {
      this.rejectCommand(id, workerExitedError("应用正在退出或重建后再次退出"));
      return;
    }
    this.proc.postMessage({ id, cmd });
  }

  /**
   * 按需重建 Worker（#100）：并发命令共用同一次。fork 之前先等上一代 Worker 的 Job 残留终止完成——新旧 Worker 进同一个命名 Job，
   * 终止器（异步的 PowerShell）迟到时会把刚起来的新 Worker 一并杀掉；新代次启动后先等 Main 的 onWorkerStart（会话重新收养），
   * 完成前不投递触发重建的命令。
   */
  private ensureWorker(): Promise<void> {
    if (!this.starting) {
      this.starting = Promise.resolve()
        .then(async () => {
          if (this.terminating) {
            await this.terminating;
            this.terminating = null;
          }
          this.startWorker();
          await this.options.onWorkerStart?.(this.generation);
        })
        .finally(() => {
          this.starting = null;
        });
    }
    return this.starting;
  }

  /** fork 一代新 Worker 并接线：消息与退出监听绑定代次（旧代次的消息一律丢弃）；真实 utilityProcess 另绑 Job guard */
  private startWorker(): UtilityProcessLike {
    const generation = ++this.generation;
    const proc = this.options.fork ? this.options.fork(this.options) : forkUtilityProcess(this.options);
    this.proc = proc;
    this.live = true;
    proc.on("message", (msg: unknown) => this.onMessage(generation, msg));
    proc.on("exit", (code, signal) => this.onWorkerExit(generation, code, signal));
    if (this.jobName && !this.options.fork) {
      // Electron 44 实测：fork() 返回瞬间 pid 尚未就绪（异步 spawn），同 tick 读取会把 "-MemberPid undefined"
      // 传给 guard → PS 参数绑定失败 exit 1，Job 布防从未生效（每次启动告警）；等 spawn 事件 pid 必就绪后再拉起
      if (proc.pid !== undefined) this.attachJobGuard(proc);
      else proc.on("spawn", () => this.attachJobGuard(proc));
    }
    return proc;
  }

  /** 结算一条命令的拒绝（在途命令已因 Worker 退出被批量 reject 时此处为 no-op） */
  private rejectCommand(id: number, err: Error): void {
    const p = this.pending.get(id);
    if (!p) return;
    this.pending.delete(id);
    p.reject(err);
  }

  private onMessage(generation: number, msg: unknown): void {
    // 代次守卫（#100 / ID02）：只接受当前代次且在线的 Worker 发来的消息；已退出代次迟到的 event / log / 响应一律丢弃
    if (generation !== this.generation || !this.live) return;
    const m = msg as { id?: number | string; ok?: boolean; result?: unknown; error?: { code: string; message: string }; event?: AdapterEvent; log?: { kind: string; detail: string } };
    // #54（spec #52 B 节）：{log} 判别须先于事件分支与无 id 分支，否则被静默丢弃；未注入分派目标（Logger 未就绪）即丢弃不抛错
    if (m.log !== undefined) {
      this.workerLog(m.log.kind, m.log.detail);
      return;
    }
    if (m.event !== undefined) {
      for (const h of this.handlers) h(m.event);
      return;
    }
    if (m.id === undefined) return;
    const p = this.pending.get(m.id);
    if (!p) return;
    this.pending.delete(m.id);
    if (m.ok) p.resolve(m.result);
    else {
      // #54（spec #52 G 节）：命令失败记一条带白名单标识的 error（level 由 Main 集中映射表判）
      this.log("command-failed", `CliHost 命令失败（${m.error?.code ?? "E_INTERNAL"}：${m.error?.message ?? "CliHost 命令失败"}）：${p.summary}`);
      p.reject(new AdapterError((m.error?.code as never) ?? "E_INTERNAL", m.error?.message ?? "CliHost 命令失败"));
    }
  }

  /**
   * worker 退出处置（#54 spec #52 F 节）：pending 批量 reject 并汇总一条（不刷屏）；仅「非预期停机且退出码非零或由信号终止」记 worker-exit error。
   * #100：意外退出时先通知 Main 失联（onWorkerExit：受影响会话置断开、给出恢复入口），再 reject 在途命令——
   * 编排拿到「回执丢失」时会话已是断开态；被旧代次取代的退出不再处理。
   */
  private onWorkerExit(generation: number, code: number, signal?: string | null): void {
    if (generation !== this.generation) return;
    this.live = false;
    const summaries = [...this.pending.values()].map((p) => p.summary);
    const crashed = !this.expectingShutdown && (code !== 0 || (signal != null && signal !== ""));
    if (crashed) {
      const tail = summaries.length > 0 ? `；中止 ${summaries.length} 条进行中命令：${summaries.join("；")}` : "";
      this.log("worker-exit", `CliHost worker 意外退出（code=${code}${signal ? `，signal=${signal}` : ""}）${tail}`);
      this.options.onWorkerExit?.({ code, signal: signal ?? null, generation });
    } else if (summaries.length > 0) {
      this.log("worker-exit-pending", `CliHost worker 退出，中止 ${summaries.length} 条进行中命令：${summaries.join("；")}`);
    }
    // 在途命令批量 reject：普通 Error（非 AdapterError）= 回执不可信
    const exited = workerExitedError(`code=${code}`);
    for (const [, p] of this.pending) p.reject(exited);
    this.pending.clear();
    // #99：Worker 单独死亡（崩溃 / 被外杀）时它留下的工具子进程不会随它退出——Job 句柄由 guard 持到宿主死亡才关；
    // 这里主动终止该 Job 的残留成员，不让命令进程活到应用退出（预期停机走 dispose 的受控终止，不在此列）
    if (!this.expectingShutdown && this.jobName) {
      const jobName = this.jobName;
      this.terminating = this.jobTerminator(jobName).then(
        (terminated) => this.log("job-guard", `Worker 已退出，${terminated ? "已终止其 Job 内残留进程" : "其 Job 内无残留进程"}（${jobName}）`),
        (err) => this.log("job-guard", `终止 Worker Job 残留进程失败（${jobName}）：${err instanceof Error ? err.message : String(err)}`),
      );
    }
  }

  /** Windows Job Object：把 worker pid 绑进 KILL_ON_JOB_CLOSE job，guard 等 main pid 死亡后退出（宿主任何方式死亡→OS 全灭 CLI 子孙进程，无孤儿） */
  private attachJobGuard(proc: UtilityProcessLike): void {
    try {
      const script = path.join(tmpdir(), "kanban-job-guard.ps1");
      // UTF-8 无 BOM 写入（脚本 ASCII-only：PS 5.1 对无 BOM 文件按 ANSI 解析，ASCII 内容两种解析等价）
      writeFileSync(script, `${JOB_GUARD_PS}\n`, "utf8");
      const guard = spawn(
        "powershell.exe",
        [
          "-NoProfile",
          "-ExecutionPolicy",
          "Bypass",
          "-File",
          script,
          "-MemberPid",
          String(proc.pid),
          "-TargetPid",
          String(process.pid),
          "-JobName",
          this.jobName ?? jobNameForPid(process.pid),
        ],
        { stdio: ["ignore", "ignore", "pipe"], windowsHide: true },
      );
      let stderrTail = "";
      guard.stderr?.on("data", (d: Buffer) => {
        stderrTail = (stderrTail + d.toString("utf8")).slice(-300); // 尾部留档：布防失败时 warn 附 stderr 定位阶段（stdio 全 ignore 曾让 exit 1 无细节可查）
      });
      guard.on("error", (e) => this.log("job-guard", `Job guard 启动失败（降级无 Job，正常退出链路不受影响）：${e.message}`));
      guard.on("exit", (code) => {
        if (code !== 0) {
          const tail = stderrTail.trim().split(/\r?\n/).pop() ?? "";
          this.log("job-guard", `Job guard 退出 code=${code}（0=宿主死亡后正常收尾）${tail ? `：${tail}` : ""}`);
        }
      });
    } catch (e) {
      this.log("job-guard", `Job guard 不可用：${e instanceof Error ? e.message : String(e)}`);
    }
  }
}

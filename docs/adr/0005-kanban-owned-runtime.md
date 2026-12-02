# ADR 0005 — Kanban 托管新聊天会话

> 状态：已接受（用户于 2026-12-02 确认设计）。
> 决策依据：[V1 会话托管 #1](https://github.com/L1UUUU/kanban-desktop/issues/1)、[残留进程治理 #40](https://github.com/L1UUUU/kanban-desktop/issues/40)、[斜杠命令 #82](https://github.com/L1UUUU/kanban-desktop/issues/82)与 2026-12-02 设计会话。

## 背景与取舍

V1 通过各 CLI 执行聊天并读取各自的会话历史。对残留进程的模拟验证显示，用户从终端单独启动的 Codex 会因可执行文件路径相同而进入顶部警告，并被附上应用内最近一条 Codex 会话的标题。

收紧残留扫描能解决这次误报，会话执行、历史和 Skill 入口仍分别由各 CLI 决定。嵌入 Pi SDK 可复用现成的 Agent 执行能力，并把这些入口统一收归 Kanban。

## 决策

- Kanban 登记新聊天会话的身份、项目归属和状态。Pi SDK 在 [ADR 0001](0001-clihost-hosting-utility-process.md) 确定的 Electron `utilityProcess` 边界内运行，独占写入 Kanban 专用的对话历史。列表和恢复使用 Kanban 登记的会话 ID。整机 CLI 进程扫描、旧 CLI 会话的查阅、续聊及迁移退出本期范围。
- 本机独立运行的 Magpie 提供模型目录并转发模型请求。会话执行、历史和工具审批由 Kanban 管理。项目终端使用独立 PTY 入口。
- 斜杠菜单使用 Pi SDK 从用户及项目 `.agents/skills` 读取的 Skill，替换 [ADR 0004](0004-command-registry-governance.md) 中的 CLI 命令来源。未匹配的斜杠输入按普通文本发送。需求阶段依据 Kanban 运行时确认的 Skill 调用，需求经验仍从需求手动提取并经人工审核。

## 实施记录（#99，2026-12-02）

> 依据 spec #98 的 ID01–ID05 / TD01–TD02、调度员裁决（D-01 ~ D-07、P1 ~ P10）与打包产物上的实证；证据见 `docs/acceptance/pi-packaged/ACCEPTANCE.md`。

- **沿用隔离 Worker（ADR 0001）**：Pi 运行时作为 `CliKind` 新成员 `pi` 接入现有 cli-host utilityProcess Worker（同一 `CliHost` / `AdapterRouter` / wire 协议与 Job Object 保护），不另起进程；分阶段启用期间 `inNewMenu: false`，「＋」新建菜单不出现 Pi，普通新建入口仍走现有 CLI。工具子进程沿用 Worker 的 Windows 生命周期保护（都在 `kanban-clihost-<main pid>` 命名 Job 内，`KILL_ON_JOB_CLOSE`）；#99 补一条：Worker **单独**意外退出时由 Main 按名终止该 Job 的残留成员——Job 句柄原本由 guard 持到宿主死亡才关，否则命令进程会活到应用退出。Worker 失联后的会话状态、登记守卫与恢复入口仍归 #100。
- **加载形态（D-03，打包实证选定）**：SDK 是纯 ESM 包，Worker（CJS bundle）内只能 `await import()`（静态 import 会被编译成 `require()`，启动即抛 `ERR_PACKAGE_PATH_NOT_EXPORTED`）。SDK 以外置形态随生产依赖进入 `app.asar` 的 `node_modules`——electron-vite 按「workspace 包声明的、只具备 import 条件的依赖」自动外置，electron-builder 沿生产依赖树收集；原生 / WASM 资产解包到 `app.asar.unpacked`：`@earendil-works/pi-tui/native/**`（含 win32-x64 `.node`）、`quickjs-wasi/quickjs.wasm`、`@silvia-odwyer/photon-node/photon_rs_bg.wasm`。不采用打进 bundle 的路线：Pi 依赖树（约 120 个包）里的 wasm / 原生 / 运行时加载器依赖 `__dirname` 相对路径，打平会静默失效。
- **Pi 会话历史目录（D-04）**：`<userData>/pi-sessions/`（JSONL，Pi 是唯一写者，ID01）；Pi 专属目录 `<userData>/pi/agent/` 作为传给 SDK 的 `agentDir`，不读不写用户主目录下的 `~/.pi`（ID03）。`nativeSessionId` = Pi 会话 id：应用会话 id 满足 Pi 的规则时两者相同；不满足时确定性派生合规 id 并经 `nativeSessionId` 对应，不改既有会话行主键。
- **模型来源（ID03 / D-05）**：Pi 的 provider 以编程方式注入内存 `ModelRuntime`（provider 名 `magpie`、应用 key `magpie-kanban-desktop`、`api: openai-completions`），不写 `~/.pi` 的 models.json；会话总是显式指定模型（目录完整 ID），不自动选默认模型、不回退到其它 provider；目录条目缺上下文窗口 / 最大输出 / 工具调用支持或为路由组时即「不可用」，不沿用 Pi 的默认能力值。#99 的目录来源是测试专用本机网关（`KANBAN_TEST_GATEWAY_URL`），真实 Magpie 的发现流程归 #101（与测试网关共用同一个 provider / 网关配置对象）。
- **SDK 隐式行为全部关闭（P2）**：内存设置关闭会话级自动重试、自动压缩、缓存预热；以「真实 SDK + 假网关」的接线测试证明一次 prompt 恰一次模型请求，网关 500 与流中断均不重试、不换 provider，SDK 发出的全部请求只到指定网关。
- **工具与审批（ID05）**：Pi 没有内置 permission 模式，工具是否执行完全由宿主决定——工具执行前的单一拦截点是 `packages/cli-host/src/pi/tool-gate.ts`（挂 SDK 的 `tool_call` 扩展事件；档位判定策略与审批桥是两个注入点，#102 在此挂三档权限）。#99 只有「请求」档语义（每个工具调用都询问）；「总是允许」的有效范围 = 本会话的同一实际操作；取消时拦截点立即 settle，迟到批准无效。启用工具 `read` / `edit` / `write` / `bash`（Windows 另加 `powershell`），不启用会联网下载二进制的 `grep` / `find`。
- **已接受的实现限制**
  - shortcut: 首版不做上下文压缩；复查触发条件：用户实际遇到上下文溢出失败（长会话上下文超限会以明确失败结束，需开新会话）
  - shortcut: #107 前不在 Worker 进程级清理凭据 / 代理环境变量（现有三 CLI 路径依赖它们）；Pi 的模型去向由构造保证（显式模型 + 内存凭据 + 不读 ~/.pi），Worker 只覆盖 `PI_CODING_AGENT_DIR` 与 `PI_OFFLINE` 两个 Pi 专属变量兜底；复查触发条件：#107 删除原生适配后改为进程级清理
  - shortcut: Pi 会话的跨重启恢复、Skill、一次性标题摘要、双视角转录在 #99 为显式占位（`resume` 明确报未接通，其余返回空 / null）；复查触发条件：#100 / #103 / #104 交付
- **取代 / 更新关系**：ADR 0001 的隔离 Worker 决定沿用不变；本 ADR 对 ADR 0003（标题摘要来源）与 ADR 0004（命令注册来源）的改写随 #103 / #104 落地时在此记录。

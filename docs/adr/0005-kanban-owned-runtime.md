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
- **模型来源（ID03 / D-05）**：Pi 的 provider 以编程方式注入内存 `ModelRuntime`（provider 名 `magpie`、应用 key `magpie-kanban-desktop`、`api: openai-completions`），不写 `~/.pi` 的 models.json；会话总是显式指定模型（目录完整 ID），不自动选默认模型、不回退到其它 provider；目录条目缺上下文窗口 / 最大输出 / 工具调用支持或为路由组时即「不可用」，不沿用 Pi 的默认能力值。#99 的目录来源是测试专用本机网关（`KANBAN_TEST_GATEWAY_URL`）；真实 Magpie 的发现流程见下方 #101 记录（与测试网关共用同一个 provider / 网关配置对象）。
- **SDK 隐式行为全部关闭（P2）**：内存设置关闭会话级自动重试、自动压缩、缓存预热；以「真实 SDK + 假网关」的接线测试证明一次 prompt 恰一次模型请求，网关 500 与流中断均不重试、不换 provider，SDK 发出的全部请求只到指定网关。
- **工具与审批（ID05）**：Pi 没有内置 permission 模式，工具是否执行完全由宿主决定——工具执行前的单一拦截点是 `packages/cli-host/src/pi/tool-gate.ts`（挂 SDK 的 `tool_call` 扩展事件；档位判定策略与审批桥是两个注入点，#102 在此挂三档权限）。#99 只有「请求」档语义（每个工具调用都询问）；「总是允许」的有效范围 = 本会话的同一实际操作；取消时拦截点立即 settle，迟到批准无效。启用工具 `read` / `edit` / `write` / `bash`（Windows 另加 `powershell`），不启用会联网下载二进制的 `grep` / `find`。
- **已接受的实现限制**
  - shortcut: 首版不做上下文压缩；复查触发条件：用户实际遇到上下文溢出失败（长会话上下文超限会以明确失败结束，需开新会话）
  - shortcut: #107 前不在 Worker 进程级清理凭据 / 代理环境变量（现有三 CLI 路径依赖它们）；Pi 的模型去向由构造保证（显式模型 + 内存凭据 + 不读 ~/.pi），Worker 只覆盖 `PI_CODING_AGENT_DIR` 与 `PI_OFFLINE` 两个 Pi 专属变量兜底；复查触发条件：#107 删除原生适配后改为进程级清理
  - shortcut: Pi 会话的 Skill、一次性标题摘要在 #99 为显式占位（`listCommands` 恒空、`summarizeTitle` 恒 null）；跨重启恢复与双视角转录的占位已由 #100 交付（见下节）；复查触发条件：#103 / #104 交付
- **取代 / 更新关系**：ADR 0001 的隔离 Worker 决定沿用不变；本 ADR 对 ADR 0003（标题摘要来源）与 ADR 0004（命令注册来源）的改写随 #103 / #104 落地时在此记录。

## 实施记录（#100，2026-12-02）

> 依据 spec #98 的 ID01 / ID02、US03 / US08 / US09，调度员裁决（P5 / P9 / P10）与「三种时序」实证；证据见 `docs/acceptance/pi-session/ACCEPTANCE.md`。

- **登记先于一切（ID01）**：Pi 会话创建阶段不发任何事件，第一条事件来自应用生命周期登记（`sessions` 落库）之后的发送；事件泵在 `engine.process` 之前有登记守卫（`SessionStore.hasRegistered`）——未登记、已删除、已归档会话的 Skill 观察不进证据链（运行时事件的「创建窗口期放行」语义不变）。
- **Pi 进 tracker 来源词表**：需求卡入口创建的 Pi 会话要落关联事件（`link`），事件的 `cli` 取自 `TRACKER_CLI_BY_APP`；该映射此前按 `string` 键入、没有 `pi`，#99 把 `pi` 加进 `CliKind` 时编译器带不出这一处，结果以 `cli=null` 落事件被 tracker 拒绝（会话已建成、关联失败）。#100 起 tracker `CLIS` 与 `trackerCliSchema` 增 `pi`（词表只增不删），`TRACKER_CLI_BY_APP` 改为按 `CliKind | "pty"` 键完备（`CliKind` 再扩员即编译错）。
- **「已接受 / 已落盘」判定点**：`sendTurn` 的「已提交」= 运行时已接受（`prompt()` 的 `preflightResult("started")`）且用户消息已落盘（该用户消息 `message_end` 之后；SDK 在此刻同步写入会话文件，文件只在首条 user / assistant 消息落盘时创建）。SDK 先持久化用户消息、再发首个模型请求，所以「会话文件不存在」⇒ 首条未被接受且尚未发出任何模型请求。判定实现在 `packages/cli-host/src/pi/prompt-acceptance.ts`。
- **首条回执丢失不重跑（ID01）**：`sendTurn` 以非 `AdapterError` 失败（= 回执不可信，典型是 Worker 在登记后、IPC 响应前死亡）时，Main 按已登记身份查 Pi 会话文件是否存在（`SessionProcesses.hasPersistedHistory`；生产装配 `createHostedSessionProcesses`）——存在则保留登记行并置断开（恢复入口可读回历史），不回滚、不重发；不存在、或 adapter 明确拒绝（`AdapterError` = 未接受）则沿用「终止 + 删行」回滚，不留空壳会话。
- **Pi 会话目录与身份（细化 D-04）**：历史文件 = `<userData>/pi-sessions/<ISO 时间戳（: 与 . 换成 -）>_<Pi 会话 id>.jsonl`，`nativeSessionId` = Pi 会话 id = `toPiSessionId(应用会话 id)`；定位规则单源在 `packages/cli-host/src/pi/session-file.ts`（Main 的落盘探针与 Worker 的历史读回共用），读回时校验会话头 id 与登记身份一致。
- **只读查看历史（US09，P10）**：`packages/cli-host/src/pi/session-history.ts` 自己读文件，用 SDK 纯函数 `parseSessionEntries` + `buildSessionProjection` 取活动分支，投影为现有 `ChatEvent`（助手文本 / 工具卡，`seq` 从 1 起单调、合并键由条目 id 派生）与 `TranscriptEvent`（user / assistant 双视角，经验提取用）；不对历史调用 `SessionManager.open()`，旧版本文件只在内存里按 SDK 迁移规则升级。读不回按具体原因拒绝：文件不存在 / 不是有效会话文件（空文件、缺会话头、身份不一致）/ 版本高于当前支持 / 无法读取——不返回空历史冒充。渲染端：断开的 Pi 会话被选中即自动只读读回（只发 `session:readHistory`，不启动 Agent、不调模型），「恢复会话」只重连、不重读历史。
- **恢复（US09）**：`resume` 以 `SessionManager.open` 续接同一会话文件（Pi 继续作为唯一写者往后追加），seq 接在只读投影之后；模型取已登记的选择（`AdoptSessionInput.model`，#101 接 DB 列），否则取会话文件记录的最后一次 `model_change`；网关不可用 / 模型已不可用 / 历史读不回时明确拒绝，不回退到别的模型。重启收养（`adoptSession`）只登记断开态，不自动重发任何消息；没有结果的工具调用由 SDK 在下一次请求里补「No result provided」，不重新执行。
- **Worker 失联（ID02，US08）**：Main 侧 `worker-loss` 把未归档、非断开的结构化会话统一置 `disconnected` 并经 `session:event`（新增 `disconnected` 成员）通知渲染端（恢复入口 = 断开态）；`CliHostClient` 为每代 Worker 编号，已退出代次迟到的 event / log / 响应一律丢弃；失联后的下一条命令按需重建 Worker——重建前先等上一代的 Job 残留终止完成（新旧 Worker 进同一个命名 Job，迟到的终止会把新 Worker 一并杀掉），重建后先把未归档会话重新收养为断开态再投递命令；全量 `dispose` 在 Worker 已退出时立即完成，退出序列不再挂在已死进程上。渲染端按 DB 行状态登记恢复会话（应用重启后 Main 已收养为断开态；渲染端单独重载时在线会话不再被误显示为断开）。
- **已接受的实现限制**
  - shortcut: 只读历史不显示用户消息——历史投影沿用 ChatEvent 13 成员冻结契约（ADR 0003，无 user 成员），读回的时间线只有助手 / 工具条目，用户提问只在 `TranscriptEvent`（经验提取）里可见；在线期间本地回显的用户气泡不受影响；复查触发条件：用户反馈重启后的历史视图缺少自己的提问，或 ADR 0003 的 ChatEvent 契约重开
  - shortcut: 删除会话不清理其专用历史文件（沿用「删除会话不删原生历史文件」的既有语义）；复查触发条件：专用目录体积成为问题
  - #100 记下的「所选模型已不在目录时，断开的 Pi 会话无法恢复也无法重选模型」已由 #101 收口（会话级模型持久化 + 断开态重选，见下节）

## 实施记录（#101，2026-12-03）

> 依据 spec #98 的 US04 / US05、ID03、TD02 / TD05 与「UI 原型验收」，调度员裁决（D-05 第 6–9 条、§2 的 B / C / D / E / M / O / S）；证据见 `docs/acceptance/pi-model/ACCEPTANCE.md`。

- **网关发现与身份校验**（D-05 第 6 条）：`packages/cli-host/src/pi/gateway-discovery.ts`。候选 = `<配置目录>/gateway.json` 的 `addr`（配置目录 = `$XDG_CONFIG_HOME/magpie`，否则 `~/.config/magpie`）→ 回退 `config.magpie.defaultAddr`（缺省为 Magpie 文档默认 `127.0.0.1:3425`，不硬编码在代码里）；每个候选 `GET /api/hello` 且 `name === "magpie"` 才采用，每次拉目录前重新发现（Magpie 重启换端口后照常连上，不缓存地址）。只连本机回环地址（通配绑定地址归一到 `127.0.0.1`，非本机 `addr` 不采用）；不读 `settings.json`，日志只记地址。来源状态可区分：候选全部连不上 = 未运行（新增错误码 `E_GATEWAY_UNREACHABLE`），有服务应答但不是 Magpie = 连错了服务（新增错误码 `E_GATEWAY_MISMATCH`）。测试 env `KANBAN_TEST_GATEWAY_URL` 设了即唯一候选（不读 gateway.json、不试默认地址，测试永不触碰真实 Magpie），同样做身份校验——#99 记录的「目录来源是测试网关、真实发现归 #101」至此取代。
- **目录与模型可用性**（D-05 第 7–9 条）：`ModelEntry` 增加 `availability` / `unavailableReason`。目录条目缺上下文窗口 / 最大输出 / 工具调用支持 = 资料不足，`group/` 开头 = 路由组；二者在选择器里列为不可选并给出原因（不隐藏、不用于任何请求）。Pi 运行时只注册可用条目，不沿用 Pi 默认的 128K / 16384；成本按目录每 token × 1,000,000。所选完整 ID 的判定是 ipc-schema 的纯函数 `judgeModelSelection`（不在最新目录 = 已移除），创建 / 恢复 / 切换前统一校验（`model-selection.ts`）：已移除 / 资料不足 / 路由组各自明确拒绝，不换模型、不回退到其它 provider。
- **会话级选择与持久化**（US04）：`sessions` 表 v6 加可空 `model` 列（存量行为 NULL = 未登记，恢复时沿用会话历史记录的模型）；创建随行落库，`session:setModel` 成功后落库（失败不落库）；启动收养与取消归档把登记的模型传给 `adopt`，`resume` 以它为准。断开的 Pi 会话允许重选模型（Main 对 Pi 的断开态放行；adapter 只校验目录并登记选择、不发请求），恢复时用新的选择；其它 CLI 的断开会话仍拒绝（#107 前不改）。
- **输入区**（裁决 B / C / D / E / M / O / S）：Pi 会话 / 草稿用 `PiModelChip`（button chip、无手输；ArrowDown 打开并聚焦首个可用项、面板内 Esc 关闭回焦、选项两行 = 名称 + 完整 ID）+ `PiModelStatusBar`（输入框下方警示色原因 + 可定位的原始信息 +「重试」）。「重试」、打开面板与 Pi 会话重连都只刷新目录（`ModelCatalog.refresh`），不改变已选模型、不代发草稿。新草稿不自动选默认模型、也不继承当前会话的选择（chip「选择模型」，手选后才能发）。来源状态由纯函数 `derivePiModelView` 派生：目录取不到（未启动 / 错误服务 / 读取失败）、目录为空、全部不可用、所选已移除、所选不可用——各有文案与禁发门控。旧 CLI 的 `ModelCombobox` 行为不动（#107 清理）。
- **TD05 解析器**：`codex-model-resolve.ts` 的 `resolveCodexWhitelistModel` 把 `KANBAN_CODEX_MODEL` 白名单短名按序映射为「明确来源 provider/短名」的目录完整 ID（排除路由组与资料不足条目；全不匹配报错，调用方据此零请求）。A 类用合成目录验证；真实模型运行门禁的用法见 `docs/testing.md`「真实模型运行门禁（TD05，Pi + Magpie）」。本票未跑真实模型。
- **已接受的实现限制**
  - shortcut: 重启后若所选模型已不在目录，chip 用完整 ID 而不是显示名标「（已移除）」（显示名只取目录与本进程记忆，不持久化）；复查触发条件：用户反馈可读性问题，或 `sessions` 表需要持久化显示名
  - shortcut: 目录不做自动轮询——所选模型在会话运行中被移除且用户未刷新目录时，发送仍按原完整 ID 发出并由网关回 404（回合以明确失败结束、错误卡显示网关原文）；刷新入口是「重试」、打开面板与重连；复查触发条件：用户反馈需要自动探测目录变化
- **原型入库**：`docs/prototypes/pi-magpie-runtime.prototype.html`，SHA-256 `c520496590ef7575aa96b79775bc17b23905d0fc4cac8f40631f81dc6ea15ad9`（与 spec #98「UI 原型验收」一致）；根 `.gitattributes` 对该文件关闭行尾转换，各平台检出字节一致。

## 实施记录（#104，2026-12-03）

> 依据 spec #98 的 US12 / US13、ID06、TD03–TD05 与调度员裁决 §6；证据见 `docs/acceptance/magpie-one-shot/ACCEPTANCE.md`。本票未跑真实模型（真实 Magpie 验证单独授权）。

- **一次性无工具模型调用（ID06）**：`packages/cli-host/src/pi/one-shot-completion.ts` 的 `OneShotCompleter` 是标题摘要与需求经验提取共用的窄接口（完整模型 ID + 消息 + 超时 → 文本，或明确错误）。它与聊天共用同一个 Magpie 网关配置对象和同一个 `ModelRuntime`（发现网关 → 拉目录 → 注册 provider），请求不带工具、`maxRetries: 0`，失败不重试、不换模型、不启动任何 CLI 进程；取消与超时经同一个 `AbortSignal` 中止在途请求（调用级结果：取消 → `cancelled`，超时 → `timeout`，请求失败 → `failed` 带网关原文）。发请求前先按最新目录校验所选模型：已移除 / 资料不足 / 路由组 → 零请求并以可定位原因失败；网关不可达 / 连到的不是 Magpie 沿用 #101 的来源状态错误码（`E_GATEWAY_UNREACHABLE` / `E_GATEWAY_MISMATCH`）。
- **wire 扩展**：`CliDirectory` 新增可选的 `completeOnce` / `cancelCompleteOnce`（目录级命令：有 cli 维度、无会话上下文），`HostCommand` 自动派生两个 kind；无此能力的运行时按明确错误拒绝。Main 侧命令摘要只记 `callId`，消息正文不进日志。
- **需求经验提取（US12；取代原先固定拉起 Claude headless 的生成）**：提取管线只在 `extractSegment` 一处换了生成来源——`bridges.completeOnce({ callId, model, messages, timeoutMs })` 取代 `bridges.runOnce({ cli: "claude", … })`；读取、分段、校验、来源 clamp、合并、落库、事件与取消全部原样复用，进程形态的三层隔离（临时 cwd、全新 session id）随进程一起消失。桥的接线不再绑在 `adapter.capabilities.runOnce` 上：`apps/desktop/electron/main/extraction-bridges.ts`（`createExtractionBridges`）把 Pi 运行时目录面的一次性调用（`adapter.forCli("pi")`，经 cli-host wire 到 Worker）装配为提取桥。
- **提取用模型（裁决 §6，调度员的假设）**：需求下最近活跃、且已登记模型选择的关联 Pi 会话的已选模型完整 ID（`pickExtractionModel`；活跃 = 会话行的最近活跃时间，从未活跃的会话排在有活跃记录的之后）。解析不出（关联里没有 Pi 会话 / 都没有模型选择）时批次 `failed` 并显示原因，不拿别的运行时的会话顶替、不换模型、不用路由组。
- **读取范围**：读取桥只放行 Kanban 托管的 Pi 会话（#100 的只读历史投影）；其它运行时的关联会话（旧原生 CLI / 演示 Fake）在读之前就列为缺项并给出原因——不启动其进程、不提取旧会话历史（Out of Scope）。来源 Session 的 cli 标签按会话关联时的口径（Pi 会话标 `pi`；`TRACKER_CLI_BY_APP` 自 #100 起含该映射）。
- **标题摘要（ADR 0003 决策 3 在 Pi 路径的实现）**：`PiAdapter.summarizeTitle` 的素材是该会话只读历史的双视角转录（复用 `buildSummaryTranscript` / `buildSummaryPrompt` / `toTitleLine`），模型是该会话自己的已选模型（已登记的选择，否则会话历史记录的最后一次选择）；能力位 `summarizeTitle` 自 #104 起为 true。触发点（`adapter-events.ts` 的首轮 idle）、`title_source` 四态门控、手动标题权威、失败退回派生标题、「每会话本进程一次、失败静默不重试」全部不变（这两个模块未改）。CLI 专属的 `runTitleOneShot` 不再被 Pi 路径使用，随 #107 清理。
- **取代 / 更新关系（ADR 0003）**：决策 3 里「`CliAdapter.summarizeTitle` 由各 CLI 以一次性进程实现」在 Pi 路径上由本记录的一次性无工具调用取代；决策 1 / 2 / 4 / 5（四态状态机、派生挂 IPC 层与单一写者门控、手动重命名入口、迁移）不变。ADR 0003 顶部的状态说明行随 #105–#107 统一补。
- **测试基建**：测试网关脚本新增 `routeByPrompt` / `isTitleSummaryRequest` / `lastUserText` / `titleSummaryUnavailable`——Pi 会话首轮后多出的标题摘要请求，在只验证其它特性的整机用例里一律回 500（标题保持派生标题）且不占用对话脚本的序号。`apps/desktop/tests/e2e/memory.e2e.test.ts`（真实 Claude headless 提取预演）验证的路径已不存在，随本票移除。
- **已接受的实现限制**
  - shortcut: 一次性调用的模型输出因达到最大输出长度被截断时直接按失败处理（原因可定位），不做续写；复查触发条件：用户实际遇到长段提取被截断的失败
  - shortcut: 一次性调用不设独立的并发上限（需求内提取本就串行；标题摘要每会话至多一次）；复查触发条件：出现多需求并行提取压垮网关的反馈

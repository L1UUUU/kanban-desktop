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
  - #99 记下的「#107 前不在 Worker 进程级清理凭据 / 代理环境变量」shortcut 已于 #107 升级为 Worker 进程级清理（见下方 #107 实施记录）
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

## 实施记录（#102，2026-12-03）

> 依据 spec #98 的 US06–08、ID01 / ID02 / ID05，调度员裁决（§2 的 A、§3 的三行、P6 / P9）；证据见 `docs/acceptance/pi-approval/ACCEPTANCE.md`。

- **三档权限落在工具执行前的单一拦截点（ID05）**：`packages/cli-host/src/pi/tool-policy.ts` 是纯判定——每个工具调用到来时，拦截点读取该会话*当下*的档位再判定。「请求」每个工具动作逐次确认；「自动」（缺省）只放行「项目目录或本会话已加载 Skill 目录内、可确认的只读操作」（`read`），写文件（`write` / `edit`）、执行命令（`bash` / `powershell`）、越出范围、无法确认一律进入审批；「完全访问」显式选择后直接执行。没有任何动作被直接「拒绝」——拿不准就问。
- **路径「可确认」的含义**：按 SDK 内置工具的同款规则把参数里的路径解析成绝对路径（剥离 `@` 前缀、Unicode 空白归一、Git Bash 盘符路径、`~` 展开、`file://` URL、相对路径按会话工作目录拼接并消解 `..`），再跟进符号链接 / junction 取真实路径，最后与同样取了真实路径的范围目录比较（分隔符归一、Windows 大小写不敏感、按目录边界比较）。目标不存在、路径不是字符串、范围目录解析不了都按「无法确认」进入审批——放行的只会是工具实际会读到的那个文件。
- **「总是允许」= 当前会话内的同一实际操作**：操作键 = 工具名 + 规范化后的目标（路径工具用真实绝对路径——写同一文件的不同内容仍是同一操作；命令用规范化空白后的命令行；其余工具退回「工具名 + 规范化参数」）。记忆挂在每会话的 `ToolGate` 实例上，不跨会话；「允许一次」不留记忆。
- **多个工具请求以请求标识绑定**：请求标识 = SDK 的 `toolCallId`；决策只按标识查表，不存在 / 已决 / 已取消一律 `E_APPROVAL_EXPIRED`，同一标识回复两次只执行一次，用一个请求的标识回复另一个会被拒且后者仍待决。SDK 对同一条助手消息里的工具调用是「逐个准备（含审批钩子）、全部就绪后一起执行」，所以任一时刻每个会话至多一个待决审批——沿用单卡界面不丢请求（被拒的调用在准备阶段即终结，其 `tool_completed{denied}` 可能先于获准调用的结果到达，界面按 `itemId` 归并不受影响）。
- **会话级权限档位的下发与持久化（US07）**：新增 `session:setPermMode` 通道——Main 先把档位交给运行时（`CliAdapter.setPermMode`，各适配器必选；Pi 的拦截点在下一次工具调用即读到，原生 CLI 只记录会话档位、当前进程不变），成功后写回 `sessions.perm_mode`；运行时拒绝时不落库、错误直达调用方，界面回滚。重启收养 / 取消归档 / 断开后恢复都按库里的档位把会话交给运行时。断开的会话也可以切档。
- **取消的两种时机（US08，P9）**：等待审批时取消——输入区在 `waiting` 状态同时给出「停止输出」与「发送」（等待期间仍可发消息进队列）；取消后终态顺序固定为 `turn_interrupted → session_status interrupted`，队列清空（排队消息不自动发送），迟到的批准 `E_APPROVAL_EXPIRED`，工具未执行。执行工具时取消——SDK 在 abort 时结束命令进程树，工具卡「已中断」；命令进程始终在我方命名 Job 内（ADR 0001 的 Windows 保护不变）。Worker 断开后：未决审批随进程消失，迟到的批准在会话以断开态重新收养后被拒，旧代次 Worker 迟到的消息由代次守卫丢弃——都不能触发工具执行。
- **已接受的实现限制**
  - shortcut: 「总是允许」的记忆只存在于在线会话——断开 / 重启后失效，同一操作需重新确认；复查触发条件：用户反馈重启后重复确认同一操作成为困扰
  - shortcut: 自动档下「读一个不存在的文件」也进入审批（目标无法确认）；复查触发条件：实际使用中此类审批明显扰人
  - shortcut: 会话已加载的 Skill 目录尚未进入自动档的放行范围（`attachPiSession` 构造策略作用域处 `skillDirs` 恒空，#103 接入 Skill 目录时在该处给出即可，策略侧已按「任一已加载 Skill 目录内」实现并有表驱动测试）；复查触发条件：#103 交付

## 实施记录（#103，2026-12-03）

> 依据 spec #98 的 US10 / US11、ID04、TD03 / TD04 与「UI 原型验收」的 Skill 查找、菜单与手输等价、需求回跳状态，调度员裁决（F / G / H / Q）；证据见 `docs/acceptance/pi-skill/ACCEPTANCE.md`。

- **Skill 目录（US10 / ID04）**：以会话实际工作目录发现项目各级 `.agents/skills`——从 cwd 向上到 git 仓库根（`.git` 所在目录，含）为止，没有仓库根则到文件系统根（与 Pi 的祖先遍历同规则；SDK 的 `collectAncestorAgentsSkillDirs` 未导出，`packages/cli-host/src/pi/skill-dirs.ts` 按同一规则实现并用 A 类测试固定）——以及用户级 `~/.agents/skills`（定位根经 `skillHomeFromEnv`：测试专用 `KANBAN_TEST_SKILLS_HOME` 优先，缺省当前用户主目录；测试运行器配置经 `scripts/test-skills-env.ts` 把它缺省指向一个不存在的目录，整机与 rig 测试默认不读测试机真实的用户级目录）。加载顺序即同名优先级（Pi 先到先得）：最近的项目目录 > 更远的项目目录 > 用户级；用户级目录落在祖先链上（会话目录在家目录之下且无仓库根）时只按用户级计。会话资源加载器 `noSkills: true` + `additionalSkillPaths`（项目目录在前），保持项目不受信（`projectTrusted: false`），不加载磁盘扩展 / 包 / 上下文文件 / `~/.pi`——A 类「扩展了的本机环境」夹具证明别处的 Skill、扩展、带安装脚本的包不会被自动加载或安装。Skill 引用文件按 Skill 目录解析（展开块带 `location` 与 `References are relative to <baseDir>`，由 SDK 负责）。
- **菜单与手输同一目录、同一入口（裁决 F / G / Q）**：`composer:listCommands` 对 Pi 会话返回经 SDK 公开读取能力（`loadSkills`，与会话加载器同一条读取路径）读出的目录表，只认声明式（`SKILL.md`）且名称合规的条目；`CommandEntry` 新增 `sourceRelPath` 作菜单副行（原型 F4）。菜单接受只把 `/name ` 置入输入框；发送链不改写文本，宿主在 Worker 的发送入口（`PiAdapter.sendTurn` → `skill-command.ts`）做首词解析：命中 → 以 `/skill:<name> [args]` 调 `session.prompt()`（展开只在 `prompt()` 内部发生），未命中 → 原样文本（ADR 0004 未知输入降级）。名称匹配区分大小写（与运行时一致）；`disable-model-invocation` 的 Skill 仍可显式调用、不向模型广告。识别提示行「已识别 <name>，发送后等待运行时确认。」只看首词与同一份目录，与运行时解析共用切分单源（`parseCommandInvocation`）。
- **可信观察（US11）**：应用自己持有三项依据，全部成立才发一条 verified `SkillObservation`（`cli: "pi"`、`source: "pi-skill"`）——① 匹配：首词命中会话运行时目录（资源加载器已加载的同一份）；② 加载成功：运行时接受的 user 消息整篇是 Pi 展开的 skill 块，且 `name` / `location` 与 ① 命中的目录条目一致（公开函数 `parseSkillBlock`）；③ 回合接受：`agent_settled` 且未取消、助手消息未出错。`eventId = pi-skill:<应用会话 id>:<turnId>:<skill>:<加载时刻>`（加载时刻 = 运行时落盘的 user 消息时间戳，`occurredAt` 同值），重复投递靠 Tracker 的幂等集与 `INSERT OR IGNORE` 去重。正文里伪造的 skill 块（没有 ①）、模型自述、模型自己 `read` SKILL.md、取消 / 失败的回合都不发。命中的 Skill 文件在发送时读不到 → 回合以明确失败收口（`E_INTERNAL` 指明 Skill 与文件），不把未展开的命令文本发给模型、不计证据。来源词表：`skillObservationSchema.cli` 增 `pi`（只增不删；tracker 与看板的词表自 #100 已含）。
- **三档权限的作用范围（US07，接上 #102 留下的挂点）**：`attachPiSession` 把同一组 Skill 根目录（项目各级从近到远 + 用户级，只含实际存在的）同时交给资源加载器与 #102 的 `ToolScope.skillDirs`——自动档放行这些目录内可确认的只读操作（Skill 的引用文件不必逐次审批）；会话目录与 Skill 目录之外的读、任何写与命令仍进审批。注意项目级 Skill 目录若就在会话目录之下，本就被「项目目录」规则放行；这条接线起作用的是落在会话目录之外的两类——子包会话的祖先目录 Skill 与用户级 Skill。
- **发起会话（裁决 H）**：需求投影增加 `originSessionId`（自动建卡时 = 触发该 Skill 观察的会话；手动建卡为 null），不新增数据库列——Tracker 是事件溯源，重放即重建；已存的旧证据值不迁移（旧需求重放后同样得到发起会话）。看板卡片与详情关联区提供「返回发起会话」；发起会话已解除关联或没有标识时按现有「关联会话」列表处理。时间线对 Pi 的 verified 观察显示回执行，关联需求后提供「查看已建需求」。
- **取代 / 更新关系（ADR 0004）**：ADR 0004 的三条判据、「第一方内置命令冻结为零」与「未匹配的 `/foo` 作为普通文本原样发送」原样保留；被本记录更新的只是**内容源**——斜杠菜单的内容源由各 CLI 命令源（claude skills / codex prompts / opencode 原生命令）换成 Pi SDK 从用户及项目 `.agents/skills` 读出的 Skill 目录（Pi 会话归「Skill」分组，`/name` 由宿主解析为 `/skill:<name>`）；旧 CLI 的菜单与派发在 #107 删除原生适配前保持不变。
- **已接受的实现限制**
  - shortcut: 只读历史读回不显示 Skill 回执（回执由实时的 SkillObservation 驱动，不是 ChatEvent 成员；ADR 0003 的 13 成员冻结）；复查触发条件：用户反馈重启后看不到已确认的 Skill 调用
  - shortcut: `requirements` 投影表不带发起会话列（看板读回走 `engine.snapshot()` 内存态，由事件重放重建）；复查触发条件：出现需要直接查投影表取发起会话的消费方
  - shortcut: Pi 原生命令形态 `/skill:<name>` 不在菜单里、不计证据（用户直接手输时 Pi 会展开，但应用没有「匹配」依据，不建卡）；复查触发条件：用户反馈需要支持该形态
  - shortcut: 项目上下文文件（`AGENTS.md` / `CLAUDE.md`，裁决 P1「只加载会话工作目录内的」）本票未启用，资源加载器仍不读上下文文件；启用时须用 `agentsFilesOverride` 把 SDK 的祖先遍历限制在会话工作目录内（SDK 默认走到文件系统根，会把家目录的上下文文件也带进来）；复查触发条件：用户需要项目上下文文件注入系统提示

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

## 实施记录（#105，2026-12-04）

> 依据 spec #98 的 US01–05 / US08 / US10–13、ID01–02、TD04–05 与「UI 原型验收」，调度员裁决（§2 的 I / J / K / R、§3、§7、§8）；证据见 `docs/acceptance/pi-default-switch/ACCEPTANCE.md`。

- **默认入口切换与独立 PTY（US01 / US03，裁决 I / J / K）**：`apps/desktop/src/lib/cli-catalog.ts` 声明单源默认运行时 `DEFAULT_NEW_SESSION_CLI = "pi"`。侧栏项目行「＋」（`Sidebar.tsx`，`data-testid="project-new-session"`、`aria-label="新建会话"`）改为常驻且键盘可达，点击或 Enter 直接打开 Pi 聊天草稿（不再弹 `NewSessionCliMenu`）；需求详情关联区「＋ 新建会话（自动关联）」（`RelatedSessionsArea.tsx`，`data-testid="card-new-session"`）直接切回聊天并打开携带 `requirementId` 的 Pi 草稿（首条消息被接受后完成关联；项目入口会话仍可经 `kanban:link` 稍后关联）。侧栏「PTY 终端（本应用创建）」分组下常驻独立入口「＋ 打开终端」（`data-testid="open-pty-button"`，无当前项目时禁用），走现有 `openSessionDraft({ kind: "pty", projectId })` 并在非聊天视图发起时同步切回聊天区。无会话空态（`ChatPane.tsx`）隐藏禁用输入框占位，与原型 F0 对齐。
- **既有 Fake 演示型整机用例的过渡（裁决 §7）**：扩展 #101 引入的测试专用开关 `KANBAN_TEST_BOOT_DRAFT_CLI` 覆盖 `ChatWorkspace` 的新建草稿默认运行时（生产装配不设该变量 → 项目与需求卡「＋」默认 Pi）；16 个依赖 Fake 演示的既有 C 类 spec 通过该开关维持原有 Fake 覆盖面并机械切换建会话/开终端步骤；仅服务已停用路径的 6 个用例（`residue` 3、`cli-status` 2、`stage4` I-4 1）标记 `test.skip` 并保留至 #106 随停用代码一并删除。
- **生产装配停止整机 CLI 残留扫描（ID02，裁决 §8）**：主进程入口 `apps/desktop/electron/main/index.ts` 不再接线 `createResidueController`、`residue:ipc` 处理器、`app:event` 推送、`ready-to-show` 扫描与 `KANBAN_TEST_RESIDUE_JSON`；renderer 根组件 `apps/desktop/src/App.tsx` 不再渲染 `ResidueBanner`、不订阅 `onAppEvent`、不拉取 `residue:detect`。底层模块（`residue-service.ts`、`residue-controller.ts`、`ResidueBanner.tsx`、`NewSessionCliMenu.tsx`、`cli-status-service.ts` 等）与单测按两步退出方案保留至 #106 删除，但生产路径不可达（`production-assembly.test.ts` 与打包产物 `pi-packaged-switch.spec.ts` 双层验证）。
- **外部 CLI 隔离与打包产物证据（US02 / TD04）**：打包验收 `pi-packaged-switch.spec.ts` 使用 Electron 原生 `--user-data-dir=<临时目录>` 隔离数据且显式移除 `KANBAN_USER_DATA`（避免 `e2eIsolated` 短路假绿，同时不触碰用户真实数据），实证 `app.getPath("userData")` 严格落在临时目录、`residue:ipc` 无已注册处理器；在本机真实 `codex.exe`（`app-server` 零提示 + 死代理封锁出网，不产生任何模型请求）于同目录和异目录、启动前和运行中并存的情况下，无顶部残留警告、不增应用会话、已有 Pi 会话状态不变、无需求事件，正常退出 Kanban 后 4 个外部 CLI 与 Magpie 均继续运行。

## 实施记录（#106，2026-12-04）

> 依据 spec #98 的 US01–03 / US13、ID02、TD04–05 与调度员裁决（§3、§7、§8）；证据见 `docs/acceptance/cli-cleanup/ACCEPTANCE.md`（并复验 `docs/acceptance/pi-default-switch/` 同版原型截图）。

- **残留治理全链删除（ID02，裁决 §8）**：彻底移除 #105 已在生产装配中卸线的残留扫描、关联推测、横幅和清理入口——包括 Main 侧 `residue-service.ts`、`residue-controller.ts`、`ipc.ts` 的 `handleResidueIpc`、`KANBAN_TEST_RESIDUE_JSON` 种子、ipc-schema 的 `residue.ts` / `IPC_CHANNELS.residue` / `appEventSchema`、preload 的 `invokeResidue` / `onAppEvent`、renderer 的 `ResidueBanner.tsx`、cli-host 仅服务残留检测的候选并集（`listExeChainCandidates` / `list*ExeCandidates` / `dedupePaths`）以及 `e2e/residue.spec.ts` 与 stage4 I-4 用例。
- **安装探测全链删除**：彻底移除旧原生 CLI 安装探测与菜单灰置入口——包括 Main 侧 `cli-status-service.ts`、`ipc.ts` 的 `handleCliStatusIpc`、`index.ts` 的 `cli:status` 装配与 `KANBAN_TEST_CLI_STATUS_JSON` 种子、ipc-schema 的 `cli-status.ts` / `IPC_CHANNELS.cliStatus`、preload 的 `invokeCliStatus`、renderer 的 `ChatTransport.invokeCliStatus` / `use-cli-status.ts` 与无消费方的 `NewSessionCliMenu.tsx` 以及 `e2e/cli-status.spec.ts`。原生适配暂留的 `RealCliKind` 收拢至 `packages/cli-host/src/exe-registry.ts` 本地，留待 #107 随原生适配一起删除。
- **保留边界（裁决 §3）**：
  - `listChildPids` 能力面跨 cli-host 契约、wire 与合同测试，本票只消除其在 Main 侧的全部消费，能力面本身留待 #107 删除；
  - `packages/cli-host/src/turn-kernel.ts` 与各 adapter 的 `onResidue` / `onApprovalResidue` 是回合终态收口钩子（同名不同义），原样保留并由 `production-assembly.test.ts` 反面护栏守住；
  - 原生 CLI 适配代码（codex / claude / opencode adapter、exe `resolve*` 探测链、`AdapterRouter` 分支）与 Fake 演示替身留待 #107；历史验收报告与 PNG（含 stage4 残留报告与截图）不删除，只追加退役头注。
- **取代 / 更新关系（ADR 0001 / #40 残留治理）**：ADR 0001 确定的 utilityProcess 隔离边界与 Windows 命名 Job Object（`KILL_ON_JOB_CLOSE`）生命周期保护继续沿用（对象由旧原生 CLI 子进程收敛为 Pi Worker 启动的应用自有工具进程）；#40 阶段 4 引入的整机 CLI 进程扫描、关联推测、顶部通知条与确认式清理（`residue:ipc` / `app:event`）以及 #80 引入的 `cli:status` 原生 CLI 安装探测已被本记录与 #105 取代退出。历史 ADR 正文不回改。
- **外部 CLI 启停隔离与打包产物复验**：在 `pi-default-entry.spec.ts`（用例 ⑤）与打包态 `pi-packaged-switch.spec.ts` 中补齐「运行中停止外部 CLI」的双向启停隔离断言、preload 旧桥已删除断言（`invokeResidue` / `onAppEvent` / `invokeCliStatus` 均不存在）、打包产物上的需求卡「＋」直开 Pi 草稿与独立 PTY 打开/退出验证；C 类规模同步收口为 34 spec / 100 用例。

## 实施记录（#107，2026-12-04）

> 依据 spec #98 的 US02 / US09 / US11–13、ID01–04 / ID06、TD04–05 及 Out of Scope，调度员裁决（§3、§5 P4、§7），并并入 #110（`packaged-smoke.cjs` 退役）与 #111（`docs/testing.md` B 类清单与 `GLOSSARY.md` 指向）。

- **生产装配 Pi-only 与原生适配清理（AC1）**：
  - `packages/cli-host/src/host/desktop-adapters.ts` 移除 codex / claude / opencode 三个原生分支与 `KANBAN_DISABLE_*` 回落；生产装配只允许 `cli === "pi"` 构造 `PiAdapter`，对已退役三 CLI、`fake` 与未知运行时均抛 `AdapterError("E_INTERNAL")`。`AdapterRouter` 构造预热不再枚举三原生 CLI；`createHostedAdapter` 与 `buildWorkerEnv` 移除三原生 exe / `*_BIN` 传参。
  - 删除 `packages/cli-host/src/{codex,claude,opencode}/`、`{codex,claude,opencode}-adapter.ts(.test.ts)`、`exe-registry.ts`、`exe-probes.ts`、`exe-chain.ts(.test.ts)`、`skill-conflicts.ts(.test.ts)`、`frontmatter.ts(.test.ts)`、`tool-path-extract.ts(.test.ts)`、`host/run-once.ts(.test.ts)`、`one-shot.ts(.test.ts)` 及废弃 `tests/fixtures/`；保留 Pi 共用的 `session-error.ts`、`turn-kernel.ts`、`title-summarize.ts` 纯函数、`host/{cli-host,wire,port-handler,job-guard,worker}.ts`。移除 `packages/cli-host` 对 `@kanban/tracker` 的独占依赖并同步 `pnpm-lock.yaml`。
  - 移除 `listChildPids` / `runOnce` / `cancelRunOnce` 能力面与 wire 命令、`packages/tracker` 的 `transformHookEvents`、`composer:expandCommand` 通道（`kanban:ipc` 总表 30 → 29 子通道）、`slash-dispatch.ts` 的 codex 客户端展开分支、Claude `skillConflicts` 提示条，以及 `cli-catalog.ts` 无消费方的 `inNewMenu` / `NEW_MENU_CLIS`。
- **FakeAdapter 去留与生产不可达性（DECISIONS §7）**：判定**保留** `FakeAdapter`（仍服务于 19 个有效 UI 行为整机 spec 与大量 A 类密封测试），但严格收口至测试专用开关 `KANBAN_TEST_FAKE_ADAPTER=1`（生产装配绝不设置，工厂只在开关下产出 Fake）；同时生产空项目启动保持原型 F0 空态「暂无会话」，不再自动打开「演示会话 · Fake」草稿。「将 19 个 Fake 演示型整机用例迁到 Pi + 可控测试网关」另登记技术债 issue（`[out-of-scope]` + `needs-triage`）。
- **旧原生 CLI 会话隔离与存量数据读回（AC4，DECISIONS §3）**：
  - `projects` / `sessions` / `requirements` / `stage_events` / `memory_*` 存量行与全部来源词表枚举（`cliKindSchema`、`CLIS`、`trackerCliSchema`、`evidenceLevel`）保持原样不动。
  - 经 `isActiveStructuredCli` 单源门控：`adoptRestored` 只收养受支持运行时（生产仅 `pi`），旧 `codex` / `claude` / `opencode` 行绝不被 Fake 收养、不被 `worker-loss` 或 `auto-archive` 改写；`session:list` / `session:archivedList` 过滤掉旧原生 CLI 行（不展示为可恢复会话），`session:unarchive` 对已退役行明确拒绝。既有项目、旧枚举值阶段依据、需求总结、已保存知识及新 Pi 会话历史均经现有业务接口与打包产物复验可读回。
- **配置与启动横幅收口（DECISIONS §3）**：删除 `appConfigFileSchema.cliExe` 节（旧用户 `config.json` 中遗留的 `cliExe` 键由 zod `z.object` 容错剥离，不影响其余字段）；保留 PTY 自身契约 `terminal:create.command`（`pty-host.ts` 按路径形态或 PATH 探测解析，Main 注入 `cliExeOverride: () => null`）；启动横幅移除 `cliCodex` / `cliClaude` / `cliOpencode` 三个退役字段。
- **P4 升级为 Worker 进程级环境清理（DECISIONS §5 P4）**：原生适配退役后 Worker 内只运行 Pi（PTY 在 Electron Main 进程不受影响）。`packages/cli-host/src/pi/process-env.ts` 的 `applyPiProcessEnv` 在覆写 `PI_CODING_AGENT_DIR` / `PI_OFFLINE=1` 的同时，按大小写不敏感剥离代理（`HTTP(S)_PROXY` / `ALL_PROXY` / `NO_PROXY`）与 `@earendil-works/pi-ai` 内置各家模型 provider 凭据环境变量。
  - shortcut: Pi 工具子进程（`bash` / `powershell`）直接继承 Worker 进程的 `process.env`，因此进程级剥离后获批命令也不继承宿主环境中的代理与各家模型 API Key（需要时可在命令内显式设置或走独立 PTY 终端）；复查触发条件：用户反馈 Pi 工具命令依赖宿主全局代理或模型 API 凭据
- **测试、脚本与文档收口（AC3 / #110 / #111）**：
  - B 类由 12 文件收口为 3 个零 token 真实进程门禁：`packages/cli-host/tests/e2e/force-kill-job.e2e.test.ts`（改写为 Pi 工具子/孙进程 Job Object 覆盖）、`apps/desktop/tests/e2e/conpty.e2e.test.ts`（仅保留 PowerShell ConPTY）、`apps/desktop/tests/e2e/git-diff.e2e.test.ts`；三者全部实跑通过。
  - C 类删除 `slash-dispatch.spec.ts`；`kanban-real.spec.ts` 与 `memory-real.spec.ts` 改写为 Pi + 真实本机 Magpie（TD05，`KANBAN_CODEX_MODEL` 白名单完整 ID 解析）门控版本（只写不跑）；`pi-packaged-switch.spec.ts` 增加打包产物旧库读回与生产 Pi-only 验收用例；C 类规模收口为 33 spec / 99 用例。
  - 退役 `apps/desktop/scripts/packaged-smoke.cjs`（#110），保留 `index.ts` 回退 warn 与 `logger.ts` `console.error` 双写行为；同步 `docs/testing.md`、`docs/agents/navigation.md`、`docs/agents/domain.md`、`AGENTS.md`、`CODING_STANDARDS.md`（含 #111 `GLOSSARY.md` 指向与 B 类实况），为 `docs/cli-compatibility-matrix.md`、`docs/poc-results.md` 加历史头注。
- **取代 / 更新关系总汇（不回改历史 ADR 正文，在各历史 ADR 顶部加状态说明指向本 ADR）**：
  - **ADR 0001**（utilityProcess 托管与 Windows Job Object）：托管边界与 `KILL_ON_JOB_CLOSE` 机制沿用不变；受保护子进程对象由三原生 CLI 子/孙进程更新为 Pi Worker 启动的应用自有工具子/孙进程。
  - **ADR 0002**（三执行类测试体系）：D1/D2/D3 沿用不变；B 类被测真实进程范围更新为 Pi 工具进程 Job Object / 真实 PTY / 真实 git（全部零 token）。
  - **ADR 0003**（会话标题策略）：决策 1 / 2 / 4 / 5（四态状态机、派生挂 IPC 与单一写者门控、手动重命名权威与迁移）沿用不变；决策 3 的「三 CLI 一次性进程摘要」与 opencode 降级后果被本 ADR（#104 / #107）的 Magpie 无工具一次性调用取代。
  - **ADR 0004**（命令注册表治理）：第一方零内置、三条判据与未知输入降级沿用不变；决定 1 的「三 CLI 命令源」及 codex 展开派发被本 ADR（#103 / #107）的 Pi `.agents/skills` 目录源取代。


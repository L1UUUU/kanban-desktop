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

## 实施记录

> 以下记录 spec #98 全部交付并经评审收口后的**当前最终架构**。各阶段逐票验收证据归档于 `docs/acceptance/pi-packaged/`、`pi-session/`、`pi-model/`、`pi-approval/`、`pi-skill/`、`magpie-one-shot/`、`pi-default-switch/` 与 `cli-cleanup/`。

### 最终架构

- **隔离 Worker 与生产 Pi-only**：生产结构化聊天唯一由内嵌运行时 `pi` 承载（在现有 cli-host `utilityProcess` Worker 内运行，共享 `CliHost` / `AdapterRouter` / wire 协议与 Windows `KILL_ON_JOB_CLOSE` 命名 Job Object）。旧原生 CLI（codex / claude / opencode）适配、安装探测与整机残留扫描均已移除；`FakeAdapter` 仅在测试开关 `KANBAN_TEST_FAKE_ADAPTER=1` 下可达，生产不可达。项目行与需求卡「＋」默认打开 Pi 草稿，项目终端使用侧栏独立的「＋ 打开终端」PTY 入口。
- **SDK 加载形态**：`@earendil-works/pi-coding-agent` 为纯 ESM，CJS Worker 内只能经单一入口 `loadPiSdk()` 动态 `await import()`（单测守卫禁止静态导入）。SDK 以外置生产依赖形态进入 `app.asar/node_modules`，原生与 WASM 资产解包到 `app.asar.unpacked`（`@earendil-works/pi-tui/native/**`、`quickjs-wasi/quickjs.wasm`、`@silvia-odwyer/photon-node/photon_rs_bg.wasm`）。
- **会话身份、历史与失联**：Pi 专用目录与历史落 `<userData>/pi/agent/` 与 `<userData>/pi-sessions/<时间戳>_<Pi 会话 id>.jsonl`（Pi 是唯一写者，不读写 `~/.pi`）；应用会话 `nativeSessionId` 映射合规 Pi 会话 id。创建阶段零事件，SQLite 登记先于一切；事件泵对 `ChatEvent` 与 `SkillObservation` 均执行 `SessionStore.hasRegistered` 登记守卫。`sendTurn` 在运行时接受且用户消息落盘后返回；首条回执丢失时按落盘文件读回而不重跑。断开会话支持不依赖网关的纯只读历史投影（`parseSessionEntries` + `buildSessionProjection`）与续接恢复；非停机期 Worker 任意退出（含 `code=0`）均触发失联处理（受影响会话置 `disconnected`、按代次丢弃旧消息、终止命名 Job 残留成员并区分「无残留」与「终止失败」）。存量旧 CLI 会话行原样留库但不被收养、不展示为可恢复、不在看板提供死回跳按钮。
- **模型来源、隔离与一次性调用**：网关发现依次尝试 `<配置目录>/gateway.json` 的回环 `addr` 与 `config.magpie.defaultAddr`（缺省 `127.0.0.1:3425`），经 `GET /api/hello`（`name === "magpie"`）校验身份，不读 `settings.json`。Pi 使用内存 `ModelRuntime`（provider `magpie`、`modelsPath: null`、`allowModelNetwork: false`）且关闭会话级自动重试、自动压缩与缓存预热；会话必须显式选择目录内可用完整 ID（缺必需能力字段或 `group/` 路由组均不可选、不回退），选择持久化到 `sessions.model`。Worker 启动时仅覆写 `PI_CODING_AGENT_DIR` 与 `PI_OFFLINE=1`，不剥离宿主代理与凭据环境变量——获批工具子进程继承完整宿主环境（等同用户终端），模型隔离由构造级约束与接线测试保证。标题摘要与需求经验提取共用经同一 Magpie 网关的无工具一次性调用 `OneShotCompleter`（标题用本会话已选模型，提取用需求下最近活跃关联 Pi 会话的已选模型，不可用即明确失败不回退）。
- **工具与三档权限**：启用 `read` / `edit` / `write` / `bash`（Windows 另启 `powershell`），不启用联网下载二进制的 `grep` / `find`。工具执行前唯一拦截点为 `ToolGate` + `threeModePolicy`：请求档逐次确认；自动档（缺省）仅放行项目目录与本会话已加载 Skill 目录（`s.skills` 的 `baseDir` 集合，不含根目录下未加载文件）内经真实路径解析可确认的 `read`，其余写/命令/越界/无法确认一律审批；完全访问档直接执行。「总是允许」按工具名 + 规范化目标绑定于当前在线会话，多个工具请求按 `toolCallId` 独立绑定；档位变更经 `session:setPermMode` 即时生效并落库；等待审批与工具执行中均可取消。
- **Skill 目录与可信观察**：项目各级 `.agents/skills`（cwd 向上至 `.git` 根）与用户级 `~/.agents/skills` 按近到远优先加载，保持 `projectTrusted: false` 且不加载磁盘扩展或包。`listCommands` 与 `sendTurn` 每次发送前经 `session.reload()` 同步刷新同一份目录，保证菜单、手输 `/name` 解析、系统提示与自动档范围同源；未匹配斜杠输入原样作为普通文本发送。应用独立持有「首词命中 + 运行时展开块与文件一致（路径分隔符归一比较）+ 回合完成」三项依据才产出 `verified` `SkillObservation`（`cli: "pi"`、`source: "pi-skill"`），驱动需求卡自动创建与发起会话回跳。

### 取代 / 更新关系（不回改历史 ADR 正文）

- **[ADR 0001](0001-clihost-hosting-utility-process.md)**（utilityProcess 与 Job Object）：托管边界与 `KILL_ON_JOB_CLOSE` 机制沿用不变；受保护对象收敛为 Pi Worker 启动的应用自有工具子进程。
- **[ADR 0002](0002-test-architecture.md)**（三执行类测试体系）：D1/D2/D3 沿用不变；B 类真实进程门禁收敛为 Pi 工具进程 Job Object / 真实 PTY / 真实 git（全部零 token）。
- **[ADR 0003](0003-session-title-policy.md)**（会话标题策略）：四态状态机、单一写者门控与手动重命名权威不变；决策 3 的三 CLI 一次性进程摘要被经 Magpie 的无工具一次性调用取代。
- **[ADR 0004](0004-command-registry-governance.md)**（命令注册表治理）：第一方零内置、三条判据与未知输入降级不变；决定 1 的三 CLI 命令源与 codex 客户端展开被 Pi `.agents/skills` 目录源与 Worker 侧解析取代。

### 已接受的实现限制（仍生效）

- `shortcut: 首版不做上下文压缩（长会话上下文超限以明确失败结束，需开新会话）；复查触发条件：用户实际遇到上下文溢出失败`
- `shortcut: 模型隔离依赖构造级保证而非 Worker 进程级环境清理（获批工具子进程继承宿主代理与凭据）；复查触发条件：SDK 新增从环境读取凭据并绕过显式 model 的路径`
- `shortcut: 只读历史不显示用户消息（沿用 ChatEvent 13 成员冻结契约，用户提问仅在经验提取的 TranscriptEvent 中可见，在线期间本地回显不受影响）；复查触发条件：用户反馈重启后历史视图缺少自己的提问，或 ADR 0003 的 ChatEvent 契约重开`
- `shortcut: 删除会话不清理其专用历史文件；复查触发条件：专用历史目录体积成为问题`
- `shortcut: 重启后若所选模型已不在当前目录，chip 用完整 ID 而非显示名标「（已移除）」；复查触发条件：用户反馈可读性问题或 sessions 表需要持久化显示名`
- `shortcut: 模型目录不做自动轮询（仅在「重试」、打开面板与重连时刷新；模型在运行中被移除后发送按原 ID 发出并由网关返回 404）；复查触发条件：用户反馈需要自动探测目录变化`
- `shortcut: 「总是允许」记忆只存在于在线会话（断开或重启后失效，需重新确认）；复查触发条件：用户反馈重启后重复确认同一操作成为困扰`
- `shortcut: 自动档下读取不存在的文件因目标无法确认而进入审批；复查触发条件：实际使用中此类审批明显扰人`
- `shortcut: 只读历史读回不显示 Skill 回执（回执由实时 SkillObservation 驱动，非 ChatEvent 成员）；复查触发条件：用户反馈重启后看不到已确认的 Skill 调用`
- `shortcut: requirements 投影表无发起会话列（看板读回经事件重放重建）；复查触发条件：出现需要直接查投影表取发起会话的消费方`
- `shortcut: 直接手输 Pi 原生形态 /skill:<name> 不在菜单内也不计入阶段证据；复查触发条件：用户反馈需要支持该形态`
- `shortcut: 项目上下文文件（AGENTS.md / CLAUDE.md）未启用自动加载（#115 待决定）；复查触发条件：用户需要项目上下文文件注入系统提示`
- `shortcut: 一次性调用因达到最大输出长度被截断时按明确失败处理，不做续写；复查触发条件：用户实际遇到长段提取被截断的失败`
- `shortcut: 一次性调用不设独立并发上限；复查触发条件：出现多需求并行提取压垮网关的反馈`

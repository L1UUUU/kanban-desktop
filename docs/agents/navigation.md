# 仓库地图（docs/agents/navigation.md）

> 给 agent 的导航指针：新阶段/新任务开工前先读这里，替代每次重新"调查仓库现状"。
> 本文只记**位置与隐藏同步点**，业务结论看对应文档原文。

## 模块入口

| 关注点 | 位置 |
|---|---|
| Electron 主进程入口 | `apps/desktop/electron/main/index.ts` |
| 渲染进程根 | `apps/desktop/src/App.tsx` |
| 侧栏 / 项目行 | `apps/desktop/src/components/Sidebar.tsx` |
| 聊天工作区 | `apps/desktop/src/features/chat/ChatWorkspace.tsx` |
| IPC 契约（零 Node 依赖） | `packages/ipc-schema/src/`（含 `log.ts` 枚举/类型单源） |
| CLI 宿主与路由装配 | `packages/cli-host/src/`（`adapter.ts`、`router-adapter.ts`、`turn-kernel.ts`、`host/{cli-host,desktop-adapters,worker,wire,port-handler,job-guard}.ts`、`fake-adapter.ts` 仅测试可达；原三原生 CLI 适配已于 #107 移除） |
| Pi 运行时（内嵌 Pi SDK，`CliKind` 成员 `pi`） | `packages/cli-host/src/pi/`，按关注点分模块：`pi-adapter.ts`（adapter 与事件映射）、`tool-gate.ts`（工具执行前的单一拦截点）、`gateway-config.ts`（网关配置对象与目录 → 模型条目映射）、`gateway-discovery.ts`（真实 Magpie 的地址发现与 `/api/hello` 身份校验；测试 env 为唯一候选）、`model-selection.ts`（所选模型相对最新目录的校验：已移除 / 资料不足 / 路由组）、`session-store.ts`（会话目录与身份）、`session-resources.ts`（内存设置与资源加载器）、`load-sdk.ts`（SDK 动态加载单点）；会话登记 / 历史 / 恢复（#100）：`prompt-acceptance.ts`（「已接受 / 已落盘」判定点）、`session-file.ts`（会话文件定位，不依赖 SDK，Main 与 Worker 共用）、`session-history.ts`（只读投影 → ChatEvent / TranscriptEvent，缺失原因）、`session-runtime.ts`（新建与续接共用的会话装配）；真实测试模型白名单 → 目录完整 ID 的解析（TD05）：`codex-model-resolve.ts`；权限三档（#102）：`tool-policy.ts`（请求 / 自动 / 完全访问的纯判定、「总是允许」操作键 `permissionKey`、策略工厂 `threeModePolicy`——挂载点仍是 `tool-gate.ts`，会话范围在 `pi-adapter.ts` 的 `attachPiSession` 处构造）；Skill 驱动需求阶段（#103）：`skill-dirs.ts`（项目各级 / 用户级 `.agents/skills` 的发现与同名优先级顺序）、`skill-catalog.ts`（经 SDK 公开读取能力得到宿主可信的 Skill 目录表）、`skill-command.ts`（发送链上的首词解析 `/name` → `/skill:<name>`）、`skill-observation.ts`（可信观察的三项依据与 eventId 合成）；`attachPiSession` 延迟读取当前已加载 Skill 的 `baseDir` 集合作为三档权限作用范围 `ToolScope.skillDirs`（自动档只放行项目与已加载 Skill 目录内的只读操作） |
| 模型选择器与来源状态（renderer） | `apps/desktop/src/features/chat/pi-model-status.ts`（目录状态 + 所选完整 ID → 六种来源状态、禁发门控、chip 文案的纯函数）+ `apps/desktop/src/features/chat/components/PiModelPicker.tsx`（`PiModelChip` button chip + 面板、`PiModelStatusBar` 状态行 + 重试、`usePiModelView`）；目录刷新入口 `ModelCatalog.refresh`（`model-catalog.ts`，底层 `IpcCatalogCache.refetch`）；挂点只在 `Composer.tsx` / `DraftPane.tsx` 的模型槽位与状态行两处 |
| 一次性无工具模型调用（#104；标题摘要与需求经验提取共用） | `packages/cli-host/src/pi/one-shot-completion.ts`（`OneShotCompleter`：完整模型 ID + 消息 + 超时 → 文本或明确错误；与聊天同一网关配置对象与模型运行时；取消 / 超时中止在途请求；发请求前按最新目录校验所选模型——已移除 / 资料不足 / 路由组零请求）；接线点 `pi-adapter.ts`（`summarizeTitle` 用该会话的已选模型；目录级命令 `completeOnce` / `cancelCompleteOnce` 经 cli-host wire 供 Main 调用）；Main 侧 `apps/desktop/electron/main/extraction-bridges.ts`（`createExtractionBridges`：读取桥只放行 Pi 会话、生成桥接 Pi 运行时的一次性调用、`pickExtractionModel` = 最近活跃且已登记模型的关联 Pi 会话的已选模型）；提取管线的唯一替换点是 `memory-pipeline.ts` 的 `extractSegment` |
| 会话级权限档位下发（#102，Main → Worker → renderer） | `session-lifecycle.ts` 的 `setPermMode`（先下发运行时、成功后落库）与 `SessionProcesses.setPermMode`、`ipc/sessions.ts` 的 `session:setPermMode`、`session-store.ts` 的 `updatePermMode`（`sessions.perm_mode`）；wire 命令 `setPermMode`（`CliAdapter.setPermMode` 必选：Pi 即时生效，原生 CLI 只记录）；renderer 编排 `apps/desktop/src/features/chat/perm-chain.ts`（`setPermChain`：乐观更新 / 失败回滚） |
| Worker 失联与会话登记守卫（Main） | `apps/desktop/electron/main/worker-loss.ts`（失联后结构化会话置断开 + `session:event disconnected` 通知）、`cli-host-client.ts`（Worker 代次守卫、按需重建、`onWorkerExit` / `onWorkerStart`）、`session-lifecycle.ts`（`SessionProcesses.hasPersistedHistory` 落盘探针、`createHostedSessionProcesses` 生产装配、首条回执丢失读回）、`adapter-events.ts`（ChatEvent 与 SkillObservation 入口的登记守卫 `SessionStore.hasRegistered`） |
| 可控本机测试网关 | `packages/cli-host/src/testing/`（子路径 `@kanban/cli-host/testing`；A / C 类在测试进程内启动，经 `KANBAN_TEST_GATEWAY_URL` 交给应用） |
| 打包产物整机验证 | gated spec `apps/desktop/e2e/pi-packaged.spec.ts` + `e2e/helpers/packaged-app.ts`（`KANBAN_PACKAGED_EXE`）+ `e2e/helpers/job-object.ts`（CIM 快照与命名 Job 查询） |
| Pi 会话重启恢复与 Worker 中断整机验收 | `apps/desktop/e2e/pi-session.spec.ts`（开发态构建 + 测试网关；证据落 `docs/acceptance/pi-session/`） |
| Pi 模型选择器与来源状态整机验收 | `apps/desktop/e2e/pi-model-picker.spec.ts`（开发态构建 + 测试网关；草稿 → 面板 → 发送、离线 / 空目录 / 资料不足 / 已移除四种状态截图、重试恢复、两条会话独立与重启恢复；Pi 草稿入口 = 测试开关 `KANBAN_TEST_BOOT_DRAFT_CLI`；证据落 `docs/acceptance/pi-model/`） |
| 需求经验提取与标题摘要整机验收 | `apps/desktop/e2e/magpie-one-shot.spec.ts`（开发态构建 + 测试网关；需求详情手动提取 → 四步进度 → 候选接受 / 编辑 / 忽略 → 业务存储读回、新会话首轮后的标题摘要（成功 / 失败回退 / 手动优先）、取消一批提取后的迟到结果被忽略；证据落 `docs/acceptance/magpie-one-shot/`）；A 类整机接线（真实 CliHostClient → CliHost → PiAdapter + 真实 MemoryService）在 `apps/desktop/electron/main/magpie-one-shot.pi.test.ts` |
| Pi 三档权限 / 审批 / 取消整机验收 | `apps/desktop/e2e/pi-approval.spec.ts`（开发态构建 + 测试网关；证据落 `docs/acceptance/pi-approval/`）；A 类「经真实生命周期 + 聊天 IPC 处理器」的 Pi 集成夹具 `apps/desktop/tests/pi-ipc-rig.ts`（`makePiIpcRig` / `WorkerProc` / `PiWorker` / `PTY_STUB` / `cleanupPiIpcRigs` / `waitForRig`：`session-approval`、`session-lifecycle`、`skill-evidence`、`magpie-one-shot` 四套集成测试共用） |
| Pi 会话 Skill 驱动需求阶段整机验收 | `apps/desktop/e2e/pi-skill.spec.ts`（菜单与手输路径、回执、需求卡、返回发起会话；Skill 夹具在临时目录，用户级目录由本 spec 把 `KANBAN_TEST_SKILLS_HOME` 显式指向临时目录；证据落 `docs/acceptance/pi-skill/`） |
| 默认入口切换与外部 CLI 隔离整机验收（#105 / #106） | `apps/desktop/e2e/pi-default-entry.spec.ts`（开发态构建、不设 `KANBAN_TEST_BOOT_DRAFT_CLI`：项目/需求卡「＋」默认 Pi、独立 PTY「＋ 打开终端」、原型 F1–F15 截图与键盘、双会话主仓库冲突与模型独立、取消重启恢复+Skill+经验提取全链路串验、外部 CLI 启停隔离）+ `apps/desktop/e2e/pi-packaged-switch.spec.ts`（gated `KANBAN_PACKAGED_EXE`：用 `--user-data-dir` 且不设 `KANBAN_USER_DATA` 验证打包产物旧桥已删、项目/需求卡直开 Pi 草稿、独立 PTY 打开/退出与外部 CLI 启停隔离）+ 共享辅助 `apps/desktop/e2e/helpers/external-cli.ts`（零提示外部 CLI 进程存在性管理）与 `launchPackagedAppWithUserDataDir`（`e2e/helpers/packaged-app.ts`）；清理结构护栏 `apps/desktop/electron/main/production-assembly.test.ts`（守住残留扫描与安装探测删除面及 `turn-kernel` 的 `onResidue` 钩子）；证据落 `docs/acceptance/pi-default-switch/` 与 `docs/acceptance/cli-cleanup/` |
| 整机 e2e 隐藏桌面启动器 | `scripts/e2e-background.mjs`（`test:e2e` / `test:e2e:no-build` 的唯一入口；判定规则与命令行转义为纯函数，A 类测试在 `apps/desktop/tests/e2e-background.test.ts`；见 `docs/testing.md`「整机 e2e 后台运行」） |
| 整机 e2e 共用 helper | `apps/desktop/e2e/helpers/`：`close-app.ts`（`closeApp`：关闭超时后强杀 Electron 主进程的兜底）、`rm-best-effort.ts`（`rmBestEffort`：先等进程退出再带重试地删临时目录）、`packaged-app.ts`、`job-object.ts`；vitest 侧清理辅助 `apps/desktop/tests/rm-tmp-dir.ts`（`rmTmpDir`） |
| 看板/追踪 | `packages/tracker/src/` |
| 需求级经验提取 | `packages/memory/src/` |
| 主进程日志 | `apps/desktop/electron/main/logger.ts`、配置 `config.ts` |

## 文档索引

| 文档 | 内容 |
|---|---|
| `docs/testing.md` | 三执行类、门禁协议表、命令矩阵（**测试唯一权威出处**） |
| `CODING_STANDARDS.md` | 判断性编码标准 + 门禁命令清单（review agent 读） |
| `AGENTS.md` | 技能与 tracker 指针 |
| `docs/adr/0001-*.md`、`0002-*.md` | cli-host 托管 / 测试架构决策 |
| `docs/adr/0005-kanban-owned-runtime.md` | Kanban 托管新聊天会话：Pi SDK 在隔离 Worker 内运行、Magpie 提供模型、Skill 来源；文末「实施记录」含加载形态、会话历史目录、已接受的实现限制（shortcut） |
| `docs/architecture-proposal.md` | 架构提案 |
| `docs/kanban-desktop-v1-plan.md` | v1 总计划 |
| `docs/cli-compatibility-matrix.md` | CLI 兼容矩阵 |
| `docs/poc-results.md` | T0 PoC 结论（含 POC 验证时凭据/版本前提） |
| `docs/prototypes/stage*.prototype.html` | 四个阶段的 UI 原型（验收依据，已入库） |
| `docs/prototypes/pi-magpie-runtime.prototype.html` | #98「Kanban 托管 Pi 会话 + Magpie」的 UI 原型（验收依据；SHA-256 `c520496590ef7575aa96b79775bc17b23905d0fc4cac8f40631f81dc6ea15ad9`，根 `.gitattributes` 对它关闭行尾转换以保证各平台字节一致）；帧与键盘行为的文字契约见 spec #98「UI 原型验收」 |
| `docs/specs/requirement-centric-workbench.spec.md` + `.tickets.md` | 需求中枢工作台（方案 B）spec 与拆票；设计契约来源 `kanban-requirement-centric.vetd/` |
| `docs/acceptance/stage*/`、`docs/acceptance/logging/`、`docs/acceptance/pi-packaged/`、`docs/acceptance/pi-session/`、`docs/acceptance/pi-model/`、`docs/acceptance/pi-approval/`、`docs/acceptance/pi-skill/`、`docs/acceptance/magpie-one-shot/`、`docs/acceptance/pi-default-switch/`、`docs/acceptance/cli-cleanup/` | 各阶段验收报告与归档截图；`pi-packaged/` 为 Windows 打包产物上的 Pi 冒烟证据（版本、加载形态、网关环境、逐项结果）；`pi-session/` 为 Pi 会话重启恢复、只读历史与 Worker 中断的整机证据；`pi-model/` 为 Pi 模型选择器、来源状态与断开重选的整机证据（原型帧对照截图）；`pi-approval/` 为 Pi 三档权限、审批与取消（含进程收尾）的整机证据；`pi-skill/` 为 Skill 菜单与手输、可信观察建卡、返回发起会话的整机证据与原型 F4–F8b 对照；`magpie-one-shot/` 为需求经验提取与标题摘要走 Magpie 的整机证据（提取进度 / 候选审核 / 标题侧栏 / 取消终态截图与读回 JSON）；`pi-default-switch/` 为 #105 默认入口切换、生产装配停用残留扫描、外部 CLI 隔离、主仓库冲突与全链路串验及 UI 原型全帧对照截图与打包证据；`cli-cleanup/` 为 #106 清理旧残留扫描与安装探测入口后的零调用点核对、外部 CLI 启停隔离与打包产物复验记录 |
| 领域术语与 ADR | `docs/adr/`、`docs/agents/domain.md`（术语表 `GLOSSARY.md` 尚未建立，规划中敲定的重要术语经 `/domain-modeling` 落档时再建） |
| `.out-of-scope/README.md` | 范围外决策账本（优先级声明 + 条目模板；"不做的决策"记这里，与 ADR 互补） |
| `docs/agents/issue-tracker.md` | gh CLI 能力、关单惯例 |
| `docs/agents/triage-labels.md` | 角色标签 |

## 隐藏同步点（改动时一并核对）

- **新增 config 字段**：schema 单源在 `packages/ipc-schema/src/config.ts` 的 `appConfigFileSchema`（字段、默认值、逐字段 catch 合并一处定义；main 侧 `defaultConfig`/`loadConfig` 经 parse 自动跟随，无独立 interface/白名单；原 `cliExe` 节已于 #107 移除，旧配置中多余键由 `z.object` 容错剥离）；另接消费点（main 装配读用 / renderer 设置面）即可——写路径统一经 `apps/desktop/electron/main/config.ts` 的 `LiveConfig.set` 字段级合并全量写回（arch C10），新增字段无需另加写点。测试断言全默认形状的两处随新节更新：`apps/desktop/electron/main/config.test.ts` 与 `packages/ipc-schema/src/config.test.ts`。要传给 cli-host worker 的配置值走 `apps/desktop/electron/main/cli-host-client.ts` 的 `buildWorkerEnv`（config → `KANBAN_*` env，如 `magpie.defaultAddr` → `KANBAN_MAGPIE_DEFAULT_ADDR`），worker 侧在 `packages/cli-host/src/host/worker.ts` 读回交给工厂；Worker 启动时经 `packages/cli-host/src/pi/process-env.ts` 的 `applyPiProcessEnv` 覆写 `PI_CODING_AGENT_DIR` / `PI_OFFLINE=1`（P4：不剥离代理与凭据，获批工具子进程继承宿主环境；模型隔离由构造保证）。
- **sessions 表加列**：`apps/desktop/electron/main/db.ts`（`SCHEMA_VERSION`、直建 DDL、新迁移函数 + `openDatabase` 里一行调用，沿用「单事务 + 重入幂等」先例）→ `session-store.ts`（`SessionRecord`、`COLS`、INSERT 占位与实参、`rowToRecord`）→ 需要回带时 `ipc/sessions.ts` 的 `toSessionRow` 与 `packages/ipc-schema/src/ipc.ts` 的 `sessionRowSchema` → 渲染端 `chat-store.ts` 的 `registerRestored`。版本链断言分散在 `db.test.ts` 与 `db.migration.test.ts`（`[1, 2, …, N]` 与条数），加版本时一并更新。
- **新增 workspace 包**：`apps/desktop/electron.vite.config.ts` 的 `workspacePackages`、`pnpm-workspace.yaml`、各包 `package.json`、`pnpm-lock.yaml`；漏 vite 登记会让 Playwright 启动即崩（`pnpm check:gates` 已拦截）。
- **新增测试 env 开关**：`docs/testing.md` 门禁协议表 + `scripts/check-gates.mjs`（B 类门控、`workspacePackages`、归档 PNG、文档互链）；测试写入 `docs/acceptance/` 走 `KANBAN_UPDATE_SCREENSHOTS=1`。打包产物类验收一律走 gated spec 形态（`KANBAN_PACKAGED_EXE` 未设则整文件 skip；共享 `e2e/helpers/packaged-app.ts`），先 `pnpm --filter @kanban/desktop pack:dir`（本机需 `electron` 精确锁定 + `ELECTRON_MIRROR`，见 `docs/acceptance/pi-packaged/ACCEPTANCE.md` §7）。
- **会弹窗口的测试入口**：整机 e2e 一律经隐藏桌面启动器 `scripts/e2e-background.mjs` 运行（`test:e2e` / `test:e2e:no-build` 已接线，新增 spec 走既有命令即自动生效）。任何**新的**会拉起 Electron 或弹出窗口的入口（运维脚本、打包冒烟、自定义 playwright 调用）都必须写成 `node scripts/e2e-background.mjs -- <命令>`，不得直接 `playwright test` 或直接起 Electron——窗口会落到用户桌面上、抢任务栏。配套约定：关闭应用用 `e2e/helpers/close-app.ts` 的 `closeApp`（断言干净退出传 `requireCleanExit`），临时目录清理用 `rmBestEffort`（Playwright）/ `rmTmpDir`（vitest；Playwright 侧的同步 helper 也用它），不写裸 `app.close()` / 裸 `rmSync`，也不要在 spec / 测试文件里私有定义 `rmBestEffort` 或内联重试清理循环——统一从共享 helper 导入，缺行为先补 helper 并加测试（#112）；`packages/*` 的存量裸清理按 #113 在 #107 之后统一替换。
- **内嵌运行时（Pi）与 `CliKind` 枚举**：生产结构化聊天自 #107 起统一由内嵌运行时 `pi`（`packages/cli-host/src/pi/`）承载，旧原生 CLI（codex/claude/opencode）适配代码、安装探测（#106）与残留扫描（#106）均已移除；`FakeAdapter` 仅在测试开关 `KANBAN_TEST_FAKE_ADAPTER=1` 下可达（生产不可达，由 `isActiveStructuredCli` 单源门控）。`packages/ipc-schema/src/cli-kind.ts`、`packages/tracker/src/schema.ts` 的 `CLIS` 与 `packages/ipc-schema/src/kanban.ts` 的 `trackerCliSchema` **只增不删**（旧库 `stage_events` 重放校验依赖旧枚举值）。旧原生 CLI 的 `sessions` 存量行留库不迁移，由 `SessionLifecycle` 按 `isActiveStructuredCli` 过滤（不被收养、不展示为可恢复）。Pi 的能力落点固定：权限三档挂 `tool-gate.ts` / `tool-policy.ts`、模型来源走 `gateway-discovery.ts` / `gateway-config.ts`、一次性无工具调用走 `one-shot-completion.ts`、Skill 目录走 `skill-dirs.ts` / `skill-catalog.ts` / `session-resources.ts`。
- **新增 workspace 包的第三方运行时依赖**：声明在该包 `package.json` 的 `dependencies`（精确版本）+ `pnpm-lock.yaml`（不得含本机代理地址）；electron-vite 会把「只能以 ESM 加载」的依赖自动外置（按已安装包的 `exports` 条件判定，`apps/desktop/electron.vite.config.ts`），Worker 内只能 `await import()`（`packages/cli-host/src/pi/load-sdk.test.ts` 守静态导入）；原生 / WASM 资产要在 `apps/desktop/electron-builder.yml` 的 `asarUnpack` 加 glob，并在验收记录写明实际落点；Pi SDK 的扩展点集中在 `packages/cli-host/src/pi/`（见模块入口）。
- **推翻范围外决策**：落地 PR 内删除对应 `.out-of-scope/` 条目，并在 `docs/adr/` 记录反转理由（账本与现实同进退；条目语义见 `.out-of-scope/README.md`）。
- **新增日志字段/枚举**：`packages/ipc-schema/src/log.ts` 单源定义，主进程与 renderer 一律导入，禁止各自定义同名枚举。
- **Skill 相关的三处镜像（#103）**：`CommandEntry`（`packages/ipc-schema/src/commands.ts`）新增 `sourceRelPath`（Pi 会话菜单副行），各 CLI adapter 不带；tracker `RequirementSnapshot.originSessionId`（发起会话）与 `packages/ipc-schema/src/kanban.ts` 的 `requirementCardRowSchema` 是同一形状的镜像（tracker 侧必填、wire 侧可空可省——旧行数据不带），加字段须两边同步；renderer 时间线条目 `ChatItem` 的第 4 种 `skill-receipt` 是视图模型（由 Pi 的 verified SkillObservation 驱动），**不是** ChatEvent 成员，ChatEvent 13 成员冻结不变。Skill 测试夹具一律建在临时目录，不得读本机真实的 `~/.agents/skills`：测试运行器配置（`apps/desktop/playwright.config.ts` 与 `apps/desktop/vitest.config.ts` 的 node project，经 `scripts/test-skills-env.ts`）已把 `KANBAN_TEST_SKILLS_HOME` 缺省指向一个不存在的目录（= 不加载用户级 Skill），新增会起 Pi 会话的测试入口无需逐个设置（回归测试 `apps/desktop/tests/skills-home-default.test.ts`）；需要用户级 Skill 的用例显式把它指向自己的临时目录（如 `pi-skill.spec.ts`）；没有 `.git` 的临时 cwd 其祖先遍历会走到文件系统根（可能路过真实家目录），夹具应在临时根放 `.git` 把遍历收在夹具内。
- **新增 `session:event` 成员**（`packages/ipc-schema/src/session-event.ts`）：它只承载「Main 侧已更新 DB、renderer 本地刷新」的通知（无 seq、不落库）；加成员须同步 `session-event.test.ts` 的形状冻结断言与 renderer `subscribeSessionEvents`（`apps/desktop/src/features/chat/use-chat.ts`），ChatEvent 的 13 成员冻结 union 不得为此扩员（ADR 0003）。
- **新增 `kanban:ipc` 子通道与 cli-host wire 命令**：`packages/ipc-schema/src/ipc.ts` 加成员 → `apps/desktop/electron/main/ipc/table.ts` 总表编译期穷尽（漏 handler 即红）+ `ipc/table.test.ts` 的子通道计数；给 `CliAdapter` / `CliDirectory` 加方法（#102 的 `setPermMode`、#104 的 `completeOnce` / `cancelCompleteOnce` 即这两种形态）→ `host/wire.ts` 的 `HostCommand` 自动扩员，随之要一并核对：`packages/cli-host/src/host/cli-host.ts` 的 `commandDispatch`（缺 case 编译红）、`router-adapter.ts` 与 `apps/desktop/electron/main/cli-host-client.ts` 的转发（会话级方法或 `forCli` 目录级句柄）、同文件 `summarizeCommand` 的白名单摘要（新的标识字段要显式加入，消息正文不得入日志）、`cli-host-wire.test.ts` 的 `allKinds`（编译期 Equal 断言）；必选成员另须补各处类型为 `CliAdapter` 的测试替身（`host/cli-host.test.ts`、`host/worker.test.ts`、`ipc.test.ts`、`shutdown.test.ts`）。
- **Pi 会话首轮后多一次标题摘要请求**（#104 起）：整机的测试网关脚本用 `routeByPrompt` 按用途分流，只验证其它特性的用例让标题请求走 `titleSummaryUnavailable()`（标题保持派生标题、不占对话脚本的序号），计数时用 `isTitleSummaryRequest` 排除；按首条消息派生标题定位会话行的用例尤其要这样做。验证标题行为本身见 `magpie-one-shot.spec.ts` 与 `magpie-one-shot.pi.test.ts`。
- **需求经验提取的测试夹具**（`apps/desktop/tests/memory-fixture.ts`）：fake 桥是一次性模型调用 `completeOnce`（不再是 runOnce），提取用模型解析由夹具固定为可解析；生产装配的桥（读取范围 / 提取用模型）在 `extraction-bridges.ts`，验证它的用例走 `extraction-bridges.test.ts` 与 `magpie-one-shot.pi.test.ts`。
- **改 `SessionProcesses` seam**（`apps/desktop/electron/main/session-lifecycle.ts`）：唯一的手写 fake 在 `session-lifecycle.test.ts`，其余夹具经 `createAdapterSessionProcesses`；生产装配走 `createHostedSessionProcesses`（带 Pi 落盘探针），新增依赖 Pi 持久事实的能力挂在这里而不是在 lifecycle 里判断 cli。
- **搬测试文件**：改相对导入 + 扩 tsconfig/vitest include；双 e2e 目录别混（`apps/desktop/tests/e2e/` = vitest B 类，`apps/desktop/e2e/` = Playwright C 类）。
- **改 UI 文案/结构**：`docs/acceptance/` 归档截图与 e2e 定位器可能同步失效；e2e 断言的字符串字面量改前先 grep（打包产物验证见 `pi-packaged.spec.ts` / `pi-packaged-switch.spec.ts`）。
- **真实测试模型（TD05）**：`KANBAN_CODEX_MODEL=gpt-6-luna,gpt-5.6-luna` 由 `scripts/test-model-env.ts` → 测试脚本 / CI 默认注入，经 `resolveCodexWhitelistModel` 映射为 Magpie 目录里明确来源（`openai/<短名>`）的完整 ID，全不匹配报错且零请求，勿依赖"记得带"。

## 评审标准源（code-review 双轴）

`AGENTS.md` + `CODING_STANDARDS.md` + `docs/testing.md` + `docs/adr/0001`、`0002` + 用户全局代码规范节。机械性违规由门禁拦截，review 只判 Standards 的判断项与 Spec 的契约覆盖面。

## 开工前环境探测（真模型门控 / 真实进程类任务）

见 `docs/testing.md`「环境探测清单」：先确认本机 Magpie 网关健康与目录、基线版本与白名单再派单，不可达时如实上报，不静默降级。

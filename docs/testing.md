# 测试规范（docs/testing.md）

> 面向人 + agent 的通用测试规范。三执行类术语以本文为唯一权威出处；架构决策依据见 `docs/adr/0002-test-architecture.md`；spec 见 issue #23。
> 本文描述的是 #24/#25 迁移与接线完成后的最终状态，命令矩阵与仓库实际 script 定义逐条一致。

## 三执行类模型

判定属性只有一个：**测试需要什么资源、不满足时能不能跑**。

| 执行类 | 名称 | 判定条件 | 代价 |
|---|---|---|---|
| **A** | 密封测试 | 不需要真实外部进程，也不需要完整 Electron 应用（mock / 纯逻辑 / jsdom 组件） | 秒级，默认跑 |
| **B** | 真实进程门禁测试 | 需要真实外部进程（真实 CLI 会话 / 真实 PTY） | 分钟级，可能花 token，门禁默认关 |
| **C** | 整机 E2E | 需要完整 Electron 应用（构建产物 + 真窗口 + 真 UI） | 分钟级，独立命令显式触发 |

### 判定流程

```text
新测试需要什么资源？
        │
        ├─ 完整 Electron 应用（真窗口 / 真 UI / 构建产物）──→ C 类
        │     apps/desktop/e2e/*.spec.ts（Playwright，命令 test:e2e）
        │
        ├─ 真实外部进程（真实 CLI / 真实 PTY）──→ B 类
        │     所属包 tests/e2e/*.e2e.test.ts（KANBAN_E2E === "1" 门禁）
        │
        └─ 都不需要（密封）──→ A 类
              紧邻被测源码 *.test.ts(x)（默认跑）
```

先判 C 再判 B：需要完整应用的必是 C，哪怕它同时拉起真实 CLI；只差真实进程、不需要窗口的才是 B。

## 目录 / 命名 / 环境映射

**后缀即 runner**：`.test.ts(x)` = vitest；`.spec.ts` = Playwright；`.e2e.test.ts` = vitest 里的 B 类门禁测试。不需要打开文件确认执行器。

| 位置 | 后缀 | runner / vitest project | 环境 | 现有内容 |
|---|---|---|---|---|
| 各包 `src/**`（紧邻被测源码） | `*.test.ts` / `*.test.tsx` | vitest | 见下行环境映射 | A 类密封测试 |
| `packages/cli-host/tests/e2e/` | `*.e2e.test.ts` | vitest（单 project） | node | claude / codex / opencode / lifecycle 四件套 + run-once-claude / run-once-job |
| `apps/desktop/tests/`（根） | `*.test.ts` | vitest node project | node | memory-ipc.test.ts（IPC 集成，默认跑）+ e2e-background.test.ts（隐藏桌面启动器的判定规则与命令行转义）+ close-app.test.ts / rm-best-effort.test.ts / rm-tmp-dir.test.ts（e2e 与 vitest 共用的关闭、清理辅助）；非测试文件：memory-fixture.ts（共享装配）、pi-ipc-rig.ts（Pi 聊天 IPC 的 Main 侧全真装配夹具：真 store / lifecycle / 事件泵 / CliHostClient + 桥接替身 Worker 里的真 CliHost + 真 PiAdapter + 测试网关，#102 起）、rm-tmp-dir.ts（测试临时目录清理辅助，vitest 单测与 Playwright 侧的同步 helper 共用） |
| `apps/desktop/tests/e2e/` | `*.e2e.test.ts` | vitest node project | node | conpty.e2e.test.ts + git-diff.e2e.test.ts（真实 git 仓库 diff 采集）+ slash-command-trigger.e2e.test.ts（三 CLI 命令触发，issue #91）；memory 的真实 claude headless 提取预演自 #104 起随提取改走 Magpie 一次性调用而移除（真实模型的提取验证走测试网关的整机 spec `magpie-one-shot` 与单独授权的真实运行门禁） |
| `apps/desktop/e2e/` | `*.spec.ts` | Playwright | Electron 构建产物（out/）；`KANBAN_PACKAGED_EXE` 门控的 spec 以 electron-builder 打包产物为被测对象 | 34 个整机 spec（100 用例；#65 会话生命周期验收起含 stage5 截图与全流程两组；#99 起含打包产物 gated spec `pi-packaged`；#100 起含 Pi 会话重启恢复与 Worker 中断 `pi-session`；#101 起含 Pi 模型选择器与来源状态 `pi-model-picker`；#102 起含 Pi 三档权限 / 审批 / 取消 `pi-approval`；#103 起含 Pi 会话 Skill 驱动需求阶段 `pi-skill`；#104 起含需求经验提取与标题摘要走 Magpie `magpie-one-shot`；#105 起含默认入口切换与全链路串验 `pi-default-entry` 及打包产物生产装配/外部 CLI 隔离 gated spec `pi-packaged-switch`；#106 移除已停用的 `residue`、`cli-status` 与 stage4 I-4 共 6 用例） |

环境映射靠目录不靠文件内声明：

| 目录 | vitest 配置 | 环境 |
|---|---|---|
| `apps/desktop/src/**` | desktop vitest `renderer` project | jsdom |
| `apps/desktop/electron/**`、`apps/desktop/tests/**` | desktop vitest `node` project | node |
| `packages/cli-host/src/**`、`packages/cli-host/tests/**` | cli-host vitest | node |
| `packages/ipc-schema/src/**` | ipc-schema vitest | node |
| `packages/tracker/src/**` | tracker vitest | node |

Playwright（`apps/desktop/playwright.config.ts`）：testDir `./e2e`，workers 1，串行（`fullyParallel: false`），timeout 60s，目标为 electron-vite 构建产物，无浏览器工程。

## 门禁协议（环境变量表）

主开关只有一个；附属开关分列如实记录，语义互不合并。

| 变量 | 作用位置 | 语义 | 性质 |
|---|---|---|---|
| `KANBAN_E2E` | 全部 B 类文件（cli-host：四件套 + run-once-claude/run-once-job + 探针类；desktop：conpty + git-diff + slash-command-trigger 三 CLI 命令触发） | `=== "1"` 才跑；否则 `describe.skipIf` 整套显示 skipped | **B 类主开关** |
| `KANBAN_PROTOCOL_PROBE` | `packages/cli-host/tests/e2e/codex-adapter.e2e.test.ts` 内「协议探针」套 | `!== "1"` 时该子套 skip；叠加在 `KANBAN_E2E` 之上的第二道细粒度开关 | 附属（细粒度） |
| `KANBAN_SESSION_PROBE` | `packages/cli-host/tests/e2e/session-clue-probe.e2e.test.ts`（会话线索探针，issue #48） | `!== "1"` 时整套 skip；叠加在 `KANBAN_E2E` 之上的第二道细粒度开关（真实驱动三 CLI 采集工具事件样本，一次性取证性质，避免随 B 类例行重跑花 token；结论见 `docs/acceptance/stage4/session-clue-probe.md`） | 附属（细粒度） |
| `KANBAN_REAL_E2E` | `apps/desktop/e2e/kanban-real.spec.ts`、`apps/desktop/e2e/memory-real.spec.ts` | `=== "1"` 才跑真实最小集（需本机 CLI 已装已认证） | C 类门禁 |
| `KANBAN_PACKAGED_EXE` | `apps/desktop/e2e/pi-packaged.spec.ts`（#99 Pi 运行时打包冒烟）、`apps/desktop/e2e/pi-packaged-switch.spec.ts`（#105 / #106 生产装配与旧桥清理、项目/需求卡直开 Pi 草稿、独立 PTY 启停及外部 CLI 启停隔离，走 `--user-data-dir` 且不设 `KANBAN_USER_DATA`），共享 helper `e2e/helpers/packaged-app.ts` 与进程级查询 `e2e/helpers/job-object.ts` | 指向 electron-builder `pack:dir` 产物 exe（约定 `apps/desktop/dist/win-unpacked/Kanban Desktop.exe`）才运行：Playwright 以它为 `executablePath` 拉起**打包应用**（`isPackaged: true`），未设则整文件 skip；开发态 `out/` 能加载不算打包证据（TD01）。先 `pnpm --filter @kanban/desktop pack:dir` 再设变量跑 | C 类门禁（打包产物） |
| `KANBAN_TEST_GATEWAY_URL` | worker 工厂 `packages/cli-host/src/host/desktop-adapters.ts` → 网关发现 `packages/cli-host/src/pi/gateway-discovery.ts`（#99 起；#101 起为发现流程的「测试 env」候选）；`apps/desktop/e2e/pi-packaged.spec.ts`、`apps/desktop/e2e/pi-session.spec.ts`、`apps/desktop/e2e/pi-model-picker.spec.ts`、`apps/desktop/e2e/pi-approval.spec.ts`、`apps/desktop/e2e/pi-skill.spec.ts`、`apps/desktop/e2e/magpie-one-shot.spec.ts`、`apps/desktop/e2e/pi-default-entry.spec.ts`、`apps/desktop/e2e/pi-packaged-switch.spec.ts` 经 launch env 注入 | 指向**可控本机测试网关**的根地址（`http://127.0.0.1:<随机端口>`，由 `@kanban/cli-host/testing` 的 `startTestGateway` 在测试进程内启动，见「可控本机测试网关」）：设了即 Pi 运行时的**唯一**网关候选（不读 Magpie 的 gateway.json、不试配置的默认地址——测试永不触碰真实 Magpie；provider 名 `magpie`、应用 key `magpie-kanban-desktop`），仍经 `GET /api/hello` 校验身份。地址上没有服务 = 「网关未启动」（`E_GATEWAY_UNREACHABLE`，`pi-session` 用它在同一地址关闭 / 重启网关验证只读历史与恢复）；有服务应答但不是 Magpie = 「连到的不是 Magpie」（`E_GATEWAY_MISMATCH`）。生产装配不设，走真实 Magpie 发现流程（见「可控本机测试网关」末段） | launch env（非 skip 门禁） |
| `KANBAN_TEST_BOOT_DRAFT_CLI` | Main `app:getInfo`（`apps/desktop/electron/main/index.ts`）→ AppInfo `bootDraftCli` → `apps/desktop/src/features/chat/ChatWorkspace.tsx`（项目行 / 需求卡「＋」默认运行时）与 `use-chat.ts` 的 `bootstrap`（无项目无会话时的启动演示草稿）；`pi-model-picker.spec.ts`（`pi`）及既有 Fake 演示型 spec（`claude` / `codex`）经 launch env 注入 | 覆盖新建草稿与启动演示草稿的运行时（取值 = `CliKind`）。**生产不设**：项目行与需求卡「＋」默认打开 **Pi** 草稿（`DEFAULT_NEW_SESSION_CLI = "pi"`，#105 起），无项目无会话的启动演示草稿仍为 Fake。既有 Fake 演示型 spec 通过设 `claude` / `codex` 在切换默认入口后继续验证其 UI 行为（DECISIONS §7）；新验收 spec 不设该开关，直测生产默认 Pi | launch env（非 skip 门禁） |
| `KANBAN_TEST_SKILLS_HOME` | worker 工厂 `packages/cli-host/src/host/desktop-adapters.ts`（`skillHomeFromEnv`，#103 起）；**测试缺省值**由 `scripts/test-skills-env.ts` 的 `ensureTestSkillsEnv` 注入——`apps/desktop/playwright.config.ts`（测试进程；整机用例以它打底启动被测应用，经 launch env 继承）与 `apps/desktop/vitest.config.ts`（node project）加载时调用；`apps/desktop/e2e/pi-skill.spec.ts` 显式注入自己的临时目录 | 作为用户级 Skill 目录的定位根（替代当前用户主目录：只从 `<该目录>/.agents/skills` 加载用户级 Skill）。**测试里缺省指向一个确定不存在的目录**（`<系统临时目录>/kanban-no-user-skills`，不创建）= 不加载用户级 Skill——整机 e2e 与经真实工厂起 Pi 会话的 rig 测试因此读不到测试机真实的 `~/.agents/skills`（内容不受测试控制）；需要用户级 Skill 的用例显式把它指向自己的临时目录（显式值优先，缺省不覆盖）。生产装配不设，用当前用户主目录（US10）；项目级 `.agents/skills` 不受它影响，仍按会话工作目录向上发现。回归测试：`apps/desktop/tests/skills-home-default.test.ts` | launch env（非 skip 门禁；测试运行器设缺省） |
| `KANBAN_DISABLE_CLAUDE` | 27 个非真实 CLI 整机 spec（20 个 Fake 演示型：`acceptance-screenshots`、`error-cards`、`fake-chat`、`kanban`、`kanban-acceptance-screenshots`、`lifecycle`、`memory`、`model-combobox`、`model-switch`、`overlay-close`、`panel-resize`、`projects`、`pty`、`resume-banner`、`session-lifecycle`、`session-title`、`slash-dispatch`、`slash-menu`、`stage4-acceptance-screenshots`、`stage5-acceptance-screenshots`；2 个仅隔离用的共用 spec：`diff`、`logging`；5 个 Pi 测试网关 spec：`magpie-one-shot`、`pi-approval`、`pi-model-picker`、`pi-session`、`pi-skill`）及打包冒烟辅助 `e2e/helpers/packaged-app.ts`（#106 删除 `residue` / `cli-status` 后并同步 #111 实况） | `"1"` 时禁用真实 claude，回落 Fake 演示模式 | launch env（非 skip 门禁） |
| `KANBAN_DISABLE_OPENCODE` | 同上（27 个整机 spec + `e2e/helpers/packaged-app.ts`） | `"1"` 时禁用真实 opencode，回落 Fake 演示模式 | launch env（非 skip 门禁） |
| `KANBAN_FAKE_RESUME_DELAY_MS` | `apps/desktop/e2e/resume-banner.spec.ts`、`apps/desktop/e2e/stage4-acceptance-screenshots.spec.ts` | Fake resume 延迟毫秒数（整机 Playwright 观察「恢复中」态）；经 `packages/cli-host/src/host/desktop-adapters.ts` 消费，env 逐级继承到 utilityProcess worker | launch env（非 skip 门禁） |
| `KANBAN_FAKE_RESUME_FAIL_FIRST` | `apps/desktop/e2e/resume-banner.spec.ts`、`apps/desktop/e2e/stage4-acceptance-screenshots.spec.ts` | Fake 前 N 次 resume 注入失败（驱动恢复失败态与重试流转）；消费位置同上 | launch env（非 skip 门禁） |
| `KANBAN_FAKE_CREATE_FAIL_FIRST` | `apps/desktop/e2e/error-cards.spec.ts`、`apps/desktop/e2e/stage4-acceptance-screenshots.spec.ts`、`apps/desktop/e2e/model-combobox.spec.ts` | Fake 前 N 次创建抛 E_SPAWN_NOT_FOUND（驱动侧栏 spawn 失败卡与「重试创建」收敛；注入消息携带实收 model id，作整机「默认选中真实下发」见证）；消费位置同上 | launch env（非 skip 门禁） |
| `KANBAN_FAKE_MODELS_DELAY_MS` | `apps/desktop/e2e/model-combobox.spec.ts`（#81 combobox 加载阻塞态） | Fake listModels 前置延迟毫秒数（整机 Playwright 观察「模型列表加载中」发送禁用窗口）；消费位置同上 | launch env（非 skip 门禁） |
| `KANBAN_FAKE_MODELS_FAIL_FIRST` | `apps/desktop/e2e/model-combobox.spec.ts`（#81 combobox 拉取失败态） | Fake 前 N 次 listModels 抛 E_SPAWN_NOT_FOUND（驱动失败原因行 + 手输 id 兜底发送）；消费位置同上 | launch env（非 skip 门禁） |
| `KANBAN_FAKE_SETMODEL_FAIL_FIRST` | `apps/desktop/e2e/model-switch.spec.ts`（#81 中途切换失败回滚） | Fake 前 N 次 setModel 抛 AdapterError（消息含模型名；驱动 chip 回滚 + 会话错误卡）；消费位置同上 | launch env（非 skip 门禁） |
| `KANBAN_FAKE_SUMMARIZE_DELAY_MS` | `apps/desktop/e2e/session-title.spec.ts`（#95 摘要竞态用例） | Fake summarizeTitle 前置延迟毫秒数（整机 Playwright 驱动「摘要进行中手动重命名不被覆盖」竞态）；消费位置同上 | launch env（非 skip 门禁） |
| `KANBAN_E2E_DEBUG` | cli-host 四件套内的调试日志 | 非空时向 stderr 输出调试日志 | 调试开关（非门禁） |
| `KANBAN_CODEX_MODEL` | cli-host codex 模型解析链（`packages/cli-host/src/codex/model-probe.ts`）；Pi 路径的真实模型门禁用它做 Magpie 目录解析（`resolveCodexWhitelistModel`，见「真实模型运行门禁（TD05，Pi + Magpie）」） | 逗号分隔模型白名单，按序真实试探，首个可用即用；全败报错**不回退**（跳过磁盘缓存/rollout/model/list；命中不落盘缓存）。Pi 路径不做试探：白名单短名按序映射为目录里「明确来源 provider/短名」的完整 ID，全不匹配报错且零请求 | 成本开关（非门禁） |
| `KANBAN_UPDATE_SCREENSHOTS` | `apps/desktop/e2e/helpers/acceptance-artifacts.ts`（14 个验收 spec 的截图与 real-evidence 制品） | `=== "1"` 才把截图/JSON/TXT 写回 `docs/acceptance/`；默认写 `test-results/acceptance/`（.gitignore 已忽略），避免每次跑 e2e 污染共享工作树；提交归档时另需 `KANBAN_ALLOW_ARCHIVE_PNG=1` 过 `check:gates` | 制品写入开关（非门禁） |
| `KANBAN_E2E_NO_FOCUS` | `apps/desktop/playwright.config.ts`（默认设 1）→ `electron/main/index.ts` ready-to-show 消费 | `"1"` 时被测主窗口 `showInactive()` 显示但不激活（不抢前台输入焦点；截图与 DOM 合成事件不受影响）；设 `0` 恢复正常 `show()`。本机默认经隐藏桌面运行（见「整机 e2e 后台运行」），窗口本就不会出现在用户桌面上，该开关只在前台运行时（关闭隐藏桌面 / CI / 非 Windows）可观察 | launch env（非门禁，E2E 免打扰开关） |
| `KANBAN_E2E_BACKGROUND` | `scripts/e2e-background.mjs`（`test:e2e` / `test:e2e:no-build` 的唯一入口） | `="0"` 时关闭隐藏桌面：命令直接在当前桌面前台运行并打印一行原因；未设或其它值时本机 Windows 默认经隐藏桌面运行（CI 与非 Windows 恒为直接运行；已在非输入桌面时不嵌套） | launch env（非 skip 门禁，E2E 免打扰开关） |
| `KANBAN_ALLOW_ARCHIVE_PNG` | `scripts/check-gates.mjs` | `=== "1"` 才允许本次提交带入 `docs/acceptance/*.png` 变更 | 提交门禁逃生口 |

注意 `KANBAN_E2E` 是严格等于 `"1"`：`KANBAN_E2E=0` 或任意其它非空值**不会**触发 B 类（杜绝非空值误触真实 PTY/CLI 测试）。

命令中的环境变量写法以 bash 形式为准（`KANBAN_E2E=1 pnpm ...`）；PowerShell 等价写法：`$env:KANBAN_E2E="1"; pnpm ...`。

**真实测试模型成本约束**：任何会真实调用 codex 模型的测试（B 类 codex 相关、C 类 `kanban-real` / `memory-real` 真实集）**必须**设 `KANBAN_CODEX_MODEL=gpt-6-luna,gpt-5.6-luna`（优先 gpt-6-luna，回退 gpt-5.6-luna）。不设时解析链沿用「磁盘缓存 → 最近 rollout」，会跟着日常交互最后用的模型走（如 sol/terra），造成成本浪费。该变量经 Playwright → Electron → utilityProcess worker 逐级继承 env 生效；会话内显式选定的模型仍最优先；白名单全败直接报错而非回退，宁可测试失败也不烧昂贵模型。

## 可控本机测试网关（Pi 相关验证共用，#99 起）

真实模型 / 真实 Magpie 有费用，Pi 运行时（`packages/cli-host/src/pi/`）的 A / B / C 类验证一律走**进程内可控网关**，不碰真实模型：

- 位置与导入：`@kanban/cli-host/testing`（源码 `packages/cli-host/src/testing/`，子路径独立于包主入口——主入口含 `import.meta`，Playwright 的 CJS 转译不兼容）。A / B 类在 vitest 里直接 `import`；Playwright spec 在**测试进程里** `import` 并 `startTestGateway()`，再把 `baseUrl` 经 launch env `KANBAN_TEST_GATEWAY_URL` 交给应用，不需要单独的进程或脚本。
- 协议：Magpie 本机网关里 Pi 默认使用的那一组，URL 布局与真实网关一致（`GET /api/hello`、`GET /v1/models[/{id}]`、`POST /v1/chat/completions` 流式 SSE 含 tool_calls 与非流式 JSON）；端口随机、只听 `127.0.0.1`。从它切到真实 Magpie 只差 base URL 与 key。需要模拟「网关在同一地址关闭后重启」时用 `port` 选项指定端口（#100 的重启恢复验收）。
- 场景：目录由调用方给定（可用模型 / 空目录 / 资料不足 / 路由组条目），对话由 `ChatScript` 按请求决定——预设 `textStream`、`toolCallThenText`、`httpError`、`streamBreak`、`hangUntilReleased`、`scriptSequence`；流里必带 `finish_reason`（Pi 否则报错）。
- 断言原料：`gw.requests()` 记录每个入站请求（方法、路径、头部、请求体、`model`），辅助端点 `GET /__requests`、`POST /__reset`、`POST /__release`（释放挂起流）。典型断言：「只请求了网关」「`model` 等于所选完整 ID」「一次 prompt 恰一次对话请求」。
- 运行中改变来源状态（#101 起）：`gw.setCatalog(entries)` 原地替换目录（应用侧下次拉目录即生效），配合「先起再关拿到确定无服务的地址」「同一 `port` 重启」「`hello` 选项覆盖」三种原料，可以驱动六种来源状态——网关未启动（地址上无服务）、连到的不是 Magpie（`hello` 返回别的 `name`）、目录为空（`catalog: []`）、模型资料不足（`insufficientMetadataEntry`）、所选模型被移除（`setCatalog` 去掉该条）、路由组（`routingGroupEntry`）。对话端点对目录外模型按真实网关同形错误体回 404：脚本返回 `{ kind: "httpError", status: 404, message: "unknown model <id>", type: "not_found_error" }`（注意 `httpError(...)` 预设返回的是整支脚本 `ChatScript`，不是单次应答 `ChatReply`）。
- 按用途分流（#104 起）：Pi 会话首轮回到空闲后会多一类**标题摘要**请求，需求详情的手动提取另有一类**经验提取**请求——两者都是不带工具的一次性请求。`routeByPrompt({ title?, extraction?, chat? })` 按 prompt 分流并给各用途**各自**的序号（标题请求不占用 `scriptSequence` 等按序脚本的对话序号）；`isTitleSummaryRequest(request)` / `lastUserText(request)` 供计数与断言时把标题请求排除在外；`titleSummaryUnavailable()` 让标题请求一律回 500（只验证其它特性、希望会话标题保持派生标题的整机用例用它）。
- 真实 Magpie 的发现流程（生产，#101 起；`packages/cli-host/src/pi/gateway-discovery.ts`）：候选地址 = `<配置目录>/gateway.json` 的 `addr`（配置目录 = `$XDG_CONFIG_HOME/magpie`，否则 `~/.config/magpie`）→ 回退 `config.json` 的 `magpie.defaultAddr`（缺省 `127.0.0.1:3425`，Main 经 worker env `KANBAN_MAGPIE_DEFAULT_ADDR` 传给 worker）；每个候选 `GET /api/hello` 且 `name === "magpie"` 才采用；全部落空按来源状态区分：都连不上 = 未运行（`E_GATEWAY_UNREACHABLE`），有服务应答但不是 Magpie = 连错了服务（`E_GATEWAY_MISMATCH`）。只连本机回环地址（非本机 `addr` 不采用），不读 `settings.json`。测试里要走到这条路径时给 `createGatewaySource({ env, defaultAddr, configDir })` 传临时目录或 `configDir: null`，不要让它读到你机器上的真实配置。

## 真实模型运行门禁（TD05，Pi + Magpie）

真实模型有费用，**单独门控、需用户授权**：默认的四门禁与整机 e2e 只用上面的可控测试网关，不请求任何真实模型。获授权后做真实验证时，按 spec #98 TD05 走：

1. **模型来源只认目录完整 ID**。用 `@kanban/cli-host/testing`（或 `@kanban/cli-host` 根入口）导出的纯函数把 `KANBAN_CODEX_MODEL` 白名单解析成 Magpie 目录里的完整 ID——先 `GET <网关>/v1/models` 取目录，再 `resolveCodexWhitelistModel(catalog, parseModelWhitelist(process.env.KANBAN_CODEX_MODEL), CODEX_PROVIDER)`：
   - 只认「明确指定的来源 provider + `/` + 短名」这一个完整 ID（Codex 的来源 = `CODEX_PROVIDER` = `openai`，不做推断）；别的 provider 下的同名模型、把 provider 名嵌进 model 段的条目都不算命中；
   - 按白名单顺序取第一个**在目录里且可用**的条目（路由组与资料不足的条目跳过——无法核对最终模型 / 能力）；
   - 全不匹配（含空目录、空名单）返回 `{ ok: false, error }`，调用方据此**不发起任何模型请求**。
2. **请求用解析出的完整 ID**。Pi 会话创建（`session:create { cli: "pi", model }`）或在选择器里选模型时都传这个完整 ID；运行时不再按斜杠或同名后缀拆分来源。
3. **核对实际请求**。以网关侧记录（`gw.requests()` 的 `model` 字段）或 Magpie 的 Usage / Requests 为准，断言实际请求的 `model` 等于解析出的完整 ID；白名单首项不在目录时，断言用的是名单里下一个匹配项，而不是别的 provider 的同名模型。

A 类密封验证在 `packages/cli-host/src/pi/codex-model-resolve.test.ts`（合成目录，不碰真实模型）。真实运行的整机用例放 `apps/desktop/e2e/`，按仓库门控规则用 `KANBAN_REAL_E2E=1` 之类的显式开关 skip，未授权不跑。

## 命令矩阵（根 / 包 / desktop 三级）

命令均与 package.json script 定义一致。**双 e2e 目录消歧**：`pnpm test:e2e` 是 Playwright（C 类）；`KANBAN_E2E=1 vitest run tests/e2e` 是 vitest B 类——两者目录、runner、开关完全不同。

| 级别 | 命令 | 实际展开 | 跑什么 |
|---|---|---|---|
| 根 | `pnpm test` | `pnpm -r test` | 5 包 vitest 全量：A 类执行，B 类显示 skipped |
| 根 | `pnpm test:e2e` | `pnpm --filter @kanban/desktop test:e2e` | **C 类**：Playwright 34 spec / 100 用例（先 electron-vite build，再经隐藏桌面启动器跑 playwright test，见「整机 e2e 后台运行」；`KANBAN_REAL_E2E=1` 才含 real 两个 spec；`KANBAN_PACKAGED_EXE=<exe>` 才含打包产物 gated spec） |
| 根 | `pnpm test:e2e:no-build` | `pnpm --filter @kanban/desktop test:e2e:no-build` | **C 类增量**：跳过 build 跑上次构建产物（同样经隐藏桌面启动器），支持 spec 文件名/`-g` 用例名过滤（日常迭代跑子集，收尾验收再全量） |
| 根 | `pnpm typecheck` | `pnpm -r typecheck` | 各包 `tsc --noEmit`（含 tests/ 目录） |
| 根 | `pnpm lint` | `oxlint apps packages` | oxlint（范围含新 tests/ 目录） |
| 包（cli-host） | `pnpm --filter @kanban/cli-host test` | 包内 `vitest run` | cli-host A 类 + B 类 skipped |
| 包（cli-host） | `KANBAN_E2E=1 pnpm --filter @kanban/cli-host exec vitest run tests/e2e` | vitest run tests/e2e | **B 类**：三 CLI 真实集成 + run-once（claude headless 冒烟 / Job Object 覆盖；花 token，可选细粒度 `KANBAN_PROTOCOL_PROBE=1`） |
| desktop | `pnpm --filter @kanban/desktop test` | 包内 `vitest run` | renderer（jsdom）+ node 双 project；B 类 skipped |
| desktop | `pnpm --filter @kanban/desktop test:e2e` | `electron-vite build && node ../../scripts/e2e-background.mjs -- playwright test` | **C 类**：整机 Playwright（经隐藏桌面启动器） |
| desktop | `pnpm --filter @kanban/desktop test:e2e:no-build` | `node ../../scripts/e2e-background.mjs -- playwright test` | **C 类增量**：跳过 build，直接跑 `out/` 上次构建产物（改 renderer/main 代码后须先 `pnpm build` 或走 `test:e2e`）；`--` 之后的参数经启动器原样透传给 playwright，支持 `pnpm test:e2e:no-build kanban -g "用例名"` 过滤跑法 |
| desktop | `KANBAN_E2E=1 pnpm --filter @kanban/desktop exec vitest run tests/e2e` | vitest run tests/e2e | **B 类**：conpty 真实 ConPTY 冒烟（零 token）+ git-diff 真实 git 仓库 diff 采集（零 token）+ slash-command-trigger 三 CLI 命令触发（claude 透传 skill / codex 展开送达 wire / opencode 原生 /command；花少量 token，codex 须 luna 白名单） |

双 e2e 目录对照（`apps/desktop` 下两个 e2e 目录，不要混淆）：

| 目录 | runner | 执行类 | 触发命令 |
|---|---|---|---|
| `apps/desktop/tests/e2e/` | vitest（node project） | B | `KANBAN_E2E=1 pnpm --filter @kanban/desktop exec vitest run tests/e2e` |
| `apps/desktop/e2e/` | Playwright | C | `pnpm test:e2e`（根）或 `pnpm --filter @kanban/desktop test:e2e` |

默认安全：`pnpm test` 只跑密封测试、同时把门禁测试显示为 skipped（默认验证零成本且门禁测试不失去存在感）。

## 整机 e2e 后台运行（#108 起）

`test:e2e` / `test:e2e:no-build` 的唯一入口是启动器 `scripts/e2e-background.mjs`（零依赖 Node 脚本，`apps/desktop/package.json` 两条 script 已接线；不要绕过它直接跑 `playwright test`）。

- **为什么**：被测 Electron 窗口原先会显示在桌面上、占任务栏（一次全量几十个窗口）。启动器用 `CreateDesktopW` 建一个隐藏的 Windows 桌面对象，把整棵测试进程树（cmd → playwright → Electron）放上去运行：窗口不出现在用户桌面、不抢焦点，截图与断言不受影响（`window`、stage5 截图类均验证通过）。
- **判定规则**（`decideBackgroundMode`，A 类可测）：非 Windows、`CI` 非空、`KANBAN_E2E_BACKGROUND=0` → 直接在当前终端运行，并在 stderr 打印一行 `[e2e-background] 前台运行：<原因>`；已在非输入桌面（被另一个隐藏桌面启动器包住，`GetThreadDesktop` ≠ 输入桌面）→ 直接运行不嵌套；其余 → 隐藏桌面，启动后打印 `[e2e-background] 已在隐藏桌面上运行（不显示窗口）`。隐藏桌面建不出来时打印原因后**前台运行**，e2e 不会因此不可用。
- **清场**：整棵树进 `KILL_ON_JOB_CLOSE` 的 Job，启动器 node 进程一退出（调用方被杀、Ctrl+C）即清场；启动器自己的 PowerShell 被杀则随 Job 句柄关闭整棵树退出。退出码原样透传。原生部分（PowerShell + C# 源码字符串经 `-EncodedCommand` 传入）全部装在 `.mjs` 里，不落盘 `.ps1`、不产生临时文件。
- **怎么关**：`KANBAN_E2E_BACKGROUND=0 pnpm test:e2e:no-build <spec>`（需要看窗口、接调试器时）。
- **怎么核对窗口不可见**：e2e 运行期间在另一个终端采样 `Get-Process electron | Select-Object Id, MainWindowHandle`——全部为 0（窗口在别的桌面上，本桌面枚举不到），任务栏无被测窗口。
- **关闭应用一律用 `closeApp`**（`apps/desktop/e2e/helpers/close-app.ts`）：`app.close()` 与超时（默认 10s）竞速，超时则对 **Electron 主进程 pid**（关闭前用 `app.evaluate(() => process.pid)` 取——Windows 上 `app.process().pid` 是 cmd.exe 垫片，只杀垫片会留下看不见的挂起主进程）执行 `taskkill /F /T`，并打印 `[e2e] app.close() 超时，已强杀 Electron 主进程 pid=…`。Electron 退出阶段偶发挂起（应用侧退出序列已完成、`app.quit()` 不返回；机器负载高时概率高，隐藏桌面更敏感）属范围外问题（#109 取证中，根因未定，见 [取证记录](acceptance/quit-hang/ACCEPTANCE.md)），测试侧只兜底、不改退出语义。断言退出行为的用例传 `{ requireCleanExit: true }`（强杀即抛错）；其余调用点是机械替换，保留原有时序。
- **临时目录清理一律用重试式 helper**：Playwright 侧 `rmBestEffort(target, proc?)`（`e2e/helpers/rm-best-effort.ts`，先等被测进程真正退出再带重试地删），vitest 侧与 Playwright 侧无法 await 的同步 helper 用 `rmTmpDir`（`apps/desktop/tests/rm-tmp-dir.ts`，同步、带重试）。`afterEach` / `afterAll` 里的裸 `rmSync` 在并行负载下会 ENOTEMPTY 假红（见 flaky 台账）。统一 import 共享 helper，不在 spec / 测试文件里私有定义 `rmBestEffort` 或内联重试清理循环（判断性规则见「测试写法」）。
- **新增会弹窗口的入口**（新 spec、运维脚本、打包冒烟）一律经启动器运行，不要直接 `playwright test` 或直接拉起 Electron（隐藏同步点见 `docs/agents/navigation.md`）。

## 放置归属边界

- **B 类只落 cli-host 与 desktop**：这两包有真实进程被测面（CLI adapter / ConPTY），且 vitest + tsconfig include 已通配 `tests/**`。
- **ipc-schema 不承接 B 类**：定位为零 Node 依赖的纯 schema 包，vitest include 仅 `src/**/*.test.ts`；若未来确有 B 类需求，先改该包 include 再落文件，不要静默放置。tracker 同理（当前无 B 类，include 仅 `src/**`）。
- **测试归属跟随被测代码所在包**；**无根级 tests/**——不建根级大杂烩测试目录。
- `adapter.contract.ts` 留在 `packages/cli-host/src/`：它是 A 类共置测试设施（被 `fake-adapter.test.ts` 等直接导入），B 类从 `tests/e2e/` 以 `../../src/adapter.contract` 引用。

## 测试写法（判断性）

归属、目录与门禁是机械规则（见上）；单个测试**写得好不好**按以下判断：

- **验证行为，不验证实现**：通过公共接口断言可观察结果（"创建后能取回"），不测私有方法、不断言内部调用的次数或顺序。实现完全重写而行为未变时，测试不应变红；测试名描述"做了什么"（what）而非"怎么做的"（how）。
- **mock 只打系统边界**：外部 API、CLI 子进程、时间与随机性、真实实例不切实际的 fs/db。**不 mock 自己的内部协作者**——若不 mock 内部就难测，先改接口（见 `CODING_STANDARDS.md`「接口设计」）而不是加 mock。A 类密封测试中的 fake adapter 是 CLI 系统边界的替身，不属"mock 内部"。
- **纵向切片推进**（TDD）：一个测试 → 对应实现 → 再下一个测试，交替进行；不先写完全部测试再写实现——后者产出的是验证"想象中行为"的测试，对真实变化不敏感。
- **测试自建临时目录的清理一律走带重试的 helper**：整机 Playwright 与 B 类用 `rmBestEffort(target, proc?)`（`apps/desktop/e2e/helpers/rm-best-effort.ts`，先等被测进程真正退出再带重试地删；拿得到被测进程句柄就传），vitest 单测用 `rmTmpDir`（`apps/desktop/tests/rm-tmp-dir.ts`，同步、目录或文件均可；Playwright 侧无法 await 的同步 helper 也用它）。不写裸 `rmSync`，也不在 spec / 测试文件里私有定义重试清理循环——共享 helper 缺行为就先给它补上并加测试，再替换调用方。理由：Node `rmSync` 内置的 `maxRetries` 不覆盖文件占用（撞上未释放的 SQLite 句柄或独占文件立即 EPERM），替代不了外层重试；清理一次失败就留下临时目录，`afterAll` 里还会中断其后的清理。删除是用例编排的一部分（造「目录缺失」「文件不存在」的初始状态）时照常直接删。`packages/*` 的存量裸清理不在 #112 处理：待 #107 删除原生适配相关测试后按 #113 统一替换，届时确定跨包共享落点。

## 新增 B 类接线清单（零配置）

include 均已通配（`packages/cli-host/vitest.config.ts`、`apps/desktop/vitest.config.ts` node project 含 `tests/**/*.test.ts`；两处 tsconfig 含 `tests/**/*.ts`），落对位置写对导入即可，不需要改任何配置：

1. 文件放所属包 `tests/e2e/`（cli-host → `packages/cli-host/tests/e2e/`，desktop → `apps/desktop/tests/e2e/`）；
2. 命名 `*.e2e.test.ts`；
3. 文件头门禁：`const E2E = process.env.KANBAN_E2E === "1";` + `describe.skipIf(!E2E)("套名", ...)`；
4. 导入走包内相对路径：cli-host 侧 `../../src/...`，desktop 侧 `../../electron/main/...`（现有 12 个文件均为此形态）；
5. 完成后 `pnpm test` 应看到该文件以 skipped 列出（验证被 include 收到）。

## poc/ 出界声明

`poc/` 是 T0 系列 PoC 的**归档验证材料**，不属于测试体系。双重排除已落地：

- `pnpm-workspace.yaml` 的 packages 仅 `apps/*` + `packages/*`（poc/ 不在 workspace 内）；
- `.oxlintrc.json` 的 ignorePatterns 含 `poc/**`（lint 不扫）。

## `apps/desktop/scripts/` 手动 smoke 脚本归属

`apps/desktop/scripts/` 下的 4 个 `.cjs`（`smoke-node-sqlite.cjs`、`packaged-smoke.cjs`、`offline-electron-dist.cjs`、`registry-fallback-proxy.cjs`）是**运维脚本**：由 package.json script（如 `pnpm --filter @kanban/desktop smoke:sqlite`）或手动调用，用于特定环境的人工核验，**不入测试目录体系、不参与 pnpm test**。这与「不预建 smoke 测试层」（ADR 0002 D3）不冲突——前者是运维工具，后者是测试层级。

## 验收门禁命令（pre-commit / CI 强制）

`.githooks/pre-commit` 与 `.github/workflows/checks.yml` 依次执行：`pnpm check:gates` → `pnpm lint:strict` → `pnpm typecheck` → `pnpm test`。`lint:strict` 是 `oxlint --deny-warnings`（warning 级违规如孤儿 import 也会让门禁失败）；`pnpm lint` 保留宽松语义仅供本地快速查看。`check:gates` 校验 B 类后缀门控、`workspacePackages` 与 workspace 包一致、归档 PNG 不被意外提交、根与 docs 下 md 的相对链接目标存在（文档互链不腐化）、C 类 spec/用例数与文档声明一致（规模数字不漂移；新增/删除 e2e 用例须同步更新本文两处数字）。CI 与本地跑同一套命令，不另立一套。另有 `.githooks/pre-push`：merge commit 不触发 pre-commit（合并树不属于任何单边分支），推 main 前由它对合并树补跑同一套四门禁；推其它分支零开销直放。

## flaky 台账

发现 flaky **即登记**，不得只重跑到绿（全局 AGENTS.md §3）。台账按用例记录：复现率、根因、修复 commit、当前状态。已知历史记录：

| 用例 | 根因 | 处置 |
|---|---|---|
| desktop node project 多 worktree 并行负载下 5s 超时假红 | 机器负载 / 临时目录清理竞态（ENOTEMPTY/EPERM） | 超时阈值 5s→20s、清理重试兜底（bae1b3d）；desktop 存量裸清理统一换成 `rmTmpDir` / 共享 `rmBestEffort`，清理 helper 的「瞬时占用 → 重试成功」回归见 #112（98af4ff） |
| hover→「＋」点击竞态、single-instance OS 焦点断言、worker 外杀后 `app.close()` 固定 5s 白等 | 断言与 UI/OS 状态耦合 | 事件驱动 + 最小化还原断言（b6064b3 / 47555da） |
| `app.close()` 超时但断言全部通过 | 负载相关的 Electron 子进程回收挂起，根因取证中（#109）：不是「Electron utilityProcess 平台限制」的定论；「守卫子进程句柄让事件循环不空」的假设已被对照实验否定，见 [取证记录](acceptance/quit-hang/ACCEPTANCE.md) | 应用侧 dispose 3s 超时 + kill 兜底；整机 e2e 统一 `closeApp` 兜底；退出流程未改，未修复 |
| C 类 Playwright whole-test 60s 超时（stage4 I-3 恢复流转、lifecycle 冲突条/PTY 孤儿，逐轮换用例） | 多兄弟 worktree 并行跑测试的机器负载拉长 Electron 冷启/turn 用时（issue 87 全量跑实测：60s 预算超时，单跑 35.6s 通过；断言面与当次 diff 无交集） | 负载型假红，非产品缺陷；单跑/低负载验证收敛，不改代码 |
| acceptance-screenshots「徽标与断开恢复」整机用例 60s 测试超时（无页面快照 = 挂在 Electron 级 await） | 多 worktree 并行负载（同机兄弟 agent e2e 并发 + 孤儿 electron 进程）；与首行同类负载假红 | 未改产品代码；隔离复跑全绿（2026-11-12，#85 回归时复现一次）；复现条件=并行负载窗口，静置复跑不出现。2026-12-03 #112 隐藏桌面全量在外部负载（CPU 73–100%）下再复现 1 次：`app.close()` 超时强杀后撞 whole-test 60s，隔离复跑 22.5s 通过；超时后用例 `finally` 里的临时目录清理没有跑完（未打出「跳过清理」告警），该用例的 2 个 `kb-shot-*` 目录留在 Temp——重试式 helper 管不到「用例超时被放弃」这条泄漏路径 |
| stage4「I-2 补充：spawn 失败重试收敛」批次连跑 60s 超时 | 两次 Electron 冷启 + 多步交互，基础 12-14s，负载残留拉长冷启推过全局预算（NO_FOCUS=0 对照与改动无关） | 用例单独 `test.setTimeout(120_000)`（2026-11-13）；单跑绿 + 批次复跑收敛 |
| codex B 类「权限档位 auto」两轮一绿一红（2026-11-13，0.167.0） | 模型非确定性：偶发跳过命令执行且谎报成功（rollout 无 CommandExecution、文件未写、agent 文本自称退出码 0——文件系统实证；非策略/适配层变更，sandbox_policy 与 approval_policy 均正确生效） | prompt 加「不要跳过，必须先真实执行」措辞压低跳过率（#97）；复现条件=gpt-6-luna 偶发，连续红两轮再升级为确定性手段 |
| 整机 e2e 退出阶段偶发挂起：应用退出序列已完成（日志「退出序列完成」）后 `app.quit()` 不返回，`app.close()` 挂到 whole-test 超时（隐藏桌面全量 75 用例中 4 次、stage5「原型对照①②」单跑 8 轮 1 次，均落在机器高负载窗口；可见桌面偶见） | 负载相关的 Electron 子进程回收慢退出，根因已收敛到子进程终止阶段、尚未完全拆开 H5/H6（#109，未修复）：应用侧退出序列已完成，主进程（全线程 Wait、0 CPU）在 `app.quit()` 后等 GPU 等子进程终止；仅在全核 100% 饱和窗口触发（空载 0/30、12 进程未打满 20 核 0/50、3 路 vitest 5/30；本底高时空载 40 轮 6 慢 / 60 轮 5 慢）。已否定守卫子进程句柄、测试启动管道继承与隐藏桌面页面后台降级（`visibilityState` 恒 `visible`、`setBackgroundThrottling(false)` 无效）；已直接观测到 20/20 核 100% 时 GPU 仅剩 1 个 `base=1 (Idle)` 线程 1 s 只拿 31.2 ms CPU，且强杀仍在跑的 GPU 后进程对象仍耗时 15–20 s 才 signaled。见 [取证记录](acceptance/quit-hang/ACCEPTANCE.md) | 统一 `closeApp`（`e2e/helpers/close-app.ts`）：10s 超时后对 Electron 主进程 pid `taskkill /F /T` 并打印 `[e2e] app.close() 超时，已强杀 Electron 主进程 pid=…`，用例不再被判红（f40925e）；断言干净退出的用例（lifecycle「正常退出无孤儿」、single-instance「正常退出后锁释放」）传 `requireCleanExit` 不被掩盖 |
| `window.spec.ts` 的 `afterAll` 裸 `rmSync(userData)`：`app.close()` 返回后 `ENOTEMPTY` | Electron 退出后残留子进程 / 内核待删句柄仍占用 userData 几百毫秒，无重试的单次 `rmSync` 撞上即抛（隐藏桌面全量跑实测） | 裸 `rmSync` → `rmBestEffort(userData, proc)`：共享 helper 增加「先等被测进程真正退出、再带重试地删」（f40925e）；`single-instance.spec.ts` 的 3 次短重试清理一并换成 `rmBestEffort`；复现条件 = 并行负载 / 连跑后的退出窗口 |
| `error-cards.spec.ts`「spawn 创建失败侧栏卡…重试创建成功收敛」负载下 60s 超时 | 与 stage4 同场景：两次 Electron 冷启 + 多步交互，负载下冷启被拉长推过全局预算（断言面与改动无交集） | 用例单独 `test.setTimeout(120_000)`，与 stage4 同口径（f40925e）；复现条件 = 并行负载窗口 |
| renderer `DetailPanel.test.tsx` 的 `afterEach` 裸 `rmSync(tmpRoot)` 并行负载下 `ENOTEMPTY`（同类裸清理 5 个文件 23 处） | 被测代码的尾随异步写入 / 尚未释放的文件句柄与删除相撞；Node `rmSync` 内置 `maxRetries` 只重试目录删除、不覆盖文件占用（独占锁下实测立即 EPERM），裸 `rmSync` 一次失败即判红 | 新增 `apps/desktop/tests/rm-tmp-dir.ts`（`rmTmpDir`：同步重试 10×150ms，耗尽告警放行）并替换 23 处裸 `rmSync`（0439a4f）；复现条件 = 多 worktree 并行跑 vitest 的负载窗口。系统 Temp 历史遗留的 `kb-*` 目录不在本票批量清理（用户目录），止住增量即可。node project 侧（`electron/main`、`tests`）的同类裸清理与 spec 私有 `rmBestEffort` 在 #112 一并换掉（f430ae2、98af4ff） |
| `packages/cli-host` 并行全量 `pnpm test` 负载下 4 个用例超时假红（2026-12-03：`one-shot` stdin 注入、`codex-adapter` S2 输出文件缺失、`host/cli-host` runOnce log 透传，均撞 vitest 默认 5s；`pi/load-sdk` 真实 SDK 加载撞 30s） | 同机其它 worktree 的 pre-commit / 整机 e2e 并发造成的机器负载；cli-host 沿用 vitest 默认超时（desktop node project 已放宽到 20s）。断言面与当次改动无交集 | 未改代码：`--no-file-parallelism` 串行复跑全绿，负载回落后的并行全量复跑全绿；复现条件 = 并行负载窗口 |
| `packages/memory/src/summary.test.ts` 的 `afterAll` 裸 `rmSync(roots)`：`db.close()` 后立即删临时根目录撞 `ENOTEMPTY`，14 条用例本身全部通过却随钩子失败被判红（2026-12-03，机器外部负载 CPU 100% 时出现 1 次） | 与 renderer `DetailPanel.test.tsx` 同类：内核待删句柄仍占目录，裸 `rmSync` 一次失败即抛，并中断其后同批目录的清理 | 未改代码（`packages/*` 存量裸清理归 #113，待 #107 之后统一换成重试式 helper）；`--no-file-parallelism` 串行复跑全绿；复现条件 = 负载窗口 |
| renderer `DetailPanel.test.tsx`「uncertain 提示条 + 确认当前阶段」`afterEach` 清理报 `ENOTEMPTY`（2026-12-02，#100 实施期间的 pre-commit） | 机器负载下的 Windows 临时目录删除竞态：断言已全部通过，挂在 `rmSync(tmpRoot, { recursive: true, force: true })`；同类裸 `rmSync` 清理在 renderer 测试里共 23 处（`ChatWorkspace.test.tsx` 12、`MemoryWorkspace.test.tsx` 5、`KanbanWorkspace.test.tsx` 4、`DetailPanel` / `RelatedSessionsArea` 各 1），与首个台账行同一类根因但 renderer 侧未加清理重试 | 串行复跑 8 过（该用例 790ms），非产品缺陷、与当次改动无交集；未改代码，由调度员登记 issue（统一补 best-effort 删除 helper）；复现条件=多 worktree 并行负载窗口 |
| `KanbanWorkspace.test.tsx`「注册项目后：入口右侧显示当前项目名指示」5s 超时，并级联到同文件下一条用例（渲染前查询得空 `<body />`）；`session-lifecycle.test.ts` `afterEach` `rmSync` 报 `ENOTEMPTY`（2026-12-03，#100 收尾提交的 pre-commit 全量并行） | 负载型：renderer project 仍是默认 5s 超时（bae1b3d 只放宽了 node project），该轮 jsdom 环境创建占全程一半；node 侧这个文件的裸 `rmSync` 不在 bae1b3d 的清理重试覆盖内——两类都与首个台账行同源 | 串行复跑 44 过（超时用例 791ms），断言零失败、与当次暂存改动无交集；未改代码，并入上一行的清理 helper issue；复现条件=多 worktree 并行负载窗口 |
| `packages/cli-host` 并行全量 `pnpm test` 在兄弟 worktree 同时跑门禁时 5 例超时假红（2026-12-03，#103 第二个切片的 pre-commit：`one-shot` stdin 注入 5s、`pi/load-sdk` 30s、`pi-adapter.wiring` / `pi-adapter.session` / `pi-adapter.skills` 各自文件内首个真实 SDK 加载 30–40s） | 与上方「`packages/cli-host` 并行全量负载下 4 个用例超时」同一类根因：cli-host 沿用 vitest 默认超时，且 vitest 按文件隔离模块——每个需要真实 SDK 的测试文件都要独立动态 import 一次 SDK（约 120 个 ESM 包），并行全量 + 外部负载（CPU 60–80%）时加载被拉长撞超时；断言面与当次改动无交集（同一批用例串行 72s 全过、负载回落后并行全量 17s 全过） | 收敛暴露面：`skill-catalog` 的 SDK 直测并入 `pi-adapter.skills`（同文件共用一次加载，少一个加载点）；未改超时；复现条件 = 多 worktree 并行全量 + 外部负载窗口。同一票的第三次提交另撞到 1 次 `pi-adapter.wiring.test.ts`「拒绝后文件不存在」`afterEach` 裸 `rmSync(kb-pi-data-*)` 报 `ENOTEMPTY`（断言全过、挂在钩子；串行复跑 3 次全绿）——与下方 `packages/memory/src/summary.test.ts` 那行同类，`packages/*` 存量裸清理归 #113 |
| `session-lifecycle.spec.ts`「重启后历史与配置正确」（#100 合并时定位，#105 入账） | 负载型异步时序竞态：第一段连建两条会话后只等首个「空闲」徽标出现即进设置并关闭应用，高负载下后建会话的异步标题摘要在关闭前尚未落库，导致重启后侧栏 `FAKE_SUMMARY_TITLE` 计数少 1 | 未改用例；隔离复跑稳定通过（复现条件 = 机器高负载窗口下后建会话摘要落库晚于关窗）；待后续清理 Fake 演示型 spec 或显式等待两行摘要后再收口 |
| `magpie-one-shot.spec.ts:269`「② 新会话首轮后标题摘要生效」（2026-12-04，#106 全量隐藏桌面 e2e 首遇） | 异步时序竞态：`waitSessionRow(win, failed, row => row.status === "idle")` 刚观测到会话进入 `idle` 后，同步断言 `expect(titleRequests(gw)).toHaveLength(2)` 抢在异步经 Worker 发往网关的第 2 次标题摘要 HTTP 请求抵达之前（复现条件 = 高负载窗口；同用例第 277 行等待第 3 次请求已使用 `expect.poll`） | 已修复（`7836078`）：将 `:269` 改为 `await expect.poll(() => titleRequests(gw).length, { timeout: 30_000 }).toBe(2)`（核对 `:347` 已由 `:331` 轮询兜底）；修前隔离复跑 3/3 通过（15.1s），修后复跑 3/3 通过（15.4s） |
新发现时追加一行并注明复现条件；连续全绿才标记「已收敛」，仍要保留根因记录。

## 环境探测清单（POC / 真实 CLI 类任务开工前）

先探测再派单，避免凭据/版本滞后导致整波补跑或 spec 漂移：

1. **CLI 版本**：`claude --version` / `codex --version` / `opencode --version`，记入 spec 的 Environment 节（带复查触发条件）。
2. **凭据有效性**：OpenAI oauth / provider 配置是否过期；失效时上报用户并明确标注"数据为合成"，不静默降级。
3. **基线版本**：Electron / node / pnpm 版本与 EOL 状态；pnpm 10 需声明 `onlyBuiltDependencies`。
4. **模型白名单**：真实 codex 测试由测试脚本/CI 默认注入 `KANBAN_CODEX_MODEL=gpt-6-luna,gpt-5.6-luna`，不依赖「记得带」。

# 需求经验提取与标题摘要走 Magpie 验收（#104 / spec #98 US12–13、ID06）

> 日期：2026-12-03 · 验收人：#104 实施子代理 · 依据：spec #98 的 US12 / US13、ID03 / ID06、TD03–TD05，以及工单 #104 的 6 条验收项；调度员裁决 §6（一次性调用用哪个模型——调度员的假设，最终报告向用户点明）。
> 被测对象：electron-vite 开发态构建（`out/`）+ Electron 44.10.2 utilityProcess Worker 内动态加载的真实 Pi SDK 1.7.0；不是打包产物（打包冒烟见 `../pi-packaged/ACCEPTANCE.md`，#99）。
> 驱动：Playwright spec `apps/desktop/e2e/magpie-one-shot.spec.ts`（3 用例）：真 UI 操作 + preload→main→worker IPC 断言；整机用例在隐藏桌面上后台运行。
> 模型来源：测试进程内启动的**可控本机测试网关**（`@kanban/cli-host/testing`，随机端口、只听 127.0.0.1）。全程未请求真实模型，也未对真实 Magpie 的推理端点发任何请求。
> Pi 草稿在「＋」菜单隐藏（分阶段启用，#105 才切入口）：Pi 会话经现有聊天 IPC 的隔离入口创建（`session:create cli="pi"`，携 `requirementId` 即需求卡入口）；界面沿用现有需求详情与审核入口。

## 0. 结论一览

| # | 验收项（工单 #104） | 结论 | 证据 |
|---|---|---|---|
| 1 | 从需求详情现有提取入口手动启动，按需读取关联的新 Kanban 会话历史；读取前后来源历史与项目文件一致；既有总结、知识和阶段依据可独立查看 | **满足**（A 类 + C 类） | C 类用例 ①；A 类 `magpie-one-shot.pi.test.ts`：提取前后专用历史与项目目录的 SHA-256 逐文件一致；网关关闭期间知识、总结与看板读回照常 |
| 2 | 经验提取与标题摘要经同一本机 Magpie 能力发起无工具一次性请求；可明确识别的已选模型与完整模型 ID；网关可观察请求与返回；没有启动原生 CLI 或其它 provider 请求 | **满足**（A 类） | `pi-adapter.oneshot.test.ts` 6 条（无 `tools`、`model` = 完整 ID、500 恰一次请求、取消中止、已移除 / 路由组 / 资料不足 / 网关不可达零请求）；`magpie-one-shot.pi.test.ts`：SDK 的全部出网请求只到测试网关、Worker 命令里只有 `completeOnce` / `readTranscript` 没有 `runOnce`、标题请求与对话请求同一网关同一应用 key |
| 3 | 经验提取沿用分段、结果校验和需求关联；候选可从业务存储读回并接受 / 编辑 / 忽略 | **满足**（A 类 + C 类） | `memory-pipeline.test.ts` 20 条（分段 / 校验重试 / clamp / 跨段去重 / 防覆盖 / 并发 / 删除竞态不变）；C 类用例 ①：三条候选经真实 `memory:reviewCandidate` 通道流转后读回 accepted / edited / ignored，项目知识 2 条 |
| 4 | 部分历史读取失败明确显示缺项；连接错误与取消有可辨别结果；既有知识和总结仍可查看；取消后的迟到结果沿用终态约束 | **满足**（A 类 + C 类） | `magpie-one-shot.pi.test.ts`：缺项两条（其它运行时会话「不在提取范围」、历史文件损坏「不是有效的 Pi 会话文件」）；网关 500 → `failed` 带网关原文；取消 → `cancelled` 且放行后的迟到应答不改写；网关关闭 → `failed`「不可达」且既有知识可读；C 类用例 ③ |
| 5 | 标题摘要成功更新派生标题；手动编辑的标题保持优先；摘要失败沿用派生标题（按 ADR 0003 真实会话读回） | **满足**（A 类 + C 类） | `magpie-one-shot.pi.test.ts` 标题 4 条（成功 / 手动优先 / 失败回退 / 取消不触发）；C 类用例 ②：`session:list` 读回 `summarized` / `derived` / `manual` 三种来源 |
| 6 | A 类用真实转录和业务读回覆盖正常、部分失败、取消及 Magpie 不可用；C 类在 Windows 用测试网关验证手动提取、候选审核和标题行为 | **满足**；真实 Magpie 未跑（按裁决单独授权，本票不涉及） | 本文 §2 / §3 |

## 1. 环境

| 项 | 值 |
|---|---|
| 应用 | `@kanban/desktop` 0.1.0，`pnpm --filter @kanban/desktop build`（electron-vite，开发态 `out/`） |
| Electron | 44.10.2（内置 Node 24.22.2） |
| Pi SDK | `@earendil-works/pi-coding-agent` 1.7.0（Worker 内 `await import()`） |
| 网关环境 | `http://127.0.0.1:<随机端口>`（`GET /api/hello`、`GET /v1/models`、`POST /v1/chat/completions` SSE）；脚本按用途分流（`routeByPrompt`）：对话回合 / 标题摘要 / 经验提取各有脚本 |
| 运行方式 | `bash with-lock.sh e2e 3600 pnpm test:e2e:no-build magpie-one-shot`（隐藏桌面，互斥锁内） |

## 2. 逐项结果（`pnpm test:e2e:no-build magpie-one-shot`：3 过，15.0s）

| 用例 | 覆盖 | 结果 | 关键证据 |
|---|---|---|---|
| ① 需求详情手动提取 → 四步进度 → 候选 → 接受 / 编辑 / 忽略 → 读回 | AC1 / AC2 / AC3 / AC6 | PASS（3.9s） | 进度区「读取 ✓ / 分段 ✓ / 逐段提取 ◉（1/1）/ 合并写库 ○」+ 取消入口（`one-shot-extract-progress.png`）；完成后批次卡「来源 1 会话 · 缺失 0 · 分段 1 · 模型调用 1 次 · 候选 3 条」（`one-shot-extract-reviewed.png`）；提取请求 `model = fake/model-a`、无 `tools`、prompt 带来源标签 `<会话 id>（pi）`；读回 `one-shot-extract.json` |
| ② 新会话首轮后标题摘要：成功 / 失败回退 / 手动优先 | AC5 / AC6 | PASS（5.4s） | `session:list` 读回：`构建脚本提速改造`（summarized）、`摘要失败用例`（derived）、`手动标题优先`（manual）；三次标题请求 `model` 均为会话已选完整 ID、均无 `tools`（`one-shot-title.json`、`one-shot-title-sidebar.png`） |
| ③ 取消一批提取后的迟到结果被忽略 | AC4 / AC6 | PASS（5.1s） | 点「取消」后批次卡立即置「已取消」、进度区清空；网关此刻才放行的应答不改变终态，候选 0、总结 null、提取请求恰 1 次（`one-shot-cancel.json`、`one-shot-extract-cancelled.png`） |

相关整机回归（`pnpm test:e2e:no-build logging pi-session pi-model-picker memory session-title`）：20 过 / 2 跳过（gated 的 `memory-real`）。其中 `logging` 验收 1 的 Worker 诊断载具、`pi-session` 与 `pi-model-picker` 的网关脚本已按「首轮后多一次标题摘要请求」适配（标题请求一律回 500、不占对话序号）。

## 3. A 类证据（真实 SDK + 测试网关 / 真实业务存储）

| 文件 | 覆盖 | 规模 |
|---|---|---|
| `packages/cli-host/src/pi/pi-adapter.oneshot.test.ts` | 经 `PiAdapter` 目录面的一次性调用：成功（无 `tools`、`model` = 所选完整 ID 而非目录首个）、网关 500 恰一次请求且明确失败、取消中止在途请求、超时、已移除 / 路由组 / 资料不足零请求（目录里另有可用模型也不换用）、网关不可达 | 6 条 |
| `apps/desktop/electron/main/magpie-one-shot.pi.test.ts` | Main 全真实装配（`CliHostClient` → 真 `CliHost` → 真 `PiAdapter`、`createAdapterEventHandler`、`createExtractionBridges`、`openMemoryService`、`handleIpc` / `handleMemoryIpc`）+ 桥接替身承载 Worker：提取 6 条（正常 + 审核 + 哈希一致、部分读取失败、连接错误、取消与迟到结果、Magpie 不可用、模型已移除不回退）+ 标题 4 条（成功、手动优先、失败回退、取消不触发） | 10 条 |
| `apps/desktop/electron/main/extraction-bridges.test.ts` | 提取用模型解析（最近活跃优先、从未活跃按创建时间、无 Pi 会话 / 无模型选择的明确原因）与读取范围（其它运行时不读、`readTranscript` 零调用） | 10 条 |
| `apps/desktop/electron/main/memory-pipeline.test.ts` | 管线行为不变面（经 `MemoryService.extract / cancel / stop`）+ 新增：调用参数（模型完整 ID / 300s / 单条用户消息 / 无临时执行目录）、模型解析不出 → `failed` 零调用、零分段不需要模型、取消后迟到的成功应答不落库、Pi 会话来源标签为 `pi` | 20 条 |
| `apps/desktop/tests/memory-ipc.test.ts` | 真实 `memory:ipc` 路由的提取 / 取消 / 删除竞态（fake 一次性调用桥）与审核 → 检索 → 重启保持 | 7 条 |
| `apps/desktop/electron/main/cli-host-wire.test.ts`（+2）、`cli-host-client.test.ts`（2 条既有用例扩展） | wire 两个新 kind 的报文形状与无能力运行时的明确拒绝；命令摘要只记 `callId`、消息正文不进日志 | 18 / 31 条 |
| `packages/cli-host/src/testing/test-gateway.test.ts` | `routeByPrompt` 按用途分流且各用途独立计序号 | +1（15 条） |

变异确认（改完即还原，均让对应用例变红）：

| 变异 | 预期红 | 实测 |
|---|---|---|
| 一次性调用把错误应答当成功返回 | 网关 500 用例 | 1 红 |
| Worker 侧取消变空操作 | 取消用例（取消永不落定，撞用例超时） | 1 红 |
| 超时判成取消 | 超时用例 | 1 红 |
| 调用时偷用目录首个模型 | 成功用例（请求 `model` 不等于所选完整 ID） | 1 红 |
| 跳过发请求前的模型可用性校验 | 模型已移除不回退用例（原因不再是「已从 Magpie 目录移除」） | 1 红 |
| 读取桥不再限定范围（其它运行时会话照读） | 部分读取失败用例（缺项少一条） | 1 红 |
| Pi 能力位 `summarizeTitle` 关回 false | 标题 4 条 | 4 红 |
| 去掉「仅 `derived` 才写摘要」门控（既有代码） | 手动标题优先用例 | 1 红 |
| 摘要触发点也认 `interrupted`（既有代码） | 取消不触发摘要用例 | 1 红 |
| 去掉显式 `maxRetries: 0` | —（等价变异：SDK 适配层自身写死客户端重试为 0，显式选项是意图声明；「恰一次请求」断言防的是 SDK 默认值变化） | 6 绿 |

## 4. 四门禁（worktree 根目录）

| 门禁 | 命令 | 结果 |
|---|---|---|
| 门禁契约 | `pnpm check:gates` | PASS（C 类 32 spec / 93 用例与 `docs/testing.md` 一致；B 类 12 个 `.e2e.test.ts`） |
| 严格 lint | `pnpm lint:strict` | 0 warning / 0 error（449 文件、113 规则） |
| 类型 | `pnpm typecheck` | PASS（5 个包） |
| 密封测试 | `pnpm test` | 1970 passed / 96 skipped（memory 76、ipc-schema 167、tracker 88、cli-host 506 + 86 skipped、desktop 1133 + 10 skipped）；集成分支 `spec-98` @ `7ffd5e2` 基线为 1938 / 97 |

## 5. 模型解析规则与不回退负例

- **标题摘要**：用该会话自己的已选模型（`sessions.model` 的完整 ID；未登记时取会话历史记录的最后一次选择）。
- **需求经验提取**：用需求下**最近活跃、且已登记模型选择**的关联 Pi 会话的已选模型完整 ID（从未活跃过的会话排在有活跃记录的之后，同类内取时间晚者）。
- **不回退负例**：所选模型已移除 / 资料不足 / 路由组 → 发请求前即失败、零请求、原因可定位；关联里没有 Pi 会话或都没有模型选择 → 批次 `failed`「无法确定提取用的模型：…」；网关未运行 → `failed`「模型调用不可用：Magpie 网关不可达…」，`modelCallCount = 0`；目录里另有可用模型时不借用（`pi-adapter.oneshot.test.ts` 与 `magpie-one-shot.pi.test.ts` 的「不回退」用例）。

## 6. 未验证 / 已知限制

- 真实 Magpie 未跑：按裁决需单独授权，本票的 A / C 类全部用可控测试网关。
- `apps/desktop/e2e/pi-packaged.spec.ts`（gated，需 `pack:dir` 产物）只做了脚本适配（标题请求分流 + 计数排除），本票未打包、未运行。
- `apps/desktop/e2e/memory-real.spec.ts`（gated，`KANBAN_REAL_E2E=1`）以真实 Claude / Codex 会话 + Claude headless 提取为前提，#104 后提取改走 Magpie，该用例不再代表现行路径；属旧原生 CLI 验收材料，留给 #107 随原生适配一并处置。
- 一次性调用的模型输出达到最大输出长度被截断时按失败处理（原因可定位），不做续写。

## 7. 合并 spec-98 后的复验（合并提交 `5a943d8`，合入 `spec-98` @ `c1c84a3`，含 #102 / #103）

- **冲突 6 个文件，按语义解决并保留双方意图**：`router-adapter.ts`（import 同时含 `OneShotCall` 与 `SetPermModeInput`）、`pi-adapter.ts`（Skill / 权限相关 import 与能力面注释合并，`skillSignal` / `summarizeTitle` 能力位均为 true）、`cli-host-wire.test.ts`（`allKinds` 与 roundtrip 用例同时含 `completeOnce` / `cancelCompleteOnce` 与 `setPermMode`）、`docs/testing.md`（C 类 34 spec / 100 用例、`KANBAN_TEST_GATEWAY_URL` 的 spec 清单）、`docs/agents/navigation.md`（模块入口 / 整机验收 / 文档索引；两条「wire 命令」同步点合一）、ADR 0005 实施记录按 #102 → #103 → #104 排序。
- **合并带来的必要适配**：#104 起 Pi 会话首轮后多发一次标题摘要请求，#102 / #103 的整机 spec 受影响——`pi-approval`（工具计划脚本按请求推进，标题请求会占用计划）与 `pi-skill`（断言对话请求数 1 / 3）改为标题请求一律回 500 且计数时排除；两份 spec 原有断言不变。
- **四门禁（合并树）**：`pnpm check:gates` PASS（C 类 34 spec / 100 用例；B 类 12 个）；`pnpm lint:strict` 0 warning / 0 error（481 文件）；`pnpm typecheck` 5 包通过；`pnpm test` 2150 passed / 96 skipped（memory 76、ipc-schema 168、tracker 92、cli-host 630 + 86 skipped、desktop 1184 + 10 skipped）。
- **相关整机**：`pnpm test:e2e:no-build magpie-one-shot pi- logging memory session-title` → 30 过 / 7 跳过（gated：`memory-real` 2、`pi-packaged` 5），2.5 分钟；其中 `magpie-one-shot` 3 过、`pi-approval` 5 过、`pi-skill` 2 过、`pi-session` 3 过、`pi-model-picker` 4 过、`logging` 7 过、`memory` 2 过、`session-title` 4 过。
- 合并提交带入了 #102 / #103 已提交的 12 张验收截图，`check:gates` 的「归档 PNG」项在合并提交里按既有逃生口 `KANBAN_ALLOW_ARCHIVE_PNG=1` 放行（本票目录下无新增截图）。

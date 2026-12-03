# Pi 三档权限、工具审批与取消验收（#102 / spec #98 US06–08、ID01 / ID02 / ID05）

> 日期：2026-12-03 · 验收人：#102 实施子代理 · 依据：spec #98 的 US06 / US07 / US08、ID01 / ID02 / ID05，TD01 / TD02 / TD04，调度员裁决（§2 的 A、§3 的三行、P6 / P9），以及工单 #102 的六条验收项
> 被测对象：electron-vite 开发态构建（`out/`）+ Electron 44.10.2 utilityProcess Worker 内动态加载的真实 Pi SDK 1.7.0（打包产物上的工具冒烟见 `../pi-packaged/ACCEPTANCE.md`，#99；本票不改加载形态）。
> 驱动：Playwright spec `apps/desktop/e2e/pi-approval.spec.ts`（5 用例），真 UI 操作 + preload→main→worker IPC 断言；整机用例在隐藏桌面上后台运行。
> 模型来源：测试进程内启动的**可控本机测试网关**（`@kanban/cli-host/testing`，随机端口、只听 127.0.0.1）。全程未请求真实模型，也未对真实 Magpie 发任何请求。
> 工具只在临时目录里操作（写临时文件、`echo`、`sleep`）；获准命令以当前 Windows 用户权限运行（不做提权、不做额外限制）。
> Pi 草稿在「＋」菜单隐藏（分阶段启用，#105 才切入口）：Pi 会话经现有聊天 IPC 的隔离入口（`session:create cli="pi"`）创建，再重载页面后从侧栏打开。

## 0. 结论一览

| # | 验收项（工单 #102） | 结论 | 证据 |
|---|---|---|---|
| 1 | 「请求」逐次确认；默认「自动」仅放行项目与已加载 Skill 目录内可确认的只读操作，写入 / 执行命令 / 越界 / 无法确认进入审批；「完全访问」显式选择后直接执行 | **满足** | 表驱动 `tool-policy.test.ts`（三档 × 21 行动作 = 63 条 + 路径写法 5 条）；真实 SDK 接线 `pi-adapter.approval.test.ts`（自动档只读直通 / 写入与越界读询问、请求档两次读各弹一次、完全访问直通、运行中切档）；C 类 ② ③ |
| 2 | 从时间线批准或拒绝；批准前无副作用、拒绝后未执行；获准命令以当前 Windows 用户权限运行 | **满足** | `pi-adapter.approval.test.ts`（批准前文件不存在 → 允许后存在；拒绝后不存在；`powershell` 获准命令写临时文件）；经聊天 IPC 处理器的 `session-approval.pi.test.ts`；C 类 ① ② |
| 3 | 「允许一次」只处理当前请求；「总是允许」仅限同一会话内同一实际操作；多请求以各自请求标识关联，重复回复不重复执行，其它会话 / 不同操作仍按对应权限处理 | **满足** | `pi-adapter.approval.test.ts`（总是允许：同目标不同内容不再询问、不同目标仍询问、其它会话仍询问；允许一次下一次仍询问；同一条消息两个工具调用逐个到达、用 A 的标识回复 B 被拒且 B 仍待决；同标识回复两次只执行一次）；C 类 ① |
| 4 | 等待审批时取消：审批与当前回合结束，迟到批准无效，排队消息不自动发送；保留会话与已落盘内容，可继续发消息 | **满足** | `session-approval.pi.test.ts`（终态顺序 `turn_interrupted → session_status interrupted`、队列清空、迟到批准 `E_APPROVAL_EXPIRED`、文件不存在、续聊开新回合）；`pi-adapter.approval.test.ts`；`ChatWorkspace.approval.test.tsx`（等待态「停止输出」）；C 类 ④ |
| 5 | 执行工具时取消：经现有 Windows 进程保护收尾该回合的工具进程；另一活跃会话与外部终端进程照常；断开后的未决审批与迟到回复不能触发工具执行 | **满足** | `pi-adapter.approval.test.ts`（获准的 `powershell` 长跑命令在取消后被结束）；`session-approval.pi.test.ts`（另一会话照常；Worker 硬杀后迟到批准被拒、旧代次消息不转发）；C 类 ⑤（CIM 快照 + 命名 Job 成员查询） |
| 6 | A 类覆盖 `TurnKernel`、聊天 IPC、重复回复与终态顺序；可控网关在 Windows 整机路径验证 `ApprovalCard`、批准 / 拒绝、取消与副作用读回 | **满足** | 上述 A 类文件均经真实 `TurnKernel`（PiAdapter 内核）；`session-approval.pi.test.ts` 走真实 `handleIpc` 的 `session:*` 通道；C 类 5 过 |

## 1. 环境

| 项 | 值 |
|---|---|
| 应用 | `@kanban/desktop` 0.1.0，`pnpm --filter @kanban/desktop build`（electron-vite 6.0.0，开发态 `out/`） |
| Electron | 44.10.2（内置 Node 24.22.2） |
| Pi SDK | `@earendil-works/pi-coding-agent` 1.7.0（Worker 内 `await import()`） |
| 网关环境 | `http://127.0.0.1:<随机端口>`；`GET /v1/models` + `POST /v1/chat/completions`（SSE，含 `tool_calls`；本票让测试网关支持同一条助手消息里下发多个工具调用） |
| 运行方式 | `bash with-lock.sh e2e 3600 pnpm test:e2e:no-build pi-approval`（`test:e2e:no-build` 已默认经隐藏桌面启动器，互斥锁内） |
| 机器 | Windows 10.0.26200（开发机）；有 Git Bash，`bash` 工具可用 |

## 2. 逐项结果（`pnpm test:e2e:no-build pi-approval`，5 过 / 38.3s）

| 用例 | 覆盖 | 结果 | 关键证据 |
|---|---|---|---|
| ① 请求档：允许一次 / 总是允许 / 拒绝 | AC2 / AC3 / AC6 | PASS（4.8s） | 卡片 `⚙ 需要审批：write <a.txt>`` 出现时文件不存在、徽标「等待审批」；「允许一次」后文件内容为「第一次」；再写 a.txt 选「总是允许」后执行，紧接着同目标第三次写入（内容不同）**不再弹卡**直接执行（a.txt 共 2 次审批请求）；写 b.txt 是不同操作 → 仍弹卡，「拒绝」后文件不存在、工具卡「已拒绝」。wire：`tool_completed` = `[completed, completed, completed, denied]`（`pi-approval-ask.json`、`pi-approval-ask-card.png`、`pi-approval-ask-denied.png`） |
| ② 自动档（缺省） | AC1 / AC2 / AC6 | PASS（4.5s） | 读项目内 `note.txt`：整回合无审批卡、工具卡完成、工具输出含文件内容；写 `out.txt` 弹卡 → 允许后文件存在；读项目外的 `secret.txt` 弹卡（卡片上可见完整路径）→ 拒绝。全程审批请求恰 2 个：`write …\out.txt`、`read …\secret.txt`（`pi-approval-auto.json`、`pi-approval-auto-outside-read.png`） |
| ③ 运行中切档 + 重启保留 | AC1 / Step 3 | PASS（8.5s） | 输入区把档位从「请求」切到「完全访问」→ 下一次写入不弹卡直接执行；`session:list` 回带 `permMode: "full"`（已落库）；`closeApp(requireCleanExit)` 正常退出后重开：会话为断开态、chip 仍是「🔓 权限：完全访问 ▾」，点「恢复会话」后续聊的写入同样不弹卡（`pi-approval-mode.json`、`pi-approval-mode-persisted.png`） |
| ④ 等待审批时取消 | AC4 / AC6 | PASS（6.1s） | 等待态输入区同时有「⏹ 停止输出」与「发送 ➤」；等待期间发送的消息进入排队（对话请求仍为 1）；点停止 → 卡片收起、「— 本轮已取消，会话保留，可继续发消息 —」、徽标「已中断」；800ms 后对话请求仍为 1（排队消息未自动发送）、文件不存在；经 IPC 迟到的批准 → `{ok:false, error:{code:"E_APPROVAL_EXPIRED", message:"审批请求不存在或已终结：call_3"}}`；wire 终态 `[turn_interrupted, session_status:interrupted]`；发送「继续」→ 回复到达、对话请求 2（`pi-approval-cancel-waiting.json`、`pi-approval-cancel-while-waiting.png`） |
| ⑤ 执行工具时取消 | AC5 / AC6 | PASS（13.8s） | 命令在跑时 `bash … echo kb98-pi-appr-… && sleep 300` 及其子进程共 **4 个 pid** 全在我方命名 Job `kanban-clihost-<main pid>` 内，`LimitFlags = 0x2000`（KILL_ON_JOB_CLOSE）；另一会话 B 处于流式（挂起）中；回到 A 点「⏹ 停止输出」→ A 的 wire 终态 `[turn_interrupted, session_status:interrupted]`，CIM 里命令进程树归零；命名 Job 仍在（Worker 与 B 都活着）且不再含这 4 个 pid；测试进程直接拉起的外部进程不在 Job 内、取消后仍在运行；B 的状态仍为 `running`，网关 release 后 B 正常完成到「空闲」（`pi-approval-cancel-running.json`、`pi-approval-cancel-while-running.png`） |

进程断言用 CIM 全量快照（命令行含唯一 marker）+ 我方命名 Job 查询（`LimitFlags` 与成员 pid），不是只数进程消失（见 `../stage4/job-object-kill-evidence.md`）。

## 3. 最终规则

### 3.1 策略判定（每个工具动作到来时按该会话*当下*的档位判定）

| 动作 | 请求（ask） | 自动（auto，缺省） | 完全访问（full） |
|---|---|---|---|
| 只读（`read`）· 目标可确认在项目目录或任一已加载 Skill 目录内 | 审批 | **放行** | 放行 |
| 只读 · 越出上述范围（含 `..` 越界、经 junction / 符号链接指向目录外、同前缀兄弟目录） | 审批 | 审批 | 放行 |
| 只读 · 无法确认（目标不存在、路径不是字符串 / 缺失 / 为空） | 审批 | 审批 | 放行 |
| 写（`write` / `edit`） | 审批 | 审批 | 放行 |
| 执行命令（`bash` / `powershell`，无害命令也不例外） | 审批 | 审批 | 放行 |
| 其它工具（动作性质不明） | 审批 | 审批 | 放行 |

- 「可确认」= 按 SDK 内置工具的同款规则解析成绝对路径后能取到真实路径（跟进符号链接 / junction），且与同样取了真实路径的范围目录比较后落在其内（分隔符归一、Windows 大小写不敏感、按目录边界比较）。任何解析失败都按「无法确认」进入审批，不放行。
- 判定不产出「直接拒绝」：拿不准就问。拒绝只来自用户的决定。
- 已「总是允许」的操作在三档下的处理：请求 / 自动档不再询问（完全访问档本来就不询问）。

### 3.2 「总是允许」的操作键

`工具名 + 规范化后的目标`，与调用 id 无关：

| 工具 | 键的目标部分 |
|---|---|
| `read` / `write` / `edit`（路径工具） | 真实绝对路径（分隔符归一、Windows 小写）；目标尚不存在时退回字面解析的绝对路径。**内容 / 编辑正文不进键**——写同一文件的不同内容是同一操作 |
| `bash` / `powershell` | 规范化空白后的命令行（空白序列折叠为单个空格、去首尾空白） |
| 其它工具 | 工具名 + 规范化 JSON 参数（#99 的 `operationKey`） |

记忆挂在每会话的 `ToolGate` 实例上：不跨会话；「允许一次」不留记忆。

### 3.3 多个工具请求

- 每个请求各自一个请求标识（= SDK 的 `toolCallId`），决策只按标识查表：不存在 / 已决 / 已取消 → `E_APPROVAL_EXPIRED`；同一标识回复两次只执行一次；用一个请求的标识回复另一个 → 被拒，后者仍待决。
- SDK 对同一条助手消息里的工具调用是「逐个准备（含审批钩子）、全部就绪后一起执行」，所以**任一时刻每个会话至多一个待决审批**；界面沿用单张 `ApprovalCard`，不丢请求（A 类用例以同一条消息的两个工具调用证实：第二个请求在第一个决定之后才出现）。
- 被拒的调用在准备阶段即终结，其 `tool_completed{denied}` 可能先于获准调用的结果到达；时间线按 `itemId` 归并，先后无关。

### 3.4 取消的两种时机

| 时机 | 入口 | 终态顺序 | 进程 / 审批收尾 |
|---|---|---|---|
| 等待审批 | 输入区「⏹ 停止输出」（`waiting` 态与「发送」并存） | `turn_interrupted → session_status interrupted`（落库 `interrupted`） | 未决审批结束（迟到批准 `E_APPROVAL_EXPIRED`）；队列清空，排队消息不自动发送；工具卡「已中断」 |
| 执行工具 | 同上（`running` 态） | 同上 | SDK 在 abort 时结束命令进程树；命令进程始终在命名 Job 内（CIM 归零 + Job 成员查询为证）；另一会话与外部进程不受影响 |
| Worker 断开 | （异常） | `session_status disconnected` + 恢复入口 | 未决审批随进程消失；迟到的批准在会话重新收养后被拒；旧代次 Worker 迟到的消息由代次守卫丢弃 |

## 4. A 类证据

| 文件 | 覆盖 | 规模 |
|---|---|---|
| `packages/cli-host/src/pi/tool-policy.test.ts` | 三档判定表（21 行动作 × 3 档）、路径写法（相对 / `..` / `@` 前缀 / Git Bash 盘符 / `~` / 大小写与正反斜杠）、junction 逃逸、同前缀兄弟目录、项目目录本身是 junction、操作键 | 68 条 |
| `packages/cli-host/src/pi/pi-adapter.approval.test.ts` | 真实 SDK + 测试网关，经 `PiAdapter` 公共契约：三档落到真实执行、总是允许的作用范围、多请求标识绑定、重复回复只执行一次、运行中切档（含断开会话）、两种时机的取消、另一会话不受影响 | 13 条 |
| `apps/desktop/electron/main/session-approval.pi.test.ts` | 真 store + 真 lifecycle + 真事件泵 + 真 `CliHostClient` + 真 `CliHost` / `PiAdapter` + 测试网关，全部经 `handleIpc` 的 `session:*` 通道：批准 / 拒绝 / 自动档只读、`session:setPermMode` 落库并生效、等待时取消、Worker 硬杀后迟到批准与旧代次消息、另一会话 | 7 条 |
| `apps/desktop/electron/main/session-perm-mode.test.ts` | `session:setPermMode` 经真实 IPC + lifecycle + SQLite：下发 adapter 并落库、忙态可切、运行时拒绝不落库、PTY / 未知会话 / 非法档位的拒绝形状、关库重开后档位保留并由启动收养交给 adapter | 4 条 |
| `apps/desktop/src/features/chat/perm-chain.test.ts` | 切档编排：乐观更新 → 下发；失败 / 异常回滚并落错误槽；同值幂等；PTY 不可达 | 4 条 |
| `apps/desktop/src/features/chat/ChatWorkspace.approval.test.tsx` | 等待态输入区（停止 + 发送并存、点停止 → `session:interrupt`、卡片收起）、running / idle 态按钮、审批决定按请求标识下发且卡片立即消失、权限 chip 的说明文案与下发 / 回滚 | 7 条 |
| `apps/desktop/electron/main/cli-host-wire.test.ts` | `setPermMode` 的 wire 形状与错误码回传（`allKinds` 完备断言随 `CliAdapter` 自动扩员） | +1 条 |
| `packages/cli-host/src/testing/test-gateway.multitool.test.ts` | 测试网关的多工具调用应答（流式 / 非流式） | 2 条 |

变异验证（临时注入、确认变红后还原）：策略模块 9 条（完全访问不直接放行 → 18 红；目标不取真实路径 → 2 红；范围目录不取真实路径 → 1 红；执行命令在自动档放行 → 10 红；路径键不折叠大小写 → 1 红；范围判定不带目录边界 → 1 红；操作键用原始路径 → 3 红；命令键不规范化空白 → 1 红；无法确认也放行 → 5 红）；集成点 4 条（拦截点不读会话档位 → 3 红；「总是允许」的键退回完整参数 → 1 红；切档不落库 → 3 红；handler 不下发运行时 → 4 红）。UI 的「等待态显示停止」与「自动档说明文案」两条为先红后绿。

## 5. 四门禁（worktree 根目录）

> 本节是本票三个提交（至 `078f9a3`）时的树；合并 `spec-98`（含 #101）之后的复验见 §10。

| 门禁 | 命令 | 结果 |
|---|---|---|
| 门禁契约 | `pnpm check:gates` | PASS（C 类 31 spec / 91 用例与 `docs/testing.md` 一致） |
| 严格 lint | `pnpm lint:strict` | 0 warning / 0 error |
| 类型 | `pnpm typecheck` | 通过 |
| 密封测试 | `pnpm test` | 通过：1962 passed / 97 skipped（memory 76、ipc-schema 167、tracker 88、cli-host 547 + 86 skipped、desktop 1084 + 11 skipped） |

## 6. 相关整机回归

| 批次 | 结果 |
|---|---|
| `acceptance-screenshots`（文件名子串同时匹配 `kanban-` / `stage4-` / `stage5-` 三个截图 spec）/ `pi-session` / `fake-chat` / `overlay-close` / `lifecycle` / `session-lifecycle` / `model-switch` / `error-cards` | **32 过（5.0 分钟）**，无失败、无 flaky。覆盖本票触及的共用面：权限 chip 菜单与三档切换（Fake 路径经新的 `session:setPermMode` 通道落库）、审批三键、取消提示、输入区停止 / 发送按钮、Pi 会话重启恢复与 Worker 中断 |
| `pi-approval`（本票新增） | 5 过（38.3s）；首跑 ⑤ 因断言取错事件（看了 B 的最后一个事件而非最后一个状态事件）修正后通过 |

## 7. 已知限制与范围外观察

- **「总是允许」的记忆只存在于在线会话**：断开 / 重启后失效，同一操作需重新确认（ADR 0005 实施记录的 shortcut）。
- **会话已加载的 Skill 目录尚未进入自动档的放行范围**：`attachPiSession` 构造策略作用域处 `skillDirs` 恒空，#103 接入 Skill 目录时在该处给出即可（策略侧已按「任一已加载 Skill 目录内」实现并有表驱动测试）。
- **归档截图过时（未重拍）**：`docs/acceptance/stage1/screenshots/05-chat-approval-card.png`（等待审批态的输入区现在多了「⏹ 停止输出」）与 `10-composer-permission-menu.png`（自动档说明文案已按 US07 更新）不再反映当前界面。对应的 spec 断言仍通过；#101 / #103 同样改这个输入区，宜在三票合并后统一重拍，本票不单独重拍以免制造二进制冲突。
- **工具卡在等待审批期间显示「运行中」**：SDK 在审批钩子之前就发出 `tool_execution_start`，沿用既有 `ToolCard` 的交互语义（调度员裁决 §0：审批卡与工具结果沿用现有交互），本票未改。

## 8. 复现步骤

```bash
# 1) 构建（不弹窗口，不必套启动器）
pnpm --filter @kanban/desktop build
# 2) 整机用例（隐藏桌面 + 互斥锁；写回归档目录加 KANBAN_UPDATE_SCREENSHOTS=1）
KANBAN_UPDATE_SCREENSHOTS=1 bash /c/project2/kanban-notes-98/bin/with-lock.sh e2e 3600 pnpm test:e2e:no-build pi-approval
```

## 9. 证据文件

| 文件 | 内容 |
|---|---|
| `pi-approval-ask.json` / `pi-approval-ask-card.png` / `pi-approval-ask-denied.png` | 请求档：批准前 / 批准后 / 总是允许 / 拒绝后的文件存在性与界面态 |
| `pi-approval-auto.json` / `pi-approval-auto-outside-read.png` | 自动档：项目内只读直通、写文件与范围外读的审批请求 |
| `pi-approval-mode.json` / `pi-approval-mode-persisted.png` | 输入区切档即生效、落库、重启后保留 |
| `pi-approval-cancel-waiting.json` / `pi-approval-cancel-while-waiting.png` | 等待审批时取消：排队消息未发送、迟到批准被拒、终态顺序 |
| `pi-approval-cancel-running.json` / `pi-approval-cancel-while-running.png` | 执行工具时取消：命令进程在命名 Job 内的成员与 `LimitFlags`、取消后归零、另一会话与外部进程不受影响 |

## 10. 合并 `spec-98`（含 #101）后的复验

合并提交 `cc09d34`（集成分支 `spec-98` @ `7ffd5e2`，带入 #101 的网关发现 / 模型选择器 / `sessions.model` 与 #109 的取证文档）。

- **冲突 4 个文件，均按语义两侧保留**：`session-store.ts`（`updateModel` 与 `updatePermMode` 两个方法都留）、`docs/adr/0005-kanban-owned-runtime.md`（#101 对 #100 那条「已移除模型」shortcut 的收口 + #101、#102 两段实施记录）、`docs/agents/navigation.md`（Pi 运行时行取 #101 的模块清单并接上权限三档子句；两票各自新增的整机验收行、验收目录索引都保留）、`docs/testing.md`（C 类规模行与命令矩阵改为合并后的实况 32 spec / 95 用例，测试网关 env 行取 #101 的语义并补 `pi-approval.spec.ts`）。另有一处跨票衔接：#101 新增的 `session-lifecycle.model.test.ts` 里手写的 `SessionProcesses` 替身补上本票新增的必选成员 `setPermMode`。
- **四门禁（合并树）**：`pnpm check:gates` PASS（C 类 32 spec / 95 用例与 `docs/testing.md` 一致；归档 PNG 项因合并带入 #101 已入库的截图，提交时按口径以 `KANBAN_ALLOW_ARCHIVE_PNG=1` 放行）；`pnpm lint:strict` 0 warning / 0 error；`pnpm typecheck` 通过；`pnpm test` 2044 passed / 97 skipped（memory 76、ipc-schema 167、tracker 88、cli-host 582 + 86 skipped、desktop 1131 + 11 skipped）。合并提交经 `git commit` 收尾，pre-commit 在合并树上跑过同一套四门禁；之后在 `cc09d34` 上又完整复跑一遍，结果相同。
- **整机（合并树，重新构建后）**：`pi-approval` 5 + `pi-session` 3 + `pi-model-picker` 4 + `fake-chat` 3 = **15 过（1.7 分钟）**，无失败、无 flaky；`pi-packaged` 需要打包产物，未跑。

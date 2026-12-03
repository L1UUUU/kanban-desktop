# 切换新会话默认并消除外部 CLI 误报验收（#105 / spec #98 US01–05、US08、US10–13、ID01–02、TD04）

> 日期：2026-12-04 · 验收人：#105 实施子代理 · 依据：spec #98 的 US01–05 / US08 / US10–13、ID01–02、TD04–05、「UI 原型验收」，工单 #105 的 6 条验收项，调度员裁决（§2 I/J/K/R、§3、§7、§8）。
> 被测对象：
> - 开发态构建（`pnpm --filter @kanban/desktop build` → `out/`）：`apps/desktop/e2e/pi-default-entry.spec.ts`（5 用例，**不设 `KANBAN_TEST_BOOT_DRAFT_CLI`、不设 `KANBAN_DISABLE_*`**，验证生产默认 Pi 入口、原型全帧与键盘、冲突提示、全链路串验、外部 CLI 隔离）；
> - Windows 实际打包产物（`pnpm --filter @kanban/desktop pack:dir` → `apps/desktop/dist/win-unpacked/Kanban Desktop.exe`，`isPackaged: true`，Electron 44.10.2 / Node 24.22.2 / Pi SDK 1.7.0）：`apps/desktop/e2e/pi-packaged-switch.spec.ts`（1 用例，**使用 `--user-data-dir` 且显式移除 `KANBAN_USER_DATA`**）与 `apps/desktop/e2e/pi-packaged.spec.ts`（5 用例回归）。
> 模型来源：测试进程内启动的**可控本机测试网关**（`@kanban/cli-host/testing`，随机端口、只听 127.0.0.1）。全程未向真实 Magpie 发起任何模型请求（仅只读 `GET /api/hello` 核对外部 Magpie 服务在退出后继续运行）。
> 界面依据：`docs/prototypes/pi-magpie-runtime.prototype.html`（SHA-256 `c520496590ef7575aa96b79775bc17b23905d0fc4cac8f40631f81dc6ea15ad9`）。

## 0. 结论一览

| # | 验收项（工单 #105） | 结论 | 证据 |
|---|---|---|---|
| 1 | 项目行和需求卡的「＋」直接打开聊天草稿，以 Pi 执行首次发送；需求卡入口在首条消息被接受后完成关联，项目入口仍可稍后关联；PTY 继续从独立入口打开 | **满足** | A 类：`Sidebar.test.tsx`（21 过）、`RelatedSessionsArea.test.tsx`、`ChatWorkspace.entry-switch.test.tsx`（4 过）、`cli-catalog.test.ts`（6 过）；C 类：`pi-default-entry` ①（5.5s，`ac1-default-entries.json`，`cli="pi"`、手动 `kanban:link` + 需求卡首条后自动关联 + 侧栏「＋ 打开终端」真实 ConPTY）；打包产物 `pi-packaged-switch`（10.3s） |
| 2 | Windows 实际打包产物在生产装配中不启用整机 CLI 残留扫描、顶部警告或清理入口；验收证据覆盖生产装配，不依赖隔离测试默认跳过扫描 | **满足** | 代码层：`main/index.ts` 与 `src/App.tsx` grep 零命中（§2）+ `production-assembly.test.ts`（2 过）+ `App.test.tsx`（挂载零调用 `invokeResidue`/`onAppEvent`）；运行层：`pi-packaged-switch` 在打包 exe 上用 `--user-data-dir` 且 `KANBAN_USER_DATA=null` 启动（确认未触碰真实 userData），`invokeResidue` 抛 `No handler registered for 'residue:ipc'`、无横幅、日志 `scope="residue"` 为 0（`ac2-ac3-packaged-evidence.json`） |
| 3 | 在与应用会话相同和不同目录中，分别在 Kanban 启动前和运行中开启外部 CLI；核对不增应用会话、不改已有会话状态、无需求事件、无顶部残留警告；退出 Kanban 后外部 CLI 与 Magpie 可继续运行 | **满足** | 开发态 `pi-default-entry` ⑤（8.1s，`ac3-external-cli-dev.json`）与打包态 `pi-packaged-switch`（10.3s，`ac2-ac3-packaged-evidence.json`）：4 个真实 `codex.exe`（`app-server` 零提示 + 死代理封锁出网，同/异目录 × 启动前/运行中）存在期间无残留横幅、无新增会话、已有 Pi 会话保持 `idle`、无需求事件；`closeApp(..., { requireCleanExit: true })` 后 4 个外部 CLI、测试网关与本机 Magpie（只读 `/api/hello` 0.1.4572）均继续存活 |
| 4 | 同一主仓库内两条实际活跃的 Kanban 会话显示潜在文件冲突；切换会话不干扰另一条；两个会话的模型选择彼此独立 | **满足** | `pi-default-entry` ③（3.6s，`09-ac4-conflict-banner.png`、`ac4-conflict-and-models.json`）：两会话同目录活跃时显示「主仓库并行会话（2 个）」列双会话名，互相切换模型分别为 `GPT-6 Luna`（`openai/gpt-6-luna`）与 `Claude Sonnet`（`anthropic/claude-sonnet-4-6`），放行后双双完成且冲突条消失 |
| 5 | 整机串验取消及重启恢复、手动 Skill 建卡并返回发起会话、手动需求经验提取与审核结果读回；取消或恢复不自动重发消息或重做工具动作 | **满足** | `pi-default-entry` ④（7.6s，`ac5-e2e-chain.json`、`10–15` 截图）：工具写文件后删标记 → 挂起回合取消 → 重启只读历史并恢复后新增请求数为 0、工具标记未重新生成、续聊正常；`/` 菜单键盘选 `design-feature` 建 verified Design 卡并回跳发起会话；手动提取经验 → 接受/编辑/忽略三动作 → `memory:requirementMemory`/`projectMemory` 读回一致 |
| 6 | 以 #98 UI 原型验收为准，记录草稿、模型选择、离线或模型移除保留草稿、重试和需求跳转的实际截图，并验证「＋」、模型选择和斜杠入口的键盘操作 | **满足** | 本目录 16 张截图逐帧对应原型 F1/F2/F3/F4/F5/F7/F8/F8b/F9/F10/F11/F12/F15 及 AC2–AC5（§4）；键盘验证覆盖项目行「＋」（`focus` + `Enter` 直开草稿）、模型 chip（`ArrowDown` 打开聚焦首项、`Esc` 回焦 chip）、斜杠菜单（`/` + `ArrowDown` + `Enter`）；并重拍 stage1 `05`/`10` 与 stage2 `03`/`04`/`05`/`07` 过时归档截图 |

## 1. 打包环境与 `--user-data-dir` 核对（AC2）

| 项 | 值 |
|---|---|
| 产物 | `apps/desktop/dist/win-unpacked/Kanban Desktop.exe`（`pnpm --filter @kanban/desktop pack:dir`，`isPackaged: true`） |
| 版本 | `@kanban/desktop` 0.1.0 · Electron 44.10.2 · Chromium 152.0.7977.169 · Node 24.22.2 · Pi SDK `@earendil-works/pi-coding-agent@1.7.0` |
| 数据目录隔离核对 | 核对 `apps/desktop/electron/main/index.ts` 全文件：唯一读取 `KANBAN_USER_DATA` 的位置是 `:114-116`（设了才调用 `app.setPath("userData", ...)`）；其余全部路径（`logs`、`config.json`、`kanban.db`、`memory`、`pi-sessions`、单实例锁）均直接取 `app.getPath("userData")`。不设 `KANBAN_USER_DATA`、改传 `--user-data-dir=<临时目录>` 启动打包产物时，主进程内实测 `process.env.KANBAN_USER_DATA === undefined`、`app.getPath("userData") === <临时目录>`、`AppInfo.configPath === <临时目录>\config.json`，不触碰用户真实数据且不存在任何残留扫描短路条件 |
| 网关环境 | 测试进程内 `startTestGateway()`（`http://127.0.0.1:<随机端口>`，Magpie 协议子集；`routeByPrompt` 分流标题摘要 / 经验提取 / 对话回合） |

## 2. 生产装配未接线残留扫描的证据（AC2）

### 2.1 代码层（`git grep`，零命中）

```text
$ git grep -n "createResidueController\|detectResidue\|killResidue\|handleResidueIpc\|IPC_CHANNELS\.residue\|KANBAN_TEST_RESIDUE_JSON\|residue-detected\|listCodexExeCandidates\|listClaudeExeCandidates\|listOpenCodeExeCandidates" apps/desktop/electron/main/index.ts
(0 matches)

$ git grep -n "ResidueBanner\|invokeResidue\|onAppEvent\|residue-detected" apps/desktop/src/App.tsx
(0 matches)
```

配套密封回归：`apps/desktop/electron/main/production-assembly.test.ts`（2 过，剥离注释后校验 `index.ts` 与 `App.tsx` 不含上述符号）与 `apps/desktop/src/App.test.tsx`（挂载 `<App />` 断言 `invokeResidue` / `onAppEvent` 零调用、`residue-banner` 不渲染）。相关底层模块（`residue-service.ts`、`residue-controller.ts`、`ResidueBanner.tsx`、`NewSessionCliMenu.tsx`、`cli-status-service.ts` 及单测）按 `DECISIONS.md` §8 保留至 #106 删除，但生产路径不可达。

### 2.2 运行层（打包产物，`ac2-ac3-packaged-evidence.json`）

- 启动方式：`launchPackagedAppWithUserDataDir(userDataDir)`（`--user-data-dir=<临时目录>`，无 `KANBAN_USER_DATA`、无 `KANBAN_DISABLE_*`、无 `KANBAN_TEST_BOOT_DRAFT_CLI`）。
- 实测结果：
  - `invokeResidue({ channel: "residue:detect" })` 抛出 `Error invoking remote method 'residue:ipc': Error: No handler registered for 'residue:ipc'`；
  - 启动前与运行中各 2 个真实 `codex.exe`（与旧扫描匹配路径一致，共 4 个进程）存在时，`residue-banner` 计数恒为 0，`<userData>/logs/*.jsonl` 中 `scope === "residue"` 条目数为 0；
  - 应用正常退出（`requireCleanExit: true`）后，4 个外部 `codex.exe`、测试网关与本机 Magpie（只读 `/api/hello`，版本 `0.1.4572`）全部保持存活。

## 3. 逐项整机验证与变异核对

| 套件 | 命令 | 结果 |
|---|---|---|
| #105 开发态验收 | `pnpm test:e2e:no-build pi-default-entry` | **5 passed**（28.9s，覆盖 AC1 / AC3 开发态 / AC4 / AC5 / AC6） |
| #105 打包态生产装配与外部 CLI 隔离 | `KANBAN_PACKAGED_EXE=… pnpm test:e2e:no-build pi-packaged-switch` | **1 passed**（11.0s，覆盖 AC1 / AC2 / AC3 打包态） |
| #99 打包态冒烟回归 | `KANBAN_PACKAGED_EXE=… pnpm test:e2e:no-build pi-packaged.spec` | **5 passed**（35.7s） |
| 全量 C 类整机回归（隐藏桌面） | `pnpm test:e2e:no-build` | **91 passed / 15 skipped**（9.6m；15 跳过 = 打包门控 6（上方已以真实 exe 6/6 全过）+ 真模型门控 3 + #106 待删停用路径 6；`error-cards` 与 `stage5` 各 1 次触发既有 #109 `closeApp` 超时强杀兜底，全部 `requireCleanExit` 用例一次通过） |

人工变异核对（改完立即还原）：
1. 将 `DEFAULT_NEW_SESSION_CLI` 由 `"pi"` 改为 `"claude"` → `cli-catalog.test.ts`（1 红）与 `ChatWorkspace.entry-switch.test.tsx`（2 红：项目「＋」与需求卡「＋」均不再打开 Pi 草稿）；还原后 10/10 全绿。
2. 生产装配断链前（`main/index.ts` 与 `App.tsx` 仍接线残留扫描）先跑 `production-assembly.test.ts`（2 红）与 `App.test.tsx`（1 红），卸线后全部转绿。

## 4. UI 原型对照截图清单与出入（AC6）

| 帧 / 场景 | 截图文件 | 对照结论与出入 |
|---|---|---|
| F1 草稿（项目行「＋」键盘进入） | `01-f1-project-plus-draft.png` | 常驻项目行「＋」（键盘可达）直接打开 Pi 草稿，chip「选择模型 ▾」，发送禁用；出入：沿用应用现有 warn 草稿提示条与权限 chip（裁决 A / R） |
| F2 模型面板（`ArrowDown` 打开聚焦首项） | `02-f2-model-panel-open.png` | 面板向上弹出，选项两行（名称 + 完整 ID），首项带焦点框，`Esc` 回焦 chip |
| F3 可发送 | `03-f3-draft-ready.png` | 手选 GPT-6 Luna 后发送按钮启用 |
| F15 独立 PTY 入口 | `04-f15-independent-pty.png` | 侧栏「PTY 终端（本应用创建）」下常驻「＋ 打开终端」，真实 ConPTY 回显（裁决 J） |
| F9 网关未启动 | `05-f9-offline.png` | 输入区警示原因 +「重试」，草稿保留、发送禁用 |
| F10 目录为空 | `06-f10-empty-catalog.png` | 「Magpie 暂无可用模型。请在 Magpie 配好模型后重试。」+「重试」，草稿保留 |
| F11 当前模型移除 | `07-f11-model-removed.png` | chip 标「GPT-6 Luna（已移除） ▾」，状态行给原因 +「重试」，草稿保留、发送禁用 |
| F12 重试恢复 | `08-f12-retry-recovered.png` | 状态行消失、模型仍为 GPT-6 Luna、草稿未代发 |
| AC4 主仓库并行冲突 | `09-ac4-conflict-banner.png` | 同主仓库两活跃 Pi 会话显示冲突提示条，列两会话名 |
| F4 斜杠查找 Skill | `10-f4-slash-menu.png` | 输入 `/` 向上弹出 Skill 面板，显示 `/design-feature` 与 `.agents/skills/design-feature/SKILL.md`（裁决 F） |
| F5 选中 Skill 识别提示 | `11-f5-skill-recognized.png` | 键盘 `ArrowDown`/`Enter` 选中后出现「已识别 design-feature，发送后等待运行时确认。」（裁决 G） |
| F7 Skill 回执与建卡入口 | `12-f7-skill-receipt.png` | 时间线显示「✓ 运行时已确认使用 design-feature」+「查看已建需求」（回执位于回复下方，沿现有时间线形态） |
| F8 需求卡与发起会话回跳 | `13-f8-kanban-card-jump.png` | Design 列 verified 卡片带「↩ 返回发起会话」，详情关联区标「发起会话」与「＋ 新建会话（自动关联）」（裁决 H / I） |
| F8b 返回发起会话 | `14-f8b-back-to-origin.png` | 点「返回发起会话」回到聊天并选中发起会话 |
| AC5 需求经验提取与审核 | `15-ac5-memory-reviewed.png` | 手动提取批次完成，3 条候选经接受/编辑/忽略处置（已处置折叠行汇总「已接受 1 · 已编辑 1 · 已忽略 1」） |
| AC2+AC3 打包产物隔离态 | `16-packaged-external-cli-isolated.png` | 打包产物在 4 个真实外部 `codex.exe` 运行期间无任何顶部残留警告，Pi 会话正常空闲 |

另顺带重拍 6 张因 #102 / #103 已过时的历史归档截图：
- `docs/acceptance/stage1/screenshots/05-chat-approval-card.png`、`10-composer-permission-menu.png`（更新等待审批时的「停止输出」按钮与自动档新说明）
- `docs/acceptance/stage2/screenshots/03-card-verified-design.png`、`04-card-uncertain-implement.png`、`05-detail-panel.png`、`07-detail-uncertain-confirm.png`（更新卡片「↩ 返回发起会话」与详情「发起会话」/ 直接新建按钮）

与原型的其余已知出入（均符合 `DECISIONS.md` §0 / §2）：
- 权限档位 chip 保留在模型 chip 左侧（裁决 A）；
- 草稿提示条沿现有顶部 warn 条样式（裁决 R）；
- 聊天/看板切换沿侧栏底部入口而非顶栏页签（裁决 N）；
- 消息气泡沿「你」标签，不在气泡头标注模型名（裁决 L，实际模型 ID 经网关请求记录断言）。

## 5. 证据文件清单

| 文件 | 内容 |
|---|---|
| `01-f1-project-plus-draft.png` … `16-packaged-external-cli-isolated.png` | 16 张原型对照、串验与打包隔离截图 |
| `ac1-default-entries.json` | 项目/需求卡默认 Pi 入口、手动/自动关联、独立 PTY 核对结果 |
| `ac2-ac3-packaged-evidence.json` | 打包版本、`--user-data-dir` 隔离核对、`residue:ipc` 未注册错误、4 个外部 `codex.exe` 存活与 Magpie 只读状态 |
| `ac3-external-cli-dev.json` | 开发态 4 个外部 `codex.exe`（同/异目录 × 启动前/运行中）隔离与退出后存活证据 |
| `ac4-conflict-and-models.json` | 双活跃 Pi 会话冲突条出现/消失与独立完整模型 ID 网关记录 |
| `ac5-e2e-chain.json` | 取消+重启恢复（零重发、零重做工具）、Skill 建卡发起会话、经验提取三终态审核读回 |

# Pi 会话登记、重启恢复与 Worker 中断验收（#100 / spec #98 ID01、ID02）

> 日期：2026-12-02 · 验收人：#100 实施子代理 · 依据：spec #98 的 US01 / US03 / US08 / US09、ID01 / ID02，TD02 / TD04，以及工单 #100 的六条验收项
> 被测对象：electron-vite 开发态构建（`out/`）+ Electron 44.10.2 utilityProcess Worker 内动态加载的真实 Pi SDK 1.7.0；不是打包产物（打包冒烟见 `../pi-packaged/ACCEPTANCE.md`，#99）。
> 驱动：Playwright spec `apps/desktop/e2e/pi-session.spec.ts`（3 用例），真 UI 操作 + preload→main→worker IPC 断言；整机用例在隐藏桌面上后台运行。
> 模型来源：测试进程内启动的**可控本机测试网关**（`@kanban/cli-host/testing`，随机端口、只听 127.0.0.1）。全程未请求真实模型，也未对真实 Magpie 发任何请求。
> Pi 草稿在「＋」菜单隐藏（分阶段启用，#105 才切入口）：Pi 会话经现有聊天 IPC 的隔离入口（`session:create cli="pi"`）创建，再重载页面后从侧栏打开。

## 0. 结论一览

| # | 验收项（工单 #100） | 结论 | 证据 |
|---|---|---|---|
| 1 | 走现有草稿提交接口创建 Pi 会话；真实回读会话列表与需求关联；首条未被接受时草稿可继续编辑、列表不留空记录 | **满足（A 类）；整机部分满足** | A 类 `session-lifecycle.pi.test.ts`：① 网关不可达 → 创建失败、无落库、无文件、无事件；④ 经真实 `session:create`（携带 `requirementId`）创建 → 回读 `session:list`（应用会话 id / 项目 / Pi 会话身份）与 `kanban:list`（`sessionToReq` 只含这一条、指向该需求）一一对应，首条回执丢失但已落盘时同样成立；`session-lifecycle.test.ts`（adapter 明确拒绝 / 未落盘 → 终止 + 删行回滚）。草稿保留由既有 `send-chain` / `ChatWorkspace` 创建失败用例覆盖（与 CLI 无关的共享路径）。**整机上未驱动 Pi 草稿**：Pi 不在「＋」菜单，#105 才有入口；整机 ③ 覆盖到 IPC 层 |
| 2 | 身份登记后才转发运行时或业务事件；未登记 / 已删除 / 失效 Worker 的迟到事件不改状态、不进证据链 | **满足** | `adapter-events.test.ts` 登记守卫 3 条（未登记 SkillObservation 不进 `stage_events`、不转发）；`cli-host-client.test.ts` 代次守卫（已退出代次迟到的 event / log / 响应一律丢弃；已登记会话在 Worker 失联后发来的 Skill 观察经真实事件泵与 tracker 验证不进 `stage_events`）；`pi-adapter.wiring.test.ts` 创建阶段零事件；`session-lifecycle.pi.test.ts` ②③（杀之前排队的命令随 Worker 失联被丢弃，不重发） |
| 3 | 仅按已登记身份读取专用历史；Magpie 不可用仍可查看；查看前后字节一致；缺失时说明原因 | **满足** | A 类 `session-history.test.ts` 14 条（投影、活动分支、四种缺失原因、只读性）；`pi-adapter.session.test.ts`（网关关闭仍可读、SHA-256 前后一致、无新文件）。C 类用例 ①：网关关闭时重开即显示已保存回复，文件字节不变 |
| 4 | 覆盖三种时序；两条受影响会话都结束等待并得到恢复入口；重启不自动重发 | **满足** | `session-lifecycle.pi.test.ts`（真实生命周期 + SQLite + 事件泵 + CliHostClient + 真实 SDK）三条时序，含「两条会话同时运行 → 杀 Worker → 都置断开 → 恢复 A、B 保持断开 → 对话请求数不增」；`worker-loss.test.ts`；C 类用例 ①② 的网关对话请求数断言 |
| 5 | 两条会话并行独立；恢复走已有入口；不启用旧原生 CLI 会话 | **满足** | `pi-adapter.session.test.ts` 两条会话并行（各自会话文件 / cwd / 历史）；旧 CLI 会话路径未改动（Out of Scope） |
| 6 | A 类经真实生命周期、SQLite、事件回流与转录入口读回；C 类从同一 Windows 应用验证重启与 Worker 中断后的界面状态 | **满足** | `session-lifecycle.pi.test.ts`、`pi-adapter.session.test.ts`（`readTranscript` 双视角）；C 类 `pi-session.spec.ts` 3 过 |

## 1. 环境

| 项 | 值 |
|---|---|
| 应用 | `@kanban/desktop` 0.1.0，`pnpm --filter @kanban/desktop build`（electron-vite 6.0.0，开发态 `out/`） |
| Electron | 44.10.2（内置 Node 24.22.2） |
| Pi SDK | `@earendil-works/pi-coding-agent` 1.7.0（Worker 内 `await import()`） |
| 网关环境 | `http://127.0.0.1:<随机端口>`；`GET /v1/models` + `POST /v1/chat/completions`（SSE）；用例 ① 另用网关的 `port` 选项在同一地址关闭后重启 |
| 运行方式 | `bash with-lock.sh e2e 3600 bash e2e-bg.sh pnpm test:e2e:no-build pi-session`（隐藏桌面，互斥锁内） |

## 2. 逐项结果（`pnpm test:e2e:no-build pi-session`）

| 用例 | 覆盖 | 结果 | 关键证据 |
|---|---|---|---|
| ① 跑一轮 → 退出 → 重开：只读查看历史（网关关闭）→ 网关恢复 → 恢复可继续 | AC3 / AC4 / AC6 | PASS（8.9s） | 重开后未点任何恢复按钮，时间线即显示 `你好，这是来自测试网关的流式回复。`；徽标「已断开」+「恢复会话」按钮；查看前后 `pi-sessions/*.jsonl` 字节相同、仍只有 1 个文件；网关在同一地址重启后点「恢复会话」→「空闲」，此时对话请求 **0** 次；发送「继续」→ 显示 `恢复后的回答`，对话请求 **1** 次（重启 + 恢复都没有重发）；续写落在同一会话文件（`pi-session-restart.json`、`pi-session-history-offline.png`、`pi-session-resumed.png`） |
| ② 运行中硬杀 Worker | AC2 / AC4 / AC6 | PASS（11.6s） | 回合在流式阶段（「运行中」+ 增量已到）时 `taskkill /F` Worker → 徽标「已断开」、错误卡「CLI 进程异常退出」原始信息 `会话运行时意外退出（exit 1）…`、「恢复会话」按钮，已产生的增量保留；1.5s 后对话请求仍为 **1**（不自动重发）；点「恢复会话」→ Main 按需重建 Worker →「空闲」，对话请求仍为 **1**；发送「继续」→ 回复到达，对话请求 **2**，会话文件仍 1 个（`pi-session-worker-lost.json`、`.png`） |
| ③ 首条发送时网关不可用 | AC1（整机部分） | PASS（3.5s） | `session:create {cli:"pi", firstMessage}` → `{ok:false, error:{code:"E_INTERNAL", message:"模型网关不可达（http://127.0.0.1:<port>）：fetch failed"}}`；`session:list` 为空、`pi-sessions` 无文件、侧栏无会话行（`pi-session-first-send-offline.json`） |

Worker 的定位：Electron 主进程的直接子进程里有两个 `--type=utility`（网络服务 `network.mojom.NetworkService` 与 cli-host Worker `node.mojom.NodeService`），用例按后者定位并断言唯一——首跑曾误杀网络服务导致用例 ② 假红，修正定位后通过。

## 3. A 类证据（真实生命周期 / SQLite / 事件回流 / 转录）

| 文件 | 覆盖 | 规模 |
|---|---|---|
| `apps/desktop/electron/main/session-lifecycle.pi.test.ts` | 真 `SessionStore`(SQLite) + 真 `createSessionLifecycle` + 真事件泵 + 真实 IPC 路由 + 真 `CliHostClient` + 真 `CliHost` / `PiAdapter`（真实 SDK）+ 测试网关；Worker 用桥接替身承载，可精确落在三种时序的边界上 | 4 条，全绿 ×3 |
| `packages/cli-host/src/pi/pi-adapter.session.test.ts` | 判定点（`sendTurn` 返回时文件已含首条消息、落盘先于首个模型请求）、只读历史、缺失原因、续接恢复、重启零对话请求、两条会话并行 | 14 条 |
| `packages/cli-host/src/pi/session-history.test.ts` | 投影（seq / 合并键 / 工具终态 / 活动分支 / 双视角转录）、四种缺失原因、只读性（字节不变、无新文件、旧版本只在内存升级） | 14 条 |
| `packages/cli-host/src/pi/prompt-acceptance.test.ts` | 「已接受 / 已落盘」判定点 | 7 条 |
| `apps/desktop/electron/main/worker-loss.test.ts` | 失联后未归档结构化会话置断开 + 通知；PTY 与已归档行不动 | 2 条 |
| `apps/desktop/electron/main/cli-host-client.test.ts` | 代次守卫、迟到消息丢弃（含已登记会话在 Worker 失联后发来的 Skill 观察不进 tracker、不转发）、按需重建（先等会话重新收养 / 先等 Job 残留终止完成）、失联后退出序列不挂起（本票新增 11 条，文件共 30 条） | 11 条 |
| `apps/desktop/electron/main/adapter-events.test.ts` | 登记守卫 | 3 条 |
| `apps/desktop/electron/main/session-lifecycle.test.ts` | 首条回执丢失：已落盘 → 保留登记行并置断开；未落盘 / adapter 明确拒绝 → 回滚；`createHostedSessionProcesses` 落盘探针（Pi 会话文件存在 = 已落盘） | 4 条 |
| `apps/desktop/src/features/chat/ChatWorkspace.history.test.tsx` | 选中即读回、读不回重试、恢复只重连、失联通知的界面表现 | 4 条 |
| `apps/desktop/src/features/chat/use-archived-sessions.test.ts` | 取消归档回列表为断开态（回归：按 DB 状态登记后暴露的旧状态行问题） | 1 条 |

## 4. 四门禁（worktree 根目录）

| 门禁 | 命令 | 结果 |
|---|---|---|
| 门禁契约 | `pnpm check:gates` | PASS（C 类 30 spec / 86 用例与 `docs/testing.md` 一致） |
| 严格 lint | `pnpm lint:strict` | 0 warning / 0 error |
| 类型 | `pnpm typecheck` | 通过 |
| 密封测试 | `pnpm test` | 通过（各切片提交的 pre-commit 各跑一轮全绿） |

## 5. 相关整机回归

| 批次 | 结果 |
|---|---|
| `resume-banner` / `lifecycle` / `projects` / `error-cards` / `acceptance-screenshots` / `stage4` / `stage5` / `kanban-acceptance-screenshots` / `pi-packaged`（32 条） | 22 过；5 skipped（`pi-packaged` 未设 `KANBAN_PACKAGED_EXE`）；**1 条真回归已修**：`session-lifecycle.spec.ts:140`「取消归档回列表」后徽标不是「已断开」——渲染端按 DB 行状态登记后，取消归档时拿归档列表里的旧状态行登记就露出了「空闲」（修复：取消归档成功后以断开态回列表，`use-archived-sessions`）；**4 条 `app.close()` 挂起**（超时前最后一步截图已产出、无页面快照、伴随 `Worker teardown timeout`）：`error-cards.spec.ts:148`、`session-lifecycle.spec.ts:296`、`stage4-acceptance-screenshots.spec.ts:257`、`stage5-acceptance-screenshots.spec.ts:87`（恰好都是 `KANBAN_FAKE_CREATE_FAIL_FIRST=1` 注入用例）；属隐藏桌面上 Electron 退出阶段的已知间歇现象（调度员在根治），按口径记录、未重跑到绿。取证时在无注入的普通流程上也复现了一次同样的挂起，且挂 / 不挂的两个实例在关闭前的活跃句柄画像逐项相同——与失败注入无关 |
| 修复后复验：`pi-session` + `session-lifecycle`（9 条） | 9 过（1.2 分钟）；`session-lifecycle.spec.ts:296` 在该轮正常退出（挂起为间歇性） |

## 6. 已知限制

- **只读历史不显示用户消息**：历史投影沿用 ChatEvent 13 成员冻结契约（ADR 0003，无 user 成员），重启后读回的时间线只有助手 / 工具条目（见 `pi-session-history-offline.png`）；用户提问只在 `TranscriptEvent`（经验提取）里可见。在线期间本地回显的用户气泡不受影响。
- **整机 ③ 只覆盖到 IPC 层**：「草稿保留」是渲染端状态，Pi 草稿在整机 UI 上尚无入口（#105）；共享的草稿失败路径由既有 A 类用例覆盖。
- 所选模型已不在目录时，断开的 Pi 会话无法恢复也无法重选模型（归 #101）。

## 7. 复现步骤

```bash
# 1) 构建（不弹窗口，不必套启动器）
pnpm --filter @kanban/desktop build
# 2) 整机用例（隐藏桌面 + 互斥锁；写回归档目录加 KANBAN_UPDATE_SCREENSHOTS=1）
bash /c/project2/kanban-notes-98/bin/with-lock.sh e2e 3600 \
  bash /c/project2/kanban-notes-98/bin/e2e-bg.sh pnpm test:e2e:no-build pi-session
```

## 8. 证据文件

| 文件 | 内容 |
|---|---|
| `pi-session-restart.json` | 重启后只读查看历史（字节不变、网关关闭时可见）与网关同址恢复后的对话请求数 |
| `pi-session-history-offline.png` / `pi-session-resumed.png` | 网关关闭时查看历史 / 恢复续聊后的界面 |
| `pi-session-worker-lost.json` / `.png` | 硬杀 Worker 的 pid、失联 / 恢复 / 用户续聊后的对话请求数、会话文件数；失联后的界面 |
| `pi-session-first-send-offline.json` | 网关不可达时的创建结果、会话行数、会话文件数 |

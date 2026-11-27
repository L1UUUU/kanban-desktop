# Tickets — 需求中枢工作台（方案 B）

> 用途：`requirement-centric-workbench.spec.md` 的拆票；顺序即建议实施顺序；发布为 GitHub issue 时每张一单，父单为 spec。
> 编号为本文件内的稳定别名（T1…T12），发布后替换为 issue 号。
> 标注「需决策」的 ticket 在 spec §9 对应开放问题拍板前不开工。

## 总览

| 票 | 标题 | 阶段 | 依赖 | 需决策 |
|---|---|---|---|---|
| T1 | 派生层：需求列表行模型 | P0 | — | — |
| T2 | 派生层：合并时间线 | P0 | T1 | §9 c |
| T3 | 派生层：收件箱条目 | P0 | T1 | — |
| T4 | 新外壳：顶条 + 需求列表 | P1 | T1 | §9 a |
| T5 | 工作区：三态（运行中 / 审批 / 断开） | P1 | T2, T4 | §9 b |
| T6 | 详情抽屉：阶段 + 会话两段 | P2 | T5 | — |
| T7 | 详情抽屉：需求经验 + 变更文件两段 | P2 | T6 | §9 d |
| T8 | 收件箱视图 | P3 | T3, T5 | §9 e |
| T9 | 记忆按需求聚合 | P3 | T5 | — |
| T10 | 项目级终端 | P3 | T5 | — |
| T11 | 设置 / 删除确认 / 残留条迁入新外壳 | P3 | T5 | — |
| T12 | 切换：删旧视图、e2e 与归档同步 | P4 | T6–T11 | §9 b |

---

## T1 · 派生层：需求列表行模型（P0）

**范围**：`apps/desktop/src/features/workspace/derive-requirement-rows.ts` + 同名 `.test.ts`。纯函数：`RequirementCardRow[]` × `SessionView[]` → 按 `STAGES` 顺序分组的行模型数组，每行含 `id / title / stage / pendingKnowledge / uncertain / runningOrWaiting / needs`。`verified` 判据与 `RequirementCard.tsx:30` 同（`stageBasis.kind === "skill" && evidenceLevel === "verified"`）。

**锚点**：输入类型 `RequirementCardRow`（`packages/ipc-schema/src/kanban.ts:35`）、`SessionView`（`apps/desktop/src/features/chat/session-view.ts:99`）；分组顺序对齐 `kanban/columns.ts:5` 的 `KANBAN_COLUMNS`；设计帧 `_layout.tsx` `RequirementList`。

**验收**：
- 空组不产出分组；`stage === null` 归「未开始」
- `needs` 派生：有 `waiting` 会话 → `approval`；`uncertain` → `confirm`；两者同在时 `approval` 优先
- 顶条「进行中」计数 = 至少一个 `running` 会话的需求数；「需处理」= `needs` 非空的需求数
- 测试覆盖以上四条 + verified 判据

**依赖**：无。**风险**：低（纯派生）。

## T2 · 派生层：合并时间线（P0）· 需决策 §9 c

**范围**：`features/workspace/derive-timeline.ts` + 测试。输入：一个 `RequirementCardRow` + 其 `sessions[]` 对应的 `StructuredSessionView[]`；输出：`TimelineEvent[]`（设计稿 `Ev` 的产品版：`stage | user | assistant | tool | approval | error`，每条带 `sessionId` 与 `cli`）。

**决策前置**：§9 c 决定 (1) 是否给 `ChatItem` 加 `at` 时间戳（store 改动）；(2) 阶段线是否累积历史。本票按决策结果实现；默认按选项 (1)：加 `at`、阶段线只显示当前 `stageBasis`。

**锚点**：`ChatItem` 三型（`session-view.ts:16/23/32`）、`PendingApproval`（`:44`）、`lastError` + `classifyError`（`features/chat/error-classify.ts`）、`formatDetailBasis`（`kanban/columns.ts:51`）；设计帧 `index` / `workspace-approval` / `workspace-exit` 的 `TIMELINE*` 数据。

**验收**：
- 多会话 items 按时间合并，同一时刻按 `sessionId` 稳定排序（不抖动）
- `stage` 线插在时间线首位（基于 `stageBasis`）
- `pendingApproval` 非空 → 末尾 `approval` 块；`lastError` 非空 → 对应位置 `error` 块；二者不随 items 排序而重复
- PTY 会话（`kind === "pty"`）不进时间线
- 测试覆盖 5 条以上，含两会话交错与 approval 位置

**依赖**：T1。**风险**：中——`ChatItem` 加字段触及 store 与 `MessageList`，需同步现有测试。

## T3 · 派生层：收件箱条目（P0）

**范围**：`features/workspace/derive-inbox.ts` + 测试。输入同 T1 外加 `MemoryController` 的候选列表；输出按 `approval → confirm → candidate → disconnected` 排序的条目数组，每条含 `kind / requirementId / title / meta / when`。

**锚点**：候选 `status === "pending"` 判据（`memoryCandidateStatusSchema`）；设计帧 `inbox.tsx:8–28` 的条目构造与分组标签。

**验收**：四类各自遍历正确；空组剔除；`approval` 条目标题含 CLI 名与命令（来自 `pendingApproval.command`）。

**依赖**：T1。**风险**：低。

## T4 · 新外壳：顶条 + 需求列表（P1）· 需决策 §9 a

**范围**：`features/workspace/WorkspaceShell.tsx`（新 `AppShell` 的视图层）+ `RequirementListView.tsx`。顶条 36px：项目名下拉（`useProjects`）、`⌘K` 入口（只做按钮与快捷键绑定，面板为非目标）、进行中 / 需处理计数、收件箱 / 记忆 / 终端 / 设置四入口。左列表 264：组级 2px 阶段轨道、行 30px、右侧 `pending` 待审 / 待确认 / 状态点 / 文件数（§9 d 决策前文件数不显示）。

**决策前置**：§9 a 决定是否保留「未关联会话」分组。默认按选项 (1)：列表底部加「未关联会话」折叠组（需补一帧，本票先不做该组，留挂点）。

**锚点**：替代 `App.tsx:121` `<TopBar>` 与 `ChatWorkspace.tsx` 内 `<Sidebar>`；退出条 / 残留条逻辑从 `App.tsx:126–134` 原样上移到顶条之下；`Kbd` 与 `StatusDot` 词汇参考设计稿 `components/ui.tsx`。并存方式按 §9 b（默认：新外壳经 `AppShell` 新 prop `shell="legacy" | "workbench"` 切换，默认 legacy）。

**验收**：
- 需求行点击设置 `activeRequirementId`（复用 `KanbanController.setActive`）
- 计数与 T1 派生一致；收件箱入口角标 = 需处理数
- `shell="legacy"` 时渲染与现状完全一致（现有 `App.test.tsx` 不改且全绿）
- 新增 `WorkspaceShell.test.tsx`（jsdom）：列表分组渲染、点击选中、四入口导航回调

**依赖**：T1。**风险**：中——并存开关双路径；`AppShell` 已 110 行，注意不再膨胀（CODING_STANDARDS 单一职责）。

## T5 · 工作区：三态（P1）· 需决策 §9 b

**范围**：`features/workspace/WorkspaceMain.tsx` + `ReqHead.tsx` + `TimelineView.tsx` + `SessionChips.tsx`。需求头（2px 轨道 / 编号 / 标题 / 待确认 / verified / 五段刻度 / 依据 / 「详情」按钮）；会话胶囊行；时间线渲染 T2 输出（用户块右对齐、助手正文带发送者行、工具行无框等宽、approval / error 块、流式光标）；composer 复用 `Composer.tsx`（运行中禁用 + 停止；审批态可用；断开态空闲）。

**锚点**：`ChatPane.tsx`（composer 挂载与 interrupt / resume 调用）、`MessageList.tsx` / `ToolCard.tsx` / `ApprovalCard.tsx` / `ResumeBanner.tsx` / `ErrorBanner.tsx` 的**文案与动作集原样**，布局重写；设计帧 `index` / `workspace-approval` / `workspace-exit`。新增键盘 `1/2/3` 审批快捷键（现有产品无，设计稿有）。

**验收**：
- 三态截图与设计帧对照（人工比对，归档到 `docs/acceptance/workbench/`）
- approval 三键调 `decideApproval`；`1/2/3` 键同样触发；恢复条三态文案与 `ResumeBanner` 一致
- composer 在运行中禁用、停止调 `interrupt`
- 断开态权限 chip 为「请求」且琥珀
- 新增 `WorkspaceMain.test.tsx`：三态渲染、动作触发、键盘快捷键

**依赖**：T2, T4。**风险**：中——`ChatPane` 现有逻辑（草稿、PTY 分支、冲突条）哪些进工作区需逐项判定；同名 skill / 主仓库并行冲突两条提示条在新结构的位置（需求头下、恢复条同级）需在票内确认。

## T6 · 详情抽屉：阶段 + 会话两段（P2）

**范围**：`features/workspace/WorkspaceDrawer.tsx` 的容器 + `DrawerStageSection.tsx` + `DrawerSessionsSection.tsx`。320 宽、左 2px 阶段轨道、分段控件（当前段 `bg-active`）、当前依据、uncertain 琥珀条 + 「确认当前阶段」；会话行（CLI 色缝 / 标题 / 模型 / 跳转 / 解除）+「＋ 关联」+「关联已有会话…」。

**锚点**：`DetailPanel.tsx:147–188`（uncertain 条与阶段条）、`RelatedSessionsArea.tsx` 全部语义（跳转 / 解除 / 新建 / 关联已有 / link 拒绝原因）；设计帧 `workspace-drawer`。

**验收**：
- 阶段段点击 → `setStage`；确认 → `setStage(当前)`；uncertain 条文案与 `uncertainText` 一致
- 跳转 → 时间线滚动到该会话首个块（`WorkspaceMain` 暴露 `scrollToSession`）；解除 → `unlink`；link 拒绝原因直达呈现
- 「＋ 关联」走 `openSessionDraft` 并带 `requirementId`（S2-11 语义不变）
- 新增 `WorkspaceDrawer.test.tsx` 覆盖两段动作

**依赖**：T5。**风险**：低——语义全复用。

## T7 · 详情抽屉：需求经验 + 变更文件两段（P2）· 需决策 §9 d

**范围**：`DrawerMemorySection.tsx` + `DrawerChangesSection.tsx`。经验段：「提取」按钮 + 批次元信息单行 + 待审候选卡三动作；变更段：M/A/D/R/U 徽标 + 等宽路径 + 增删计数 + 展开 hunk。

**决策前置**：§9 d 决定变更段数据口径。默认按选项 (1)：显示项目级 diff 并标注「项目工作区，非本需求专属」。

**锚点**：`MemoryArea.tsx:157–206`（提取按钮与进度）、`:311–377`（候选卡三动作）；`DiffWorkspace.tsx:116–185` `DiffFileCard` 的展开与三色行；设计帧 `workspace-drawer` 的 `HUNK` / `CHANGES`。

**验收**：
- 提取 → `extract`；进行中被四步进度替换（US8 语义不变）；三动作调 `reviewCandidate` 各值
- 文件行展开 / 收起；hunk 三色与 `DiffWorkspace` 一致；长路径截断不换行
- 变更段标题显示「+a −b」且与 `DiffStat` 同算法
- 测试覆盖两段动作与展开

**依赖**：T6。**风险**：低。

## T8 · 收件箱视图（P3）· 需决策 §9 e

**范围**：`features/inbox/InboxWorkspace.tsx` + 测试。头部（标题 + N 项待处理）；四组按 T3 排序；行 = 左 2px 阶段轨道 + 编号 + 标题 + meta + 时间 + 行内动作；点行跳工作区。「全部标为已读」按钮按 §9 e（默认不做）。

**锚点**：T3 派生；行内动作复用 `decideApproval` / `setStage` / `reviewCandidate` / `resume`；设计帧 `inbox.tsx`。

**验收**：四组渲染与空组剔除；每类行内动作触发对应 controller 方法；点行 → `setActive(requirementId)` 并切到工作区；新增 `InboxWorkspace.test.tsx`。

**依赖**：T3, T5。**风险**：低。

## T9 · 记忆按需求聚合（P3）

**范围**：改造 `MemoryWorkspace.tsx`：左 240 需求分组（有知识或总结的才列，带阶段轨道与计数）+ 需求总结入口；右选中需求的知识行（编号 / claim / 范围 / 来源 / 状态，hover 三动作）+ 头部「提取需求经验」。搜索框保留（现有 `memory.setQuery`），搜索态只留命中项。

**锚点**：分组键 `memoryCandidateRowSchema.requirementId`（`packages/ipc-schema/src/memory.ts:57`）——**契约不改**；`KnowledgeCard` / `SummaryRow` 三动作与两个弹层（编辑 / 查看总结）原样；设计帧 `memory.tsx`。

**验收**：
- 左分组按需求去重并计数；选中高亮；右侧行只显示该需求的
- 搜索态行为与现状一致（`MemoryWorkspace.test.tsx` 现有用例改选择器后保留）
- 新增分组渲染与切换用例

**依赖**：T5。**风险**：中——现有 `MemoryWorkspace.test.tsx` 用例多，选择器迁移量大。

## T10 · 项目级终端（P3）

**范围**：`features/terminal/TerminalTabs.tsx`。顶栏标签行（已有 PTY 会话各一标签，色点 + 标题）+「＋」新建 PTY（走 `openSessionDraft` PTY 分支）+ cwd 等宽 +「停止」。终端区复用 `TerminalPanel.tsx` 的 xterm 挂载。

**锚点**：`TerminalWorkspace.tsx` 现有草稿态提示行与断开占位语义保留；`ChatController.terminals.manager` / `.kill`；设计帧 `terminal.tsx`。

**验收**：
- 多 PTY 会话以标签切换，切换不卸载 xterm（现有「切换/关标签不停止 CLI」语义）
- 「＋」→ 草稿态提示行 → 首输入创建；停止 → `kill`
- `TerminalWorkspace.test.tsx` 现有用例迁到标签行选择器后保留

**依赖**：T5。**风险**：中——PTY 生命周期与 `ChatStore` 草稿互斥（arch C8）耦合深，只改外壳不改 store。

## T11 · 设置 / 删除确认 / 残留条迁入新外壳（P3）

**范围**：`SettingsModal.tsx` 改左右两栏布局（标签列 160 + 控件列），内容与动作不变；`DeleteSessionDialog` 与需求删除确认合并为一个 `ConfirmDeleteDialog`（两种文案：删需求 / 删会话），改为勾叉列表；`ResidueBanner.tsx` 视觉改琥珀工作色 + 11px 等宽表，叠放顺序不变。

**锚点**：`SettingsModal.tsx`、`DeleteSessionDialog.tsx`、`DetailPanel.tsx:70–103`（需求删除确认文案）、`ResidueBanner.tsx`；设计帧 `settings` / `confirm-delete` / `residue`。

**验收**：
- 设置三区动作全部可用（现有 `SettingsModal.test.tsx` 改选择器后保留）
- 两种删除确认文案正确切换；「确认删除」文案逐条勾叉与设计帧一致
- 残留条勾选 / 清理 / 忽略语义不变（`ResidueBanner.test.tsx` 保留）

**依赖**：T5。**风险**：低。

## T12 · 切换：删旧视图、e2e 与归档同步（P4）· 需决策 §9 b

**范围**：删除旧 `Sidebar.tsx`、`KanbanWorkspace.tsx`、`DetailPanel.tsx`、`DiffWorkspace.tsx` 独立视图、三个 `*EntryButton`；`AppShell` 去掉 `shell` 开关只留 workbench；grep 并同步 C 类 e2e 中引用旧 testid / 文案的全部 spec；`KANBAN_UPDATE_SCREENSHOTS=1` 重出 `docs/acceptance/` 相关截图；更新 `docs/testing.md` 两处 spec / 用例数。

**锚点**：`navigation.md` 隐藏同步点「改 UI 文案/结构」；`docs/testing.md` 命令矩阵与门禁协议表（28 spec / 78 用例数字）；`scripts/check-gates.mjs` 的 C 类规模校验。

**验收**：
- `apps/desktop/` 下不存在两套 Sidebar / DetailPanel / Diff 视图定义（grep 为证）
- `pnpm test:e2e` 全量通过；数量变化已同步 `docs/testing.md`
- 归档截图重出，`KANBAN_ALLOW_ARCHIVE_PNG=1` 过 `check:gates`
- 四门禁全绿

**依赖**：T6–T11 全部。**风险**：高——e2e 迁移量大（28 spec），且 `check:gates` 会校验规模数字，须同一 commit 内对齐。

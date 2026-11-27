# Spec — 需求中枢工作台（方案 B）

> 状态：草案，待发布为 GitHub issue 并由用户决策开放问题 · 日期：2026-11-27
> 契约来源：`kanban-requirement-centric.vetd/`（Vetta 设计画布，10 帧，已通过截图走查）
> 对照方案：`design.vetd/`（方案 A，Linear 风格换肤，15 帧）——方案 A 保留旧结构，本 spec 是脱离旧结构的对照方案
> 关联：`docs/kanban-desktop-v1-plan.md` §3（核心对象）、`docs/adr/0002-test-architecture.md`（测试三执行类）、`docs/agents/navigation.md`（隐藏同步点）
> 拆票：`docs/specs/requirement-centric-workbench.tickets.md`

本文描述**目标状态**与迁移路径；未决策项集中在 §9「开放问题」，每条分开写「事实」与「假设」。开放问题未拍板前不开工对应 ticket。

## 1. 背景与动机

当前产品（`apps/desktop/src/App.tsx` `AppShell`）是**会话为中心**的结构：左侧是会话列表（`components/Sidebar.tsx`），中央在聊天 / 看板 / 记忆 / Diff 四个平行视图间切换（`App.tsx:106` 的 `view` 四态），终端作为 PTY 会话混在会话列表里。需求（Requirement）只存在于「看板」这一个视图里，与其他视图的关联靠用户在脑中维持：这个 REQ 的会话在哪、它的经验提了没、现在改了什么文件。

从产品自身的对象模型看（`docs/kanban-desktop-v1-plan.md` §3），**需求才是中枢**：

- 会话是为需求服务的——从需求卡建会话时自动关联（S2-11），tracker 观察到 `design-feature` 有效调用时自动建卡
- 阶段由 skill 信号驱动，不是人手拖的
- 需求经验是从**关联会话**里提取的（`MemoryArea.tsx`）
- Diff 是当前项目的**工作区**状态，而工作区变更正是需求落地的痕迹

五个平行视图把这个中枢拆散了。方案 B 把它收回来：**先选需求，所有会话与产物都在里面。**

## 2. 目标 / 非目标

### 目标

1. 需求成为一级导航对象：左侧列表按阶段分组，一条 2px 阶段轨道贯穿同组行，一眼读到进度
2. 选中需求后的主区是**合并时间线**：该需求下所有会话的事件按时间成一条流，会话块带 1px CLI 色缝
3. Diff 收进需求的详情抽屉（「变更文件」段，含展开 hunk），不再是独立视图
4. 新增**收件箱**：跨需求汇总待审批 / 待确认阶段 / 待审候选 / 已断开，按紧急度分组，行内直接处理
5. 记忆按需求聚合（左需求分组、右知识行 + 来源会话）
6. 终端升为**项目级**标签行，不再是会话行
7. 视觉脱离 Linear 参照包：冷灰蓝黑底，苔绿「进行中」与琥珀「需人处理」两个工作色（非品牌色），选中态中性亮灰，ID / 时间 / 路径全等宽，行高 28–32

### 非目标

- 不改 CLI adapter、tracker、memory 的主进程逻辑与 wire 契约（`packages/*` 不动；见 §5「数据来源」——全部复用现有通道）
- 不改阶段语义、依据格式、uncertain 判定、需求经验三动作的语义（原样迁入新结构）
- 不做浅色主题（用户决策）
- 不在本 spec 内处理「无需求的自由会话」是否保留（§9 开放问题 a）
- 不重写 `ChatStore`：合并时间线是 renderer 侧纯派生视图

## 3. 信息架构

三个一级概念，替代旧版「会话列表 + 五平行视图」：

| 层 | 角色 | 设计帧 |
|---|---|---|
| **需求列表**（左 264） | 唯一的一级列表，按阶段分组（未开始 / Design / Implement / PR / Retro），组级 2px 轨道，行 30px | `_layout.tsx` `RequirementList` |
| **工作区**（中） | 选中需求的主区 = 需求头 + 会话胶囊行 + 合并时间线 + composer；默认无抽屉 | `index` / `workspace-approval` / `workspace-exit` |
| **抽屉**（右 320，可展开） | 阶段 / 会话 / 需求经验 / 变更文件 四段；展开时时间线收窄 | `workspace-drawer` |

顶条（36px）承担跨需求导航：项目切换、`⌘K` 跳转、进行中与需处理计数、收件箱 / 记忆 / 终端 / 设置入口。顶条替代旧版 `TopBar`（42px）+ 侧栏底部的看板/记忆/Diff 三个入口按钮。

### 与现有 UI 的结构差异

| 关注点 | 现状（`AppShell`） | 方案 B |
|---|---|---|
| 入口对象 | 会话列表（`Sidebar.tsx`） | 需求列表（按阶段分组） |
| 聊天 | 独立视图，860px 居中列，一屏一会话 | 合并时间线，一屏一需求（多会话成一条流） |
| 看板 | 五列，宽屏 70% 空白（`KanbanWorkspace.tsx`） | 折叠进左列表分组 + 抽屉五段刻度 |
| Diff | 独立视图（`DiffWorkspace.tsx`） | 抽屉「变更文件」段 |
| 需求详情 | 右侧滑出 360 面板，只在看板视图可达（`DetailPanel.tsx`） | 右侧 320 抽屉，任何工作区状态可达 |
| 跨需求待处理 | 无 | 收件箱 |
| 记忆 | 扁平列表（`MemoryWorkspace.tsx`） | 按需求聚合 |
| 终端 | PTY 会话行，混在会话列表 | 项目级标签行 |
| 视图切换 | `view` 四态 + 侧栏三个入口按钮 | 路由：需求 `/` · 收件箱 `/inbox` · 记忆 `/memory` · 终端 `/terminal` · 设置 `/settings` |

## 4. 数据模型（renderer 侧）

设计稿的 `Requirement`（`kanban-requirement-centric.vetd/components/data.ts`）与产品现有 wire 形状的映射：

| 设计稿字段 | 产品来源 | 说明 |
|---|---|---|
| `id` / `title` / `stage` / `basis` / `uncertain` | `RequirementCardRow`（`packages/ipc-schema/src/kanban.ts:35`） | `basis` 由 `stageBasis` 经 `formatDetailBasis`（`columns.ts:51`）格式化 |
| `verified` | `stageBasis.kind === "skill" && evidenceLevel === "verified"` | 与 `RequirementCard.tsx:30` 同判据 |
| `sessions[]`（含 cli / status / title / model） | `RequirementCardRow.sessions`（id 列表）→ `ChatController.sessions` 查表 | `KanbanController.sessionToReq` 反查同源 |
| `knowledge.pending / accepted` | `MemoryController` 候选与知识按 `req` 分组 | 需要 controller 暴露按需求过滤的派生（见 T6） |
| `files`（触及文件数） | **无直接来源** | 见 §9 开放问题 d |
| `needs: approval / confirm` | 派生：`sessions.some(status === "waiting")` / `uncertain` | 纯 renderer 派生 |

合并时间线事件（设计稿 `Ev`）的来源：

| 事件 | 来源 |
|---|---|
| `user` / `assistant` / `tool` | `StructuredSessionView.items: ChatItem[]`（`session-view.ts:42`），按会话分组后合并排序 |
| `approval` | `StructuredSessionView.pendingApproval`（`session-view.ts:44`） |
| `error` | `StructuredSessionView.lastError` + `classifyError` |
| `stage`（阶段变更线） | **需要阶段变更历史**；现有 `RequirementCardRow` 只有当前 `stageBasis`，无历史 | 见 §9 开放问题 c |

**结论：除阶段历史与触及文件数外，合并时间线不需要新 IPC 通道**，全部由 `ChatController` + `KanbanController` 现有快照派生。

## 5. 逐屏契约

每屏：职责 → 数据来源 → 状态覆盖 → 交互。帧 id 即设计稿文件名。

### 5.1 `_layout` — 外壳

- **职责**：顶条 + 需求列表 + `<Outlet/>`；收件箱 / 记忆 / 终端三视图**不显示**需求列表（`inList` 判定）
- **数据来源**：`useProjects`（项目切换）、`KanbanController.requirements`（列表与计数）、`ChatController.sessions`（状态点、进行中计数）
- **状态覆盖**：进行中 n / 需处理 n 两个计数；收件箱入口带需处理角标；列表组为空不渲染组
- **交互**：点需求行 → 工作区；`⌘K` → 跳转面板（本 spec 只做入口，面板内容见非目标）；项目名下拉 → `useProjects.switch`
- **迁移锚点**：替代 `App.tsx:121` `<TopBar>` + `ChatWorkspace.tsx` 内 `<Sidebar>`；退出条 / 残留条仍在顶条之下（`App.tsx:126–134` 逻辑原样）

### 5.2 `index` — 工作区 · 运行中（入口帧）

- **职责**：选中一个有运行中会话的需求，看它的完整时间线
- **数据来源**：`RequirementCardRow` → `sessions[]` → 各 `StructuredSessionView.items`；派生为 `Ev[]` 后按时间合并
- **状态覆盖**：阶段线、用户块（右对齐）、助手正文（发送者标签行 = 时间 · CLI 色点 · CLI 名）、工具行（无框等宽，完成 ✓ / 运行中 spinner / 时长）、流式光标
- **交互**：composer 为运行中禁用态 + 「停止输出」（`ChatController.interrupt`）；「详情」按钮 → 抽屉
- **锚点**：复用 `ChatPane.tsx` 的 composer 与 `MessageList.tsx` 的 item 渲染语义，但布局重写

### 5.3 `workspace-approval` — 等待审批

- **职责**：需求下某会话 `pendingApproval` 非空，时间线停在审批块
- **数据来源**：`StructuredSessionView.pendingApproval`（命令、suggestions）
- **状态覆盖**：会话胶囊行右侧显示「等待你的决定 · 已阻塞 Nm」；审批块 = 命令等宽 + 建议行 + 允许一次 / 总是允许 / 拒绝 + `1/2/3` 键
- **交互**：三键调 `ChatController.decideApproval`；composer 保持可用（其他会话仍可继续）
- **锚点**：`ApprovalCard.tsx` 的三键与 suggestions 渲染语义原样迁入；键盘 `1/2/3` 为**新增**（现有产品无）

### 5.4 `workspace-exit` — 已断开

- **职责**：需求下某会话 `status === "disconnected"`
- **数据来源**：`resumeState`（三态）、`lastError` + `classifyError`
- **状态覆盖**：需求头下恢复条（待恢复 / 恢复中 / 失败三态）；时间线内 CLI_EXIT 错误块（原因 / 原始信息 / 知道了 / 读取原生历史并恢复）；composer 空闲，权限「请求」琥珀
- **交互**：恢复 → `ChatController.resume`；错误卡动作与 `ErrorBanner.tsx` 同语义
- **锚点**：`ResumeBanner.tsx` + `ErrorBanner.tsx` 的文案与动作集原样迁入，位置从「聊天区顶部 / composer 上方」改为「需求头下 / 时间线内」

### 5.5 `workspace-drawer` — 详情抽屉

- **职责**：一个需求的全部产物聚拢：阶段 / 会话 / 需求经验 / 变更文件
- **数据来源**：`KanbanController`（阶段、会话）、`RequirementMemoryController`（批次、候选）、`WorkspaceDiffController`（变更）
- **状态覆盖**：
  - 阶段：五段刻度 + 分段控件（当前段高亮）+ 当前依据 + uncertain 琥珀条与「确认当前阶段」
  - 会话：每行 CLI 色缝 + 标题 + 模型 + 跳转 / 解除；「＋ 关联」
  - 需求经验：「提取」按钮 + 批次元信息行 + 待审候选卡（接受 / 编辑 / 忽略）
  - 变更文件：M/A/D/R/U 徽标 + 等宽路径 + 增删计数，展开显示 hunk（增删上下文三色）
  - 底部「删除需求…」→ `confirm-delete`
- **交互**：阶段段点击 → `setStage`；确认 → `setStage(当前)`；跳转 → 滚动时间线到该会话首个块；解除 → `unlink`
- **锚点**：`DetailPanel.tsx` 四段 + `MemoryArea.tsx` 三动作 + `DiffWorkspace.tsx` 的 `DiffFileCard` 展开逻辑——**语义原样，容器从 360 面板改 320 抽屉，且不再依赖看板视图**

### 5.6 `inbox` — 收件箱（新增屏）

- **职责**：跨需求的待处理事项汇总，按紧急度分组
- **数据来源**：遍历 `requirements[]` × `sessions[]`：`status === "waiting"` → approval；`uncertain` → confirm；`status === "disconnected"` → disconnected；`MemoryController` 中 `status === "pending"` 的候选 → candidate
- **状态覆盖**：四组按 approval → confirm → candidate → disconnected 排序；空组不渲染；行左 2px 阶段轨道；行尾时间 + 行内动作
- **交互**：行内动作直接处理（允许 / 拒绝 / 确认阶段 / 接受 / 忽略 / 恢复）；点行 → 对应需求工作区；「全部标为已读」**本 spec 不做**（设计稿有按钮但无语义定义，见非目标）
- **锚点**：全新文件 `features/inbox/InboxWorkspace.tsx`；行内动作复用各 controller 既有方法

### 5.7 `memory` — 记忆（按需求聚合）

- **职责**：左 240 需求分组（有知识的才列）+ 需求总结入口；右选中需求的知识行
- **数据来源**：`MemoryController.knowledge` / `.summaries`，按候选的来源需求分组
- **状态覆盖**：知识行 = 编号 / claim / 范围 / 来源会话数 / 状态（已接受 / 已编辑 / 待审）；hover 出 编辑 / 复制路径 / 复制内容；选中需求头带「提取需求经验」
- **交互**：左切需求；提取 → `RequirementMemoryController.extract`；三动作与 `MemoryWorkspace.tsx` `KnowledgeCard` 同语义
- **锚点**：替代 `MemoryWorkspace.tsx` 的扁平列表；分组键 `memoryCandidateRowSchema.requirementId`（`packages/ipc-schema/src/memory.ts:57`）已有，**不需改契约**

### 5.8 `terminal` — 项目终端

- **职责**：项目级终端标签行 + 终端区
- **数据来源**：`ChatController.terminals`（manager / 已有 PTY 会话）
- **状态覆盖**：标签 = PTY 色点 + 标题；cwd 等宽显示；「停止」
- **交互**：`＋` 新建 PTY（走现有 `openSessionDraft` PTY 分支）；停止 → `terminals.kill`
- **锚点**：`TerminalWorkspace.tsx` + `TerminalPanel.tsx` 的 xterm 挂载逻辑原样；外壳从「会话行选中才渲染」改为「项目级常驻标签」

### 5.9 `settings` — 设置弹层

- **职责 / 数据 / 交互**：与现有 `SettingsModal.tsx` 完全一致（日志两动作、自动归档开关 + 天数、已归档会话按项目分组）；仅改为左右两栏布局（标签列 160 + 控件列）与 28px 行高
- **锚点**：`SettingsModal.tsx` 内容原样，容器改 `Dialog` 骨架

### 5.10 `confirm-delete` — 删除需求确认

- **职责**：二次确认，列出「删什么 / 留什么」
- **数据 / 交互**：与 `DetailPanel.tsx:70–103` 的删除确认同语义；文案改为逐条勾叉列表（− 需求卡与关联 / − 总结与待审候选 / ✓ 会话与历史 / ✓ 已接受知识）
- **锚点**：复用 `Modal.tsx` fixed 变体

### 5.11 `residue` — 退出条 + 残留进程

- **职责 / 数据 / 交互**：叠放顺序（退出条最上 → 残留条 + 进程表 → 工作区）与 `ResidueBanner.tsx` 完全一致；仅视觉改琥珀工作色 + 11px 等宽表
- **锚点**：`App.tsx:126–134` 逻辑原样，容器在顶条之下

## 6. 迁移策略

**原则**：每阶段可独立交付、独立合 main；每阶段结束四门禁全绿；旧视图在最后一阶段前保持可用。

| 阶段 | 交付物 | 旧视图状态 |
|---|---|---|
| **P0 派生层** | `features/workspace/` 下纯函数：需求 × 会话快照 → 列表行模型、时间线 `Ev[]`、收件箱条目；密封测试全覆盖 | 不动 UI |
| **P1 新外壳并行** | 新 `AppShell` 分支（§9 开放问题 b 决定并存方式）：顶条 + 需求列表 + 工作区（运行中 / 审批 / 断开）| 旧 Sidebar + 四视图保留，经开关切换 |
| **P2 抽屉** | 详情抽屉四段（阶段 / 会话 / 经验 / 变更）| 看板视图保留 |
| **P3 收件箱 + 记忆 + 终端** | 三视图迁入新外壳 | 旧记忆 / 终端视图保留 |
| **P4 切换与清理** | 删除旧 Sidebar / 看板 / Diff 独立视图 / 三个入口按钮；归档截图与 e2e 定位器同步 | 旧视图删除 |

并存还是替换、以及并存期的长短，由 §9 开放问题 b 决定；本 spec 默认按「P1–P3 并存、P4 替换」排票。

## 7. 测试策略

### 保留

- `packages/*` 全部 A 类密封测试不动（本 spec 不改主进程）
- `apps/desktop/src/features/chat/chat-store.test.ts` 等 store 级测试不动（store 不重写）
- `apps/desktop/tests/` 下 IPC 集成测试不动

### 新增（A 类，紧邻源码）

| 文件 | 覆盖 |
|---|---|
| `features/workspace/derive-requirement-rows.test.ts` | 列表行模型：阶段分组、计数、`needs` 派生、verified 判据 |
| `features/workspace/derive-timeline.test.ts` | 多会话合并排序、同刻稳定性、stage 线插入、approval / error 块位置、运行中 spinner |
| `features/workspace/derive-inbox.test.ts` | 四类条目遍历与排序、空组剔除 |
| `features/inbox/InboxWorkspace.test.tsx` | 行内动作触发对应 controller 方法；点行跳转 |
| `features/workspace/WorkspaceDrawer.test.tsx` | 四段渲染与动作；变更文件展开 |

### 需改（C 类，`apps/desktop/e2e/*.spec.ts`）

`navigation.md` 隐藏同步点：**改 UI 文案 / 结构会让 `docs/acceptance/` 归档截图与 e2e 定位器失效**。P4 前须 grep 以下字符串字面量的 e2e 引用并同步：侧栏会话行选择器、`kanban-entry` / `memory-entry` / `diff-entry` testid、`detail-panel`、看板列选择器。归档截图在 P4 用 `KANBAN_UPDATE_SCREENSHOTS=1` 重出。

### 不新增 B 类

本 spec 不涉及真实 CLI 行为，不新增 `tests/e2e/*.e2e.test.ts`。

## 8. 验收标准

1. P0：派生层三个测试文件全绿；`pnpm lint:strict / typecheck / test / check:gates` 四门禁全绿
2. P1：新外壳下点任一需求行，时间线正确合并该需求全部会话；运行中 / 审批 / 断开三态与设计帧一致（截图对照 `_layout` / `index` / `workspace-approval` / `workspace-exit`）
3. P2：抽屉四段动作全部接通（阶段修正、确认、跳转、解除、提取、三动作、文件展开）
4. P3：收件箱四组行内动作可用；记忆按需求分组；终端为项目级
5. P4：旧视图删除后，28 spec / 78 用例的 C 类全量重跑通过（数量变化同步 `docs/testing.md` 两处）；归档截图重出并过 `check:gates`
6. 任何阶段结束时，`apps/desktop/` 不存在两个 Sidebar 定义、两个 DetailPanel 定义（结构检查）

## 9. 开放问题（需用户决策，未决不开工对应 ticket）

### a. 是否保留「无需求的自由会话」

- **事实**：`docs/kanban-desktop-v1-plan.md` §3 明确「Session 可暂不关联需求；自由创建后可手动关联」；§2 用户旅程第 1 步是「选择项目，自由创建 Session」。现有 `Sidebar.tsx` 的「＋」就是自由建会话入口。
- **事实**：方案 B 设计稿有意**未建**「新会话草稿」与「无会话空态」帧；左侧列表只有需求，没有「未关联会话」分组。
- **假设**：若完全去掉自由会话，v1 计划 §2 第 1 步的用户旅程断裂（用户必须先有需求才能开会话，而需求是 `design-feature` 有效调用后才自动建的）。
- **选项**：(1) 保留：左列表底部加「未关联会话」折叠组，草稿态从顶条「＋」进入；(2) 不保留：建会话必须选需求，自动建卡前的会话挂到一个隐式「收集中」需求。
- **建议**：(1)，与 v1 计划一致；影响 T2（列表）与 T4（草稿态），决策后补一帧。

### b. 新旧 UI 并存还是直接替换

- **事实**：`AppShell` 是可注入骨架（`App.tsx:74`），控制器层全部常驻，视图层可整体替换。
- **事实**：C 类 28 spec / 78 用例大量依赖旧视图选择器；直接替换意味着一次性改全部 e2e。
- **假设**：并存期的开关（env 或 config 字段）本身有维护成本，且并存期过长会出现两套 UI 各自演化的漂移。
- **选项**：(1) 并存一到两个阶段（P1–P3），P4 替换；(2) 直接在分支上替换，e2e 一次性改完。
- **建议**：(1)，但并存期**不超过 P3**，P4 必须删旧。

### c. 合并时间线的阶段变更历史与长会话性能

- **事实**：`RequirementCardRow.stageBasis` 只有当前依据，无历史；`trackerChangeSchema` 推送含 `stage_changed` 事件但 renderer 未持久化。设计稿时间线首条是「阶段 Implement ← 由 implement-spec 驱动」的阶段线。
- **事实**：`ChatItem` 无时间戳（`UserItem` / `AssistantItem` / `ToolItem` 均无 `at` 字段），设计稿时间线每条带时间。
- **事实**：现有 `MessageList.tsx` 全量渲染单会话 items，无虚拟化；合并多会话后条目数成倍。
- **假设**：阶段历史可在 renderer 侧以 `KanbanStore` 订阅 `stage_changed` 累积（内存态，重启丢失，首条阶段线用 `stageBasis` 兜底）；时间戳需给 `ChatItem` 加 `at`（store 改动，但只是加字段）。
- **选项**：(1) 阶段线只显示当前依据（无历史），时间戳加字段，时间线不虚拟化；(2) 加阶段历史累积 + 时间戳 + 虚拟化列表。
- **建议**：(1) 作为 P1 范围，(2) 中的虚拟化按实测条目数决定（触发条件：单需求合并后 > 500 条出现可感知卡顿）。

### d. 「触及文件数」的数据来源

- **事实**：设计稿列表行与需求头显示「N 文件触及 · +a −b」；现有 `WorkspaceDiffController` 是**项目级**全量 diff（`use-workspace-diff.ts:32`），无按需求过滤。
- **事实**：会话有 `cwd` 与 `worktreeName`，需求有 `projectId`；同一需求下不同会话可能在不同 worktree。
- **假设**：按需求过滤 diff 需要主进程支持（会话 → 文件变更的归属），不在本 spec「不改主进程」的范围内。
- **选项**：(1) 列表行不显示文件数，抽屉「变更文件」段显示**项目级** diff 并标注「项目工作区，非本需求专属」；(2) 主进程新增按需求聚合的 diff 通道。
- **建议**：(1)，并把 (2) 登记为后续 issue。

### e. 收件箱「全部标为已读」语义

- **事实**：设计稿有该按钮但未定义语义；四类条目里 approval / confirm / candidate 都是**有实际动作**的事项，「已读」不能消除它们。
- **建议**：本 spec 不做该按钮；若用户需要，定义为「收起 disconnected 组」或删除。

### f. `docs/agents/navigation.md` 引用的 `GLOSSARY.md` 不存在

- **事实**：`navigation.md:34` 文档索引列了 `GLOSSARY.md`，`docs/agents/domain.md` 也指向它；仓库根与 `docs/` 下均无此文件（glob 无命中）。
- **与本 spec 的关系**：无直接关系；登记为范围外发现，建议补建或修正索引。

## 10. 环境

- Node ≥ 24（本机 PATH 需前置 `C:\Program Files\nodejs`）
- 本机 `node_modules` 已改为 hoisted 布局（`.npmrc`），workspace 子包链接经手工替换为真实副本；**勿运行 `pnpm install`**，重装会恢复链接并导致门禁失败（火绒拦截重解析点，根因待用户在安全软件加信任区）
- 四门禁当前在本机全绿（lint 384 文件 0 warning；test 972 passed）

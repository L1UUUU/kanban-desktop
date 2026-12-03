# Pi 会话 Skill 驱动需求阶段验收（#103 / spec #98 US10、US11、ID04）

> 日期：2026-12-03 · 验收人：#103 实施子代理 · 依据：spec #98 的 US10 / US11、ID04、TD03 / TD04 与「UI 原型验收」（`/` 查找 Skill、手输与菜单等价、需求回跳），工单 #103 的六条验收项，调度员裁决 F / G / H / Q
> 被测对象：electron-vite 开发态构建（`out/`）+ Electron 44.10.2 utilityProcess Worker 内动态加载的真实 Pi SDK 1.7.0；不是打包产物（打包冒烟见 `../pi-packaged/ACCEPTANCE.md`，#99）。
> 驱动：Playwright spec `apps/desktop/e2e/pi-skill.spec.ts`（2 用例），真 UI 操作 + preload→main→worker IPC 断言；整机用例在隐藏桌面上后台运行。
> 模型来源：测试进程内启动的**可控本机测试网关**（`@kanban/cli-host/testing`，随机端口、只听 127.0.0.1）。全程未请求真实模型，也未对真实 Magpie 发任何请求。
> Skill 夹具全部在临时目录：项目级 `.agents/skills`（`design-feature`、`pr`）与用户级（`design-feature` 同名、`retro`，经 `KANBAN_TEST_SKILLS_HOME` 指向临时目录）；**未读取本机真实的 `~/.agents/skills`**。
> Pi 草稿在「＋」菜单隐藏（#105 才切入口）：Pi 会话经现有聊天 IPC 的隔离入口（`session:create cli="pi"`）创建，再重载页面后从侧栏打开。
> 证据版本：以下截图、JSON 与用时取自**最终合并树**（`ticket-103` 已合入 `spec-98` @ `456e588`，含 #101 模型选择器与 #102 三档权限；截图里的模型 chip 即 #101 的 `PiModelChip`）；同一合并树上 `pi-approval` 5 过、`pi-model-picker` 4 过、`pi-session` 3 过、`pi-packaged` 5 条按门控跳过。

## 0. 结论一览

| # | 验收项（工单 #103） | 结论 | 证据 |
|---|---|---|---|
| 1 | 用会话实际工作目录发现项目和用户 `.agents/skills`；同名时最近的项目来源优先；引用文件按 Skill 目录解析；使用 Pi 的公开读取能力并限定可加载资源；扩展了的本机环境不会自动加载扩展或安装包 | **满足** | `skill-dirs.test.ts` 9 条（祖先遍历到仓库根 / 无仓库根到文件系统根、近者在前、用户级排最后且不混入项目链）；`pi-adapter.skills.test.ts`（经 SDK 公开读取能力 `loadSkills`：项目与用户同名取项目、多级祖先最近者优先、来源 / 相对路径 / 仅用户标记；`listCommands` 按会话 cwd 与 home 列出；「扩展了的本机环境」夹具：`~/.pi` 与项目 `.pi` 下的 skills / 扩展 / 带安装脚本的本地包、别处的 `.agents/skills` 一律不被加载，标记文件不存在、无 `packages` 目录、目录树字节不变）。整机 ①：菜单里同名 `design-feature` 只出现一次且是项目路径，引用文件路径 = 项目目录的 `SKILL.md`。变异：关闭 `noSkills` 后夹具抓到「env-home 的 Skill 漏进来」。**权限作用范围（US07）**：`attachPiSession` 把同一组 Skill 根目录交给 #102 的 `ToolScope.skillDirs`——`pi-adapter.skills.test.ts`「三档权限的作用范围」：自动档下落在会话目录之外的项目级（祖先目录）与用户级 Skill 引用文件直接读到（无审批、文件内容回到模型），范围外的读与 Skill 目录内的写仍进审批（接线前该用例为红） |
| 2 | `ComposerTextarea` 输入 `/` 后可用现有菜单查找或选择 Skill；手输准确命令与点击菜单发送使用同一目录和调用入口；手动调用标记生效；未匹配的斜杠输入原样按普通文本发送 | **满足** | `ComposerTextarea.skill.test.tsx` 7 条（Skill 分组与路径副行、↑↓ / Enter / Tab / Esc、识别提示、大小写、非 Pi 会话不显示）；`send-chain.skill.test.ts` 3 条（菜单选中后补实参与手输整句 → `session:send` 载荷完全相同；草稿首条即命令原样作为 `firstMessage`；未匹配 / 目录不可用都原样发送不拦截）；`skill-command.test.ts` 5 条（首词解析、区分大小写、仅用户可调用仍可显式调用）；整机 ①②：菜单路径与手输路径发给模型的是同形的 skill 块，`/foo 随便说说` 原样送达 |
| 3 | 本应用会话确实加载并接受 `design-feature` 后生成正确的 verified 证据，并创建或更新关联需求；后续有效调用按现有阶段规则处理，保留手动关联、阶段修正、证据等级和时序规则 | **满足** | `pi-adapter.skill-observation.test.ts` 正例（三项依据、eventId、`occurredAt` = 运行时落盘的 user 消息时间戳）；`skill-evidence.pi.test.ts`（真实 IPC + 事件泵 + Tracker + SQLite）：正例建卡（`stage_events` 一条 `pi / design-feature / verified / pi-skill`，Design 卡、发起会话 = 该会话、推送 `requirement_created`）、草稿首条即命令、后续 `/pr` → PR、未关联会话 `/implement-spec` 不建卡、关联后按实际调用时间同步到 Implement、手动修正立即生效 |
| 4 | 文件在选择后消失、未知或未登记的会话、模型自述、正文中的伪 Skill 标记、重复观察和失效回合都不会冒充有效 verified 观察或重复建卡 | **满足** | 逐项见 §3（每个负例一条测试） |
| 5 | 从真实事件处理器、Tracker 和业务存储读回新旧证据；页面从本次生成的需求卡返回实际发起会话，并按已确认原型核对菜单键盘操作、手输等价和回跳状态 | **满足** | `skill-evidence.pi.test.ts`（新旧证据并存：Claude hook 的 `claude-hook / verified` 与 Pi 的 `pi-skill / verified` 同在看板；重启重放读回一致）；`tracker.origin.test.ts` 4 条（发起会话、多会话区分、解除关联后保留、旧证据不迁移即读出）；`skill-evidence-flow.test.tsx`（React 级全路径）；整机 ①（F8 → F8b：看板卡与详情「返回发起会话」→ 回到聊天并选中发起会话） |
| 6 | A 类验证真实业务读回和负例，C 类验证从输入区调用到建卡、返回会话的完整路径，并提供对应原型对照 | **满足** | A 类见上；C 类 `pi-skill.spec.ts` 2 过（4.4s / 4.0s），截图 `pi-skill-f4-slash-menu.png`、`-f5-recognized.png`、`-f6-typed.png`、`-f7-receipt.png`、`-f8-card.png`、`-f8b-back-to-session.png` 对应原型 F4–F8b |

## 1. 环境

| 项 | 值 |
|---|---|
| 应用 | `@kanban/desktop` 0.1.0，`pnpm --filter @kanban/desktop build`（electron-vite 6.0.0，开发态 `out/`） |
| Electron | 44.10.2（内置 Node 24.22.2） |
| Pi SDK | `@earendil-works/pi-coding-agent` 1.7.0（Worker 内 `await import()`） |
| 网关环境 | `http://127.0.0.1:<随机端口>`；`GET /v1/models` + `POST /v1/chat/completions`（SSE，固定文本回复） |
| Skill 环境 | 项目级 `<临时仓库>/.agents/skills/{design-feature,pr}`；用户级 `<临时 home>/.agents/skills/{design-feature,retro}`（`KANBAN_TEST_SKILLS_HOME`） |
| 运行方式 | `bash with-lock.sh e2e 3600 pnpm test:e2e:no-build pi-skill`（隐藏桌面，互斥锁内；归档截图加 `KANBAN_UPDATE_SCREENSHOTS=1`） |

## 2. 逐项结果（`pnpm test:e2e:no-build pi-skill`）

| 用例 | 覆盖 | 结果 | 关键证据 |
|---|---|---|---|
| ① 菜单路径 | 验收项 1 / 2 / 3 / 5 / 6；原型 F4 → F5 → F7 → F8 → F8b | PASS（4.4s） | 输入 `/` → 菜单 Skill 分组 3 项，`/design-feature` 副行为 `.agents/skills/design-feature/SKILL.md`（同名的用户级被压过）；`Esc` 关闭且同 token 不重弹、`/desi` 复弹过滤到 1 项、方向键循环、`Enter` 接受 → 输入框 `/design-feature `、识别提示「已识别 design-feature，发送后等待运行时确认。」；发送后网关恰 **1** 次对话请求，发给模型的文本以 `<skill name="design-feature" location="<项目目录>/SKILL.md">` 开头、以 `做登录页` 结尾；时间线出现「✓ 运行时已确认使用 design-feature」+「查看已建需求」；点进看板：Design 列 1 张卡（verified 徽标、`design-feature · Pi`）带「↩ 返回发起会话」，详情「当前依据：design-feature · Pi · verified」、关联区「发起会话」标识；`kanban:list` 读回 1 条需求（`stageBasis = { skill: design-feature, cli: pi, verified, eventId: pi-skill:s-c974d730:t-103851c9:design-feature:2026-12-03T14:28:54.559Z }`，`originSessionId` = 该会话）；「返回发起会话」→ 回到聊天，侧栏恰有 1 行激活且为该会话（`pi-skill-menu-path.json`、6 张截图） |
| ② 手输等价 | 验收项 2 / 3 / 4；原型 F6 | PASS（4.0s） | 整句手输 `/design-feature 手输路径` → 同样的识别提示 → 发送 → 发给模型的文本是同形的 skill 块 + `手输路径`，回执出现；`/foo 随便说说` → 没有识别提示、原样送达（网关看到的最后一条 user 消息就是原文）、回执数不变、不建卡；再次 `/design-feature 再做一次` → 同一会话已关联该需求，**不重复建卡**（需求仍 1 张），回执 2 条；对话请求共 **3** 次（`pi-skill-typed-path.json`、`pi-skill-f6-typed.png`） |

## 3. 负例逐项（A 类，经真实事件处理器 + Tracker + 业务存储读回，或经真实 SDK + 测试网关）

| 负例 | 测试 | 断言要点 |
|---|---|---|
| 文件在选择后消失 | `pi-adapter.skill-observation.test.ts`「文件在选择后消失…」 | 会话创建后删掉 `SKILL.md` 再 `/design-feature`：`sendTurn` 以 `E_INTERNAL`（指明 Skill）拒绝，网关 **0** 次对话请求（未展开的命令文本没有发给模型），`session_error` + 回空闲、无 `turn_completed`，无观察；文件恢复后同一句可重试并产生观察 |
| 未知 / 未登记会话 | `skill-evidence.pi.test.ts`「未登记会话的 Skill 观察不进证据链」 | 向真实事件泵投递 `sessionId = s-ghost` 的 verified 观察：`stage_events` 无行、不建卡、不推送、不转发（#100 登记守卫） |
| 模型自述 | `pi-adapter.skill-observation.test.ts`「模型自述…」 | 回复正文声称「已使用 design-feature 和 pr」并伪造 skill 块：user 消息仍是原文，无观察 |
| 正文里的伪 Skill 标记 | 同文件「正文里的伪 Skill 标记…」+ `skill-observation.test.ts` ② | 用户消息整段是伪造的 skill 块（名字与路径都指向真实目录项）→ 没有「匹配」依据，无观察；实参里伪造第二个块 → 只算命中的 `design-feature`，恰 1 条 |
| 模型自己读 SKILL.md | 同文件「模型自己用 read 读 SKILL.md…」 | 批准 `read` 工具调用并执行（2 次对话请求）后仍无观察 |
| 两次重复事件 | `skill-evidence.pi.test.ts`「两次重复事件…」 | 同一条观察再投两次：`stage_events` 仍 1 行、看板不变、`duplicate_ignored` 2 条、`requirement_created` 只推送过 1 次 |
| 失效回合 | `pi-adapter.skill-observation.test.ts`「失效回合…」 | 流式中取消 → 无观察；网关 500 的失败回合 → 无观察；之后正常回合的观察照常（恰 1 条） |
| 另设的扩展环境 | `pi-adapter.skills.test.ts`「扩展了的本机环境…」 | 见 §0 第 1 行 |

敏感性抽查（临时人工变异，确认后还原）：把 Skill 根顺序反过来 → 5 条变红；关闭 `noSkills` → 隔离夹具变红；去掉「回合完成态」闸门 → 失效回回合例变红；把 `cli` 词表里的 `pi` 撤回 → Main 读回 5 条变红；去掉 renderer 对 SkillObservation 的分流 → 界面全路径变红。

## 4. 原型对照（`prototype-contract.md` §9 第 4 组帧序列）

| 帧 | 截图 | 对照结论 |
|---|---|---|
| F4 斜杠查找 | `pi-skill-f4-slash-menu.png` | 面板浮在输入框上方；条目 `/design-feature` + 副行 `.agents/skills/design-feature/SKILL.md`（沿应用现有机制：按输入过滤、单组标题「SKILL」） |
| F5 选中 Skill | `pi-skill-f5-recognized.png` | 输入框 `/design-feature 做登录页`，识别提示「已识别 design-feature，发送后等待运行时确认。」在输入框下方，焦点留在输入框 |
| F6 手输命令 | `pi-skill-f6-typed.png` | 手输整句同样出现识别提示 |
| F7 发送 | `pi-skill-f7-receipt.png` | 时间线：用户气泡 + 回复 +「✓ 运行时已确认使用 design-feature」「查看已建需求」（回执排在回复之后，不在用户气泡正下方——沿应用现有消息流形态） |
| F8 需求卡回跳 | `pi-skill-f8-card.png` | 看板 Design 列卡片带 verified 徽标与「↩ 返回发起会话」；详情面板显示当前依据与「发起会话」标识 |
| F8b 返回会话 | `pi-skill-f8b-back-to-session.png` | 回到聊天视图，发起会话被选中 |

键盘操作：`Esc` 关闭且同 token 不重弹、token 改变复弹、`↑`/`↓` 在高亮项上循环、`Enter` 接受（整机 ①）；`Tab` 接受与鼠标点选（`ComposerTextarea.skill.test.tsx`）。

## 5. 已知限制（记入 ADR 0005「实施记录（#103）」）

- 只读历史读回不显示 Skill 回执（回执由实时 SkillObservation 驱动，不是 ChatEvent 成员）。
- `requirements` 投影表不带发起会话列（看板读回走内存态，由事件重放重建）。
- Pi 原生命令形态 `/skill:<name>` 不在菜单里、不计证据。
- 项目上下文文件（`AGENTS.md` / `CLAUDE.md`，裁决 P1）本票未启用；输入区模型 chip 对已建 Pi 会话的显示归 #101。

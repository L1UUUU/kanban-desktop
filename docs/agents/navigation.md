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
| CLI 适配与模型解析 | `packages/cli-host/src/`（`codex/model-probe.ts`） |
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
| `docs/architecture-proposal.md` | 架构提案 |
| `docs/kanban-desktop-v1-plan.md` | v1 总计划 |
| `docs/cli-compatibility-matrix.md` | CLI 兼容矩阵 |
| `docs/poc-results.md` | T0 PoC 结论（含 POC 验证时凭据/版本前提） |
| `docs/prototypes/stage*.prototype.html` | 四个阶段的 UI 原型（验收依据，已入库） |
| `docs/specs/requirement-centric-workbench.spec.md` + `.tickets.md` | 需求中枢工作台（方案 B）spec 与拆票；设计契约来源 `kanban-requirement-centric.vetd/` |
| `docs/acceptance/stage*/`、`docs/acceptance/logging/` | 各阶段验收报告与归档截图 |
| `GLOSSARY.md`、`docs/agents/domain.md` | 领域术语与 domain docs 布局 |
| `.out-of-scope/README.md` | 范围外决策账本（优先级声明 + 条目模板；"不做的决策"记这里，与 ADR 互补） |
| `docs/agents/issue-tracker.md` | gh CLI 能力、关单惯例 |
| `docs/agents/triage-labels.md` | 角色标签 |

## 隐藏同步点（改动时一并核对）

- **新增 config 字段**：schema 单源在 `packages/ipc-schema/src/config.ts` 的 `appConfigFileSchema`（字段、默认值、逐字段 catch 合并一处定义；main 侧 `defaultConfig`/`loadConfig` 经 parse 自动跟随，无独立 interface/白名单）；另接消费点（main 装配读用 / renderer 设置面）即可——写路径统一经 `apps/desktop/electron/main/config.ts` 的 `LiveConfig.set` 字段级合并全量写回（arch C10），新增字段无需另加写点。
- **新增 workspace 包**：`apps/desktop/electron.vite.config.ts` 的 `workspacePackages`、`pnpm-workspace.yaml`、各包 `package.json`、`pnpm-lock.yaml`；漏 vite 登记会让 Playwright 启动即崩（`pnpm check:gates` 已拦截）。
- **新增测试 env 开关**：`docs/testing.md` 门禁协议表 + `scripts/check-gates.mjs`（B 类门控、`workspacePackages`、归档 PNG、文档互链）；测试写入 `docs/acceptance/` 走 `KANBAN_UPDATE_SCREENSHOTS=1`。
- **新增 CLI adapter**：先扩协议枚举（`packages/ipc-schema/src/cli-kind.ts` 的 CliKind/CLI_LABELS + `cli-status.ts` 的 RealCliKind/cliInstalledMapSchema + `config.ts` 的 cliExe 节，漏扩即编译错），再对照现有三 CLI（claude/codex/opencode）登记：`packages/cli-host/src/<cli>/`（exe 探测链——用 `src/exe-chain.ts` 步工厂声明差异链）+ `src/exe-registry.ts` 单源登记（cli→链 + `KANBAN_DISABLE_*` 开关名，arch C4/D5；键集钉在 RealCliKind，漏登记编译错）+ `<cli>-adapter.ts`（含同名密封测试）+ `host/desktop-adapters.ts` 工厂分支 + `apps/desktop/electron/main/command-catalog.ts` + `packages/cli-host/tests/e2e/` B 类件 + `docs/cli-compatibility-matrix.md`；`router-adapter.ts` 预热表、`cli-status-service.ts` 探测/种子名单、desktop-adapters 回切开关名自动跟随注册表，无需另抄。
- **推翻范围外决策**：落地 PR 内删除对应 `.out-of-scope/` 条目，并在 `docs/adr/` 记录反转理由（账本与现实同进退；条目语义见 `.out-of-scope/README.md`）。
- **新增日志字段/枚举**：`packages/ipc-schema/src/log.ts` 单源定义，主进程与 renderer 一律导入，禁止各自定义同名枚举。
- **搬测试文件**：改相对导入 + 扩 tsconfig/vitest include；双 e2e 目录别混（`apps/desktop/tests/e2e/` = vitest B 类，`apps/desktop/e2e/` = Playwright C 类）。
- **改 UI 文案/结构**：`docs/acceptance/` 归档截图与 e2e 定位器可能同步失效；e2e 断言的字符串字面量（`packaged-smoke.cjs` 等）改前先 grep。
- **真实测试模型**：`KANBAN_CODEX_MODEL=gpt-6-luna,gpt-5.6-luna` 由测试脚本/CI 默认注入，勿依赖"记得带"。

## 评审标准源（code-review 双轴）

`AGENTS.md` + `CODING_STANDARDS.md` + `docs/testing.md` + `docs/adr/0001`、`0002` + 用户全局代码规范节。机械性违规由门禁拦截，review 只判 Standards 的判断项与 Spec 的契约覆盖面。

## 开工前环境探测（POC / 真实 CLI 类任务）

见 `docs/testing.md`「环境探测清单」：先确认 CLI 版本、凭据有效性、基线版本再派单，凭据失效时标注"数据为合成"并上报，不静默降级。

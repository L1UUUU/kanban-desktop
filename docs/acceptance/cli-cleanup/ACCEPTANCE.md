# 清理旧 CLI 扫描和安装探测入口验收（#106 / spec #98 US01–03、US13、ID02、TD04–05）

> 日期：2026-12-04 · 验收人：#106 实施子代理 · 依据：spec #98 的 US01–03 / US13、ID02、TD04–05、「UI 原型验收」，工单 #106 的 5 条验收项，调度员裁决（§3、§7、§8），并并入 issue #111 属于本票改写区域的两项。
> 被测对象：
> - 开发态构建（`pnpm --filter @kanban/desktop build` → `out/`）：全量 C 类整机 e2e（隐藏桌面，34 spec / 100 用例）与 `apps/desktop/e2e/pi-default-entry.spec.ts`（5 用例，不设 `KANBAN_TEST_BOOT_DRAFT_CLI` / `KANBAN_DISABLE_*`）；
> - Windows 实际打包产物（`pnpm --filter @kanban/desktop pack:dir` → `apps/desktop/dist/win-unpacked/Kanban Desktop.exe`，`isPackaged: true`，Electron 44.10.2 / Chromium 152.0.7977.169 / Node 24.22.2 / Pi SDK `@earendil-works/pi-coding-agent@1.7.0`）：`apps/desktop/e2e/pi-packaged-switch.spec.ts`（1 用例，**使用 `--user-data-dir` 且剥离 `KANBAN_USER_DATA`**）与 `apps/desktop/e2e/pi-packaged.spec.ts`（5 用例回归）。
> 模型来源：测试进程内可控本机测试网关（`@kanban/cli-host/testing`，随机端口、只听 127.0.0.1）；全程未向真实 Magpie 发起任何模型请求（仅只读 `GET /api/hello` 核对退出后外部 Magpie 保持运行）。
> 界面依据：`docs/prototypes/pi-magpie-runtime.prototype.html`（SHA-256 `c520496590ef7575aa96b79775bc17b23905d0fc4cac8f40631f81dc6ea15ad9`）；原型全帧归档截图沿用并复验 #105 同版产物 [`docs/acceptance/pi-default-switch/`](../pi-default-switch/ACCEPTANCE.md)。

## 0. 结论一览

| # | 验收项（工单 #106） | 结论 | 证据 |
|---|---|---|---|
| 1 | 移除停用的整机残留扫描及探测服务、关联推测和清理入口；主进程、IPC、preload 和 renderer 对应的残留请求、推送、横幅和操作已收口 | **满足** | 删除 10 个残留治理文件与全链调用点（§1）；`production-assembly.test.ts`（5 项残留护栏 + `turn-kernel` 的 `onResidue` 反面护栏，先红后绿）；全局 `git grep` 零生产调用点（§2）；打包产物实测 `window.api` 不再含 `invokeResidue` / `onAppEvent`、无 `residue-banner`、`scope="residue"` 日志为 0 |
| 2 | 移除旧原生 CLI 安装探测所用的服务、请求、preload 桥和 UI 状态；项目行与需求卡均能直接打开新会话草稿，独立 PTY 可打开和退出 | **满足** | 删除 9 个安装探测文件与 `NewSessionCliMenu` / `use-cli-status` / `cli:status` 全链（§1）；`production-assembly.test.ts`（2 项安装探测护栏，先红后绿）；打包产物 `pi-packaged-switch` 实测 `window.api` 无 `invokeCliStatus`，项目行「＋」与需求卡「＋」均直开 Pi 草稿，侧栏「＋ 打开终端」真实 ConPTY 打开、回显并显式停止退出至「已断开」；`pty.spec.ts`（4.9s）与 `pi-default-entry` ①（5.5s）通过 |
| 3 | 删除只用于上述停用路径的隔离测试种子、注入接口和旧断言；新回归覆盖外部 CLI 启停与应用会话隔离，生产装配的验收不依赖旧扫描跳过开关 | **满足** | 删除 `KANBAN_TEST_RESIDUE_JSON`、`KANBAN_TEST_CLI_STATUS_JSON`、`e2e/residue.spec.ts`（3）、`e2e/cli-status.spec.ts`（2）与 `stage4` I-4（1）；`pi-default-entry` ⑤（8.6s）与打包态 `pi-packaged-switch`（12.0s，`--user-data-dir` 且 `KANBAN_USER_DATA=null`）补强「启动前/运行中 × 同/异目录开启真实 `codex.exe`（零提示、死代理、零模型请求）+ 运行中停止同目录外部 CLI」的双向启停隔离断言，退出 Kanban 后其余 3 个外部 CLI 与 Magpie（只读 `/api/hello` `0.1.4572`）均保持存活 |
| 4 | 打包应用按 #98 UI 原型验收核对项目和需求发起草稿、独立 PTY，以及不出现外部 CLI 警告的工作台状态；保留代表性截图或引用切换票的同版截图并复验 | **满足** | 复验 #105 同版归档截图（[`docs/acceptance/pi-default-switch/01-f1-project-plus-draft.png`](../pi-default-switch/01-f1-project-plus-draft.png)、[`04-f15-independent-pty.png`](../pi-default-switch/04-f15-independent-pty.png)、[`13-f8-kanban-card-jump.png`](../pi-default-switch/13-f8-kanban-card-jump.png)、[`16-packaged-external-cli-isolated.png`](../pi-default-switch/16-packaged-external-cli-isolated.png)）；在最新打包产物 `apps/desktop/dist/win-unpacked/Kanban Desktop.exe` 上通过 `pi-packaged-switch`（12.0s）与 `pi-packaged`（5 用例，35.5s），确认项目/需求卡直开 Pi 草稿、独立 PTY 打开与退出、外部 CLI 存在与启停期间无警告 |
| 5 | 同步受影响的入口说明、测试文档与门禁；真实新建入口、会话状态、应用自有工具退出保护符合 #98，相关测试通过 | **满足** | 同步 `docs/testing.md`（C 类 36/106 → 34/100、移除两旧种子行、#111 重写 `KANBAN_DISABLE_*` 实况 27 spec、补 `git-diff.e2e.test.ts`）、`.npmrc`（#111 修正仓库级布局与打包 `electron` 锁版本注释，配置值不变）、`docs/agents/navigation.md`、`docs/adr/0005-kanban-owned-runtime.md`（实施记录 #106 与取代关系）、历史 stage4 报告退役头注；四门禁全绿；`pi-packaged` 用例 4/5 复验应用自有工具取消与 Worker 硬杀的命名 Job Object 进程收尾 |

## 1. 删除清单（按层）与保留边界

| 层 | 删除文件 / 符号 | 保留边界与理由 |
|---|---|---|
| Main | 删除 `residue-service.ts(.test.ts)`、`residue-controller.ts(.test.ts)`、`cli-status-service.ts(.test.ts)`；`index.ts` 删除 `cli:status` 装配与 `KANBAN_TEST_CLI_STATUS_JSON`；`ipc.ts` 删除 `handleResidueIpc` / `handleCliStatusIpc` 及对应 Deps；`ipc-envelope.ts` / `logger.test.ts` / `cli-host-client.test.ts` 同步注释与样例名 | `cli-host-client.ts` 与 wire 的 `listChildPids` 能力面跨契约/wire/合同测试，Main 已不再消费，能力面本身留待 #107 随原生适配删除（DECISIONS §3） |
| ipc-schema | 删除 `residue.ts(.test.ts)`、`cli-status.ts(.test.ts)`；`channels.ts(.test.ts)` 删除 `IPC_CHANNELS.residue` 与 `IPC_CHANNELS.cliStatus`（收口为 5 个 `:ipc` 通道）；`app-info.ts(.test.ts)` 删除 `appEventSchema` / `AppEventWire`；`index.ts` 移除对应导出 | `cli-kind.ts` 等来源词表只增不删（旧库事件重放依赖）；原生适配暂留的 `RealCliKind` 收拢至 `packages/cli-host/src/exe-registry.ts` 本地（留待 #107） |
| preload | `apps/desktop/preload/index.ts` 删除 `invokeResidue`、`onAppEvent`、`invokeCliStatus` | 其余 `kanban:ipc` / `memory:ipc` / `diff:ipc` / `config:ipc` / `models:ipc` / `app:shutdown` 等桥不变 |
| renderer | 删除 `src/features/residue/ResidueBanner.tsx(.test.tsx)`、`src/lib/use-cli-status.ts(.test.ts)`、`src/components/NewSessionCliMenu.tsx(.test.tsx)`；`src/lib/kanban-api.ts` 删除 `ChatTransport.invokeCliStatus` 与 `windowBridgeSpec.invoke.invokeCliStatus`；`src/App.test.tsx` 更新残留断言 | `Sidebar`、`RelatedSessionsArea`、`ChatWorkspace` 的默认 Pi 草稿入口与独立 PTY 入口沿用 #105；`lib/cli-catalog.ts` 的 `NEW_MENU_CLIS` 等交由 #107 统一判定 |
| cli-host | 删除 `exe-candidates.test.ts`、`exe-chain.ts` 的 `listExeChainCandidates` 与 `ExeChainStep.listAll`、`exe-probes.ts` 的 `dedupePaths`、三 CLI 的 `list*ExeCandidates` 与根导出 | **保留** `turn-kernel.ts` 与各 adapter 的 `onResidue` / `onApprovalResidue`（回合终态收口钩子，同名不同义）；**保留**三 CLI adapter、`resolve*Exe` 探测链、`AdapterRouter` 分支与 Fake 替身至 #107 |
| 测试与文档 | 删除 `e2e/residue.spec.ts`（3）、`e2e/cli-status.spec.ts`（2）、`stage4-acceptance-screenshots.spec.ts` I-4 用例（1）及 `makeResidueFixture`；同步 `docs/testing.md`、`.npmrc`、`docs/agents/navigation.md`、`docs/adr/0005-kanban-owned-runtime.md` | 历史验收报告与归档 PNG（含 `docs/acceptance/stage4/residue-known-limits.md`、`ACCEPTANCE.md`、`screenshots/14-residue-banner-table.png`）与历史 ADR 原文不删，只追加退役/历史头注 |

## 2. 仓库内不再有残留扫描 / 安装探测调用点的 grep 证据

```text
$ git grep -in "detectResidue\|killResidue\|createResidueController\|handleResidueIpc\|ResidueBanner\|invokeResidue\|onAppEvent\|appEventSchema\|KANBAN_TEST_RESIDUE_JSON\|listCodexExeCandidates\|listClaudeExeCandidates\|listOpenCodeExeCandidates\|listExeChainCandidates\|createCliStatusService\|handleCliStatusIpc\|invokeCliStatus\|useCliInstallStatus\|NewSessionCliMenu\|KANBAN_TEST_CLI_STATUS_JSON\|cliStatusRequestSchema\|cliInstalledMapSchema" -- apps/ packages/
```

全部命中仅位于**反面护栏测试与运行时断言**本身，生产源码与测试装配零调用点：
- `apps/desktop/electron/main/production-assembly.test.ts`（守住已删文件路径、禁用符号清单与 `IPC_CHANNELS` 断言）；
- `apps/desktop/e2e/pi-packaged-switch.spec.ts`（断言打包产物 `window.api` 不含 `invokeResidue` / `onAppEvent` / `invokeCliStatus` 且 `residueBannerCount === 0`）；
- `apps/desktop/e2e/pi-default-entry.spec.ts`（断言开发态 `residueBannerCount === 0`）。

## 3. 验证记录

| 套件 | 命令 | 结果 |
|---|---|---|
| 结构护栏（TDD 先红后绿） | `pnpm --filter @kanban/desktop exec vitest run electron/main/production-assembly.test.ts` | **7 passed**（切片 1 删除前 2 红 → 删后 5 绿；切片 2 删除前 2 红 → 删后 7 绿） |
| 开发态默认入口与外部 CLI 启停隔离 | `pnpm test:e2e:no-build pi-default-entry`（隐藏桌面） | **5 passed**（32.2s；用例 ⑤ 外部 CLI 启停隔离 8.7s） |
| Windows 实际打包产物验收 | `pack:dir` + `KANBAN_PACKAGED_EXE=… pnpm test:e2e:no-build pi-packaged`（隐藏桌面） | **6 passed**（47.5s：`pi-packaged-switch` 12.0s + `pi-packaged` 5 用例 35.5s；验证 `isPackaged: true`、`KANBAN_USER_DATA=null`、`--user-data-dir` 隔离、preload 无旧桥、项目与需求卡直开 Pi 草稿、PTY 打开与停止、4 个真实 `codex.exe` 启停隔离及 Job Object 收尾） |
| 全量 C 类整机回归（隐藏桌面） | `pnpm test:e2e:no-build` | **90 passed / 9 skipped / 1 failed**（9.4m；9 skipped = 6 打包门控（上行 6/6 已全过）+ 3 真模型门控；唯一失败为 `magpie-one-shot.spec.ts:269` 异步时序竞态——修前隔离复跑 **3 passed / 15.1s**，已于 `7836078` 改为 `expect.poll` 并复跑 **3 passed / 15.4s**，同步记入 `docs/testing.md` flaky 台账） |
| 四门禁（最终提交） | `pnpm check:gates && pnpm lint:strict && pnpm typecheck && pnpm test` | **全绿**（C 类 34 spec / 100 用例、B 类 12 文件、0 lint warning、5 包 typecheck 与 vitest 全通过） |

# Pi 模型选择器与来源状态验收（#101 / spec #98 US04、US05、ID03）

> 日期：2026-12-03 · 验收人：#101 实施子代理 · 依据：spec #98 的 US04 / US05、ID03、TD02 / TD04 / TD05 与「UI 原型验收」，以及工单 #101 的六条验收项
> 被测对象：electron-vite 开发态构建（`out/`）+ Electron 44.10.2 utilityProcess Worker 内动态加载的真实 Pi SDK 1.7.0；不是打包产物（打包冒烟见 `../pi-packaged/ACCEPTANCE.md`，#99）。
> 驱动：Playwright spec `apps/desktop/e2e/pi-model-picker.spec.ts`（4 用例），真 UI 操作 + 测试网关请求记录断言；整机用例在隐藏桌面上后台运行。
> 模型来源：测试进程内启动的**可控本机测试网关**（`@kanban/cli-host/testing`，随机端口、只听 127.0.0.1）。全程未请求真实模型，也未对真实 Magpie 发任何推理请求。
> 界面依据：`docs/prototypes/pi-magpie-runtime.prototype.html`，SHA-256 `c520496590ef7575aa96b79775bc17b23905d0fc4cac8f40631f81dc6ea15ad9`（与 spec #98「UI 原型验收」一致，已入库）。
> Pi 草稿的入口：测试开关 `KANBAN_TEST_BOOT_DRAFT_CLI=pi`（启动演示草稿改用 Pi）。Pi 不在「＋」菜单（分阶段启用，#105 才切入口）；两条会话的场景经现有聊天 IPC 的隔离入口创建后从侧栏打开。

## 0. 结论一览

| # | 验收项（工单 #101） | 结论 | 证据 |
|---|---|---|---|
| 1 | 实际 Magpie 接线识别同机网关并使用其目录；聊天请求用所选完整 ID，禁止按斜杠或同名后缀猜测来源；缺必需能力信息时显示可定位的不可用原因 | **满足** | 发现流程 A 类 `gateway-discovery.test.ts` 14 条（gateway.json → 回退默认地址、`/api/hello` 校验、只连本机、不读 settings.json）；接线 `pi-model-catalog.test.ts` 11 条（六种来源状态、同后缀负例、刷新不换模型）；本机只读观测见 §6；整机用例 ①（请求 `model` = 所选完整 ID） |
| 2 | 两个会话各自保留模型选择；空闲切换后下一轮用新的完整 ID 请求；A 类与整机均核对发送时实际使用的模型 | **满足** | A 类 `pi-model-catalog.test.ts`（两会话独立、断开重选）、`ipc.session-model.test.ts` 8 条（落库 / 不落库）、`session-store.model.test.ts`（重开库文件选择仍在）、`session-lifecycle.model.test.ts` 3 条；整机用例 ④（网关记录 `[fake/model-c, anthropic/claude-sonnet-4-6]`，重启后选择原样恢复） |
| 3 | 网关没启动、目录为空、模型资料不足或所选模型被移除时给出对应原因；草稿保留；刷新和重连不自动选其他模型或代发消息；恢复或明确重选后可继续 | **满足** | 状态派生 `pi-model-status.test.ts` 11 条、组件 `PiModelPicker.test.tsx` 9 条、工作区集成 `ChatWorkspace.pi-model.test.tsx` 6 条、目录刷新 `model-catalog.refresh.test.ts` 4 条；整机用例 ②③（四种状态截图 + 重试恢复，草稿未发、模型未变） |
| 4 | 连到错误的本机服务、请求中断或网关不可用时给出明确失败；预置原生 Pi 凭据、配置与包记录后验证只向指定 Magpie 请求，不自动装包或回退 | **满足** | `E_GATEWAY_MISMATCH` / `E_GATEWAY_UNREACHABLE` 两种来源状态（A 类）；`pi-model-isolation.test.ts` 2 条（预置别家凭据 + 指向哨兵的 models 配置 + 项目包与扩展：网关不可用 / 模型被移除时请求只到指定网关，哨兵零请求、无新增包目录、配置字节不变）；既有 `pi-adapter.wiring.test.ts`（500 / 流中断不重试、不换 provider） |
| 5 | 原型同版入库（SHA-256 一致）；C 类截图核对输入区、选择器、草稿、失联、模型移除与重试状态；键盘可操作 | **满足** | 原型入库哈希核对（§5）；整机用例 ①–④ 的 9 张截图（§2、§5、§9）；键盘三键在用例 ① 与 A 类组件测试中验证（ArrowDown 打开聚焦首项、面板 Esc 回焦、chip Esc 关闭） |
| 6 | 真模型验证单独门控；使用 Codex 模型时按白名单顺序与明确来源解析完整目录 ID 并核对实际请求；全不匹配报错且零请求 | **解析器满足；真实模型未跑（按 TD05 单独门控，需用户授权）** | `codex-model-resolve.test.ts` 7 条（明确来源、按序、同后缀负例、路由组与资料不足排除、全不匹配报错）；用法写入 `docs/testing.md`「真实模型运行门禁（TD05，Pi + Magpie）」；本机只读观测：真实目录 + 白名单 `gpt-6-luna,gpt-5.6-luna` 解析为 `openai/gpt-6-luna`（§6，零请求） |

## 1. 环境

| 项 | 值 |
|---|---|
| 应用 | `@kanban/desktop` 0.1.0，`pnpm --filter @kanban/desktop build`（electron-vite，开发态 `out/`） |
| Electron | 44.10.2（内置 Node 24.22.2） |
| Pi SDK | `@earendil-works/pi-coding-agent` 1.7.0（Worker 内 `await import()`） |
| 网关环境 | `http://127.0.0.1:<随机端口>`（`KANBAN_TEST_GATEWAY_URL` = 发现流程的唯一候选）；`GET /api/hello` + `GET /v1/models` + `POST /v1/chat/completions`（SSE）；用例 ② 另用 `port` 选项在同一地址重启网关、用 `setCatalog` 原地换目录 |
| 运行方式 | `bash with-lock.sh e2e 3600 pnpm test:e2e:no-build pi-model-picker`（隐藏桌面，互斥锁内） |

## 2. 逐项结果（`pnpm test:e2e:no-build pi-model-picker`）

| 用例 | 覆盖 | 结果 | 关键证据 |
|---|---|---|---|
| ① 草稿 → 模型面板 → 手选后可发送 | AC2 / AC5 | PASS | 草稿刚打开 chip「选择模型」、无状态行、发送禁用；`ArrowDown` 打开面板且焦点在首个可用选项（`document.activeElement` 文本含 GPT-6 Luna）、面板内 `Esc` 关闭后焦点回到 chip；选项两行 = 名称 + 完整 ID；手选 Claude Sonnet 后可发送，网关记录的对话请求 `model` 恰为 `anthropic/claude-sonnet-4-6`（`pi-model-draft-ready.png`、`pi-model-draft-send.json`） |
| ② 网关未启动 → 目录为空 → 资料不足 → 重试恢复 | AC3 / AC5 | PASS | 三种状态行各一张截图：离线「无法连接 Magpie。请启动 Magpie 后重试。」+ 原始信息、空目录「Magpie 暂无可用模型。…」、资料不足列出 `fake/thin` 与缺项；全程输入框保留「还没发出去的草稿」、发送禁用；目录恢复后点重试：状态行消失、chip 仍是「选择模型」（没有替用户选模型）、网关零对话请求、侧栏「暂无会话」（草稿未发） |
| ③ 所选模型被移除 → 目录恢复后重试 | AC3 / AC5 | PASS | 选 GPT-6 Luna 后目录去掉它：chip「GPT-6 Luna（已移除）」、状态行「当前模型已从 Magpie 目录移除。…」、发送禁用、面板只剩 1 项（被移除项不列）、输入框保留；原模型恢复后重试：状态行消失、chip 仍是 GPT-6 Luna（未换成别的模型）、草稿未发（`pi-model-removed.png`） |
| ④ 两条会话独立 + 重启恢复 + 断开重选 | AC2 / AC3 | PASS | 会话甲（GPT-6 Luna）切到 Model C 后发送 → 请求 `fake/model-c`；会话乙仍是 Claude Sonnet，发送 → 请求 `anthropic/claude-sonnet-4-6`（网关记录按序恰为这两条）；退出 → 目录去掉 Model C → 重启：甲的 chip 标「（已移除）」并给出原因（选择原样恢复），乙仍是 Claude Sonnet；甲重选 Claude Sonnet →「恢复会话」→ 发送 → 请求 `anthropic/claude-sonnet-4-6`（`pi-model-restarted-removed.png`、`pi-model-sessions.json`） |

## 3. A 类证据（密封；真实 SDK + 测试网关）

| 文件 | 覆盖 | 规模 |
|---|---|---|
| `packages/cli-host/src/pi/gateway-discovery.test.ts` | 候选地址归一（只连本机）、发现顺序（gateway.json → 默认地址）、身份校验、两种来源状态、测试 env 唯一候选、只读 gateway.json 不读 settings.json | 14 条 |
| `packages/cli-host/src/pi/pi-model-catalog.test.ts` | 六种来源状态（未启动 / 错误服务 / 空目录 / 资料不足 / 移除 / 路由组）；同后缀负例；目录刷新不换模型；两会话独立；断开重选；真实发现路径接线；会话运行中网关不可用 → 回合以 PROTOCOL_DISCONNECT 明确失败、恢复后不重发 | 12 条 |
| `packages/cli-host/src/pi/pi-model-isolation.test.ts` | 预置系统 Pi 登录 / 配置 / 包记录：网关不可用、模型被移除时只向指定网关发请求，不回退、不装包、不执行项目扩展 | 2 条 |
| `packages/cli-host/src/pi/codex-model-resolve.test.ts` | TD05 解析器：明确来源、按序、同后缀负例、路由组与资料不足排除、全不匹配报错 | 7 条 |
| `packages/cli-host/src/pi/gateway-config.test.ts` | 目录 → 条目：可用 / 不可用（资料不足逐项 / 路由组）与原因 | 9 条（#99 的 10 条随行为更新为 9 条） |
| `apps/desktop/electron/main/db.session-model.test.ts` | v6 迁移：v5 库加列、存量行 NULL、幂等、新库直建 | 2 条 |
| `apps/desktop/electron/main/session-store.model.test.ts` | 读写 `model`、重开库文件选择仍在、`updateModel` | 2 条 |
| `apps/desktop/electron/main/ipc.session-model.test.ts` | `session:create` 落库回带、`session:setModel` 成功落库 / 失败不落库、断开 Pi 可重选、其它 CLI 断开仍拒、忙态拒绝 | 8 条 |
| `apps/desktop/electron/main/session-lifecycle.model.test.ts` | 创建随行落库；启动收养与取消归档把登记的模型传给 adopt | 3 条 |
| `apps/desktop/src/features/chat/pi-model-status.test.ts` | 来源状态派生：六种原因文案、禁发门控、chip 文案、面板可否打开 | 11 条 |
| `apps/desktop/src/features/chat/model-catalog.refresh.test.ts` | `refresh` 只刷新目录（强制重拉、在途去重、错误后重试）、`knownModel` | 4 条 |
| `apps/desktop/src/features/chat/components/PiModelPicker.test.tsx` | chip 形态与面板内容、不可用条目灰置、键盘三键、打不开的情形、状态行六种原因与「重试」 | 9 条 |
| `apps/desktop/src/features/chat/ChatWorkspace.pi-model.test.tsx` | 草稿不自动选模型、手选后首条带完整 ID；离线重试只刷新目录、草稿保留；已移除 → 重试恢复；恢复的会话原样显示模型；测试开关 | 6 条 |

变异核对（临时改动后断言转红、已还原）：放宽 `/api/hello` 的身份判定 → 发现测试 3 条转红；去掉 `session:setModel` 的落库与 Pi 断开态放行 → IPC 测试 2 条转红。

## 4. 四门禁（worktree 根目录）

| 门禁 | 命令 | 结果 |
|---|---|---|
| 门禁契约 | `pnpm check:gates` | PASS（C 类 31 spec / 90 用例与 `docs/testing.md` 一致） |
| 严格 lint | `pnpm lint:strict` | 0 warning / 0 error |
| 类型 | `pnpm typecheck` | 通过 |
| 密封测试 | `pnpm test` | 通过（各切片提交的 pre-commit 各跑一轮全绿） |

### 相关整机回归（与本票改动有交集的既有 spec，同一构建产物）

`pnpm test:e2e:no-build pi-session model-combobox model-switch session-lifecycle lifecycle.spec resume-banner error-cards fake-chat slash-menu overlay-close session-title projects`：**34 过**（4.4 分钟）——`error-cards` 2、`fake-chat` 3、`lifecycle` 4、`model-combobox` 4、`model-switch` 2、`overlay-close` 1、`pi-session` 3、`projects` 2、`resume-banner` 2、`session-lifecycle` 5、`session-title` 4、`slash-menu` 2；无超时、无强杀。旧 CLI 的 combobox 路径行为未变；`pi-session` ③「首条发送时网关不可用」仍以「不可达」原因被拒（错误码由 `E_INTERNAL` 变为可区分的 `E_GATEWAY_UNREACHABLE`）。

## 5. 原型对照（帧 → 截图）

| 原型帧 | 截图 | 对应关系 |
|---|---|---|
| F1 草稿（chip「选择模型 ▾」、无状态行、发送禁用） | `pi-model-draft-new.png` | 输入框在上、动作行在下；已输入文字但未选模型 → 发送禁用；chip 在动作行左侧（权限 chip 之右，沿用应用现有布局：原型没画权限 chip，裁决 A 保留） |
| F2 选模型（面板浮在 chip 上方，名称 + 完整 ID，首项聚焦） | `pi-model-panel-open.png` | `ArrowDown` 打开；面板 `aria-label="Magpie 模型"`，选项两行；不可用条目灰置并显示原因（原型未画，D-05 第 7–8 条；整机目录未含不可用条目，见 A 类组件测试） |
| F3 可发送 | `pi-model-draft-ready.png` | 手选后 chip 显示名称，发送可用 |
| F9 网关未启动 | `pi-model-offline.png` | 状态行「无法连接 Magpie。请启动 Magpie 后重试。」+ 原始信息 +「重试」；chip 保留「选择模型」；面板不展开；输入框保留已输入文本 |
| F10 目录为空 | `pi-model-empty-catalog.png` | 「Magpie 暂无可用模型。请在 Magpie 配好模型后重试。」+「重试」 |
| O 模型资料不足（原型未画） | `pi-model-insufficient-metadata.png` | 同一状态行位置：「…fake/thin（上下文窗口未知；最大输出未知；不支持工具调用）」 |
| F11 当前模型被移除 | `pi-model-removed.png` | chip「GPT-6 Luna（已移除） ▾」；「当前模型已从 Magpie 目录移除。请选择另一个模型，或恢复原模型后重试。」+「重试」；面板可开但被移除项不列；发送禁用 |
| F12 重试后恢复 | `pi-model-retry-recovered.png`、用例 ③ 断言 | 状态行消失、模型未变、输入框内容保留、草稿未发 |
| 重启后所选已移除（原型未画） | `pi-model-restarted-removed.png` | 断开会话：chip 用完整 ID 标「（已移除）」+ 状态行；重选后可「恢复会话」 |

键盘（原型 §6）：chip 上 `ArrowDown` 打开并把焦点移到首个可用选项；面板内 `Esc` 关闭并把焦点还给 chip；chip 上 `Esc` 关闭面板、焦点不动——整机用例 ① 覆盖前两条，A 类组件测试覆盖全部三条。字面措辞沿原型三种（离线 / 空目录 / 已移除），资料不足 / 错误服务 / 路由组按同一风格补齐。

## 6. 本机只读观测（真实网关结构核对；零费用）

为核实响应结构，对真实 Magpie 只做了只读请求（未读 `settings.json`，未发任何推理请求）：

| 观测 | 结果 |
|---|---|
| `<配置目录>/gateway.json` | 键：`addr, pid, serves, version, started, host`；`addr` = `127.0.0.1:3425` |
| `GET /api/hello` | 200 `{"name":"magpie","version":"0.1.4572"}` |
| `GET /v1/models` | 200；顶层键 `data, first_id, has_more, last_id, object`；15 条；`context_window` / `max_output_tokens` / `tool_call` / `display_name` / `owned_by` / `reasoning` 15/15，`modalities` 13/15，`pricing` 9/15；路由组 2 条（`group/…`） |
| 本票发现代码走真实配置目录（`discoverGateway`，只发 hello） | `{"ok":true,"source":"gateway-json","baseUrl":"http://127.0.0.1:3425"}` |
| 本票目录映射作用于真实目录（只发 `/v1/models`） | 15 条 → 13 可用 + 2 路由组（列为不可用，原因「路由组：无法核对最终模型」） |
| TD05 解析器作用于真实目录 | 白名单 `gpt-6-luna,gpt-5.6-luna`（来源 `openai`）→ `openai/gpt-6-luna` |

## 7. 已知限制

- **真实模型未跑**：AC6 的「核对实际请求」只以测试网关与合成目录验证；真实运行门禁的用法见 `docs/testing.md`。
- **Pi 草稿的入口是测试开关**：「＋」菜单仍不出现 Pi（#105 切换入口）；整机用例用 `KANBAN_TEST_BOOT_DRAFT_CLI=pi` 打开 Pi 草稿。
- **重启后已移除模型用完整 ID 显示**：显示名只在进程内记忆，重启后目录里已没有该模型时 chip 显示「<完整 ID>（已移除）」（用例 ④）。
- **目录不做自动轮询**：所选模型在会话运行中被移除且未刷新目录时，发送仍按原完整 ID 发出，由网关回 404，回合以明确失败结束；刷新入口是「重试」、打开面板与重连。
- **打包产物上的走查未做**：本记录只覆盖开发态构建（打包冒烟沿用 #99 的 `pi-packaged` gated spec，#105 / #106 做打包产物上的最终验收）。

## 8. 复现步骤

```bash
# 1) 构建（不弹窗口，不必套启动器）
pnpm --filter @kanban/desktop build
# 2) 整机用例（隐藏桌面 + 互斥锁；写回归档目录加 KANBAN_UPDATE_SCREENSHOTS=1）
bash /c/project2/kanban-notes-98/bin/with-lock.sh e2e 3600 pnpm test:e2e:no-build pi-model-picker
# 3) A 类
pnpm --filter @kanban/cli-host exec vitest run src/pi
pnpm --filter @kanban/desktop test
```

## 9. 证据文件

| 文件 | 内容 |
|---|---|
| `pi-model-draft-new.png` / `pi-model-panel-open.png` / `pi-model-draft-ready.png` / `pi-model-draft-send.json` | 原型 F1 草稿未选模型（发送禁用）→ F2 面板打开且首项聚焦 → F3 手选后可发送；首条请求的 `model` = 所选完整 ID |
| `pi-model-offline.png` / `pi-model-empty-catalog.png` / `pi-model-insufficient-metadata.png` / `pi-model-states.json` | 离线 / 空目录 / 资料不足三种状态行（输入框保留已输入文本、发送禁用）与重试恢复 |
| `pi-model-retry-recovered.png` | 重试后恢复：状态行消失、模型未变、草稿未发 |
| `pi-model-removed.png` | 所选模型被移除：chip「（已移除）」、原因行、禁发、面板不列该模型 |
| `pi-model-restarted-removed.png` / `pi-model-sessions.json` | 重启后选择原样恢复（已移除的标「（已移除）」）；两条会话各自的请求 `model` 序列 |

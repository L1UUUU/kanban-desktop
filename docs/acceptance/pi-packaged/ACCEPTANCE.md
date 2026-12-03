# Pi 运行时打包冒烟验收（#99 / spec #98 TD01）

> 日期：2026-12-02 · 验收人：#99 实施子代理 · 依据：spec #98 的 US06 / US08 / US13、ID01 / ID02 / ID03 / ID05、TD01 / TD02，以及工单 #99 的六条验收项
> 被测对象：electron-builder `pack:dir` 产物 `apps/desktop/dist/win-unpacked/Kanban Desktop.exe`（`isPackaged: true`），**不是** electron-vite 的 `out/` 构建产物——开发态能加载不算打包证据（TD01）。
> 驱动：gated Playwright spec `apps/desktop/e2e/pi-packaged.spec.ts`（5 用例；未设 `KANBAN_PACKAGED_EXE` 时整文件 skip），真 UI 操作 + preload→main→worker IPC 断言。
> 模型来源：测试进程内启动的**可控本机测试网关**（`@kanban/cli-host/testing`，随机端口、只听 127.0.0.1，Magpie 协议子集）。全程未请求真实模型，也未对真实 Magpie 的推理端点发任何请求。
> 本报告只声称 Pi 冒烟的结论；不声称残留扫描已撤下（#105），不声称普通新建入口已切换（本票「＋」菜单里没有 Pi）。

## 0. 结论一览

| # | 验收项（工单 #99） | 结论 | 证据 |
|---|---|---|---|
| 1 | 在实际 Windows 打包产物的 Electron Worker 中加载锁定版本的 Pi SDK，走现有聊天 IPC 和事件通道；普通新建入口仍按分阶段启用运行 | **PASS** | 用例 1–5：SDK 在打包产物的 utilityProcess Worker 内动态加载并上报版本（`pi-sdk-load.json`）；会话经 `session:create cli="pi"` 创建、事件经 `chat:event` 到达时间线；「＋」菜单不含 Pi（`NEW_MENU_CLIS` 密封测试） |
| 2 | 隔离入口发送消息，测试网关的确定性流式增量最终在现有时间线显示完整回复；真实 Pi SDK，不用假 Adapter | **PASS** | 用例 2：时间线出现完整回复，网关恰 1 次对话请求且 `model` = 所选完整 ID（`pi-streamed-reply.json` / `.png`） |
| 3 | 同一打包产物、网关驱动一次可观测工具调用：批准后才执行、拒绝后无副作用 | **PASS** | 用例 3：`write` 工具批准前文件不存在 → 允许一次后存在且内容正确；再拒绝后文件不存在、工具卡「已拒绝」（`pi-tool-approval.json`、`pi-approval-card.png`、`pi-tool-denied.png`） |
| 4 | 取消正在运行的测试命令，回合有明确终态；退出 Worker 或应用后，该命令及子进程已收尾 | **PASS** | 用例 4：取消 → `[turn_interrupted, session_status interrupted]`、工具卡「已中断」、命令树消失；命令在跑时退出应用 → 进程归零、命名 Job 销毁。用例 5：Worker 被硬杀 → 其命令及子进程收尾而应用仍存活（`pi-cancel-and-cleanup.json`、`pi-worker-kill-cleanup.json`、`pi-cancel-interrupted.png`） |
| 5 | 输出打包版本、网关环境与结果作为 C 类证据；只请求本机测试网关 | **PASS** | 本文 §1、§4 与同目录 5 份 JSON（由 spec 经 `acceptance-artifacts.ts` 写出） |
| 6 | 已确认的 ADR 0005 随切片入库，记录沿用隔离 Worker 的决定 | **PASS** | `docs/adr/0005-kanban-owned-runtime.md`（决定正文原样入库）+「实施记录」小节 |

打包产物**能加载 Pi**，工具冒烟**通过**。按 AC5 的约定，这只是允许后续票继续的前提；入口是否转默认由 #105 决定。

## 1. 打包环境（验收项 5）

| 项 | 值 |
|---|---|
| 应用 | `@kanban/desktop` 0.1.0，`pnpm --filter @kanban/desktop pack:dir`（未签名、默认 Electron 图标） |
| Electron | 44.10.2（Chromium 152.0.7977.169，内置 Node 24.22.2）；`apps/desktop/package.json` 精确锁定（修复 `5dbb534` 之后失效的打包入口） |
| electron-builder | 26.18.0 |
| electron-vite | 6.0.0 |
| Pi SDK | `@earendil-works/pi-coding-agent` **1.7.0**（`packages/cli-host/package.json` 运行时依赖，精确版本） |
| 加载形态 | utilityProcess Worker 内 `await import("@earendil-works/pi-coding-agent")`；SDK 以**外置 ESM** 形态位于 `app.asar` 的 `node_modules`（见 §2） |
| 网关环境 | `http://127.0.0.1:<随机端口>`；协议：`GET /api/hello`、`GET /v1/models`、`GET /v1/models/{id}`、`POST /v1/chat/completions`（SSE 流式，含 tool_calls）；应用 key `magpie-kanban-desktop`，Pi provider 名 `magpie`，`api: openai-completions`；经 launch env `KANBAN_TEST_GATEWAY_URL` 交给 Worker |
| 机器 | Windows 10.0.26200（开发机） |

## 2. 加载形态的选定（D-03：用事实选路线）

探针（用例 1 的前身）在打包产物的 Worker 内 `await import()` 锁定版本的 SDK 并经日志通道上报版本号，结果：`Pi SDK 已加载：@earendil-works/pi-coding-agent@1.7.0（加载方式：Worker 内动态 import；Node 24.22.2）`（`pi-sdk-load.json`，日志 kind `pi-runtime`，source `worker`）。

选定路线 = **外置 + 运行时 `import()`**，理由：

- Pi SDK 是纯 ESM 包（`exports` 只有 `import` 条件），CJS 形态的 Worker 只能动态 `import()`；静态 `import` 会被编译成 `require()`，启动即抛 `ERR_PACKAGE_PATH_NOT_EXPORTED`（`packages/cli-host/src/pi/load-sdk.test.ts` 有回归测试守住）。
- 不打进 bundle：Pi 依赖树（约 120 个包）里的 wasm / 原生 / 运行时加载器依赖 `__dirname` 相对路径，打平会静默失效；外置形态下 Electron 44.10.2 从 `app.asar` 加载 ESM 已实证可行。
- 依赖声明在 `packages/cli-host/package.json`（源码的 importer）。electron-vite 不手抄名单：`apps/desktop/electron.vite.config.ts` 从各 workspace 包的 `dependencies` 派生，按已安装包的 `exports` 条件判定「只能以 ESM 加载」的才外置（`zod` 这类同时具备 `require` 条件的包照旧打进 bundle，既有行为不变）；electron-builder 沿生产依赖树把 Pi 的全部传递依赖收进 `app.asar`（§3 清单核对）。

## 3. 打包清单（`app.asar` 实测，只读 `@electron/asar listPackage`）

| 项 | 值 |
|---|---|
| `resources/app.asar` | 121,633,636 字节（116.0 MB）；引入 Pi 前约 19.9 MB——增量来自 Pi 依赖树里的各家 provider SDK（`openai`、`@anthropic-ai/sdk`、`@google/genai`、`@aws-sdk/*` 等） |
| 条目 | 14,535 条，其中 `node_modules` 14,521 条、顶层包 129 个 |
| `@earendil-works/pi-coding-agent` | 969 个文件入包，含 `dist/index.js`（ESM 入口） |
| 关键传递依赖（均在包内） | `@earendil-works/pi-{ai,agent-core,tui,mcp,codemode,schema,telemetry}`、`openai`、`@anthropic-ai/sdk`、`@google/genai`、`@aws-sdk/client-bedrock-runtime`、`jiti`、`undici` |
| `out/main/` | `index.js`、`cli-host-worker.js`、共享 chunk；Worker chunk 内保持为运行时 `import("@earendil-works/pi-coding-agent")`（未被打平） |

原生 / WASM 资产的实际落点（`electron-builder.yml` 的 `asarUnpack`）——`resources/app.asar.unpacked/node_modules/`：

| 资产 | 落点 | 本次冒烟是否加载 |
|---|---|---|
| pi-tui 原生模块（N-API） | `@earendil-works/pi-tui/native/win32/prebuilds/win32-x64/win32-platform.node`（另有 win32-arm64 与 darwin / linux 预编译一并随包） | 否（控制台输入 / 剪贴板用，文本会话不触碰；SDK 惰性加载且失败兜底） |
| quickjs wasm（codemode 用） | `quickjs-wasi/quickjs.wasm` | 否（codemode 扩展未启用） |
| photon wasm（图片转换用） | `@silvia-odwyer/photon-node/photon_rs_bg.wasm` | 否（本 spec 不启用图片输入，P7） |

解包目录共 364 个文件（`@earendil-works/pi-tui`、`@silvia-odwyer/photon-node`、`quickjs-wasi`、`node-pty`）。三者都在 asar 之外可加载；本次文本冒烟不需要它们，这一点如实记录，不作为「已加载」的证据。

## 4. 逐项结果（`pnpm test:e2e:no-build pi-packaged`，`KANBAN_PACKAGED_EXE` 指向 pack:dir 产物）

| 用例 | 覆盖 | 结果 | 关键证据 |
|---|---|---|---|
| 1 Worker 内加载 Pi SDK 并上报版本；目录来自网关 | AC1 / AC5 | PASS（1.8s） | `models:list cli=pi` 返回网关目录条目；日志 `pi-runtime` 条目带 `@earendil-works/pi-coding-agent@1.7.0`；网关收到 1 次 `GET /v1/models` |
| 2 隔离入口发送消息 → 完整流式回复 | AC2 | PASS（3.8s） | 时间线出现 `你好，这是来自测试网关的流式回复。`；wire 级终态 `[turn_completed, session_status idle]`；网关恰 1 次对话请求，`model = fake/model-a`，`Authorization: Bearer magpie-kanban-desktop` |
| 3 工具调用：批准前不存在 → 批准后存在；拒绝后不存在 | AC3 | PASS（3.4s） | 卡片出现时文件不存在；「允许一次」后文件存在、内容 `kanban pi smoke`、工具卡「完成」；第二张卡「拒绝」后文件不存在、工具卡「已拒绝」 |
| 4 取消长跑命令；退出应用后收尾 | AC4 | PASS（17.4s） | 命令在跑时：`bash` 及其子进程共 4 个 pid 全在我方命名 Job `kanban-clihost-<main pid>` 内，`LimitFlags = 0x2000`（KILL_ON_JOB_CLOSE）；点「停止输出」→ `— 本轮已取消，会话保留，可继续发消息 —`、工具卡「已中断」、wire 终态 `[turn_interrupted, session_status interrupted]`、CIM 里命令进程归零；命令再次在跑时 `app.close()` → 进程归零、命名 Job 销毁 |
| 5 Worker 被硬杀后其命令及子进程收尾 | AC4（「退出 Worker」的异常形态） | PASS（8.9s） | `taskkill /F` Worker（不带 /T）→ Main 观察到意外退出、按名终止其 Job 残留成员 → 命令进程归零，而应用进程仍在运行（收尾不是宿主死亡带来的）；随后 `app.exit(0)` → 命名 Job 随 guard 关句柄销毁 |

用例 4/5 的进程断言用 CIM 全量快照（命令行含唯一 marker）+ 我方命名 Job 查询（`LimitFlags` 与成员 pid），不是只数进程消失——开发机环境自身的 job 会掩盖归零，见 `docs/acceptance/stage4/job-object-kill-evidence.md`。

A 类补充证据（`packages/cli-host/src/pi/pi-adapter.wiring.test.ts`，真实 SDK + 进程内网关，15 用例）：一次 prompt 恰一次对话请求；死代理与各家假 key 下 SDK 发出的全部 fetch 只到指定网关；网关 500 与流中断均不重试、不换 provider；批准 / 拒绝 / 迟到回复；取消与等待审批时取消；预置 Pi 登录 / 配置 / 项目扩展 / 包安装的夹具不改变模型去向（哨兵零请求、文件字节不变）。人工变异 9 条（丢增量、开自动重试、拒绝不记 blocked、失败按完成收口、信任项目并加载扩展、拦截点 abort 不 settle、取消不调 abort、拦截点不询问直接放行等）逐条注入后对应用例变红，还原后恢复绿。

## 5. 四门禁（worktree 根目录）

| 门禁 | 命令 | 结果 |
|---|---|---|
| 门禁契约 | `pnpm check:gates` | PASS（B 类 13 文件；C 类 29 spec / 83 用例与本文档一致） |
| 严格 lint | `pnpm lint:strict` | 0 warning / 0 error |
| 类型 | `pnpm typecheck` | 通过 |
| 密封测试 | `pnpm test` | 1734 passed / 97 skipped（基线 1667 / 97；新增全部为 Pi 运行时、测试网关与 Worker 退出收尾的密封测试） |

## 6. 已知限制与范围外发现

- **Worker 失联后应用的常规退出会卡住**（范围外，归 #100 的失联处理）：Worker 被硬杀后，Main 仍会向已死进程 `postMessage`，这些命令的 Promise 永不结算，常规退出序列（先 interrupt 再 dispose）因此挂起。用例 5 的收尾用 `app.exit(0)` 绕开；UI 的失联状态、登记守卫、首条消息回执等均不在本票。
- **`app.asar` 增至 116 MB**：Pi 依赖树带入了全部 provider SDK（AWS / Google / OpenAI / Anthropic）。功能上无害，安装包体积约 5 倍；后续可在 electron-builder `files` 排除未用 provider 或等待 Pi 拆包。
- **Playwright 的 `app.process().pid` 不是 Electron Main 的 pid**（本机实测：打包 exe 由 Playwright 经启动器拉起，`app.process().pid` 是启动器；Main 的真实 pid 要用 `app.evaluate(() => process.pid)`）。按 `app.process().pid` 去强杀宿主或拼 Job 名（`kanban-clihost-<main pid>`）会得到空转的断言与残留的应用实例。本 spec 的两个进程收尾用例统一经 `electronMainPid(app)` 取值；`lifecycle.spec.ts` 等既有 spec 只按 marker 数进程，不受影响。
- **图片 / codemode / 原生模块未在打包环境验证**：三处资产已解包到可加载位置，但本 spec 不启用图片输入（P7）、不启用 codemode，未实证其加载。
- `apps/desktop/scripts/packaged-smoke.cjs` 已随 #107 退役（#110）；打包验收走 gated spec（`pi-packaged.spec.ts` / `pi-packaged-switch.spec.ts`）。

## 7. 复现步骤

```bash
# 1) 打包（出网去代理变量；Electron 发行包与 electron-builder 二进制走 npmmirror；放在 e2e 互斥锁里）
G="env -u HTTPS_PROXY -u HTTP_PROXY -u ALL_PROXY -u https_proxy -u http_proxy -u all_proxy \
   ELECTRON_MIRROR=https://npmmirror.com/mirrors/electron/ \
   ELECTRON_BUILDER_BINARIES_MIRROR=https://npmmirror.com/mirrors/electron-builder-binaries/"
bash /c/project2/kanban-notes-98/bin/with-lock.sh e2e 3600 $G pnpm --filter @kanban/desktop pack:dir
# 2) 打包冒烟（写回归档目录加 KANBAN_UPDATE_SCREENSHOTS=1）
KANBAN_PACKAGED_EXE="$PWD/apps/desktop/dist/win-unpacked/Kanban Desktop.exe" pnpm test:e2e:no-build pi-packaged
# 3) 未设 KANBAN_PACKAGED_EXE 时：5 skipped
```

## 8. 证据文件

| 文件 | 内容 |
|---|---|
| `pi-sdk-load.json` | 应用 / Electron / Node / electron-builder 版本、Pi SDK 版本与加载形态、`pi-runtime` 日志条目、网关请求清单 |
| `pi-streamed-reply.json` / `.png` | 流式回复：文本、对话请求次数、事件序列 |
| `pi-tool-approval.json` / `pi-approval-card.png` / `pi-tool-denied.png` | 批准前 / 批准后 / 拒绝后的文件存在性与界面态 |
| `pi-cancel-and-cleanup.json` / `pi-cancel-interrupted.png` | 命令在跑时的 Job 成员与 LimitFlags、取消后的事件终态、应用退出后进程与 Job 状态 |
| `pi-worker-kill-cleanup.json` | Worker 硬杀后的进程收尾与 Job 销毁 |

# 应用退出挂起取证记录（#109）

> 日期：2026-12-03 · 阶段：**取证阶段，产品代码零改动** · 被测对象：集成分支 `spec-98` @ `5c858a2` 的 electron-vite 构建产物（Electron 44.10.2 / Node 24.22.2 / Windows 11 build 26200），整机 e2e 形态（Playwright 1.64.1，隐藏桌面）
> 起因：整机 e2e 的 `app.close()` 偶发挂到用例超时。#109 原文的假设是「作业守卫子进程句柄让主进程事件循环不空」。
> 本文只写已经拿到的证据和由此能下的结论。尚未取到的证据与推断分开写（§5、§6）。

## 0. 结论

| 问题 | 结论 | 证据 |
|---|---|---|
| 挂起能否复现 | 能，且与机器负载强相关 | 空载 0/30；12 个 CPU 进程 1/30；3 路全量 vitest 5/30（§2） |
| 守卫子进程句柄是不是原因 | **不是**。移除守卫句柄与 stderr 管道的引用之后，挂起没有减少（对照 4/15，实验 7/15） | §3，干预逐轮核实生效 |
| 应用自己的退出序列有没有卡住 | 没有。重负载下 60 轮全部在 `app.quit()` 之前写出「退出序列完成」（6–45 ms） | §4.1 |
| 真正的根因 | **未定**，取证进行中 | §4 事实、§5 假设、§6 计划 |

据此，`attachJobGuard()` 与 Job 守护逻辑不动，ADR 0001 的保护语义原样保留。本记录不声称问题已修复。

## 1. 取证方法

临时 Playwright 探针（不入库），每轮：

1. 隔离 userData 启动应用（`KANBAN_DISABLE_CLAUDE=1`、`KANBAN_DISABLE_OPENCODE=1`，走 Fake 会话）；
2. 注册项目，建一个 Fake 会话并发一条消息，等状态回到「空闲」；
3. 调 `app.close()` 并计时。超过 15 s 记为挂起，强杀 Electron 主进程 pid（`app.evaluate(() => process.pid)` 取真身，不用 `app.process().pid`）。

每轮记录：关闭耗时、关闭前 `process.getActiveResourcesInfo()`、主进程日志里的「退出序列完成」行、超时后强杀前的 CIM 进程快照（主进程及其后代、守卫）。全部运行经隐藏桌面启动器。

三种负载：

- **空载**：不额外加负载。
- **12 个 CPU 进程**：12 个单线程忙循环（`pbkdf2Sync`），机器 20 个逻辑核。
- **3 路 vitest**：3 个循环各自不停跑全量 `pnpm --filter @kanban/cli-host test`（约 13 个 worker × 3，另加大量进程派生），CPU 打满。该负载会拖慢同机所有任务，复现时应独占机器。

## 2. 修改前基线

| 负载 | 轮数 | 挂起（>15 s） | 未挂起轮的关闭耗时 p50 / 最小 / 最大 | 未挂起轮里 >2 s 的 | 其中落在 9.9–11.8 s | 证据 |
|---|---|---|---|---|---|---|
| 空载 | 30 | 0 | 202 ms / 117 ms / 2618 ms | 1 | 0 | [qhp-step1-idle.json](evidence/qhp-step1-idle.json) |
| 12 个 CPU 进程 | 30 | 1 | 149 ms / 123 ms / 12923 ms | 3 | 0 | [qhp-step1-load12.json](evidence/qhp-step1-load12.json) |
| 3 路 vitest | 30 | 5 | 4926 ms / 244 ms / 11846 ms | 18 | 11 | [qhp-step1-vitest3.json](evidence/qhp-step1-vitest3.json) |

三点观察：

- 挂起率随负载上升：0/30 → 1/30 → 5/30。
- 重负载下即使不挂起，关闭耗时也明显分档：一部分轮次 0.2–6 s，另一部分集中在 9.9–11.8 s（§4.4）。
- 空载 30 轮里也有 1 轮 2.6 s，说明这条慢路径平时就走，只是负载下被放大。

## 3. 对照实验：守卫句柄是不是原因

设计：负载仍是 3 路 vitest，30 轮交替。奇数轮为对照组，不做任何干预。偶数轮为实验组，在 `app.close()` 之前于主进程执行上下文里找到守卫的 `ChildProcess`（`process._getActiveHandles()` 里 `spawnargs` 含 `kanban-job-guard.ps1` 的那个），执行 `unref()`、`stderr.removeAllListeners()`、`stderr.destroy()`。产品代码未改。

| 组别 | 轮数 | 挂起 | 未挂起轮关闭耗时 p50 / 范围 | 落在 10.4–11.4 s 的轮数 |
|---|---|---|---|---|
| 对照（不干预） | 15 | 4 | 10476 ms / 727–11424 ms | 6 |
| 实验（`unref()` + 关 stderr 管道） | 15 | 7 | 10653 ms / 190–11040 ms | 4 |

**干预逐轮核实生效**（否定假设的关键证据，[qhp-step2-ab-vitest3.json](evidence/qhp-step2-ab-vitest3.json) 每个实验轮都有记录）：

- 15 个实验轮全部 `matched=1`、`unrefed=true`、`stderrDestroyed=true`；
- 干预前 `process.getActiveResourcesInfo()` 为 `[PipeWrap, PipeWrap, ProcessWrap, PipeWrap]`，干预后 15 轮全部变为 `[PipeWrap, PipeWrap, PipeWrap]`——守卫的进程句柄已经不再被引用，Node 事件循环里只剩 Electron 自身的 3 个管道；
- 即使如此，实验组仍有 7/15 挂起，对照组 4/15。样本量 15 对 15，两组差异没有统计意义，方向也与假设相反。

结论：**假设被否定**。「守卫子进程句柄让事件循环不空」不是 `app.quit()` 之后主进程不退出的原因。

实验的边界：干预只去掉守卫句柄与 stderr 管道的引用，守卫进程本身仍然活着（它等主进程死亡才退）。因此本实验只否定 #109 所述的假设，不涉及「某个子孙进程仍在存活」这一类机制（见 §5 H2）。

## 4. 挂起现场的其它事实

### 4.1 应用退出序列已完成

重负载两组共 60 轮（vitest3 基线 30 + A/B 30），每轮主进程日志都有「退出序列完成：settled=true … elapsed=6–45 ms」，且都写在 `app.quit()` 之前。关闭前的活跃资源画像 60 轮完全相同：`[PipeWrap, PipeWrap, ProcessWrap, PipeWrap]`（`ProcessWrap` 即守卫）。挂起与不挂起的轮次在这一点上没有差别。

### 4.2 挂起时最后还活着的进程因轮次而异

17 个挂起轮里 16 个在强杀前留了 CIM 快照（另 1 个在 12 CPU 进程组，当时探针还没加快照）：

| 挂起 15 s 时的存活者 | 轮数 | 哪些轮 |
|---|---|---|
| 主进程在，GPU 进程仍在（其中 1 轮另有 2 个 utility） | 4 | vitest3 #14、#20；A/B #9、#20 |
| 主进程在，renderer + 2 个 utility 仍在，GPU 已退出 | 5 | A/B #21–#24、#27 |
| 主进程在，只剩守卫（GPU / renderer / utility 都已退出） | 2 | vitest3 #24；A/B #10 |
| 主进程在，剩 1 个 utility | 1 | A/B #30 |
| 快照时主进程已不在进程表，utility / renderer 残留 | 3 | vitest3 #25；A/B #26、#28 |
| 快照时主进程与其全部子进程都已不在进程表 | 1 | vitest3 #21 |

快照在 15 s 超时之后 1–3 s 拍下。三点保留：

- 后两行共 4 轮，15 s 整点按 `process.kill(pid, 0)` 主进程与守卫都还活着，快照时都已不在：主进程是在 15 s 之后才退出的慢路径，不是无限挂起。
- 存活口径不完全一致。A/B #21–#24 这 4 轮里，15 s 整点 `process.kill(pid, 0)` 判主进程已终止，而 1–3 s 之后的 CIM 快照仍列出主进程 pid 及其 renderer、utility。主进程究竟何时终止，要靠时间线取证（§6）才能说清。
- 「主进程在，GPU 仍在」只占 4/16。flaky 台账原先写的「挂起时主进程存活、gpu / renderer / utility 子进程已退」只对应其中 2 轮，不是固定画像，已更正。

### 4.3 守卫与主进程同进同出

主进程在进程表的 12 个快照里守卫全部存活，主进程已不在的 4 个快照里守卫也不在。这与守卫脚本一致（`WaitForSingleObject($target, -1)`，只在主进程死亡后退出），说明守卫紧随主进程退出，没有独立地拖后。

### 4.4 重负载下的「约 10 秒」档位

3 路 vitest 下未挂起的轮次，关闭耗时集中在 9.9–11.8 s：vitest3 基线 25 轮里 11 轮，A/B 两组未挂起的 19 轮里 10 轮。空载是 0.1–0.3 s。这个量级像某个固定的等待或超时，卡在哪一步尚未取证。

### 4.5 Playwright 侧 `app.close()` 的返回条件（代码阅读，playwright-core 1.64.1）

以下是从 `playwright-core/lib/coreBundle.js` 读到的实现事实，尚未用动态证据对应到具体轮次：

- Windows 上 `_electron.launch` 以 `shell: true` 启动，命令行是加了引号的 `electron.exe` 与参数，Node 实际拉起的是 `cmd.exe /d /s /c "…"`。所以 `app.process().pid` 是 cmd.exe 的 pid，Electron 主进程是它的子进程。
- `launchProcess` 监听的是这个 cmd.exe 的 `close` 事件，再发出 `ElectronApplication` 的 `close`。Node 的 `close` 事件要求进程已退出**且** stdio 管道全部关闭（Electron 启动的 stdio 是 `["ignore", "pipe", "pipe", "pipe", "pipe"]`）。
- 关闭流程是：在主进程求值 `app.quit()` → 关闭到主进程调试端口的连接 → 等上面的 `close` 事件。启动时另有 `Waiting for the debugger to disconnect...` 一行的监听，出现即关闭调试连接。

## 5. 假设（推断，均未验证）

- **H1**：Electron 退出阶段在等某个子进程退出，负载下子进程退出变慢，于是出现约 10 s 的档位与超过 15 s 的挂起。等的是哪个子进程因轮次而异（§4.2）。
- **H2**：`app.close()` 等的是 cmd.exe 的 `close` 事件，要求 stdio 管道写端全部关闭。任何继承了管道写端的子孙进程（例如 Node `spawn` 出来的守卫）在主进程退出后多活一会儿，都会推迟这个事件。§4.5 是代码事实；「挂起轮里是否有进程长期持有管道」没有验证。
- **H3**：退出阶段应用 JS 主线程被原生回收阻塞，而不是 Node 事件循环不空。需要主进程心跳来证实或排除。
- **已否定**：守卫子进程句柄让 Node 事件循环不空（§3）。

## 6. 下一步取证计划

时间线探针（待排期，重负载会拖慢同机任务，需要独占窗口）：

1. 0.25–0.5 s 粒度记录：`app.close()` 时刻 → 主进程内 `before-quit` / `will-quit` / `quit` 事件时刻 → renderer、utility(network)、utility(node)、GPU、守卫各自消失的时刻 → 主进程退出 → cmd.exe 退出 → `close()` 返回。
2. 主进程内 100 ms 心跳，看 JS 主线程何时停止运转，以及 Chromium 视角下还剩哪些子进程。
3. 逐轮标注挂起轮次的最后存活者属于 §4.2 的哪一类。
4. 对应 §4.5，确认 `close()` 在等哪个 pid、主进程的父进程链。

## 7. 证据文件

| 文件 | 内容 |
|---|---|
| [qhp-step1-idle.json](evidence/qhp-step1-idle.json) | 空载 30 轮逐轮结果 |
| [qhp-step1-load12.json](evidence/qhp-step1-load12.json) | 12 个 CPU 进程 30 轮逐轮结果 |
| [qhp-step1-vitest3.json](evidence/qhp-step1-vitest3.json) | 3 路 vitest 30 轮逐轮结果，含关闭前活跃资源、「退出序列完成」日志行、挂起轮 CIM 快照 |
| [qhp-step2-ab-vitest3.json](evidence/qhp-step2-ab-vitest3.json) | A/B 30 轮逐轮结果，含每个实验轮的干预生效记录 |

归档时只做了脱敏：本机用户临时目录路径替换为 `%TEMP%`，数字与其它内容与运行输出一致。原始未脱敏副本留在运行机器的 `test-results/`。

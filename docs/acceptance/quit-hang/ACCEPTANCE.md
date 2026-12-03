# 应用退出挂起取证记录（#109）

> 日期：2026-12-03 · 阶段：**取证阶段，产品代码零改动** · 被测对象：集成分支 `spec-98` 的 electron-vite 构建产物（Electron 44.10.2 / Node 24.22.2 / Chromium 152.0.7977.169 / Windows 11 build 26200；§2–§4、§8–§9 在 `5c858a2`，§10–§11 在 `290fa49` 重建产物上取证——**含 #100 的 Worker 失联处理**），整机 e2e 形态（Playwright 1.64.1，隐藏桌面）
> 起因：整机 e2e 的 `app.close()` 偶发挂到用例超时。#109 原文的假设是「作业守卫子进程句柄让主进程事件循环不空」。
> 本文只写已经拿到的证据和由此能下的结论。尚未取到的证据与推断分开写。

## 0. 结论

| 问题 | 结论 | 证据 |
|---|---|---|
| 挂起能否复现 | 能。与机器全核饱和强相关；本底 66–90% 时空载也会出现，20 核未饱和时（12 个 CPU 进程 + 低本底）50 轮 0 慢 | 施加负载：空载 0/30、12 进程 1/30、3 路 vitest 5/30（§2）；本底高时空载 40 轮 6 慢（§9）、60 轮 5 慢（§10）、10 轮 1 慢（§11）；12 进程未打满 20 核 0/50（§11） |
| 守卫子进程句柄是不是原因 | **不是**。移除守卫句柄与 stderr 管道引用后，挂起没有减少（对照 4/15，实验 7/15） | §3，干预逐轮核实生效 |
| 子孙进程持有测试启动器管道是不是原因 | **不是**。守卫确实继承了启动管道，但主进程一终止它就在 11–23 ms 内被连带终止 | §8 |
| 隐藏桌面把页面判成后台 / `backgroundThrottling` 是不是原因 | **不是**。隐藏桌面下 60/60 轮 `document.visibilityState` 恒为 `visible`；关闭后台节流的对照臂未见改善 | §11.2 |
| 应用自己的退出序列有没有卡住 | 没有。全部轮次在 `app.quit()` 之前写出「退出序列完成」（6–45 ms）；退出生命周期事件在 +45~115 ms 内走完 | §4.1、§9.2、§10.2 |
| 主进程滞留时在做什么 | **在等，不在干活**：49–53 线程全 Wait，CPU 增量 ≈0；GPU 子进程句柄 signaled 后主进程随即退出 | §9、§10 |
| 真正的根因 | **已收敛到子进程终止阶段（GPU 进程为主），但 H5（调度饿死）与 H6（内核/驱动层终止拖延）尚未靠因果干预完全拆开** | §10、§11、§12 |

据此，`attachJobGuard()` 与 Job 守护逻辑不动，ADR 0001 的保护语义原样保留。本记录不声称问题已修复。

## 1. 取证方法（§2–§4）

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

实验的边界：干预只去掉守卫句柄与 stderr 管道的引用，守卫进程本身仍然活着（它等主进程死亡才退）。§8 回答了守卫进程存活这一支。

## 4. 挂起现场的其它事实（重负载下）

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
- 存活口径不完全一致。A/B #21–#24 这 4 轮里，15 s 整点 `process.kill(pid, 0)` 判主进程已终止，而 1–3 s 之后的 CIM 快照仍列出主进程 pid 及其 renderer、utility。这与 §9.2 第 6 点的现象一致：退出码已置位而进程对象尚未 signaled。
- 「主进程在，GPU 仍在」只占 4/16。flaky 台账原先写的「挂起时主进程存活、gpu / renderer / utility 子进程已退」只对应其中 2 轮，不是固定画像，已更正。

### 4.3 守卫与主进程同进同出

主进程在进程表的 12 个快照里守卫全部存活，主进程已不在的 4 个快照里守卫也不在。这与守卫脚本一致（`WaitForSingleObject($target, -1)`，只在主进程死亡后退出），也和 §8 的 Job 事实相符：守卫随主进程终止。

### 4.4 重负载下的「约 10 秒」档位

3 路 vitest 下未挂起的轮次，关闭耗时集中在 9.9–11.8 s：vitest3 基线 25 轮里 11 轮，A/B 两组未挂起的 19 轮里 10 轮。空载是 0.1–0.3 s。§9.2 显示这个档位在空载下同样出现，对应 GPU 子进程的终止耗时。

### 4.5 Playwright 侧 `app.close()` 的返回条件

从 `playwright-core/lib/coreBundle.js`（1.64.1）读到的实现，已由 §8 的实测对应到具体轮次：

- Windows 上 `_electron.launch` 以 `shell: true` 启动，命令行是加了引号的 `electron.exe` 与参数，Node 实际拉起的是 `cmd.exe /d /s /c "…"`。所以 `app.process().pid` 是 cmd.exe 的 pid，Electron 主进程是它的子进程。
- `launchProcess` 监听的是这个 cmd.exe 的 `close` 事件，再发出 `ElectronApplication` 的 `close`。Node 的 `close` 事件要求进程已退出**且** stdio 管道全部关闭（Electron 启动的 stdio 是 `["ignore", "pipe", "pipe", "pipe", "pipe"]`）。
- 关闭流程是：在主进程求值 `app.quit()` → 关闭到主进程调试端口的连接 → 等上面的 `close` 事件。启动时另有 `Waiting for the debugger to disconnect...` 一行的监听，出现即关闭调试连接。

## 5. 假设的现状

| 假设 | 状态 | 依据 |
|---|---|---|
| 原假设：守卫子进程句柄让 Node 事件循环不空 | **已否定** | §3：15 轮实验组移除引用且活跃资源核实去掉 `ProcessWrap` 后仍挂 7/15（对照 4/15） |
| H2：子孙进程持有启动管道写端，`close` 事件迟迟不触发 | **已否定**（作为 10–15 s 等待的原因） | §8：守卫虽继承 5 个启动管道句柄，但主进程死后 11–23 ms 即被连带终止；慢的是主进程自身 |
| 隐藏桌面 → 页面被判后台 → `backgroundThrottling` 降级 | **已否定** | §11.2：隐藏桌面下 60/60 轮 `document.visibilityState` 恒为 `visible`；`setBackgroundThrottling(false)` 对照臂空载 5 轮 1 慢、负载 25 轮 0 慢且耗时不优于默认臂 |
| H1：Electron 退出阶段主进程在等子进程（主要是 GPU）退出 | **成立** | §9、§10：滞留时主进程线程全 Wait、CPU≈0；GPU 进程句柄 signaled 后 6–253 ms 内主进程退出 |
| H3：主进程退出阶段 JS 或原生收尾自身死循环 / 阻塞 | **已否定** | §9、§10：退出生命周期 +45~115 ms 全部完成、心跳停止、滞留时主进程线程全 Wait 且 CPU≈0 |
| H5：全核 100% 满载下低优先级退出线程被调度饿死 | **有直接观测，因果干预未验证** | §11.2：P4 空载段 #04 实测 20/20 逻辑核全部 100%，GPU 仅剩 1 个 `base=1 (Idle)` 线程 1 s 只拿 31.2 ms CPU；但 P4 负载段 12 进程未打满 20 核、0/50 慢，干预步骤未拿到有效样本 |
| H6：内核 / 驱动层进程终止拖延（连 `TerminateProcess` 也要 15–20 s） | **未排除** | §10.2：60 轮中 #17、#27 强杀「还在跑」的 GPU 后进程对象仍 15–20 s 才 signaled；缺因果干预与内核线程栈，尚不能与 H5 对终止 APC 的影响拆开 |

## 6. 取证脉络

共完成四批取证：基线与 A/B（§2–§4）→ 启动管道持有者 P1（§8）→ 空载 40 轮时间线 P3（§9）→ 含 #100 产物上的 60 轮强杀/Chromium 日志 P3b（§10）与 QoS/可见性 P4（§11）。原计划的重负载时间线取证（P2）已取消。候选修法与剩余取证项见 §12。

## 7. 证据文件

| 文件 | 内容 |
|---|---|
| [qhp-step1-idle.json](evidence/qhp-step1-idle.json) | §2：空载 30 轮逐轮结果 |
| [qhp-step1-load12.json](evidence/qhp-step1-load12.json) | §2：12 个 CPU 进程 30 轮逐轮结果 |
| [qhp-step1-vitest3.json](evidence/qhp-step1-vitest3.json) | §2：3 路 vitest 30 轮逐轮结果，含关闭前活跃资源、「退出序列完成」日志行、挂起轮 CIM 快照 |
| [qhp-step2-ab-vitest3.json](evidence/qhp-step2-ab-vitest3.json) | §3：A/B 30 轮逐轮结果，含每个实验轮的干预生效记录 |
| [qhp-p1-pipes.json](evidence/qhp-p1-pipes.json) | §8：主进程 stdio 画像、各进程管道句柄清单与逐个核对、替身轮次的关闭时间线 |
| [qhp-p1b-console.txt](evidence/qhp-p1b-console.txt) | §8：替身 / 挂起守卫各轮的句柄级死亡时刻与退出码、主进程内退出生命周期（控制台输出；该次运行在全部轮次完成后清理临时目录时报 EPERM，JSON 报告未落盘） |
| [qhp-p3-idle40.json](evidence/qhp-p3-idle40.json) | §9：空载 40 轮逐轮结果，含句柄级死亡时刻、退出生命周期、滞留时线程状态、Job 枚举 |
| [qhp-p3-idle40.txt](evidence/qhp-p3-idle40.txt) | §9：空载 40 轮控制台输出 |
| [qhp-p3b-idle60.json](evidence/qhp-p3b-idle60.json) | §10：含 #100 产物（`290fa49`）空载 60 轮（kill/log 交替）逐轮结果、强杀前滞留形态、GPU 后端 |
| [qhp-p3b-idle60.txt](evidence/qhp-p3b-idle60.txt) | §10：空载 60 轮控制台输出 |
| [qhp-p4-baseline3.json](evidence/qhp-p4-baseline3.json) | §11.1：空载 3 轮关闭前电源节流 / 优先级 / 线程优先级基线与 CPU 拓扑（8P+4E） |
| [qhp-p4a-idle10.json](evidence/qhp-p4a-idle10.json) | §11.2：P4 空载段 10 轮（含 #04 慢轮 GPU 单线程 `base=1 Idle` + 20 核 100% 忙碌快照） |
| [qhp-p4a-idle10.txt](evidence/qhp-p4a-idle10.txt) | §11.2：P4 空载段控制台输出 |
| [qhp-p4b-load12.json](evidence/qhp-p4b-load12.json) | §11.2：P4 负载段 50 轮（12 个有界 CPU 进程，`bt-default` vs `bt-off` 各 25 轮，清场核对） |
| [qhp-p4b-load12.txt](evidence/qhp-p4b-load12.txt) | §11.2：P4 负载段控制台输出 |

归档时只做了脱敏与规范化：本机用户目录路径替换为 `%TEMP%` / `%USERPROFILE%`，PowerShell 中文报错乱码规范化为等义英文；数字与其它内容与运行输出一致。原始副本留在运行机器。

## 8. P1：谁持有启动管道的写端（空载）

### 8.1 方法

不施加负载。三类取证：

- **主进程 stdio 画像**：在被测主进程里以继承 stdio 的方式拉一个 PowerShell，读出三个标准句柄的数值、可继承标志、类型。
- **句柄核对**：从检查进程对每个目标进程（主进程、守卫、GPU、renderer、network utility、cli-host utility、cmd.exe）逐个 `DuplicateHandle`，`GetFileType` 看是不是管道，`GetNamedPipeInfo` 看是哪一端。继承来的句柄保持同一数值，所以 cmd.exe 持有的管道句柄值就是「启动管道」的集合。
- **替身与死亡监视**：从主进程用 Node `spawn` 拉一个 `powershell Start-Sleep 50`，stdio 分别用 `["ignore","ignore","pipe"]`（守卫同款）、全 `"ignore"`、默认 `pipe`。对主进程、守卫、替身、cmd.exe 各开一个同步句柄，10 ms 轮询 `WaitForSingleObject`，记录死亡时刻与退出码。

### 8.2 事实

1. 主进程的 stdout / stderr 是管道（client end），句柄带可继承标志（`inherit=1|type=PIPE`）。它们是 cmd.exe 垫片传下来的。
2. cmd.exe 持有 5 个管道句柄。**守卫 5/5 持有同值同类型的句柄**；GPU、renderer、network utility、cli-host utility 都不持有（同值句柄不存在，或存在但不是管道）。
3. **三种 stdio 配置的替身全部继承了这 5 个句柄**，包括全 `"ignore"`。
4. 替身 `Start-Sleep 50` 在主进程死后 19–35 ms 死亡（退出码 0）；守卫在主进程死后 11–23 ms 死亡（时间含监视进程约 10–20 ms 的落盘延迟）。另一次运行里把真守卫的线程全部挂起（`NtSuspendProcess` 返回 0）后关闭应用，守卫仍在主进程死后 58 ms 消失。
5. Job 枚举（§9 那批运行的首轮，`QueryInformationJobObject` 逐个句柄判定）：
   - 主进程持有 3 个 Job。0xA24（LimitFlags 0x2108）成员是 GPU；0xB08（0x2000）成员是 network utility；0x126C（0x3C00）成员含守卫。
   - 守卫自建的 Job 0xB2C（0x2000）成员只有 cli-host Worker。
   - 0x2000 即 `JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE`。
6. 空载下 Playwright 包装进程（cmd.exe）的 `exit` 与 `close` 事件相差 1–5 ms。
7. 首次 P1 运行的全 ignore 替身轮次里，主进程到 +7.95 s 才置位退出码，cmd.exe 的 `exit` 事件在 +9.67 s：不施加负载也会出现一次慢退出。

### 8.3 推断

- 第 4 条的机制是第 5 条的 Job 0x126C：它是 Node 在 Windows 上为 `spawn` 子进程建的全局 Job（据 libuv 源码：`uv__init_global_job_handle`，KILL_ON_JOB_CLOSE | BREAKAWAY_OK | DIE_ON_UNHANDLED_EXCEPTION；实测多一位 0x1000）。**「主进程持有一个含守卫的 KILL_ON_JOB_CLOSE Job」是事实，「它由 libuv 创建」是推断。**
- `stdio: "ignore"` 挡不住继承的原因：libuv 在 Windows 上以 `bInheritHandles=TRUE` 创建子进程，父进程里带可继承标志的句柄都会被子进程拿到，与 stdio 配置无关。这条对任何想用 `ignore` 隔离子进程 stdio 的代码都成立。现象是事实，机制是推断。
- **H2 作为长等待的原因不成立**：守卫比主进程只多活 10–23 ms，它持有的启动管道写端随即关闭。慢轮次里晚的是主进程自身的终止（§9）。

## 9. 空载 40 轮：主进程在等 GPU 子进程的终止

### 9.1 方法

40 轮空载启动，**未施加任何负载**。当日机器 CPU 本底 66–90%，来自其它会话的进程（codegraph、work-pilot），不归本任务管。

每轮记录：

- 句柄级死亡时刻（同 §8.1 的监视方式）：cli-host Worker、renderer、network utility、GPU、主进程、守卫、cmd.exe；
- 主进程内钩子：`before-quit`、`window-closed`、`will-quit`、Node `process-exit`、`quit`，以及 100 ms 心跳（`app.getAppMetrics()`）；
- `app.close()` 3 s 未返回即判为慢，抓主进程的线程状态（`ThreadState` / `WaitReason` 分组，1 s 间隔的线程 CPU 增量）与子进程清单（CIM）。

### 9.2 事实

**正常轮（34 轮）**：关闭 137–1337 ms。死亡顺序固定为 Worker → renderer → network utility → GPU → 主进程 → 守卫 → cmd.exe；主进程在 GPU 进程句柄 signaled 后 15–211 ms（中位 75 ms）退出。

**慢轮（6 轮）**：`app.close()` 在 10.2–22.6 s 后自行返回，各进程退出码全部为 0。时刻为 `app.close()` 之后的毫秒数：

| 轮 | 关闭耗时 | Worker | renderer | network utility | GPU | 主进程 | 守卫 | cmd.exe | `quit` 事件 | 主进程 − GPU |
|---|---|---|---|---|---|---|---|---|---|---|
| 19 | 11599 | 3725 | 3857 | 3760 | 3903 | 3993 | 4000 | 4022 | 83 | 90 |
| 20 | 11266 | 155 | 196 | （未记录） | 10841 | 11045 | 11117 | 11151 | 55 | 204 |
| 21 | 11059 | 122 | 181 | 15380 | 10611 | 10682 | 10736 | 10761 | 60 | 71 |
| 26 | 13167 | 6351 | 7166 | 7119 | 8175 | 8283 | 8287 | 8313 | 74 | 108 |
| 27 | 10231 | 6492 | 253 | 6521 | 6583 | 6674 | 6677 | 6705 | 115 | 91 |
| 29 | 22625 | （未记录） | （未记录） | （未记录） | 16613 | 22535 | 13631（被强杀） | 22613 | 68 | 5922 |

「未记录」是监视进程在退出前没等到该进程的句柄 signaled。

从表里能直接读出四点：

1. **应用 JS 早已走完**：6 轮的退出生命周期都在 +55~115 ms 内全部完成（`before-quit` ×2 → `window-closed` → `will-quit` → Node `process-exit` → `quit`），之后心跳停止。
2. **主进程跟在 GPU 进程之后退出**：6 轮里 5 轮主进程在 GPU 进程句柄 signaled 后 71–204 ms 退出，与正常轮同一区间。只有 #29 晚 5.9 s。
3. **慢的形态有两种**：
   - 共同滞留（#19、#26、#27）：Worker、network utility、renderer、GPU 一起滞留 3.7–6.5 s，随后在 0.2–2 s 内相继结束；
   - GPU 最后（#20、#21）：Worker 与 renderer 在 200 ms 内退出，GPU 与 network utility 滞留，GPU 在 +10.6–10.8 s 结束。
   - #29 全体滞留 13–22 s。正常轮里也有轻度形态：#8（1.2 s）、#12（1.3 s）是整条链一起变慢。
4. **+10.6–10.8 s 与重负载下「9.9–11.8 s」档位吻合**（§4.4）。

滞留时的现场（`app.close()` 后 3–4 s）：

5. **主进程在等，不在干活**：4 次采样都是 49–53 个线程，全部处于 `Wait`（UserRequest ×34–38、EventPairLow ×13、LpcReceive ×1、Unknown ×1；#29 另有 1 个线程处于 `Ready`），1 s 内 CPU 增量 0–15.6 ms。
6. **子进程的退出码已置位，进程对象还没 signaled**：按 `process.kill(pid, 0)` 这些子进程「已退出」，CIM 仍列出它们（#21 的 GPU 进程命令行已读不出），而句柄要到几秒后才 signaled。也就是 `ExitProcess` 已经开始却迟迟不完成。
7. **逐个杀候选在这批没有做成**：正因为第 6 点，候选都被判「已死」而跳过了强杀。只有 #29 真杀了守卫（退出码变为 1），主进程没有随之退出。

### 9.3 推断

- 主进程滞留的原因是**在等 GPU 子进程终止**（H1 成立的一半）：它不消耗 CPU，GPU 进程一 signaled 就在正常区间内退出。
- 慢的环节是**子进程自身的终止过程**：`ExitProcess` 已开始却不完成。原因未定，至少两种可能：进程内退出路径卡住（图形驱动、D3D 设备释放、DLL_PROCESS_DETACH），或机器级的进程终止拖延。「GPU 在 +10.6–10.8 s 结束」像一个固定超时。
- 被等的对象不是守卫（#29 杀守卫无效）。
- 这些轮次最终都自行结束，属于「很慢」而非「永远挂起」；是否偶发永不结束尚无证据。

## 10. P3b：60 轮无条件强杀与 Chromium 日志取证（含 #100 产物）

### 10.1 设计与判定表

被测产物：`spec-98` @ `290fa49` 重建的 `out/`（**含 #100 的 Worker 失联处理与退出路径改动**）。60 轮空载（不施加负载，开跑时本底 CPU 90%），按轮次交替两种模式：

- **kill 模式**（奇数轮，不开 Chromium 日志）：`app.close()` 3 s 未返回即记为慢。并行采主进程、GPU、network utility 的线程状态与子进程清单，记下每个候选的滞留形态。然后按 GPU → network utility → Worker → renderer → 守卫逐个 `taskkill /F /T`，每杀一个最多等 4 s，看主进程是否置位退出码；主进程一退出就停。
- **log 模式**（偶数轮，不干预）：开 `--enable-logging=file --v=1`，慢轮次等自然收尾（上限 40 s），整份日志留档。
- 每轮记录被测实例的 GPU 后端（`app.getGPUFeatureStatus()`、`app.getGPUInfo("basic")`）。

滞留形态（强杀前，对每个候选进程）：

- **已结束**（`done`）：进程对象已 signaled；
- **已开始退出未完成**（`exiting-not-signaled`）：退出码已置位，进程对象未 signaled；
- **还在跑**（`running`）：退出码未置位。

阈值取自 §9 的 40 轮数据：主进程跟在 GPU 进程之后 71–204 ms 退出（慢轮）、15–211 ms（正常轮）。取 500 ms 为「随即退出」，4 s 为「等很久」。

判定表（kill 模式的慢轮次）：

| 观察 | 判定 | 对修法的含义 |
|---|---|---|
| 强杀前 GPU「还在跑」；杀后主进程 500 ms 内置位退出码 | **A**：GPU 进程不响应正常关闭，主进程在等它。H1 成立 | 给子进程退出加超时与强杀兜底 |
| 强杀前 GPU「已开始退出未完成」；杀后主进程 500 ms 内置位退出码 | **A′**：主进程在等 GPU 的终止；慢在 GPU 自身的 `ExitProcess`，强杀能替它完成 | 等它自己退完没有保证；只能限时等待后强制结束，或者不等 |
| 杀 GPU 后 4 s 内主进程未置位退出码；杀下一个候选 X 后 500 ms 内置位 | **C**：被等的是 X（记下 X 与它的强杀前形态） | 按 X 的类别另行判断 |
| 全部候选杀完，主进程仍未置位退出码 | **B**：主进程在等子进程以外的东西 | 原生收尾自身的问题，需要线程栈 |
| `taskkill` 对 GPU 失败，或杀后 GPU 的进程对象长时间不 signaled | **B′**：连 `TerminateProcess` 都完成不了，进程终止在内核层或调度层拖延 | 应用层无法直接靠强杀 GPU 解决 |

### 10.2 60 轮事实与判定对号

总计：**55 轮正常**（136–1994 ms，其中 53 轮 ≤539 ms），**5 轮慢**（kill 模式 3 轮：#17、#27、#37；log 模式 2 轮：#18、#26）。#100 的改动未消除该现象。

**kill 模式 3 轮对号结果：B′ ×2、A′ ×1；A / B / C 均 0 轮。**

| 轮 | 强杀前 GPU 形态 | GPU 线程快照（滞留时） | 强杀 GPU 结果 | GPU signaled 时刻 | 主进程退出时刻 | 判定 |
|---|---|---|---|---|---|---|
| #17 | `running`（60 线程） | 56 Wait + 4 Wait(EventPairLow)，1 s CPU 增量 0 | `taskkill` 返回 0（退出码变 1），主进程 4 s 内未退 | +19887 ms（强杀后 ~15 s） | +20140 ms 置位退出码（跟在 GPU 后 253 ms） | **B′** |
| #27 | `running`（60 线程） | 52 Wait + 4 Ready + 4 Wait(EventPairLow)，1 s CPU 增量 0 | `taskkill` 返回 0（退出码变 1），主进程 4 s 内未退 | +24540 ms（强杀后 ~19.6 s） | +24628 ms signaled（跟在 GPU 后 88 ms） | **B′** |
| #37 | `exiting-not-signaled`（1 线程） | 1 Ready，1 s CPU 增量 0 | `taskkill` 返回 255（已开始退出、找不到进程） | +7737 ms（自行 signaled，退出码 0） | +7743 ms 置位退出码（跟在 GPU 后 6 ms） | **A′**（实为自行退完，非强杀促成） |

补充事实：

1. **强杀一旦进程开始退出就无效，还在跑时强杀也无法立刻结束**：#17 与 #27 强杀 GPU 后，GPU 进程对象仍耗时 15–20 s 才 signaled；期间对已进入退出状态的 network utility / Worker 调 `taskkill` 返回 128/255（找不到进程）。
2. **log 模式 2 轮（不干预）**：#18 关闭 6892 ms（network utility +5162、GPU +5857、主进程 +5934 ms）；#26 关闭 18609 ms（network utility +471、GPU +12547、Worker +17984、renderer +18462、主进程 +18600 ms）。Chromium 日志时间戳显示：#18 里 network utility 在 `app.close()` 后 +0.7 s 就输出了最后一行（`Collections of all histograms`），但进程对象到 +5.16 s 才 signaled——用户态收尾早已完成，拖延发生在进程终止本身。
3. **GPU 后端（全程一致）**：`gpu_compositing` / `2d_canvas` / `opengl` / `rasterization` / `webgl` / `webgpu` 全部 `enabled`（硬件加速，并非软件渲染）；显卡设备为 NVIDIA GeForce RTX 5060（驱动 `32.0.16.1088`）+ Microsoft Basic Render Driver。
4. **滞留线程的 Ready 零 CPU 现象**：#17 主进程 1 个 Ready、network 3 个 Ready；#27 主进程 1 个 Ready、GPU 4 个 Ready、network 2 个 Ready；#37 GPU 仅剩 1 个线程且状态为 Ready——全部 1 s CPU 增量 0。

## 11. P4：QoS / 线程优先级基线、页面可见性与负载对照

### 11.1 硬件拓扑与关闭前基线（空载 3 轮）

- CPU：12th Gen Intel Core i7-12700KF（12 核 20 逻辑处理器：逻辑 0–15 为 8 个 P 核，`efficiencyClass=1`；逻辑 16–19 为 4 个 E 核，`efficiencyClass=0`）。
- 进程级电源节流（`ProcessPowerThrottling`）：主进程、GPU、network utility、Worker、renderer、守卫、cmd.exe 全部关闭（`state=0x0`）；无进程或线程被限定 CPU 集合（`defaultCpuSets=-`、`threadSelectedCpuSets=-`）。
- 进程优先级类：GPU 为 `0x8000`（`ABOVE_NORMAL_PRIORITY_CLASS`），其余均为 `0x20`（`NORMAL_PRIORITY_CLASS`）。
- 线程级优先级与 EcoQoS（代表轮次 `qhp-p4-baseline3.json`）：
  - **GPU 进程（60 线程）**：**30 个线程为 `THREAD_PRIORITY_IDLE`（-15）且 `threadQosState=0x0`**；1 个线程为 `-6` 且 `threadQosState=0x1`；23 个为 `0`；6 个为 `+1`。
  - 主进程（56 线程）：4 个 `-4` 且 `threadQosState=0x1`，50 个 `0`，2 个 `+1`。
  - network（28 线程）/ Worker（31 线程）/ renderer（28 线程）：各有 1–3 个 `-4` 且 `threadQosState=0x1`，其余为 `0` 或 `+1`。

### 11.2 P4 两段实验事实（空载 10 轮 + 有界 12 进程负载 50 轮）

每轮记录被测页面的 `document.visibilityState`；偶数轮（`bt-off` 臂）在 `app.close()` 前经 `app.evaluate` 对所有窗口调用 `webContents.setBackgroundThrottling(false)`（不改产品代码，只做探测）；滞留时按「① 全部应用进程线程提到 NORMAL + 关线程级 EcoQoS → ② 进程提到 HIGH → ③ 强杀 GPU」逐项干预。

| 阶段 | 条件 | 轮数 | 慢（>3 s） | 正常轮耗时 p50 / 最大 | `bt-default` 臂（慢 / 轮） | `bt-off` 臂（慢 / 轮） | 页面 `visibilityState` |
|---|---|---|---|---|---|---|---|
| P4a 空载段 | 不加负载（当日外部本底 #101 vitest，峰值 20 核 100%） | 10 | 1（#04，11.4 s） | 188 ms / 2347 ms | 0 / 5 | 1 / 5 | 10/10 `visible`（含 `bt-off` 后） |
| P4b 负载段 | 12 个有界 CPU 进程（各限时 15 分钟，探针 14 分钟上限） | 50 | 0 | 172 ms / 2431 ms | 0 / 25（p50 187 ms / max 387 ms） | 0 / 25（p50 172 ms / max 2431 ms） | 50/50 `visible`（含 `bt-off` 后） |

P4b 清场核对：12 个负载进程（命令行标记 `kanban-qhp-load`）全部退出，`aliveAfter=[]`、`leftoverByCommandLine=[]`，外部 CIM 复查 0 残留，e2e 锁已释放。

**三条关键事实：**

1. **P4a #04 慢轮直接观测（H5 证据）**：`stuck@+3008 ms` 时全部进程退出码已置位；**20 个逻辑处理器全部 100% 忙碌**（`perLogicalBusyPct=100 × 20`）；主进程 50 线程全 Wait；**GPU 进程只剩 1 个线程（tid=41452），状态 `Ready`，`base=1`、`cur=1`、`level=Idle`，1 s 内只拿到 31.2 ms CPU**；GPU 到 +6936 ms signaled，主进程 +7013 ms 跟上。
2. **P4b 12 进程未打满 20 核 → 0/50 慢**：前 3 轮关闭前各逻辑处理器忙碌比例为 61–100%（总有核留出空闲时间片），50 轮全部快速退出。对照 P4a #04 的 20/20 核 100%，触发条件是**全核饱和（无空闲核）**，而非一般意义的中高负载。
3. **因果干预与 `setBackgroundThrottling(false)` 对照臂**：
   - **因果干预尚未拿到有效样本**：P4a #04 时因满载下同步捕获 PowerShell stdout 为空且主进程在干预返回前已自行退出，无法归因；修成写文件落盘后，P4b 50 轮 0 慢，未触发干预。因此 H5 目前有直接相关性观测，**尚未完成「提优先级后 500 ms 内退出」的因果验证**。
   - **隐藏桌面可见性与 `backgroundThrottling` 否定**：60/60 轮 `document.visibilityState` 恒为 `visible`；`bt-off` 臂空载 1/5 慢、负载 0/25 慢（max 2431 ms 反高于默认臂 387 ms）。Chromium 没有把隐藏桌面上的窗口判为后台页面，这条排查线可以关闭。

### 11.3 线程优先级来源与 Electron 44 开关核实（事实 / 推断分开）

对照 Chromium 参考源码（`base/threading/platform_thread_win.cc`、`content/gpu/gpu_main.cc`、`content/public/common/content_switches.cc`）与本机 `node_modules/electron/dist/electron.exe`（44.10.2 / Chromium 152）二进制字符串核对：

**事实：**

1. Chromium 的 `SetThreadPriority(ThreadType)` 映射为：`kBackground` → `THREAD_MODE_BACKGROUND_BEGIN`（失败回退 `THREAD_PRIORITY_LOWEST` = -2）并由 `SetThreadQualityOfService` 开启线程级 EcoQoS（`state=0x1`）；`kUtility` → `THREAD_PRIORITY_BELOW_NORMAL`（-1）+ 线程级 EcoQoS `0x1`；`kDefault` → `0`；`kPresentation` → `+1`。**该函数不使用 `THREAD_PRIORITY_IDLE`（-15）。**
2. `content/gpu/gpu_main.cc` 将 GPU 进程设为 `ABOVE_NORMAL_PRIORITY_CLASS`（`0x8000`），与 §11.1 实测吻合；在该优先级类下，Chromium `kBackground` 线程的 `GetThreadPriority` 为 `-6`（见 `platform_thread_win.cc:517` 注释），与 §11.1 实测 GPU 进程里「恰 1 个线程 `-6` 且 `threadQosState=0x1`」精确对应。
3. GPU 进程里其余 **30 个 `-15`（`THREAD_PRIORITY_IDLE`，基础优先级 `base=1`）线程的 `threadQosState=0x0`**，与 Chromium `kBackground` 的特征不符。
4. `apps/desktop/electron/main/index.ts` 的 `createWindow` 未设置 `webPreferences.backgroundThrottling`（取 Electron 默认 `true`）；`electron.d.ts` 文档说明该项只影响后台页面动画、定时器与 Page Visibility API，未涉及 GPU 进程线程优先级。
5. Electron 44.10.2 二进制字符串实查：`--disable-backgrounding-occluded-windows`、`--disable-renderer-backgrounding`、`--disable-background-timer-throttling`、`--disable-best-effort-tasks`、`--disable-gpu`、`--disable-gpu-sandbox` 均存在；`--disable-eco-qos` 不存在。前三个开关按 `content_switches.cc` 注释均只作用于后台 / 被遮挡渲染进程与页面定时器，与隐藏桌面（`visibilityState=visible`）及 GPU 进程内 `-15` 线程无直接对应。

**推断：**

- GPU 进程中那 30 个 `THREAD_PRIORITY_IDLE`（`base=1`、`threadQosState=0x0`）线程**不是 Chromium `ThreadType::kBackground` 创建的**，极可能来自本机显卡用户态驱动（NVIDIA RTX 5060 `32.0.16.1088`）或图形运行时内部线程池（未做模块/线程栈反汇编，标为推断）。
- 在全 20 逻辑核被 `base ≥ 8` 线程 100% 占满时，`base=1` 的退出线程（或终止 APC 的接收线程）只能依赖 Windows 调度器的周期性饥饿提升（每次仅分得少量时间片，如 #04 的 31.2 ms/s），把正常 100–200 ms 的进程终止拉长到 6–25 s；若 GPU 驱动对象销毁本身在满载时也变慢（H6），两者会叠加。

## 12. 根因判断与候选修法（只评估，产品代码零改动）

### 12.1 根因判断

应用自身退出序列（`shutdown.ts`、Worker 停机、SQLite 关闭）在全部 220+ 轮实验中均于 6–45 ms 内正常完成，不阻塞退出。偶发 6–25 s 退不出去发生在 `app.quit()` 之后的 **Electron 原生进程回收阶段**：主进程（全线程 Wait、0 CPU）等待 GPU 等子进程完成 OS 级终止；在全核 100% 饱和窗口，GPU 进程残留的 `base=1 (Idle)` 线程（#04 实测）或内核/驱动层终止收尾（#17/#27 强杀后仍耗时 15–20 s）把终止拖长到 10–25 s，超出测试超时阈值。

问题性质归属**产品侧底层运行环境（Electron/Chromium + Windows 调度/显卡驱动）**，不是 `attachJobGuard()` 守卫句柄缺陷，也不是 Playwright 测试管道或隐藏桌面可见性问题。真实用户在机器全核 100% 满载时关闭应用也会遇到同类「慢退出」（但数据已落盘、最终能自行退完，未观测到永久死锁）。

### 12.2 候选修法对比（均未实施，供裁决）

| # | 候选方案 | 做法 | 优点 | 风险与限制 | 验证方式 |
|---|---|---|---|---|---|
| 1 | **维持现状：测试侧 `closeApp` 兜底，产品侧不强改** | 保留 #108 的 `closeApp`（10 s 超时强杀主进程树）与 `requireCleanExit` 护栏；`attachJobGuard()` 不动 | 零产品风险；不破坏 Electron/Chromium 原生有序退出与缓存落盘；ADR 0001 保护不变 | 真实用户在全核 100% 满载时关闭应用仍可能多等 6–25 s 才退完（进程不留在前台，窗口在 +50–70 ms 已关闭） | 现有全量 e2e + flaky 台账跟踪 |
| 2 | **主进程退出兜底超时 + `app.exit(0)`** | 在 `shutdown.begin()` 完成（含 DB 关闭）并调用 `app.quit()` 后，挂一个独立看门狗（如 3–5 s）触发 `app.exit(0)` 或 `process.exit(0)` | 若有效可把用户侧与测试侧的退出上限钉死在几秒内 | (1) `app.exit(0)` 本身是否也会走同一段 Chromium 子进程等待需实测；(2) `process.exit(0)` 跳过 Chromium 收尾可能中断缓存/prefs 落盘，且主进程一退出 libuv/Chromium Job 会强杀子进程（虽无孤儿，但属非正常收尾）；(3) 窗口其实在 +50 ms 已关，用户感知度有限 | 需在全核 100% 满载下对比 `app.quit()` vs `app.exit(0)` vs `process.exit(0)` 的进程退出耗时与 Chromium 资料完整性 |
| 3 | **退出前提升子进程线程优先级** | `before-quit` / `will-quit` 时由主进程对 GPU/utility 进程的 Idle 线程提至 `NORMAL` | 不跳过 Chromium 正常退出路径 | (1) 因果尚未经干预证实（H5 vs H6 未完全拆开）；(2) 若 #17/#27 属内核/驱动层拖延（H6），提优先级无效；(3) 需引入 Win32 原生调用或临时 PowerShell 脚本，依赖 Chromium 内部进程结构，且可能受 GPU 沙箱权限限制 | 先在 20 核 100% 满载下跑通 P4 干预实验，确认 ≥2 轮提优先级后 500 ms 内退出再考虑 |
| 4 | **调整 Chromium 启动开关（如 `--disable-gpu`）** | 关闭硬件 GPU 进程或改用软件渲染 | 绕开显卡驱动与 GPU 进程里那 30 个 Idle 线程 | 代价过大：牺牲桌面应用渲染性能，且仅当确认根因在 GPU 驱动时才值得评估；`--disable-backgrounding-*` 系列已核实与本问题无关（§11.3） | 若要归因显卡驱动，可先仅在探针里加 `--disable-gpu` 跑 20 核满载对照，不要直接进产品 |

### 12.3 剩余可选取证（若需把 H5 与 H6 彻底拆开）

1. **P4 满载因果干预**：在 20 核 100% 满载窗口（如 20 个有界 CPU 进程，独占窗口）用已修好的 P4 探针抓 ≥2 轮慢样本，直接验证「线程提到 NORMAL 后主进程是否在 500 ms 内退出」。
2. **内核/用户态线程栈**：安装 Windows Debugging Tools（`cdb.exe`）在滞留时刻抓 GPU 进程 `~*k`，确认那 30 个 `base=1` 线程所属 DLL（NVIDIA 驱动 vs Chromium）以及 #17/#27 强杀后 15–20 s 卡在哪条内核调用。
3. **待用户确认的对照实验**：可见桌面下跑 5 轮（`KANBAN_E2E_BACKGROUND=0`）。会在用户桌面上弹出窗口，未经同意不做。

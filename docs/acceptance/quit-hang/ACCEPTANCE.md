# 应用退出挂起取证记录（#109）

> 日期：2026-12-03 · 阶段：**取证阶段，产品代码零改动** · 被测对象：集成分支 `spec-98` 的 electron-vite 构建产物（Electron 44.10.2 / Node 24.22.2 / Windows 11 build 26200；§2–§4 在 `5c858a2`，§8–§9 在同一份产物上取证），整机 e2e 形态（Playwright 1.64.1，隐藏桌面）
> 起因：整机 e2e 的 `app.close()` 偶发挂到用例超时。#109 原文的假设是「作业守卫子进程句柄让主进程事件循环不空」。
> 本文只写已经拿到的证据和由此能下的结论。尚未取到的证据与推断分开写。

## 0. 结论

| 问题 | 结论 | 证据 |
|---|---|---|
| 挂起能否复现 | 能。与机器负载强相关；机器 CPU 本底 66–90% 时，空载也会出现 | 施加负载：空载 0/30、12 个 CPU 进程 1/30、3 路全量 vitest 5/30（§2）；不施加负载：40 轮里 6 轮慢（§9） |
| 守卫子进程句柄是不是原因 | **不是**。移除守卫句柄与 stderr 管道的引用之后，挂起没有减少（对照 4/15，实验 7/15） | §3，干预逐轮核实生效 |
| 子孙进程持有测试启动器的管道是不是原因 | **不是**。守卫确实继承了启动管道，但主进程一终止它就在 11–23 ms 内被连带终止 | §8 |
| 应用自己的退出序列有没有卡住 | 没有。全部轮次都在 `app.quit()` 之前写出「退出序列完成」（6–45 ms）；退出生命周期事件在 +55~115 ms 内全部走完 | §4.1、§9.2 |
| 主进程滞留时在做什么 | **在等，不在干活**：线程全部 Wait，1 s 内 CPU 增量接近 0；GPU 子进程终止后 71–204 ms 内主进程退出 | §9 |
| 真正的根因 | **未定**，取证进行中。已定位到：慢的是子进程自身的终止过程（GPU 进程最常见） | §9.3、§10 |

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
| 守卫子进程句柄让 Node 事件循环不空 | **已否定** | §3 |
| H2：子孙进程持有启动管道写端，`close` 事件迟迟不触发 | **已否定**（作为 10–15 s 等待的原因） | §8：守卫只比主进程多活 10–23 ms；慢轮次里晚的是主进程自身 |
| H1：Electron 退出阶段在等某个子进程退出 | **部分成立**：主进程确实在等，等的是 GPU 进程（6 轮里 5 轮） | §9 |
| H3：退出阶段原生收尾自身阻塞 | **未支持**：主进程滞留时线程全在 Wait，不消耗 CPU | §9.2 第 5 点 |

新的未验证推断写在 §8.3、§9.3。

## 6. 后续取证

§10 列出尚未做完的取证与待用户确认的对照实验。原计划的重负载时间线取证（P2）已取消：不施加负载即可拿到足够的慢轮次样本（§9）。

## 7. 证据文件

| 文件 | 内容 |
|---|---|
| [qhp-step1-idle.json](evidence/qhp-step1-idle.json) | 空载 30 轮逐轮结果 |
| [qhp-step1-load12.json](evidence/qhp-step1-load12.json) | 12 个 CPU 进程 30 轮逐轮结果 |
| [qhp-step1-vitest3.json](evidence/qhp-step1-vitest3.json) | 3 路 vitest 30 轮逐轮结果，含关闭前活跃资源、「退出序列完成」日志行、挂起轮 CIM 快照 |
| [qhp-step2-ab-vitest3.json](evidence/qhp-step2-ab-vitest3.json) | A/B 30 轮逐轮结果，含每个实验轮的干预生效记录 |
| [qhp-p1-pipes.json](evidence/qhp-p1-pipes.json) | §8：主进程 stdio 画像、各进程管道句柄清单与逐个核对、替身轮次的关闭时间线 |
| [qhp-p1b-console.txt](evidence/qhp-p1b-console.txt) | §8：替身 / 挂起守卫各轮的句柄级死亡时刻与退出码、主进程内退出生命周期（控制台输出；该次运行在全部轮次完成后清理临时目录时报 EPERM，JSON 报告未落盘） |
| [qhp-p3-idle40.json](evidence/qhp-p3-idle40.json) | §9：空载 40 轮逐轮结果，含句柄级死亡时刻、退出生命周期、滞留时线程状态、Job 枚举 |
| [qhp-p3-idle40.txt](evidence/qhp-p3-idle40.txt) | §9：同一批运行的控制台输出（每轮一行死亡时间线，便于阅读） |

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

## 10. 待做的取证

1. **无条件强杀候选**：滞留时按 GPU → network utility → Worker → renderer → 守卫逐个 `taskkill /F`，每杀一个等 4 s，看主进程是否随即退出。同时区分 GPU 的两种滞留形态：「还在跑、未开始退出」（退出码未置位）与「已开始退出未完成」（退出码已置位、进程对象未 signaled），它们可能是两个根因。
2. **Chromium 文件日志**：开 `--enable-logging=file --v=1`，看子进程在滞留期间做什么。
3. **被测实例的 GPU 后端**：记录 `app.getGPUFeatureStatus()` 与 `app.getGPUInfo()`。隐藏桌面可能让 GPU 进程走不同的显示路径。
4. **待用户确认的对照实验**：可见桌面下跑 5 轮（`KANBAN_E2E_BACKGROUND=0`）。这会在用户桌面上弹出窗口，未经同意不做。
5. 线程栈：本机没有 cdb / windbg，滞留线程停在哪个内核调用上尚无直接证据。

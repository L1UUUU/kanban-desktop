// 用途：CliHost 的 Electron utilityProcess 入口（ADR-0001 形态）—— parentPort 接线 + {log}/{event} 上报；协议处理经 createPortHandler（issue #73 抽出供密封测试复用）；纯 Node 可加载（不 import electron）
import type { LogKind } from "@kanban/ipc-schema";
import { CliHost } from "./cli-host";
import { createPortHandler, type ParentPortLike } from "./port-handler";
import { createDesktopAdapterFactory } from "./desktop-adapters";
import { applyPiProcessEnv } from "../pi/process-env";
import { resolvePiPaths } from "../pi/session-store";

const port = (process as unknown as { parentPort?: ParentPortLike }).parentPort;
if (!port) {
  // 直接以 node 运行本文件（无 utilityProcess 宿主）：明确报错退出
  console.error("cli-host-worker 须由 Electron utilityProcess 加载（无 parentPort）");
  process.exit(1);
}

// #99 / #107（DECISIONS §5 P4）：Worker 进程级环境清理——覆写 PI_CODING_AGENT_DIR / PI_OFFLINE=1，
// 并剥离代理与各家模型 provider 凭据变量（原生 CLI 适配已退役，Worker 内只运行 Pi，只连同机 Magpie 网关）
if (process.env.KANBAN_DATA_DIR) applyPiProcessEnv(process.env, resolvePiPaths(process.env.KANBAN_DATA_DIR));

// #54（spec #52 B 节）：诊断上报目标 —— (kind, detail) 2 参回调签名不变，改为向父端口发 {log} 消息（与事件/命令响应/停机消息并列，不进 HostCommand；级别映射与落盘归 Main，本文件保持纯 Node，ADR-0001）
const reportLog = (kind: LogKind, detail: string): void => {
  port.postMessage({ log: { kind, detail } });
};

const host = new CliHost(
  createDesktopAdapterFactory({
    cacheDir: process.env.KANBAN_DATA_DIR,
    // #101：Magpie 回退默认地址（Main 经 buildWorkerEnv 从 config.magpie.defaultAddr 传入；未传时工厂用文档默认）
    magpieDefaultAddr: process.env.KANBAN_MAGPIE_DEFAULT_ADDR,
    log: reportLog,
  }),
  reportLog,
);

// 事件流 → 宿主（worker→main 方向，ADR-0001 实测 34k+ events/s 余量充足）
host.subscribe((event) => port.postMessage({ event }));

// 命令往返与停机监听（issue #73：协议处理器单源，worker 入口只剩 parentPort 接线）
createPortHandler(host, port);

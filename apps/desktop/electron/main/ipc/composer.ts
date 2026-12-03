// 用途：composer 子通道路由表 —— composer:listCommands（issue #89 / #103）：斜杠命令 / Skill 目录列举经 CommandCatalog（短 TTL 缓存，重复调用不重复扫描；缓存只服务列举，发送/派发判定不依赖）；原 #92 codex 客户端展开（composer:expandCommand）已随原生 CLI 适配于 #107 退役
import type { IpcRequest, IpcResult } from "@kanban/ipc-schema";
import { CommandCatalog } from "../command-catalog";
import type { IpcDeps } from "../ipc";
import type { SubChannelHandlers } from "./table";

/** composer:* 请求子集 */
export type ComposerRequest = Extract<IpcRequest, { channel: `composer:${string}` }>;

/** deps.commandCatalog 缺省目录：按 adapter 记忆化（生产单 adapter 生命周期即单目录；显式注入见 IpcDeps.commandCatalog） */
const defaultCatalogs = new WeakMap<IpcDeps["adapter"], CommandCatalog>();

function catalogFor(deps: IpcDeps): CommandCatalog {
  if (deps.commandCatalog) return deps.commandCatalog;
  let catalog = defaultCatalogs.get(deps.adapter);
  if (!catalog) {
    catalog = new CommandCatalog({ adapter: deps.adapter });
    defaultCatalogs.set(deps.adapter, catalog);
  }
  return catalog;
}

/** composer 通道 handler 子表（#89 / #103 列举） */
export const composerHandlers: SubChannelHandlers<ComposerRequest, IpcResult, IpcDeps> = {
  "composer:listCommands": async (req, deps) => ({
    ok: true,
    commands: await catalogFor(deps).list(req.cli, req.cwd),
  }),
};

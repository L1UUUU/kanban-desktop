// 用途：「＋」新建菜单 CLI 安装状态小控制器（#80，spec #75 实现决策 7；arch D9 回归 transport seam）—— 菜单打开时经 transport 的 cli:status 通道拉取三真实 CLI 安装表；结果未回/通道未接（jsdom 降级/旧 fake）/查询失败一律不拦菜单（点击后由创建链报错），fake/pty 恒可选不入判定
import { useEffect, useState } from "react";
import type { CliInstalledMap, CliKind } from "@kanban/ipc-schema";
import type { ChatTransport } from "./kanban-api";

/** 未装项悬停说明（spec：可悬停查看说明） */
export const CLI_NOT_INSTALLED_HINT = "未安装该 CLI，安装后重新打开菜单即可选用";

/** cli:status 通道的 transport 投影（窄化可选成员，与 use-memory/use-requirement-memory 同口径：未接 = 不可用不拦菜单） */
export type CliStatusChannel = Pick<ChatTransport, "invokeCliStatus">;

/**
 * 菜单打开期间经 transport 拉取安装表：active=false（菜单关闭）不查询；每次打开重新拉取（main 侧未装不缓存——重开即重探）。
 * 返回 null = 尚无结果（不拦菜单）。
 */
export function useCliInstallStatus(transport: CliStatusChannel | null, active: boolean): CliInstalledMap | null {
  const [installed, setInstalled] = useState<CliInstalledMap | null>(null);
  // 通道窄化：transport 未接 invokeCliStatus（旧 fake/桥缺失）时等同不可用
  const invokeCliStatus = transport?.invokeCliStatus;
  useEffect(() => {
    if (!active) return;
    let cancelled = false;
    if (!invokeCliStatus) return; // 通道未接（jsdom/降级）：保持不拦菜单
    invokeCliStatus({ channel: "cli:status" })
      .then((r) => {
        if (!cancelled && r.ok) setInstalled(r.installed);
      })
      .catch(() => undefined); // 查询失败不拦菜单，点击后由创建链报错
    return () => {
      cancelled = true;
    };
  }, [active, invokeCliStatus]);
  return installed;
}

/** 禁用判定：仅三真实 CLI 的显式 false 才灰置（fake/pi 无探测恒可选；结果未回不拦） */
export function isCliUnavailable(installed: CliInstalledMap | null, cli: CliKind): boolean {
  if (!installed) return false;
  // fake / pi 恒可用先行返回：CliKind 含二者而 CliInstalledMap 仅三真实 CLI，显式收窄替代宽化 cast（pi 是内嵌运行时，无 exe 可探测）
  if (cli === "fake" || cli === "pi") return false;
  return installed[cli] === false;
}

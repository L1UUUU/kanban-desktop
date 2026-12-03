// 用途：打包产物驱动的共享 helper（#99 起，gated C 类）—— 以 KANBAN_PACKAGED_EXE 指向的 electron-builder 产物（pack:dir）为
// executablePath 拉起真实应用，并统一测试隔离 env（userData 隔离、三原生 CLI 禁用回落 Fake、去代理、免抢焦点）；未设变量时调用方整文件 skip。
import { _electron, type ElectronApplication, type Page } from "@playwright/test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

/** 打包 exe 路径（约定：apps/desktop/dist/win-unpacked/Kanban Desktop.exe，由 pnpm --filter @kanban/desktop pack:dir 产出） */
export const PACKAGED_EXE = process.env.KANBAN_PACKAGED_EXE;

/** 未设 KANBAN_PACKAGED_EXE 时的 skip 提示（check-gates 计数口径：本调用不带引号标题，不计入用例数） */
export const PACKAGED_SKIP_REASON =
  "未设 KANBAN_PACKAGED_EXE：先 pnpm --filter @kanban/desktop pack:dir，再把 KANBAN_PACKAGED_EXE 指向 apps/desktop/dist/win-unpacked/Kanban Desktop.exe 运行";

/** 代理变量名（本机代理可能失效；Pi 只连本机网关，整机用例一律去掉，避免出网请求被死代理拖住） */
const PROXY_VARS = ["HTTPS_PROXY", "HTTP_PROXY", "ALL_PROXY", "https_proxy", "http_proxy", "all_proxy"];

/** 打包应用启动 env：以测试进程 env 打底，去代理 + 剥离测试用 Fake 开关 + 隔离 userData */
export function packagedLaunchEnv(userData: string, extra: Record<string, string> = {}): Record<string, string> {
  const base: Record<string, string> = {};
  for (const [name, value] of Object.entries(process.env)) {
    if (value === undefined) continue;
    if (PROXY_VARS.includes(name)) continue;
    if (name === "KANBAN_TEST_FAKE_ADAPTER") continue;
    base[name] = value;
  }
  return {
    ...base,
    KANBAN_USER_DATA: userData,
    ...extra,
  };
}

/** 拉起打包应用并取主窗口 */
export async function launchPackagedApp(userData: string, extra: Record<string, string> = {}): Promise<{ app: ElectronApplication; win: Page }> {
  if (!PACKAGED_EXE) throw new Error(PACKAGED_SKIP_REASON);
  const app = await _electron.launch({ executablePath: PACKAGED_EXE, args: [], env: packagedLaunchEnv(userData, extra) });
  const win = await app.firstWindow();
  return { app, win };
}

/**
 * 以 Electron 原生 `--user-data-dir` 隔离拉起打包应用（不设 KANBAN_USER_DATA、不设 KANBAN_TEST_FAKE_ADAPTER、不设 KANBAN_TEST_BOOT_DRAFT_CLI）：
 * 用于生产装配验收（#105 / #107），避免任何测试隔离短路掩盖生产路径，同时不触碰本机用户真实 userData。
 */
export async function launchPackagedAppWithUserDataDir(
  userDataDir: string,
  extra: Record<string, string> = {},
): Promise<{ app: ElectronApplication; win: Page }> {
  if (!PACKAGED_EXE) throw new Error(PACKAGED_SKIP_REASON);
  const env: Record<string, string> = {};
  for (const [name, value] of Object.entries(process.env)) {
    if (value === undefined) continue;
    if (PROXY_VARS.includes(name)) continue;
    if (name === "KANBAN_USER_DATA" || name === "KANBAN_TEST_BOOT_DRAFT_CLI" || name === "KANBAN_TEST_FAKE_ADAPTER") continue;
    env[name] = value;
  }
  const app = await _electron.launch({
    executablePath: PACKAGED_EXE,
    args: [`--user-data-dir=${userDataDir}`],
    env: { ...env, ...extra },
  });
  const win = await app.firstWindow();
  return { app, win };
}

/** 打包应用的运行信息（AC5 证据：app / electron / node 版本与打包态） */
export async function packagedAppInfo(app: ElectronApplication): Promise<{ app: string; version: string; isPackaged: boolean; electron: string; node: string; chrome: string }> {
  return app.evaluate(({ app }) => ({
    app: app.getName(),
    version: app.getVersion(),
    isPackaged: app.isPackaged,
    electron: process.versions.electron,
    node: process.versions.node,
    chrome: process.versions.chrome,
  }));
}

/** 日志条目（<userData>/logs/*.jsonl 每行形状，见 electron/main/logger.ts） */
export interface UserLogEntry {
  ts: string;
  level: string;
  source: string;
  scope: string;
  message: string;
}

/** 读取本次 userData 下全部日志条目（logs 目录不存在时为空） */
export function readUserLogs(userData: string): UserLogEntry[] {
  const dir = join(userData, "logs");
  let names: string[];
  try {
    names = readdirSync(dir);
  } catch {
    return [];
  }
  const out: UserLogEntry[] = [];
  for (const name of names.filter((n) => n.endsWith(".jsonl")).sort()) {
    for (const line of readFileSync(join(dir, name), "utf8").split("\n")) {
      const trimmed = line.trim();
      if (!trimmed) continue;
      try {
        out.push(JSON.parse(trimmed) as UserLogEntry);
      } catch {
        /* 非 JSON 行（截断尾行）跳过 */
      }
    }
  }
  return out;
}

/** 轮询等待日志中出现匹配条目（worker 日志经 IPC 异步到达） */
export async function waitForUserLog(userData: string, pattern: RegExp, timeoutMs: number): Promise<UserLogEntry> {
  const start = Date.now();
  for (;;) {
    const hit = readUserLogs(userData).find((e) => pattern.test(e.message));
    if (hit) return hit;
    if (Date.now() - start > timeoutMs) throw new Error(`等待日志超时（${timeoutMs}ms）：${pattern}`);
    await new Promise((r) => setTimeout(r, 200));
  }
}

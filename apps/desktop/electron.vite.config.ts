// 用途：electron-vite 三段构建配置（main / preload / renderer）；workspace 包以 TS 源打进 bundle，其余依赖外置
import { defineConfig, externalizeDepsPlugin } from "electron-vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import { readFileSync } from "node:fs";
import { findPackageJSON } from "node:module";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

// workspace 内部包不外置：以 TS 源码直接编译进产物（外部依赖如 electron 才走 require 外置）
// #36 补 @kanban/memory：#30 起 db.ts 引用其 DDL，外置会在运行期以 ESM 加载 TS 源（extensionless 解析失败，应用启动即崩）
// workspace 包声明的第三方运行时依赖里「只能以 ESM 加载」的包（如 @kanban/cli-host 的 Pi SDK，#99）必须外置：
// 它们只能在运行时经 `await import()` 加载，打进 CJS bundle 会被编译成 require() 而启动即崩（ERR_PACKAGE_PATH_NOT_EXPORTED）。
// 名单由各包 package.json 的 dependencies 派生并按已安装包的 exports 条件判定，不在 build 配置里手抄版本；
// 同时具备 require/default 条件的包（如 zod）照旧打进 bundle，既有行为不变。
const workspacePackages = ["@kanban/ipc-schema", "@kanban/cli-host", "@kanban/tracker", "@kanban/memory"];
const workspaceEsmOnlyDeps = (() => {
  const out = new Set<string>();
  for (const name of workspacePackages) {
    const pkg = JSON.parse(readFileSync(resolve(__dirname, `../../packages/${name.replace("@kanban/", "")}/package.json`), "utf8")) as {
      dependencies?: Record<string, string>;
    };
    for (const dep of Object.keys(pkg.dependencies ?? {})) {
      if (dep.startsWith("@kanban/")) continue;
      // findPackageJSON 按包作用域解析：纯 ESM 包的 exports 没有 require 条件，createRequire().resolve 会直接抛错；
      // 基准取本包 package.json 的真实路径（配置文件会被 electron-vite 临时打包，不能用 import.meta.url）
      const pkgJsonPath = findPackageJSON(dep, pathToFileURL(resolve(__dirname, "package.json")).href);
      if (!pkgJsonPath) throw new Error(`workspace 依赖未安装，无法判定模块格式：${dep}`);
      const installed = JSON.parse(readFileSync(pkgJsonPath, "utf8")) as { type?: string; exports?: unknown };
      if (isEsmOnly(installed)) out.add(dep);
    }
  }
  return [...out];
})();

/** 只能以 ESM 加载的包：根 exports 条件里没有 require/default/node（或无 exports 但 type=module） */
function isEsmOnly(pkg: { type?: string; exports?: unknown }): boolean {
  const dot = (pkg.exports as Record<string, unknown> | undefined)?.["."];
  if (dot && typeof dot === "object" && !Array.isArray(dot)) {
    const conditions = Object.keys(dot as Record<string, unknown>);
    return conditions.length > 0 && !conditions.some((c) => c === "require" || c === "default" || c === "node");
  }
  return pkg.type === "module";
}

// 生产 CSP：脚本仅自身源（禁远程/内联脚本）、样式放宽 unsafe-inline（Tailwind/Vite 打包注入）、数据字体/图片放行
// dev 不注入（HMR websocket 与 React Fast Refresh 内联脚本需要；electron-vite 模板同款做法）
const PROD_CSP =
  "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; font-src 'self' data:; connect-src 'self'";

export default defineConfig({
  main: {
    // spec A 冻结布局为 electron/（非 electron-vite 默认的 src/main），入口显式声明；
    // cli-host-worker = utilityProcess 托管入口（ADR-0001；cli-host 包以 TS 源打进 bundle）
    build: {
      lib: {
        entry: {
          index: resolve(__dirname, "electron/main/index.ts"),
          "cli-host-worker": resolve(__dirname, "../../packages/cli-host/src/host/worker.ts"),
        },
      },
    },
    plugins: [externalizeDepsPlugin({ exclude: workspacePackages, include: workspaceEsmOnlyDeps })],
  },
  preload: {
    build: {
      lib: { entry: resolve(__dirname, "preload/index.ts") },
    },
    plugins: [externalizeDepsPlugin({ exclude: workspacePackages })],
  },
  renderer: {
    root: "src",
    // spec A 布局：src/ 即 renderer 根（index.html 在 src/ 下，非约定的 src/renderer/），入口显式声明
    build: {
      rollupOptions: { input: resolve(__dirname, "src/index.html") },
    },
    plugins: [
      react(),
      tailwindcss(),
      // 仅生产构建向 index.html 注入 CSP meta（apply: build —— dev server 不经过此插件）
      {
        name: "csp-meta-prod-only",
        apply: "build",
        transformIndexHtml(html: string): string {
          return html.replace(
            "</title>",
            `</title>\n    <meta http-equiv="Content-Security-Policy" content="${PROD_CSP}" />`,
          );
        },
      },
    ],
    resolve: {
      alias: {
        "@": resolve(__dirname, "src"),
      },
    },
  },
});

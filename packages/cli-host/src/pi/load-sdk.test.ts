// 用途：Pi SDK 加载单点的密封测试（#99）—— P8 回归：仓内禁止对该纯 ESM 包的静态 import（会被编译成 require()，Worker 启动即崩）；
// 以及加载单点行为：真实 SDK 可在 Node 下动态加载、版本与依赖声明一致、重复调用共享同一 Promise
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { PI_SDK_PACKAGE, loadPiSdk } from "./load-sdk";

const SRC_ROOT = join(__dirname, "..");

/** 递归收集 cli-host 源码里的 TS 文件（测试文件与 node_modules 除外） */
function listSourceFiles(dir: string, acc: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    if (name === "node_modules") continue;
    const full = join(dir, name);
    if (statSync(full).isDirectory()) listSourceFiles(full, acc);
    else if (name.endsWith(".ts") && !name.endsWith(".test.ts")) acc.push(full);
  }
  return acc;
}

/**
 * 静态 import / export 子句且模块说明符为 Pi SDK：语句起点是 import / export-from（`import type` 编译期擦除，不在此列）。
 * 动态 `import("…")` 出现在表达式位置（`x = import(…)`、`typeof import(…)`），不匹配；
 * `export const X = "包名"` 这类带初始化的声明因缺少 from 也不匹配。
 */
const PI_SPEC = `["']@earendil-works\\/pi-coding-agent["']`;
const NOT_IMPORT_OR_EXPORT_CLAUSE = `type\\b|const\\b|let\\b|var\\b|function\\b|class\\b|interface\\b|enum\\b|declare\\b|default\\b|async\\b`;
const STATIC_PI_IMPORT = new RegExp(
  `(?:^|[\\n;])[ \\t]*import[ \\t]+(?!type\\b)(?:[^'"\\\`;]*?\\bfrom[ \\t]*)?${PI_SPEC}` +
    `|(?:^|[\\n;])[ \\t]*export[ \\t]+(?!${NOT_IMPORT_OR_EXPORT_CLAUSE})[^'"\\\`;]*?\\bfrom[ \\t]*${PI_SPEC}`,
);

describe("P8 回归：Pi SDK 只能动态 import", () => {
  it("cli-host 源码里没有对 @earendil-works/pi-coding-agent 的静态 import / export-from", () => {
    const offenders = listSourceFiles(SRC_ROOT)
      .filter((file) => STATIC_PI_IMPORT.test(readFileSync(file, "utf8")))
      .map((file) => file.slice(SRC_ROOT.length + 1).replace(/\\/g, "/"));
    expect(offenders).toEqual([]);
  });

  it("静态子句的正则确实能抓到违规写法、且不误伤合法写法（防断言空转）", () => {
    const bad = [
      `import { createAgentSession } from "@earendil-works/pi-coding-agent";`,
      `import sdk from "@earendil-works/pi-coding-agent";`,
      `import * as pi from "@earendil-works/pi-coding-agent";`,
      `export * from "@earendil-works/pi-coding-agent";`,
      `export { createAgentSession } from "@earendil-works/pi-coding-agent";`,
      `import "@earendil-works/pi-coding-agent";`,
      `const a = 1;\nimport { x } from "@earendil-works/pi-coding-agent";\nconst b = 2;`,
    ];
    const ok = [
      `const sdk = await import("@earendil-works/pi-coding-agent");`,
      `export type PiSdk = typeof import("@earendil-works/pi-coding-agent");`,
      `export const PI_SDK_PACKAGE = "@earendil-works/pi-coding-agent";`,
      `pending = import("@earendil-works/pi-coding-agent").catch((e) => {});`,
      `import type { Model } from "@earendil-works/pi-coding-agent";`,
      `import { AdapterError } from "../adapter";`,
      `import { ModelRuntime } from "@earendil-works/pi-ai";`,
      `export * from "./pi-adapter";`,
    ];
    for (const text of bad) expect(STATIC_PI_IMPORT.test(text), `应判违规：${text}`).toBe(true);
    for (const text of ok) expect(STATIC_PI_IMPORT.test(text), `不应误伤：${text}`).toBe(false);
  });
});

describe("loadPiSdk（真实 SDK，经动态 import）", () => {
  it("重复调用返回同一 Promise；VERSION 与 cli-host 依赖声明的精确版本一致", async () => {
    const first = loadPiSdk();
    expect(loadPiSdk()).toBe(first);
    const sdk = await first;
    const declared = (JSON.parse(readFileSync(join(SRC_ROOT, "../package.json"), "utf8")) as { dependencies: Record<string, string> })
      .dependencies[PI_SDK_PACKAGE];
    expect(declared).toMatch(/^\d+\.\d+\.\d+$/);
    expect(sdk.VERSION).toBe(declared);
    expect(typeof sdk.createAgentSession).toBe("function");
  }, 30_000);
});

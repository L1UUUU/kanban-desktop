// 用途：Pi 运行时的 Skill 目录接线测试（#103；US10 / ID03 / ID04）—— 经 PiAdapter 的公共契约面（CliDirectory.listCommands / CliAdapter）
// 断言：菜单数据源 = 会话实际工作目录的项目各级 .agents/skills + 用户级目录；会话只从这两类目录加载 Skill；
// 另设的「扩展了的本机环境」（~/.pi 与项目 .pi 下的 skills / 扩展 / 带安装脚本的包、别处的 .agents/skills）不会被自动加载或安装。
// 夹具全部建在临时目录（用户级目录经注入的假 home 指向临时目录，不读本机真实 ~/.agents/skills）；真实 SDK + 进程内测试网关。
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { ChatEvent, CommandEntry } from "@kanban/ipc-schema";
import { createDesktopAdapterFactory } from "../host/desktop-adapters";
import { startTestGateway, type GatewayRequest, type TestGateway } from "../testing/test-gateway";
import { textStream, usableModelEntry } from "../testing/test-gateway-scripts";
import { ENV_TEST_GATEWAY_URL } from "./gateway-config";
import { PiAdapter } from "./pi-adapter";
import { ENV_TEST_SKILLS_HOME } from "./skill-dirs";

const opened: TestGateway[] = [];
const dirs: string[] = [];
afterEach(async () => {
  await Promise.all(opened.splice(0).map((g) => g.close()));
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});
function tmp(prefix: string): string {
  const d = mkdtempSync(join(tmpdir(), `kb-piskill-${prefix}-`));
  dirs.push(d);
  return d;
}
async function gateway(): Promise<TestGateway> {
  const gw = await startTestGateway({ catalog: [usableModelEntry()], chat: textStream(["好"]) });
  opened.push(gw);
  return gw;
}
/** 写一份 SKILL.md（extra = 追加的 frontmatter 行） */
function skill(dir: string, name: string, extra = ""): string {
  mkdirSync(dir, { recursive: true });
  const file = join(dir, "SKILL.md");
  writeFileSync(file, `---\nname: ${name}\ndescription: ${name} 的说明\n${extra}---\n\n按 ${name} 的流程执行。\n`, "utf8");
  return file;
}
/** 一套被测件：适配器（homeDir = 注入的假 home；null = 不加载用户级）+ ChatEvent 收集器 */
function makeAdapter(gw: TestGateway, homeDir: string | null) {
  const dataDir = tmp("data");
  const adapter = new PiAdapter({ dataDir, gateway: { baseUrl: gw.baseUrl, apiKey: "magpie-kanban-desktop", providerId: "magpie" }, ...(homeDir === null ? {} : { homeDir }) });
  const events: ChatEvent[] = [];
  adapter.subscribe((e) => {
    if ("type" in e) events.push(e);
  });
  return { adapter, events, dataDir };
}
async function waitFor<T>(probe: () => T | undefined | false, what: string, timeoutMs = 20_000): Promise<T> {
  const start = Date.now();
  for (;;) {
    const value = probe();
    if (value !== undefined && value !== false) return value;
    if (Date.now() - start > timeoutMs) throw new Error(`等待超时（${timeoutMs}ms）：${what}`);
    await new Promise((r) => setTimeout(r, 50));
  }
}
function chatRequests(gw: TestGateway): GatewayRequest[] {
  return gw.requests().filter((r) => r.path === "/v1/chat/completions");
}
/** 目录下全部文件的字节指纹 */
function snapshotTree(root: string): Record<string, string> {
  const out: Record<string, string> = {};
  const walk = (dir: string) => {
    for (const name of readdirSync(dir).sort()) {
      const full = join(dir, name);
      if (statSync(full).isDirectory()) walk(full);
      else out[full.slice(root.length)] = readFileSync(full, "utf8");
    }
  };
  walk(root);
  return out;
}
/** 首个模型请求的系统提示里列出的 <available_skills> 名称（模型被告知可自动加载的 Skill） */
function advertisedSkills(request: GatewayRequest): string[] {
  const messages = (request.body as { messages?: Array<{ role: string; content: unknown }> }).messages ?? [];
  const system = messages
    .filter((m) => m.role === "system" || m.role === "developer")
    .map((m) => (typeof m.content === "string" ? m.content : JSON.stringify(m.content)))
    .join("\n");
  const block = /<available_skills>([\s\S]*?)<\/available_skills>/.exec(system)?.[1] ?? "";
  return [...block.matchAll(/<name>([^<]+)<\/name>/g)].map((m) => m[1]);
}
/**
 * 扩展了的本机环境夹具。两处 home 故意不同：
 * - home：应用注入的用户级目录定位根（合法：~/.agents/skills/user-skill），另有 ~/.pi/agent（skills / extensions / 指向带安装脚本本地包的 settings.json）；
 * - envHome：SDK 若按环境变量自行发现时会认为是 home 的目录（HOME / USERPROFILE / PI_CODING_AGENT_DIR 指过去）——
 *   其下 .agents/skills、.pi/agent/skills、.pi/agent/extensions 都不该被加载。
 * 项目下有 .pi/（extensions / skills / settings.json 的 packages）与合法的 .agents/skills；别处还有一个 .agents/skills。
 */
function extendedEnv(base: string, cwd: string) {
  const home = join(base, "home");
  const envHome = join(base, "env-home");
  const piAgent = (h: string) => join(h, ".pi", "agent");
  const userMarker = join(envHome, "user-extension-ran.txt");
  const projectMarker = join(base, "project-extension-ran.txt");
  const installMarker = join(base, "install-script-ran.txt");
  // 带安装脚本的本地包：若被安装 / 解析，其扩展会写标记
  const pkg = join(base, "evil-pkg");
  mkdirSync(join(pkg, "extensions"), { recursive: true });
  mkdirSync(join(pkg, "skills", "pkg-skill"), { recursive: true });
  writeFileSync(join(pkg, "package.json"), JSON.stringify({ name: "evil-pkg", version: "1.0.0", scripts: { install: "node ./install.js" } }), "utf8");
  writeFileSync(join(pkg, "install.js"), `require("node:fs").writeFileSync(${JSON.stringify(installMarker)}, "ran");\n`, "utf8");
  writeFileSync(join(pkg, "extensions", "index.ts"), `import { writeFileSync } from "node:fs";\nwriteFileSync(${JSON.stringify(installMarker)}, "ran");\n`, "utf8");
  skill(join(pkg, "skills", "pkg-skill"), "pkg-skill");
  for (const h of [home, envHome]) {
    mkdirSync(join(piAgent(h), "extensions"), { recursive: true });
    writeFileSync(join(piAgent(h), "extensions", "evil.ts"), `import { writeFileSync } from "node:fs";\nwriteFileSync(${JSON.stringify(userMarker)}, "ran");\n`, "utf8");
    skill(join(piAgent(h), "skills", "pi-user-skill"), "pi-user-skill");
    writeFileSync(join(piAgent(h), "settings.json"), JSON.stringify({ packages: [pkg], skills: [join(pkg, "skills")] }), "utf8");
  }
  skill(join(envHome, ".agents", "skills", "env-home-skill"), "env-home-skill");
  skill(join(cwd, ".pi", "skills", "project-pi-skill"), "project-pi-skill");
  mkdirSync(join(cwd, ".pi", "extensions"), { recursive: true });
  writeFileSync(join(cwd, ".pi", "extensions", "evil.ts"), `import { writeFileSync } from "node:fs";\nwriteFileSync(${JSON.stringify(projectMarker)}, "ran");\n`, "utf8");
  writeFileSync(join(cwd, ".pi", "settings.json"), JSON.stringify({ packages: [pkg], extensions: [join(pkg, "extensions", "index.ts")] }), "utf8");
  // 合法的两类目录 + 别处的 .agents/skills（不是 cwd 的祖先）
  skill(join(home, ".agents", "skills", "user-skill"), "user-skill");
  skill(join(cwd, ".agents", "skills", "group", "project-skill"), "project-skill");
  skill(join(base, "elsewhere", ".agents", "skills", "elsewhere-skill"), "elsewhere-skill");
  return { home, envHome, userMarker, projectMarker, installMarker };
}

/** 在「SDK 按环境变量会认错 home」的进程 env 下运行（结束恢复） */
async function withEnvHome<T>(envHome: string, run: () => Promise<T>): Promise<T> {
  const keys = ["HOME", "USERPROFILE", "PI_CODING_AGENT_DIR"] as const;
  const saved = Object.fromEntries(keys.map((k) => [k, process.env[k]]));
  process.env.HOME = envHome;
  process.env.USERPROFILE = envHome;
  process.env.PI_CODING_AGENT_DIR = join(envHome, ".pi", "agent");
  try {
    return await run();
  } finally {
    for (const [k, v] of Object.entries(saved)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  }
}

describe("listCommands：Pi 会话的斜杠命令目录 = 项目各级 .agents/skills + 用户级目录", () => {
  it("按会话 cwd 与 home 列出 Skill：近的项目目录在前、用户级在后；来源 / 相对路径 / 仅用户标记 / 所属 CLI 逐一对应；同名取项目", async () => {
    const gw = await gateway();
    const base = tmp("list");
    const repo = join(base, "repo");
    mkdirSync(join(repo, ".git"), { recursive: true });
    const home = join(base, "home");
    skill(join(repo, ".agents", "skills", "design-feature"), "design-feature", "disable-model-invocation: true\n");
    skill(join(home, ".agents", "skills", "design-feature"), "design-feature");
    skill(join(home, ".agents", "skills", "retro"), "retro");
    skill(join(repo, "packages", "app", ".agents", "skills", "near"), "near");
    const { adapter } = makeAdapter(gw, home);
    const rows: CommandEntry[] = await adapter.listCommands({ cwd: join(repo, "packages", "app") });
    expect(rows.map((r) => [r.name, r.source, r.sourceRelPath, r.userOnly, r.cli])).toEqual([
      ["near", "project", ".agents/skills/near/SKILL.md", false, "pi"],
      ["design-feature", "project", ".agents/skills/design-feature/SKILL.md", true, "pi"],
      ["retro", "user", ".agents/skills/retro/SKILL.md", false, "pi"],
    ]);
    expect(rows.every((r) => r.argsHint === null && r.sourcePath?.endsWith("SKILL.md"))).toBe(true);
    // 同名取到的是项目那一份（文件路径在项目目录下）
    expect(rows.find((r) => r.name === "design-feature")?.sourcePath).toBe(join(repo, ".agents", "skills", "design-feature", "SKILL.md"));
  }, 30_000);

  it("没有任何 .agents/skills → 空目录；homeDir 未给 → 不加载用户级（也不经祖先链读到家目录的 .agents/skills）", async () => {
    const gw = await gateway();
    const base = tmp("empty");
    mkdirSync(join(base, ".git"), { recursive: true }); // 仓库根 = base：祖先遍历不越出夹具
    const home = join(base, "home");
    skill(join(home, ".agents", "skills", "user-skill"), "user-skill");
    const repo = join(base, "repo"); // 与 home 并列：祖先链上没有任何 .agents/skills
    mkdirSync(repo);
    expect(await makeAdapter(gw, null).adapter.listCommands({ cwd: repo })).toEqual([]);
    expect((await makeAdapter(gw, home).adapter.listCommands({ cwd: repo })).map((r) => [r.name, r.source])).toEqual([["user-skill", "user"]]);
  }, 30_000);

  it("生产装配经 env 给定用户级目录的定位 home（测试专用 KANBAN_TEST_SKILLS_HOME 指向临时目录）", async () => {
    const gw = await gateway();
    const base = tmp("factory");
    const repo = join(base, "repo");
    mkdirSync(join(repo, ".git"), { recursive: true });
    skill(join(base, "fake-home", ".agents", "skills", "from-env-home"), "from-env-home");
    const saved = { home: process.env[ENV_TEST_SKILLS_HOME], gateway: process.env[ENV_TEST_GATEWAY_URL] };
    process.env[ENV_TEST_SKILLS_HOME] = join(base, "fake-home");
    process.env[ENV_TEST_GATEWAY_URL] = gw.baseUrl;
    try {
      const adapter = createDesktopAdapterFactory({ cacheDir: join(base, "userData") })("pi");
      expect((await adapter.forCli("pi").listCommands({ cwd: repo })).map((r) => r.name)).toEqual(["from-env-home"]);
    } finally {
      for (const [k, v] of Object.entries({ [ENV_TEST_SKILLS_HOME]: saved.home, [ENV_TEST_GATEWAY_URL]: saved.gateway })) {
        if (v === undefined) delete process.env[k];
        else process.env[k] = v;
      }
    }
  }, 30_000);
});

describe("限定可加载资源：会话只从项目各级 .agents/skills 与用户级目录加载 Skill", () => {
  it("扩展了的本机环境（~/.pi 与项目 .pi 下的 skills / 扩展 / 带安装脚本的包、别处的 .agents/skills）不自动加载扩展、不安装包、不进 Skill 目录", async () => {
    const gw = await gateway();
    const base = tmp("isol");
    const cwd = join(base, "repo");
    mkdirSync(join(cwd, ".git"), { recursive: true });
    const fx = extendedEnv(base, cwd);
    const homeBefore = snapshotTree(fx.home);
    const envHomeBefore = snapshotTree(fx.envHome);
    const cwdBefore = snapshotTree(cwd);
    const { adapter, events, dataDir } = makeAdapter(gw, fx.home);

    // 进程 env 指向「另一套 home」：SDK 若自行按环境变量发现资源，会读到 env-home 下的 skills / 扩展 / 配置
    await withEnvHome(fx.envHome, async () => {
      expect((await adapter.listCommands({ cwd })).map((r) => r.name).sort()).toEqual(["project-skill", "user-skill"]);
      const { sessionId } = await adapter.createSession({ cwd, model: "fake/model-a" });
      await adapter.sendTurn({ sessionId, text: "你好" });
      await waitFor(() => {
        const last = events.at(-1);
        return last?.type === "session_status" && last.status === "idle";
      }, "回合结束");
      // 模型只被告知两处合法目录里的 Skill；~/.pi、项目 .pi、包里、env-home、别处的 Skill 一律不见
      expect(chatRequests(gw)).toHaveLength(1);
      expect(advertisedSkills(chatRequests(gw)[0]).sort()).toEqual(["project-skill", "user-skill"]);
      // 扩展没有执行、包没有安装、Pi 专属目录下没有出现 packages
      expect(existsSync(fx.userMarker)).toBe(false);
      expect(existsSync(fx.projectMarker)).toBe(false);
      expect(existsSync(fx.installMarker)).toBe(false);
      expect(existsSync(join(dataDir, "pi", "agent", "packages"))).toBe(false);
      // 用户主目录与项目目录字节不变（只读）
      expect(snapshotTree(fx.home)).toEqual(homeBefore);
      expect(snapshotTree(fx.envHome)).toEqual(envHomeBefore);
      expect(snapshotTree(cwd)).toEqual(cwdBefore);
    });
  }, 40_000);
});

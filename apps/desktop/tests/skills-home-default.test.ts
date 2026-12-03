// 用途：测试运行器默认隔离用户级 Skill 目录的回归测试（#103 / US10）—— Pi 运行时在生产装配下默认从「当前用户主目录」的 ~/.agents/skills
// 加载用户级 Skill；整机 e2e 与经真实工厂起 Pi 会话的 rig 测试不应读到测试机上那份真实目录。断言：
// ① 注入函数：未设即给缺省（一个确定不存在的目录），已设不覆盖；
// ② desktop vitest（node project）与 Playwright config 加载时注入缺省（已显式设置则保留，见纯函数用例）；
// ③ 缺省配置下经真实工厂建 Pi 会话，不读取「用户主目录」下的 Skill——用临时目录扮演主目录并放一个哨兵 Skill（不依赖本机真实目录）；
//    对照：去掉缺省值后同一工厂会读到哨兵，证明起保护作用的正是运行器缺省值（生产装配读真实主目录的行为不变）。
import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { AdapterEvent, ChatEvent } from "@kanban/ipc-schema";
import { createDesktopAdapterFactory, type CliAdapter } from "@kanban/cli-host";
import { DEFAULT_MODEL_ID, startTestGateway, textStream, usableModelEntry, type GatewayRequest, type TestGateway } from "@kanban/cli-host/testing";
import { defaultTestSkillsHome, ensureTestSkillsEnv } from "../../../scripts/test-skills-env";
import { rmTmpDir } from "./rm-tmp-dir";

const roots: string[] = [];
const gateways: TestGateway[] = [];
afterEach(async () => {
  await Promise.all(gateways.splice(0).map((g) => g.close()));
  for (const r of roots.splice(0)) rmTmpDir(r);
});

/** 临时目录（用例结束后清理） */
function tmp(prefix: string): string {
  const d = mkdtempSync(join(tmpdir(), `kb-skills-env-${prefix}-`));
  roots.push(d);
  return d;
}

/** 写一份带 description 的 SKILL.md */
function writeSkill(dir: string, name: string): void {
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "SKILL.md"), `---\nname: ${name}\ndescription: ${name} 的说明\n---\n\n按 ${name} 的流程执行。\n`, "utf8");
}

/** 起测试网关（一条可用模型，固定文本回复） */
async function gateway(): Promise<TestGateway> {
  const gw = await startTestGateway({ catalog: [usableModelEntry()], chat: textStream(["好"]) });
  gateways.push(gw);
  return gw;
}

/** 在给定的进程 env 下运行，结束后恢复涉及的变量（期间被删除的也恢复） */
async function withEnv(overrides: Record<string, string>, run: () => Promise<void>): Promise<void> {
  const saved = Object.fromEntries(Object.keys(overrides).map((k) => [k, process.env[k]]));
  Object.assign(process.env, overrides);
  try {
    await run();
  } finally {
    for (const [k, v] of Object.entries(saved)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  }
}

/** 一次对话请求里系统提示的文本 */
function systemText(request: GatewayRequest): string {
  const messages = (request.body as { messages?: Array<{ role: string; content: unknown }> }).messages ?? [];
  return messages
    .filter((m) => m.role === "system" || m.role === "developer")
    .map((m) => (typeof m.content === "string" ? m.content : JSON.stringify(m.content)))
    .join("\n");
}

/** 经真实工厂取 Pi 适配器（生产装配同一条路径：homeDir 由 skillHomeFromEnv 从进程 env 读出）；目录级命令（listCommands / createSession）经 forCli("pi") 取 */
function piFromFactory(): CliAdapter {
  return createDesktopAdapterFactory({ cacheDir: tmp("data") })("pi");
}

describe("ensureTestSkillsEnv（给测试进程注入缺省）", () => {
  it("未设 → 给缺省，且缺省是一个确定不存在的目录（其下没有 .agents/skills）；已显式设置 → 不覆盖", () => {
    const env: NodeJS.ProcessEnv = {};
    expect(ensureTestSkillsEnv(env)).toBe(defaultTestSkillsHome());
    expect(env.KANBAN_TEST_SKILLS_HOME).toBe(defaultTestSkillsHome());
    expect(existsSync(defaultTestSkillsHome())).toBe(false);
    expect(existsSync(join(defaultTestSkillsHome(), ".agents", "skills"))).toBe(false);
    const explicit = { KANBAN_TEST_SKILLS_HOME: "C:\\tmp\\my-skills-home" };
    expect(ensureTestSkillsEnv(explicit)).toBe("C:\\tmp\\my-skills-home");
  });
});

describe("测试运行器配置：启动时已注入缺省", () => {
  it("desktop vitest（node project）：进程 env 里的定位根 = 缺省值", () => {
    expect(process.env.KANBAN_TEST_SKILLS_HOME).toBe(defaultTestSkillsHome());
  });

  it("Playwright config：加载即注入缺省（模块注册表按测试文件独立——先删掉变量再做本文件的首次导入；「已设置不覆盖」见上面的纯函数用例）", async () => {
    const saved = process.env.KANBAN_TEST_SKILLS_HOME;
    try {
      delete process.env.KANBAN_TEST_SKILLS_HOME;
      await import("../playwright.config");
      expect(process.env.KANBAN_TEST_SKILLS_HOME).toBe(defaultTestSkillsHome());
    } finally {
      if (saved === undefined) delete process.env.KANBAN_TEST_SKILLS_HOME;
      else process.env.KANBAN_TEST_SKILLS_HOME = saved;
    }
  });
});

describe("经真实工厂建 Pi 会话：缺省配置下不读取「用户主目录」下的 Skill", () => {
  it("主目录里放一个哨兵 Skill：缺省配置下命令目录为空、会话的系统提示里没有任何 Skill；去掉缺省值后同一工厂读到哨兵（对照）", async () => {
    // 用临时目录扮演「当前用户主目录」（os.homedir() 在 Windows 上读 USERPROFILE）
    const fakeHome = tmp("home");
    writeSkill(join(fakeHome, ".agents", "skills", "sentinel-skill"), "sentinel-skill");
    const cwd = tmp("cwd");
    mkdirSync(join(cwd, ".git"), { recursive: true }); // 仓库根即 cwd：项目级目录的祖先遍历不越出夹具
    const gw = await gateway();
    await withEnv({ USERPROFILE: fakeHome, HOME: fakeHome, KANBAN_TEST_GATEWAY_URL: gw.baseUrl }, async () => {
      expect(homedir()).toBe(fakeHome); // 前提：进程眼里的「用户主目录」已是夹具

      // 缺省配置（运行器启动时注入的、不存在的定位根）
      expect(process.env.KANBAN_TEST_SKILLS_HOME).toBe(defaultTestSkillsHome());
      const isolated = piFromFactory();
      expect(await isolated.forCli("pi").listCommands({ cwd })).toEqual([]);
      const { sessionId } = await isolated.forCli("pi").createSession({ cwd, model: DEFAULT_MODEL_ID });
      const events: AdapterEvent[] = [];
      isolated.subscribe((e: AdapterEvent) => events.push(e));
      await isolated.sendTurn({ sessionId, text: "你好" });
      const start = Date.now();
      for (;;) {
        const last = events.filter((e): e is ChatEvent => "type" in e && e.sessionId === sessionId).at(-1);
        if (last?.type === "session_status" && last.status === "idle") break;
        if (Date.now() - start > 30_000) throw new Error("等待超时：回合结束");
        await new Promise((r) => setTimeout(r, 25));
      }
      const requests = gw.requests().filter((r) => r.path === "/v1/chat/completions");
      expect(requests).toHaveLength(1);
      expect(systemText(requests[0])).not.toContain("<available_skills>");
      expect(systemText(requests[0])).not.toContain("sentinel-skill");

      // 对照：去掉运行器缺省值 → 生产装配读「用户主目录」→ 哨兵出现在命令目录里
      delete process.env.KANBAN_TEST_SKILLS_HOME;
      const leaking = piFromFactory();
      expect((await leaking.forCli("pi").listCommands({ cwd })).map((c) => c.name)).toEqual(["sentinel-skill"]);
    });
  }, 60_000);
});

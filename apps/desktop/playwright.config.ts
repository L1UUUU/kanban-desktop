// 用途：Playwright E2E 编排 —— 目标为 electron-vite 构建产物（out/ 目录即应用形态），无浏览器工程
import { defineConfig } from "@playwright/test";
import { ensureTestModelEnv } from "../../scripts/test-model-env";
import { ensureTestSkillsEnv } from "../../scripts/test-skills-env";

// 真实 CLI 集（kanban-real / memory-real）启动的 Electron worker 经 env 继承拿到白名单，不烧昂贵模型
ensureTestModelEnv();

// E2E 默认免打扰：被测 Electron 经 env 继承改走 showInactive（不抢前台焦点）；需真前台时外部设 KANBAN_E2E_NO_FOCUS=0 覆盖
process.env.KANBAN_E2E_NO_FOCUS ||= "1";

// #103：整机测试默认不加载用户级 Skill——被测应用以测试进程 env 打底启动，KANBAN_TEST_SKILLS_HOME 缺省指向一个不存在的目录并随之继承，
// 整机用例不会读到测试机真实的 ~/.agents/skills；需要用户级 Skill 的用例在自己的 launch env 里显式指向临时目录（见 pi-skill.spec.ts）
ensureTestSkillsEnv();

export default defineConfig({
  testDir: "./e2e",
  timeout: 60_000,
  fullyParallel: false,
  workers: 1,
  reporter: [["list"]],
});

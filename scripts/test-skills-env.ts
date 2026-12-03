// 用途：测试运行器默认隔离用户级 Skill 目录 —— Pi 运行时在生产装配下默认从当前用户主目录的 ~/.agents/skills 加载用户级 Skill（US10）；
// 整机 e2e 与经真实工厂起 Pi 会话的 rig 测试不应读到测试机上那份真实目录（内容不受测试控制，会让结果随机器而异）。
// 由 Playwright config 与 desktop vitest config（node project）加载：把 KANBAN_TEST_SKILLS_HOME 缺省指向一个确定不存在的目录
//（= 不加载用户级 Skill）；显式设置的值优先——需要用户级 Skill 的用例把它指向自己的临时目录（见 pi-skill.spec.ts）。不进生产装配。
import { tmpdir } from "node:os";
import { join } from "node:path";

/** 缺省定位根：一个不存在的目录（没有任何代码创建它），其下的 .agents/skills 自然不存在 → 没有用户级 Skill */
export function defaultTestSkillsHome(): string {
  return join(tmpdir(), "kanban-no-user-skills");
}

/**
 * 给进程注入缺省值（已显式设置则不覆盖）；被测应用与 cli-host Worker 以测试进程 env 打底启动，缺省值经 env 继承生效。
 * 返回生效的定位根。
 */
export function ensureTestSkillsEnv(env: NodeJS.ProcessEnv = process.env): string {
  if (!env.KANBAN_TEST_SKILLS_HOME) env.KANBAN_TEST_SKILLS_HOME = defaultTestSkillsHome();
  return env.KANBAN_TEST_SKILLS_HOME;
}

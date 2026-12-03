// 用途：desktop 单测编排 —— renderer 组件（jsdom）与主进程纯 Node 模块（node）两个 project
import { defineConfig } from "vitest/config";
import react from "@vitejs/plugin-react";
import { resolve } from "node:path";
import { ensureTestSkillsEnv } from "../../scripts/test-skills-env";

export default defineConfig({
  test: {
    projects: [
      {
        plugins: [react()],
        resolve: {
          alias: {
            "@": resolve(__dirname, "src"),
            "@kanban/ipc-schema": resolve(__dirname, "../../packages/ipc-schema/src/index.ts"),
          },
        },
        test: {
          name: "renderer",
          environment: "jsdom",
          include: ["src/**/*.test.{ts,tsx}"],
          globals: true,
        },
      },
      {
        resolve: {
          alias: {
            "@kanban/ipc-schema": resolve(__dirname, "../../packages/ipc-schema/src/index.ts"),
          },
        },
        test: {
          name: "node",
          environment: "node",
          include: ["electron/**/*.test.ts", "tests/**/*.test.ts"],
          globals: true,
          // SQLite 重负载用例在共享机器高负载下会超默认 5s（隔离复跑仅数百 ms），放宽以消除负载型假红
          testTimeout: 20_000,
          // #103：经真实工厂起 Pi 会话的 rig 测试默认不加载用户级 Skill——KANBAN_TEST_SKILLS_HOME 缺省指向一个不存在的目录，
          // 不读测试机真实的 ~/.agents/skills；需要用户级 Skill 的用例显式把它指向自己的临时目录（显式值优先，缺省不覆盖）
          env: { KANBAN_TEST_SKILLS_HOME: ensureTestSkillsEnv() },
        },
      },
    ],
  },
});

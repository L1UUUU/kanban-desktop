// 用途：desktop 场景 Adapter 工厂（#107 Pi-only 生产装配 + DECISIONS §7 Fake 仅测试开关可达）——
// 生产装配（未设 KANBAN_TEST_FAKE_ADAPTER）只允许 cli="pi" 产出 PiAdapter，已退役的 codex/claude/opencode 与 fake 一律拒绝；
// 测试专用开关 KANBAN_TEST_FAKE_ADAPTER=1 时才允许 fake 与 KANBAN_TEST_BOOT_DRAFT_CLI 指定的运行时产出 FakeAdapter（供既有 UI 演示型整机用例过渡）；
// utilityProcess worker 与 Main 进程内回退共用。
import { MAGPIE_DEFAULT_ADDR, type LogKind } from "@kanban/ipc-schema";
import { homedir } from "node:os";
import { AdapterError, type CliAdapter } from "../adapter";
import { FakeAdapter } from "../fake-adapter";
import { PiAdapter } from "../pi/pi-adapter";
import { createGatewaySource, resolveMagpieConfigDir } from "../pi/gateway-discovery";
import { skillHomeFromEnv } from "../pi/skill-dirs";

/** 测试专用开关：仅当设为 "1" 时桌面工厂才允许产出 FakeAdapter（生产装配不设，Fake 不可达，DECISIONS §7） */
export const ENV_TEST_FAKE_ADAPTER = "KANBAN_TEST_FAKE_ADAPTER";
/** 测试专用开关：覆盖新建草稿与启动演示草稿的运行时（#101 / #105；配合 KANBAN_TEST_FAKE_ADAPTER=1 供既有 Fake 用例过渡） */
export const ENV_TEST_BOOT_DRAFT_CLI = "KANBAN_TEST_BOOT_DRAFT_CLI";
/** 生产环境唯一启用的结构化会话运行时 */
export const PRODUCTION_STRUCTURED_CLI = "pi";

export interface DesktopAdapterFactoryOptions {
  /** 应用数据目录（userData）：Pi 会话历史与专属目录的根 */
  cacheDir?: string;
  /** Magpie 回退默认地址（#101；config.magpie.defaultAddr 经 KANBAN_MAGPIE_DEFAULT_ADDR 传到 worker；缺省用文档默认） */
  magpieDefaultAddr?: string;
  /** 诊断日志 */
  log?: (kind: LogKind, detail: string) => void;
}

/**
 * 判断某结构化会话的 cli 在当前环境下是否受支持（生产与测试开关的判定单源）：
 * - 生产（未设 KANBAN_TEST_FAKE_ADAPTER=1）：只认 "pi"，旧原生 CLI（codex/claude/opencode）与 fake 一律返回 false；
 * - 测试开关开启（KANBAN_TEST_FAKE_ADAPTER=1）：额外允许 "fake" 与 KANBAN_TEST_BOOT_DRAFT_CLI 指定的运行时。
 */
export function isActiveStructuredCli(cli: string, env: NodeJS.ProcessEnv = process.env): boolean {
  if (cli === PRODUCTION_STRUCTURED_CLI) return true;
  if (env[ENV_TEST_FAKE_ADAPTER] !== "1") return false;
  const bootCli = env[ENV_TEST_BOOT_DRAFT_CLI];
  return cli === "fake" || (bootCli !== undefined && bootCli !== "" && cli === bootCli);
}

/** 按需构造：生产只认 pi 产出 PiAdapter；测试专用开关 KANBAN_TEST_FAKE_ADAPTER=1 下对受放行的演示运行时产出 FakeAdapter；其余一律抛 E_INTERNAL */
export function createDesktopAdapterFactory(options: DesktopAdapterFactoryOptions = {}): (cli: string) => CliAdapter {
  // 工厂创建时快照测试开关与 Fake 注入参数（env 逐级继承到 worker，生产均不设）
  const fakeEnabled = process.env[ENV_TEST_FAKE_ADAPTER] === "1";
  const bootDraftCli = process.env[ENV_TEST_BOOT_DRAFT_CLI];
  const fakeResumeDelayMs = envInt("KANBAN_FAKE_RESUME_DELAY_MS");
  const fakeFailResumeFirst = envInt("KANBAN_FAKE_RESUME_FAIL_FIRST");
  const fakeFailCreateFirst = envInt("KANBAN_FAKE_CREATE_FAIL_FIRST");
  const fakeModelsDelayMs = envInt("KANBAN_FAKE_MODELS_DELAY_MS");
  const fakeFailModelsFirst = envInt("KANBAN_FAKE_MODELS_FAIL_FIRST");
  const fakeFailSetModelFirst = envInt("KANBAN_FAKE_SETMODEL_FAIL_FIRST");
  const fakeSummarizeDelayMs = envInt("KANBAN_FAKE_SUMMARIZE_DELAY_MS");
  const makeFake = (): FakeAdapter =>
    new FakeAdapter({
      resumeDelayMs: fakeResumeDelayMs,
      failResumeFirst: fakeFailResumeFirst,
      failCreateFirst: fakeFailCreateFirst,
      modelsDelayMs: fakeModelsDelayMs,
      failModelsFirst: fakeFailModelsFirst,
      failSetModelFirst: fakeFailSetModelFirst,
      summarizeDelayMs: fakeSummarizeDelayMs,
    });
  return (cli: string): CliAdapter => {
    if (cli === PRODUCTION_STRUCTURED_CLI) {
      // Pi 运行时的会话历史与专属目录都挂在应用数据目录下（ID03 不碰 ~/.pi）；无数据目录即明确拒绝
      if (!options.cacheDir) throw new AdapterError("E_INTERNAL", "Pi 运行时缺少应用数据目录，无法启动");
      // 模型网关（#101）：测试 env 设了即唯一候选（KANBAN_TEST_GATEWAY_URL）；否则走真实 Magpie 发现流程——
      // <配置目录>/gateway.json 的 addr → 回退 config.magpie.defaultAddr，/api/hello 校验身份；同一个配置对象
      // #103 / US10：用户级 Skill 目录的定位 home = 当前用户主目录（测试专用 KANBAN_TEST_SKILLS_HOME 可指向临时目录）
      return new PiAdapter({
        dataDir: options.cacheDir,
        gateway: createGatewaySource({
          env: process.env,
          defaultAddr: options.magpieDefaultAddr ?? MAGPIE_DEFAULT_ADDR,
          configDir: resolveMagpieConfigDir(process.env, homedir()),
        }),
        homeDir: skillHomeFromEnv(process.env),
        log: options.log,
      });
    }
    if (fakeEnabled && (cli === "fake" || (bootDraftCli !== undefined && bootDraftCli !== "" && cli === bootDraftCli))) {
      return makeFake();
    }
    throw new AdapterError("E_INTERNAL", `不支持的结构化会话运行时：${cli}（当前仅启用 ${PRODUCTION_STRUCTURED_CLI}）`);
  };
}

/** 环境变量整数解析：读 env 数字注入开关，缺省/非法回 0（Fake e2e 支撑 6 处统一口径，契约单源收口） */
function envInt(name: string): number {
  return Number(process.env[name] ?? "") || 0;
}

// 用途：Pi 会话的资源与设置装配（#99；隔离依据 ID03 / P1 / P2 / P3）—— 内存设置关闭 SDK 的隐式自动行为，资源加载器关闭一切隐式加载
// （磁盘扩展、包、提示模板、主题、上下文文件、默认位置的 Skill 发现）；Skill 目录与项目上下文文件只由宿主显式给定（#103 的扩展入口），
// 不从 ~/.pi 或用户主目录发现。必须显式传入内存 SettingsManager，否则加载器会自建文件版（读写 ~/.pi 与项目 .pi/settings.json）。
import type { DefaultResourceLoader, InlineExtension, SettingsManager } from "@earendil-works/pi-coding-agent";
import type { PiSdk } from "./load-sdk";

/** 隔离设置（P2）：会话级自动重试、自动压缩、缓存预热全部关闭（它们都会悄悄多发模型请求）；项目目录不受信（R5） */
export function createPiSettings(sdk: PiSdk): SettingsManager {
  return sdk.SettingsManager.inMemory(
    {
      retry: { enabled: false, maxRetries: 0, provider: { maxRetries: 0 } },
      compaction: { enabled: false },
      cacheWarming: "off",
    },
    { projectTrusted: false },
  );
}

/** 资源加载选项（宿主给定的全部外部资源；缺省一律不加载） */
export interface PiResourceOptions {
  /** 会话工作目录（项目资源发现与内置工具路径的根） */
  cwd: string;
  /** Pi 专属目录（Kanban 自有；SDK 的相对路径兜底落点） */
  agentDir: string;
  /** 内存设置（见 createPiSettings） */
  settingsManager: SettingsManager;
  /** 内联扩展工厂（工具拦截点等）；不受 noExtensions 影响，不从磁盘加载任何扩展 */
  extensionFactories: readonly InlineExtension[];
  /** Skill 目录（静态列表或每次 reload 时重算的函数；#103 / US10 / ID04）：只从这些目录加载，顺序即同名优先级（项目近 → 远，用户级最后）；必填 */
  skillDirs: readonly string[] | (() => readonly string[]);
  /** 是否加载会话工作目录（项目树）内的上下文文件（AGENTS.md / CLAUDE.md 等，P1）；<agentDir> 下的不读 */
  projectContextFiles?: boolean;
}

/** 建资源加载器（调用方随后 reload()） */
export function createPiResourceLoader(sdk: PiSdk, options: PiResourceOptions): DefaultResourceLoader {
  const dynamicDirs = typeof options.skillDirs === "function" ? options.skillDirs : null;
  const staticDirs = typeof options.skillDirs === "function" ? [] : [...(options.skillDirs ?? [])];
  return new sdk.DefaultResourceLoader({
    cwd: options.cwd,
    agentDir: options.agentDir,
    settingsManager: options.settingsManager,
    extensionFactories: [...options.extensionFactories],
    noExtensions: true,
    noSkills: true,
    additionalSkillPaths: staticDirs,
    ...(dynamicDirs
      ? {
          // 每次 reload 重新发现当前存在的 Skill 根（含会话中途新建的 .agents/skills），经 SDK 同款 loadSkills 加载
          skillsOverride: () => {
            const skillPaths = [...dynamicDirs()];
            return skillPaths.length === 0
              ? { skills: [], diagnostics: [] }
              : sdk.loadSkills({ cwd: options.cwd, agentDir: options.agentDir, skillPaths, includeDefaults: false });
          },
        }
      : {}),
    noPromptTemplates: true,
    noThemes: true,
    noContextFiles: !options.projectContextFiles,
  });
}

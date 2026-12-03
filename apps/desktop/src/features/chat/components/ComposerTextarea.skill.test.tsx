// 用途：Pi 会话的斜杠菜单与 Skill 识别提示密封测试（#103；US10 / DECISIONS F·G·Q；原型 F4–F6）—— 输入 / 即出菜单（Skill 分组、
// SKILL.md 相对路径副行、仅用户徽标）、键盘协议沿用（↑↓ / Enter / Tab / Esc）、菜单接受只把 /name 置入输入框；
// 识别提示「已识别 <name>，发送后等待运行时确认。」在首词命中目录时出现（手输与菜单选中同样触发），未命中 / 非 Pi 会话不显示。
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { CliKind, CommandEntry, IpcResult } from "@kanban/ipc-schema";
import { useState } from "react";
import { ComposerCommandSource } from "../composer-command-source";
import { COMPOSER_PLACEHOLDER, ComposerTextarea } from "./ComposerTextarea";

afterEach(cleanup);

const CWD = "C:\\proj";

/** Pi 会话的命令目录应答（composer:listCommands 的 Pi 形态：项目级 design-feature、用户级 retro 与仅用户可调用的 deploy） */
const PI_OK: IpcResult = {
  ok: true,
  commands: [
    { name: "design-feature", description: "从需求到设计", argsHint: null, source: "project", cli: "pi", sourcePath: "C:\\proj\\.agents\\skills\\design-feature\\SKILL.md", sourceRelPath: ".agents/skills/design-feature/SKILL.md", userOnly: false },
    { name: "deploy", description: "只允许用户显式调用", argsHint: null, source: "project", cli: "pi", sourcePath: "C:\\proj\\.agents\\skills\\deploy\\SKILL.md", sourceRelPath: ".agents/skills/deploy/SKILL.md", userOnly: true },
    { name: "retro", description: "复盘", argsHint: null, source: "user", cli: "pi", sourcePath: "C:\\home\\.agents\\skills\\retro\\SKILL.md", sourceRelPath: ".agents/skills/retro/SKILL.md", userOnly: false },
  ] as CommandEntry[],
};

/** 受控闭环 Harness（会话 Composer 本地态 / 草稿 store 态同构） */
function Harness({ source, cli, initial = "" }: { source: ComposerCommandSource; cli: CliKind; initial?: string }) {
  const [value, setValue] = useState(initial);
  return <ComposerTextarea value={value} onChange={setValue} commands={source} cli={cli} cwd={CWD} />;
}

/** 挂载并等命令源就绪 */
async function mountReady(cli: CliKind = "pi", initial = ""): Promise<ComposerCommandSource> {
  const source = new ComposerCommandSource(vi.fn(async () => PI_OK));
  render(<Harness source={source} cli={cli} initial={initial} />);
  await waitFor(() => expect(source.getState(cli, CWD).status).toBe("ready"));
  return source;
}

function type(text: string, selectionStart = text.length): void {
  fireEvent.change(screen.getByPlaceholderText(COMPOSER_PLACEHOLDER), { target: { value: text, selectionStart } });
}
function ta(): HTMLTextAreaElement {
  return screen.getByPlaceholderText(COMPOSER_PLACEHOLDER) as HTMLTextAreaElement;
}
function items(): HTMLElement[] {
  return screen.queryAllByTestId("slash-menu-item");
}
function highlighted(): HTMLElement | undefined {
  return items().find((el) => el.getAttribute("aria-selected") === "true");
}
function note(): HTMLElement | null {
  return screen.queryByTestId("skill-recognition-note");
}

describe("Pi 会话的斜杠菜单（原型 F4：/ 查找 Skill）", () => {
  it("输入 / → 菜单以 Skill 分组列出目录：名称 + 描述 + SKILL.md 相对路径副行 + 仅用户徽标", async () => {
    await mountReady();
    type("/", 1);
    expect(screen.getAllByTestId("slash-menu-group").map((el) => el.textContent)).toEqual(["Skill"]);
    expect(items().map((el) => el.querySelector("span")?.textContent)).toEqual(["/deploy", "/design-feature", "/retro"]); // 名称序
    const design = items()[1];
    expect(design.textContent).toContain("从需求到设计");
    expect(design.textContent).toContain(".agents/skills/design-feature/SKILL.md");
    expect(items()[0].textContent).toContain("仅用户");
    expect(items()[2].textContent).toContain(".agents/skills/retro/SKILL.md");
  });

  it("键盘协议沿用：/de 过滤到 design-feature；↓ ↑ 循环高亮；Enter 接受后输入框是 /design-feature␠、光标在实参位、菜单关闭", async () => {
    await mountReady();
    type("/desi", 5);
    expect(items().map((el) => el.querySelector("span")?.textContent)).toEqual(["/design-feature"]);
    fireEvent.keyDown(ta(), { key: "ArrowDown" });
    fireEvent.keyDown(ta(), { key: "ArrowUp" });
    expect(highlighted()?.textContent).toContain("/design-feature");
    fireEvent.keyDown(ta(), { key: "Enter" });
    expect(ta().value).toBe("/design-feature ");
    expect(ta().selectionStart).toBe("/design-feature ".length);
    expect(screen.queryByTestId("slash-menu")).toBeNull();
  });

  it("Tab 接受、Esc 关闭且同 token 不重弹、token 改变后重开；鼠标点选同样只把 /name 置入输入框", async () => {
    await mountReady();
    type("/ret", 4);
    fireEvent.keyDown(ta(), { key: "Tab" });
    expect(ta().value).toBe("/retro ");

    type("/d", 2);
    fireEvent.keyDown(ta(), { key: "Escape" });
    expect(screen.queryByTestId("slash-menu")).toBeNull();
    type("/d", 2); // 同 token：不重弹
    expect(screen.queryByTestId("slash-menu")).toBeNull();
    type("/desi", 5); // token 改变：重开（/de 会同时匹配 deploy 与 design-feature）
    expect(items()).toHaveLength(1);
    fireEvent.mouseDown(items()[0]);
    expect(ta().value).toBe("/design-feature ");
  });

  it("未匹配的 /xxx：菜单空态引导（未匹配的 / 开头输入按原样发送），不报错", async () => {
    await mountReady();
    type("/zzz", 4);
    expect(items()).toEqual([]);
    expect(screen.getByTestId("slash-menu").textContent).toContain("无可用命令");
  });
});

describe("识别提示（原型 F5 / F6，DECISIONS G）：首词命中目录时显示「已识别 <name>，发送后等待运行时确认。」", () => {
  it("手输 /design-feature 做登录页 → 提示；/foo、/design-featurex、普通文本、只有 / → 不显示", async () => {
    await mountReady();
    type("/design-feature 做登录页");
    expect(note()?.textContent).toBe("已识别 design-feature，发送后等待运行时确认。");
    for (const text of ["/foo 做登录页", "/design-featurex", "请用 design-feature 的流程", "/"]) {
      type(text);
      expect(note()).toBeNull();
    }
  });

  it("菜单选中后同样出现（菜单与手输走同一条识别）；名称区分大小写，与运行时一致", async () => {
    await mountReady();
    type("/", 1);
    fireEvent.keyDown(ta(), { key: "Enter" }); // 高亮第 0 项 deploy
    expect(ta().value).toBe("/deploy ");
    expect(note()?.textContent).toBe("已识别 deploy，发送后等待运行时确认。");
    type("/Design-Feature 做登录页");
    expect(note()).toBeNull();
  });

  it("目录未就绪（加载中）时不显示；非 Pi 会话不显示（旧 CLI 没有运行时确认）", async () => {
    // 加载中：命令源永不就绪
    const pending = new ComposerCommandSource(() => new Promise<IpcResult>(() => undefined));
    render(<Harness source={pending} cli="pi" initial="/design-feature 做登录页" />);
    expect(note()).toBeNull();

    cleanup();
    await mountReady("claude", "/design-feature 做登录页");
    expect(note()).toBeNull();
  });
});

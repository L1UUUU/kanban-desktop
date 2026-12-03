// 用途：Pi 模型选择器（button chip + 面板）与状态行的密封测试（#101；裁决 C / D / E / O / S）—— chip 文案三态（选择模型 / 名称 / 已移除）、
// 面板两行选项（名称 + 完整 ID）与不可用条目灰置带原因、键盘三键（ArrowDown 打开聚焦首项 / 面板 Esc 回焦 / chip Esc 关闭）、
// 目录取不到时面板打不开、打开面板即刷新目录、状态行六种原因与「重试 = 只刷新目录」
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ModelEntry, ModelsRequest, ModelsResult } from "@kanban/ipc-schema";
import { useState } from "react";
import { ModelCatalog } from "../model-catalog";
import { PI_STATUS_MESSAGES } from "../pi-model-status";
import { PiModelChip, PiModelStatusBar } from "./PiModelPicker";

const A: ModelEntry = { id: "openai/gpt-6-luna", displayName: "GPT-6 Luna", description: "", isDefault: false };
const B: ModelEntry = { id: "anthropic/claude-sonnet-4-6", displayName: "Claude Sonnet", description: "", isDefault: false };
const THIN: ModelEntry = { id: "fake/thin", displayName: "Thin", description: "", isDefault: false, availability: "insufficient-metadata", unavailableReason: "上下文窗口未知；最大输出未知" };
const GROUP: ModelEntry = { id: "group/smart", displayName: "Smart", description: "", isDefault: false, availability: "routing-group", unavailableReason: "路由组：无法核对最终模型" };

const OFFLINE: ModelsResult = { ok: false, error: { code: "E_GATEWAY_UNREACHABLE", message: "Magpie 网关不可达（已尝试 http://127.0.0.1:3425）：请启动 Magpie 后重试" } };

afterEach(cleanup);

/** 可编程 models:list 应答（按调用序；超出沿用最后一个），记录全部请求 */
function makeCatalog(replies: ModelsResult[]) {
  const calls: ModelsRequest[] = [];
  const catalog = new ModelCatalog((req) => {
    calls.push(req);
    return Promise.resolve(replies[Math.min(calls.length, replies.length) - 1]);
  });
  return { catalog, calls };
}

/** 受控 chip：onChange 回写 value（与 DraftPane / Composer 的受控用法一致） */
function ChipHarness(props: { catalog: ModelCatalog; initial?: string; canOpen?: boolean; onChange?: (m: string) => void }) {
  const [value, setValue] = useState<string | undefined>(props.initial);
  return (
    <PiModelChip
      catalog={props.catalog}
      cwd="C:\\repo"
      value={value}
      label={value === A.id ? "GPT-6 Luna（已移除）" : value === undefined ? "选择模型" : value}
      canOpen={props.canOpen ?? true}
      onChange={(m) => {
        props.onChange?.(m);
        setValue(m);
      }}
    />
  );
}

async function flush(): Promise<void> {
  await act(async () => {
    await new Promise((r) => setTimeout(r, 0));
  });
}

const chip = () => screen.getByTestId("pi-model-chip");
const panel = () => screen.queryByRole("listbox", { name: "Magpie 模型" });

describe("PiModelChip：形态与面板内容（裁决 C）", () => {
  it("chip 是按钮（无手输）；未选模型显示「选择模型」", async () => {
    const { catalog } = makeCatalog([{ ok: true, models: [A, B] }]);
    render(<ChipHarness catalog={catalog} />);
    await flush();
    expect(chip().tagName).toBe("BUTTON");
    expect(chip().textContent).toContain("选择模型");
    expect(screen.queryByRole("combobox")).toBeNull();
    expect(panel()).toBeNull();
  });

  it("点 chip 打开面板：选项两行（名称 + 完整 ID）；不可用条目灰置并显示原因，点击不生效；点可用项 → onChange(完整 ID)、面板收起、焦点回 chip", async () => {
    const { catalog } = makeCatalog([{ ok: true, models: [A, THIN, GROUP] }]);
    const onChange = vi.fn();
    render(<ChipHarness catalog={catalog} onChange={onChange} />);
    await flush();
    fireEvent.click(chip());
    await flush();
    expect(panel()).not.toBeNull();
    const options = screen.getAllByRole("option");
    expect(options.map((o) => o.textContent)).toEqual(["GPT-6 Lunaopenai/gpt-6-luna", "Thinfake/thin上下文窗口未知；最大输出未知", "Smartgroup/smart路由组：无法核对最终模型"]);
    expect((options[1] as HTMLButtonElement).disabled).toBe(true);
    expect((options[2] as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(options[1]);
    expect(onChange).not.toHaveBeenCalled();
    fireEvent.click(options[0]);
    expect(onChange).toHaveBeenCalledWith("openai/gpt-6-luna");
    expect(panel()).toBeNull();
    expect(document.activeElement).toBe(chip());
  });

  it("已移除的所选模型不在面板里（它已不在目录）；chip 文案由调用方给（如「名称（已移除）」）", async () => {
    const { catalog } = makeCatalog([{ ok: true, models: [B] }]);
    render(<ChipHarness catalog={catalog} initial={A.id} />);
    await flush();
    expect(chip().textContent).toContain("GPT-6 Luna（已移除）");
    fireEvent.click(chip());
    await flush();
    expect(screen.getAllByRole("option").map((o) => o.textContent)).toEqual(["Claude Sonnetanthropic/claude-sonnet-4-6"]);
  });

  it("打开面板即刷新目录（目录里的变化能被发现）；关闭后无面板", async () => {
    const { catalog, calls } = makeCatalog([{ ok: true, models: [A, B] }, { ok: true, models: [B] }]);
    render(<ChipHarness catalog={catalog} />);
    await flush();
    expect(calls).toHaveLength(1); // 挂载预取
    fireEvent.click(chip());
    await flush();
    expect(calls).toHaveLength(2); // 打开面板 = 刷新目录
    expect(screen.getAllByRole("option").map((o) => o.textContent)).toEqual(["Claude Sonnetanthropic/claude-sonnet-4-6"]);
    fireEvent.keyDown(document, { key: "Escape" });
    await flush();
    expect(panel()).toBeNull();
  });
});

describe("PiModelChip：键盘三键（原型 §6）", () => {
  it("chip 上 ArrowDown：打开面板并把焦点移到第一个可用选项；面板里 Esc：关闭并把焦点还给 chip", async () => {
    const { catalog } = makeCatalog([{ ok: true, models: [THIN, A, B] }]);
    render(<ChipHarness catalog={catalog} />);
    await flush();
    chip().focus();
    fireEvent.keyDown(chip(), { key: "ArrowDown" });
    await waitFor(() => expect(panel()).not.toBeNull());
    const first = screen.getAllByRole("option")[1]; // 首个不可用（资料不足）不可聚焦 → 聚焦第一个可用项
    expect(first.textContent).toContain("openai/gpt-6-luna");
    await waitFor(() => expect(document.activeElement).toBe(first));
    fireEvent.keyDown(first, { key: "Escape" });
    await flush();
    expect(panel()).toBeNull();
    expect(document.activeElement).toBe(chip());
  });

  it("chip 上 Esc：关闭面板，焦点留在 chip", async () => {
    const { catalog } = makeCatalog([{ ok: true, models: [A] }]);
    render(<ChipHarness catalog={catalog} />);
    await flush();
    chip().focus();
    fireEvent.click(chip());
    await flush();
    expect(panel()).not.toBeNull();
    fireEvent.keyDown(document, { key: "Escape" });
    await flush();
    expect(panel()).toBeNull();
    expect(document.activeElement).toBe(chip());
  });

  it("目录取不到（canOpen=false）：ArrowDown 与点击都不展开面板", async () => {
    const { catalog } = makeCatalog([OFFLINE]);
    render(<ChipHarness catalog={catalog} canOpen={false} />);
    await flush();
    chip().focus();
    fireEvent.keyDown(chip(), { key: "ArrowDown" });
    fireEvent.click(chip());
    await flush();
    expect(panel()).toBeNull();
    expect(chip().getAttribute("aria-disabled")).toBe("true");
  });
});

describe("PiModelStatusBar：原因 + 「重试」（只刷新目录）", () => {
  it("六种原因各自渲染固定文案；离线 / 错误服务 / 目录读取失败附原始信息（可定位）", () => {
    const onRetry = async () => undefined;
    const cases = [
      [{ kind: "gateway-not-running", message: PI_STATUS_MESSAGES["gateway-not-running"], detail: "Magpie 网关不可达（已尝试 http://127.0.0.1:3425）" }, "无法连接 Magpie。请启动 Magpie 后重试。", "Magpie 网关不可达（已尝试 http://127.0.0.1:3425）"],
      [{ kind: "wrong-service", message: PI_STATUS_MESSAGES["wrong-service"], detail: "name=ollama" }, PI_STATUS_MESSAGES["wrong-service"], "name=ollama"],
      [{ kind: "catalog-failed", message: PI_STATUS_MESSAGES["catalog-failed"], detail: "HTTP 500" }, PI_STATUS_MESSAGES["catalog-failed"], "HTTP 500"],
      [{ kind: "catalog-empty", message: PI_STATUS_MESSAGES["catalog-empty"] }, "Magpie 暂无可用模型。请在 Magpie 配好模型后重试。", null],
      [{ kind: "selected-removed", message: PI_STATUS_MESSAGES["selected-removed"], modelId: A.id }, "当前模型已从 Magpie 目录移除。请选择另一个模型，或恢复原模型后重试。", null],
      [{ kind: "selected-unavailable", message: `当前模型不可用：${A.id}（上下文窗口未知）`, modelId: A.id, availability: "insufficient-metadata" as const }, "当前模型不可用：openai/gpt-6-luna（上下文窗口未知）", null],
    ] as const;
    for (const [issue, message, detail] of cases) {
      const { unmount } = render(<PiModelStatusBar issue={issue} onRetry={onRetry} />);
      const row = screen.getByRole("status");
      expect(row.textContent).toContain(message);
      expect(row.textContent).toContain("重试");
      if (detail === null) expect(screen.queryByTestId("pi-model-status-detail")).toBeNull();
      else expect(screen.getByTestId("pi-model-status-detail").textContent).toContain(detail);
      unmount();
    }
  });

  it("点「重试」只调用 onRetry（刷新目录），期间按钮禁用；在途显示重试中", async () => {
    let release!: () => void;
    const onRetry = vi.fn(() => new Promise<void>((r) => void (release = r)));
    render(<PiModelStatusBar issue={{ kind: "gateway-not-running", message: PI_STATUS_MESSAGES["gateway-not-running"], detail: "x" }} onRetry={onRetry} />);
    fireEvent.click(screen.getByRole("button", { name: "重试" }));
    expect(onRetry).toHaveBeenCalledTimes(1);
    await waitFor(() => expect((screen.getByRole("button", { name: "重试中…" }) as HTMLButtonElement).disabled).toBe(true));
    await act(async () => release());
    await waitFor(() => expect((screen.getByRole("button", { name: "重试" }) as HTMLButtonElement).disabled).toBe(false));
  });
});

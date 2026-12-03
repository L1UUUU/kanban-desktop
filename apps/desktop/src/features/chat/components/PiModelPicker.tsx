// 用途：Pi 会话 / 草稿输入区的模型选择器与状态行（#101；spec #98 US04 / US05，裁决 C / D / E / O / S）——
// usePiModelView：订阅 Pi 目录并派生来源状态（Composer / DraftPane 的发送门控与状态行数据源）；
// PiModelChip：button chip（无手输）+ 向上弹出的面板，选项两行（名称 + 完整 ID），不可用条目灰置并显示原因；
//   ArrowDown 打开并聚焦首个可用项、面板内 Esc 关闭回焦；打开面板即刷新目录（目录里的变化能被发现）。
// PiModelStatusBar：输入框下方的警示色状态行，原因文案 + 可定位的原始信息 + 「重试」（只刷新目录，不重发、不换模型）。
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { ModelEntry } from "@kanban/ipc-schema";
import type { ModelCatalog } from "../model-catalog";
import { PI_CHOOSE_MODEL_LABEL, derivePiModelView, type PiModelIssue, type PiModelView } from "../pi-model-status";
import { useModelsState } from "./ModelCombobox";
import { useClosableOverlay } from "./use-closable-overlay";

/** 非 Pi 会话 / 尚无 cwd 时的中性视图：不订阅目录、不禁发、无状态行（chip 仍给出文案） */
function neutralView(selectedId: string | undefined): PiModelView {
  return { issue: null, blocked: false, chipLabel: selectedId ?? PI_CHOOSE_MODEL_LABEL, canOpen: false };
}

/** 订阅 Pi 模型目录并派生来源状态；cwd 为 null（非 Pi 会话 / 事件先至占位）时不订阅 */
export function usePiModelView(catalog: ModelCatalog, cwd: string | null, selectedId: string | undefined): PiModelView {
  const state = useModelsState(catalog, "pi", cwd);
  const knownName = useCallback((id: string) => (cwd ? catalog.knownModel("pi", cwd, id)?.displayName : undefined), [catalog, cwd]);
  return useMemo(() => (cwd ? derivePiModelView(state, selectedId, knownName) : neutralView(selectedId)), [cwd, state, selectedId, knownName]);
}

export interface PiModelChipProps {
  catalog: ModelCatalog;
  /** Pi 目录键（草稿与会话的 cwd；null = 不订阅不展开） */
  cwd: string | null;
  /** 当前所选完整 ID（undefined = 未选） */
  value: string | undefined;
  /** chip 文案（取 usePiModelView().chipLabel：名称 / 选择模型 / 名称（已移除）） */
  label: string;
  /** 面板能否打开（目录就绪且有可用条目；网关未启动 / 目录为空时不展开） */
  canOpen: boolean;
  onChange(model: string): void;
  /** 忙态禁用（与既有模型 combobox 同语义：turn 进行中 / 审批待决不可切） */
  disabled?: boolean;
}

/** 面板 / 选项类名（与 ModelCombobox 下拉同款浮层观感） */
const PANEL_CLS = "absolute bottom-full left-0 z-10 mb-1 max-h-[240px] w-[300px] overflow-y-auto rounded-lg border border-border bg-muted p-1 shadow-[0_8px_24px_rgba(0,0,0,.5)]";

/** 模型选择器 chip + 面板 */
export function PiModelChip({ catalog, cwd, value, label, canOpen, onChange, disabled = false }: PiModelChipProps) {
  const state = useModelsState(catalog, "pi", cwd);
  // 可关闭浮层（与权限菜单 / 模型下拉共享同一 hook）：外部点击 / Esc 收起
  const { open, setOpen, rootRef } = useClosableOverlay<HTMLSpanElement>();
  const chipRef = useRef<HTMLButtonElement | null>(null);
  const firstUsableRef = useRef<HTMLButtonElement | null>(null);
  // ArrowDown 打开时把焦点移到首个可用项（点击打开不抢焦点）；ref 标记在面板挂载后的 effect 里消费一次
  const focusFirstRef = useRef(false);

  const openPanel = (focus: boolean): void => {
    if (!cwd || !canOpen || disabled) return;
    focusFirstRef.current = focus;
    setOpen(true);
    // 打开面板 = 刷新目录：目录里的变化（模型被移除 / 恢复）只有刷新才会被看到；刷新不改变已选模型
    void catalog.refresh("pi", cwd);
  };

  useEffect(() => {
    if (!open || !focusFirstRef.current) return;
    focusFirstRef.current = false;
    firstUsableRef.current?.focus();
  }, [open]);

  const models = state.status === "ready" ? state.models : [];
  const pick = (id: string): void => {
    onChange(id);
    setOpen(false);
    chipRef.current?.focus();
  };
  const unusable = !canOpen || disabled;

  return (
    <span ref={rootRef} className="relative inline-flex">
      <button
        ref={chipRef}
        type="button"
        data-testid="pi-model-chip"
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-controls="pi-model-panel"
        aria-disabled={unusable || undefined}
        title={canOpen ? value : "Magpie 模型目录当前不可用"}
        className={`h-7 rounded-full border bg-transparent px-3 text-xs ${
          unusable ? "cursor-not-allowed border-border text-muted-foreground opacity-60" : "border-border text-muted-foreground hover:border-primary hover:text-foreground"
        }`}
        onClick={() => (open ? setOpen(false) : openPanel(false))}
        onKeyDown={(e) => {
          // ArrowDown：打开面板并把焦点移到首个可用项（原型 §6）
          if (e.key === "ArrowDown") {
            e.preventDefault();
            openPanel(true);
          }
        }}
      >
        {label} ▾
      </button>
      {open ? (
        <div
          id="pi-model-panel"
          role="listbox"
          aria-label="Magpie 模型"
          className={PANEL_CLS}
          onKeyDown={(e) => {
            // 面板内 Esc：关闭并把焦点还给 chip（chip 自身上的 Esc 只关闭、焦点不动，由共享浮层 hook 处理）
            if (e.key === "Escape") {
              setOpen(false);
              chipRef.current?.focus();
            }
          }}
        >
          {models.map((m) => {
            const usable = m.availability === undefined || m.availability === "usable";
            return (
              <button
                key={m.id}
                ref={usable && m.id === firstUsableId(models) ? firstUsableRef : undefined}
                type="button"
                role="option"
                aria-selected={m.id === value}
                disabled={!usable}
                title={usable ? undefined : m.unavailableReason}
                className="block w-full rounded-md px-2.5 py-1.5 text-left hover:bg-card disabled:cursor-not-allowed disabled:opacity-50 disabled:hover:bg-transparent"
                onClick={() => pick(m.id)}
              >
                <span className="block text-[13px] font-semibold">{m.displayName}</span>
                <span className="block font-mono text-[11px] text-muted-foreground">{m.id}</span>
                {usable ? null : <span className="block text-[11px] text-warn">{m.unavailableReason}</span>}
              </button>
            );
          })}
        </div>
      ) : null}
    </span>
  );
}

/** 目录里第一个可用条目的完整 ID（ArrowDown 聚焦目标；不可用条目不可聚焦） */
function firstUsableId(models: readonly ModelEntry[]): string | undefined {
  return models.find((m) => m.availability === undefined || m.availability === "usable")?.id;
}

export interface PiModelStatusBarProps {
  issue: PiModelIssue;
  /** 「重试」= 只刷新目录（不重发、不换模型）；返回的 Promise 在刷新结束时 resolve */
  onRetry(): Promise<void>;
}

/** 输入框下方的状态行：原因文案（警示色）+ 可定位的原始信息 + 「重试」 */
export function PiModelStatusBar({ issue, onRetry }: PiModelStatusBarProps) {
  const [retrying, setRetrying] = useState(false);
  const detail = "detail" in issue ? issue.detail : null;
  const retry = async (): Promise<void> => {
    setRetrying(true);
    try {
      await onRetry();
    } finally {
      setRetrying(false);
    }
  };
  return (
    <div role="status" data-testid="pi-model-status" className="mb-2 flex flex-wrap items-center gap-x-1.5 px-1 text-xs text-warn">
      <span data-testid="pi-model-status-message">{issue.message}</span>
      {detail ? <span data-testid="pi-model-status-detail" className="font-mono text-[11px] text-fg-faint">{detail}</span> : null}
      <button
        type="button"
        disabled={retrying}
        className="ml-1 rounded-md border border-warn/55 px-2 py-0.5 text-xs text-warn hover:bg-warn/10 disabled:opacity-50"
        onClick={() => void retry()}
      >
        {retrying ? "重试中…" : "重试"}
      </button>
    </div>
  );
}

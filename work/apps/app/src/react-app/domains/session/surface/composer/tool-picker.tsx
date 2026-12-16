/** @jsxImportSource react */
import { useEffect, useMemo, useState, type UIEvent } from "react";
import { ChevronDown } from "lucide-react";

function MoreToolsIcon() {
  return (
    <svg viewBox="0 0 16 16" width="16" height="16" aria-hidden className="size-4 shrink-0" fill="currentColor">
      <path d="M13.9375,14.50146484375L2.09375,14.50146484375C1.78281248,14.50146484375,1.53125,14.24990284375,1.53125,13.93896484375L1.53125,2.09521484375C1.53125,1.78427732375,1.78281248,1.53271484375,2.09375,1.53271484375L7.0015626,1.53271484375C7.3125,1.53271484375,7.5640626,1.78427732375,7.5640626,2.09521484375C7.5640626,2.4061522437500003,7.3125,2.65771484375,7.0015626,2.65771484375L2.65625,2.65771484375L2.65625,13.37646484375L13.375,13.37646484375L13.375,9.05615234375C13.375,8.745214443750001,13.626562,8.49365234375,13.9375,8.49365234375C14.248438,8.49365234375,14.5,8.745214443750001,14.5,9.05615234375L14.5,13.93896484375C14.5,14.24990284375,14.248438,14.50146484375,13.9375,14.50146484375Z" />
      <path d="M14.49853568125,2.05624986L14.49853568125,2.04843736C14.49697348125,2.0218749,14.49228528125,1.99687481,14.487597981250001,1.97187483C14.487597981250001,1.9703123599999999,14.487597981250001,1.96874988,14.48603578125,1.96718729C14.479785481250001,1.94062483,14.471972981250001,1.91562474,14.46259828125,1.8906247600000001L14.46259828125,1.88906229C14.45322368125,1.86406231,14.440722981250001,1.84062481,14.42822318125,1.81718731C14.42822318125,1.81562483,14.42666098125,1.81562483,14.42666098125,1.8140623599999999C14.41416118125,1.79218733,14.40009828125,1.77031231,14.38447328125,1.74999988C14.38291118125,1.7484374,14.38134818125,1.74531233,14.37978598125,1.74374986C14.37197348125,1.73437488,14.36572318125,1.72656238,14.35791068125,1.7171874C14.35791068125,1.71562493,14.35634848125,1.71562493,14.35634848125,1.71406245C14.34853598125,1.70468748,14.34072348125,1.69687498,14.331348881250001,1.68906248L14.32509848125,1.68281245C14.31728598125,1.67499995,14.307911381250001,1.66718745,14.300098881250001,1.65937495L14.29853678125,1.65781248C14.28916218125,1.64999998,14.27978658125,1.64218748,14.268848881250001,1.63593745C14.26728678125,1.63437498,14.26416158125,1.6328125,14.26259848125,1.631249905C14.24072318125,1.615624905,14.21884868125,1.603124857,14.19541118125,1.590624928L14.19384908125,1.589062452C14.16884948125,1.576562405,14.143848881250001,1.565624952,14.11728618125,1.557812452C14.09228658125,1.549999952,14.065723881250001,1.542187452,14.03916118125,1.5390625C14.03759908125,1.5390625,14.03603598125,1.5390625,14.034473881250001,1.5375000238L13.99697348125,1.5328124762L13.99228618125,1.5328124762C13.98134848125,1.53125,13.971973881250001,1.53125,13.96103618125,1.53125L10.00165988125,1.53125C9.69072198125,1.53125,9.43915988125,1.78281248,9.43915988125,2.09375C9.43915988125,2.40468764,9.69072198125,2.65625,10.00165988125,2.65625L12.57978488125,2.65625L7.61884785125,7.6187496C7.39853525125,7.8390627,7.39853525125,8.1953125,7.61884785125,8.4140625C7.72822285125,8.5234375,7.87197304125,8.578125,8.01728487125,8.578125C8.16103506125,8.578125,8.30478525125,8.5234375,8.41572237125,8.4140625L13.37509778125,3.4531248000000003L13.37509778125,5.9968748C13.37509778125,6.3078117,13.62665988125,6.5593748,13.93759778125,6.5593748C14.24853568125,6.5593748,14.50009778125,6.3078117,14.50009778125,5.9968748L14.50009778125,2.09531236C14.50009778125,2.08281231,14.50009778125,2.0687499000000003,14.49853568125,2.05624986Z" />
    </svg>
  );
}

import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";
import { Switch } from "@/components/ui/switch";
import {
  INTERNAL_CONNECTOR_CATALOG,
  type CatalogEntry,
} from "@/react-app/domains/experts/tabs-connectors";
import {
  connectorIconSrc,
  connectorSecretsReady,
  useConnectorRegistry,
  type ConnectorWithStatus,
} from "@/react-app/domains/connectors/use-connector-registry";
import { useConnectorAssets } from "@/react-app/domains/connectors/use-connector-assets";
import { resolveMcpLifecycleState } from "@/app/mcp-states";
import { PendingConfigBadge } from "@/react-app/domains/shared/pending-config-badge";
import { applyPendingConfigNow } from "@/react-app/domains/shared/apply-pending-config";
import { isPendingSelectionBlocked } from "@/react-app/domains/shared/pending-config-selectable";
import {
  pendingConfigItemNames,
  usePendingConfigItemsStore,
} from "@/react-app/domains/shared/pending-config-items-store";
import type { ConnectorPreset } from "@/react-app/domains/shared/builtin-presets";
import { isMockUiEnabled } from "@/react-app/kernel/mock-flags";
import { cn } from "@/lib/utils";
import {
  COMPOSER_ICON_SIZE,
  COMPOSER_TOOLBAR_ICON_SIZE,
  COMPOSER_TOOLBAR_ICON_BTN,
  COMPOSER_TOOLBAR_PILL,
  COMPOSER_TOOLBAR_PILL_ACTIVE,
  COMPOSER_DROPDOWN_PANEL_CHROME,
  ComposerIconImg,
} from "@/react-app/design-system/composer-icons";
import type { ComposerToolState } from "../composer-state-store";
import { PickerHoverTip } from "./picker-hover-tip";
import { getToolPickerHoverTip } from "./tool-picker.presentation";

/** Resolved through Vite BASE_URL so icons load under packaged Electron (file://) too. */
const ASSET_BASE = (import.meta.env.BASE_URL || "/").replace(/\/?$/, "/");

export type ToolPickerProps = {
  /** 当前 workspace，用于 scope 连接器 overlay（与专家工作区-工具同源）。 */
  workspaceId: string;
  /** 连接（初始化）外部 / 自定义连接器；next=false 为断开。复用 session-route 处理器。 */
  onToggle: (connector: ConnectorWithStatus, next: boolean) => void;
  /** 连接 / 断开内部连接器（暂无 MCP 服务，仅本地记录连接状态）。 */
  onToggleInternal?: (entry: CatalogEntry, next: boolean) => void;
  /** 「更多工具」→ 跳转连接器配置页（/experts/connectors）。 */
  onNavigateToConfig: () => void;
  /**
   * 多选：当前被选中（启用）的工具 id 集合。仅「已连接」的工具可被选中，可同时启用多个。
   * UI-only（mock-first），后续再接真实「本次任务启用工具」语义。
   */
  selectedToolIds: string[];
  onToggleTool: (id: string, next: boolean) => void;
  onReconcileTools: (tools: ComposerToolState[]) => void;
  disabled?: boolean;
  /** 紧凑工具栏：触发按钮收敛为纯图标。 */
  compact?: boolean;
  /**
   * 嵌入会话框工具栏浮层时只渲染面板内容。`open=false` 时不渲染 UI，
   * 但组件仍挂载以保持工具列表 reconcile。
   */
  panelOnly?: boolean;
  /** panelOnly 模式下是否展示面板；非 panelOnly 时忽略（用内部 open 状态）。 */
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  /** 覆盖默认 COMPOSER_TOOLBAR_PILL（添加自动化弹窗等非会话框场景）。 */
  triggerClassName?: string;
};

/** 归一化的工具条目：内部连接器 + 外部/自定义连接器统一成同一形状渲染。 */
type ToolItem = {
  id: string;
  name: string;
  description?: string;
  iconSrc: string;
  fallbackEmoji: string;
  /** 连接生命周期（初始化）中：正在写入配置 / 热加载。 */
  connecting: boolean;
  connected: boolean;
  /** 触发连接（初始化）；已连接后此按钮不再展示。 */
  connect: () => void;
};

/**
 * 任务输入框下方的「工具」选择器 —— 对齐 中移信息设计规范 hi-fi（§工具 19:14750）。
 *
 * 数据来源与「专家工作区 - 工具」(tabs-connectors) 完全一致：外部工具走资产接口
 * {@link useConnectorAssets}（分页），内部工具取 {@link INTERNAL_CONNECTOR_CATALOG}
 * （受 {@link isMockUiEnabled} 门控），自定义工具取 registry overlay 中的 custom 字段；
 * 连接状态经共享 registry store 与配置页 / session-route 实时同步。
 *
 * 触发按钮即 Popover 锚点，弹框向上展开为一张紧凑白卡（超出时垂直滚动）：每行
 * `图标 + 名称（过长省略）+ 右侧状态`：
 *   - 未连接            → 蓝色「连接」链接（点击开始初始化）
 *   - 连接中(configured) → 黄色闪烁圆点 + 「连接中…」（连接成功后才出 Switch）
 *   - 已连接未启用       → 灰色圆点 + Switch 关
 *   - 已连接已启用       → 绿色圆点 + Switch 开
 * 底部分割线 + 蓝色「更多工具」入口跳转连接器配置页。
 * 工具栏「工具」后的绿色圆点表示至少有一个工具已连接且已开启。
 *
 * 展开态显示「工具」标签和已启用数量；工具栏折叠后显示最后启用工具的图标。
 */
export function ToolPicker({
  workspaceId,
  onToggle,
  onToggleInternal,
  onNavigateToConfig,
  selectedToolIds,
  onToggleTool,
  onReconcileTools,
  disabled,
  compact,
  panelOnly = false,
  open: openProp,
  onOpenChange,
  triggerClassName,
}: ToolPickerProps) {
  const [uncontrolledOpen, setUncontrolledOpen] = useState(false);
  const open = panelOnly ? Boolean(openProp) : uncontrolledOpen;
  const setOpen = (next: boolean) => {
    if (panelOnly) onOpenChange?.(next);
    else setUncontrolledOpen(next);
  };
  const {
    entries: connectorEntries,
    loading,
    loadingMore,
    hasMore,
    loadMore,
  } = useConnectorAssets();
  const { overrides, isConnected } = useConnectorRegistry(workspaceId);

  const items = useMemo<ToolItem[]>(() => {
    // 内部工具：仅 mock 开启时展示（与配置页 visibleInternal 一致）。
    const internal: ToolItem[] = isMockUiEnabled()
      ? INTERNAL_CONNECTOR_CATALOG.map((entry) => ({
          id: entry.id,
          name: entry.name,
          description: entry.description,
          iconSrc: `${ASSET_BASE}connector-icons/${encodeURIComponent(entry.name)}.png`,
          fallbackEmoji: "🧩",
          connecting: false,
          connected: resolveMcpLifecycleState(overrides[entry.id]) === "connected",
          connect: () => onToggleInternal?.(entry, true),
        }))
      : [];

    const mapConnector = (
      preset: ConnectorPreset,
      opts: { name?: string; description?: string; iconSrc?: string; isCustom: boolean },
    ): ToolItem => {
      // 市场资产首次连接后完整定义缓存在 overlay.custom（含 mcp + secrets）；
      // 优先用它，保证密钥校验与连接注册走真实定义（与配置页一致）。
      const def = overrides[preset.id]?.custom ?? preset;
      const lifecycleState = resolveMcpLifecycleState(overrides[def.id]);
      // 仅有本地 connected 标记不算可用：密钥未配置的工具视为未连接，
      // 点击「连接」会走补定义/补密钥流程，避免“启用了但工具不存在”。
      const connected = isConnected(def) && connectorSecretsReady(def, overrides);
      const cws: ConnectorWithStatus = {
        ...def,
        connected,
        lifecycleState,
        secretsReady: connectorSecretsReady(def, overrides),
        isCustom: opts.isCustom,
      };
      return {
        id: def.id,
        name: opts.name ?? def.name,
        description: opts.description ?? def.description,
        iconSrc: opts.iconSrc ?? connectorIconSrc(def),
        fallbackEmoji: def.icon || "🔌",
        connecting: lifecycleState === "configured",
        connected: lifecycleState !== "configured" && isConnected(def) && connectorSecretsReady(def, overrides),
        connect: () => onToggle(cws, true),
      };
    };

    // 外部工具：资产接口目录（与配置页 externalConnectors 同源）。
    const external: ToolItem[] = connectorEntries.map((entry) =>
      mapConnector(entry.preset, {
        name: entry.assetName,
        description: entry.description,
        ...(entry.iconDownloadUrl ? { iconSrc: entry.iconDownloadUrl } : {}),
        isCustom: false,
      }),
    );

    // 自定义工具：overlay 中的 custom 字段，排除内部目录 / 资产已知 id。
    const knownIds = new Set<string>([
      ...INTERNAL_CONNECTOR_CATALOG.map((c) => c.id),
      ...connectorEntries.map((entry) => entry.preset.id),
      ...connectorEntries.map((entry) => entry.assetId),
    ]);
    const custom: ToolItem[] = Object.values(overrides)
      .map((o) => o?.custom)
      .filter((c): c is ConnectorPreset => !!c && !knownIds.has(c.id))
      .map((c) => mapConnector(c, { isCustom: true }));

    return [...internal, ...external, ...custom];
  }, [connectorEntries, overrides, onToggle, onToggleInternal, isConnected]);

  // 「未生效」的 MCP：一次取出项名，逐行匹配（不要在选择器里现造集合）。
  const pendingItems = usePendingConfigItemsStore((state) => state.items);
  const pendingMcpNames = useMemo(() => pendingConfigItemNames(pendingItems, "mcp"), [pendingItems]);

  // 选中的工具必须仍处于已连接状态；据此统计有效启用数量（多选）。
  const selectedSet = useMemo(() => new Set(selectedToolIds), [selectedToolIds]);
  const selectedCount = useMemo(
    () => items.filter((it) => it.connected && selectedSet.has(it.id)).length,
    [items, selectedSet],
  );
  const lastSelectedTool = useMemo(() => {
    const lastSelectedToolId = selectedToolIds.at(-1);
    return lastSelectedToolId ? items.find((item) => item.id === lastSelectedToolId) : undefined;
  }, [items, selectedToolIds]);

  useEffect(() => {
    onReconcileTools(items.map(({ id, connected }) => ({ id, connected })));
  }, [items, onReconcileTools]);

  const triggerClass = compact ? COMPOSER_TOOLBAR_ICON_BTN : (triggerClassName ?? COMPOSER_TOOLBAR_PILL);
  const iconSizeClass = compact ? COMPOSER_ICON_SIZE : COMPOSER_TOOLBAR_ICON_SIZE;

  // 滚动到接近底部时按需加载下一页（与配置页分页同源）。
  const handleScroll = (e: UIEvent<HTMLDivElement>) => {
    if (!hasMore || loadingMore) return;
    const el = e.currentTarget;
    if (el.scrollTop + el.clientHeight >= el.scrollHeight - 24) loadMore();
  };

  const toolRows = items.map((item) => (
    <ToolRow
      key={item.id}
      item={item}
      selected={selectedSet.has(item.id) && item.connected}
      // MCP 配置未生效（引擎还没有这个服务器）→ 不可启用：身份用连接器 id 与显示名
      // 两种都可能出现在重载事件里（见 pending-config-items-store）。
      pending={pendingMcpNames.has(item.id) || pendingMcpNames.has(item.name)}
      onSelect={(next) => onToggleTool(item.id, next)}
    />
  ));

  const toolList = loading && items.length === 0 ? (
    <div className="flex min-h-[120px] items-center justify-center text-[13px] text-[color:var(--mw-gray-3)]">
      正在加载工具…
    </div>
  ) : items.length === 0 ? (
    <div className="flex min-h-[120px] items-center justify-center text-[13px] text-[color:var(--mw-gray-3)]">
      未找到可用工具
    </div>
  ) : (
    <>
      {toolRows}
      {loadingMore ? (
        <div className="py-1.5 text-center text-[12px] text-[color:var(--mw-gray-3)]">加载中…</div>
      ) : null}
    </>
  );

  // MasterGo 940:42137：列表区 px-3 + 行 px-2 → 内容距边 20px；footer border-t 通栏。
  const toolFooter = (
    <div className="shrink-0 border-t border-[color:var(--mw-divider)] px-3 py-2 dark:border-[color:var(--mw-dropdown-separator)]">
      <button
        type="button"
        onClick={() => {
          setOpen(false);
          onNavigateToConfig();
        }}
        className="flex w-full items-center justify-between rounded-lg px-2 py-1.5 text-[13px] text-[color:var(--mw-brand)] transition-colors hover:bg-[color:var(--mw-brand-surface)]"
      >
        <span>更多工具</span>
        <MoreToolsIcon />
      </button>
    </div>
  );

  if (panelOnly) {
    if (!open) return null;
    // 外层面板有最大高度时，列表独占剩余空间，「更多工具」固定在底部。
    return (
      <div className="flex w-[283px] min-h-0 max-h-full flex-col overflow-hidden">
        <div className="min-h-0 flex-1 overflow-x-hidden overflow-y-auto px-3 py-2" onScroll={handleScroll}>
          <div className="flex flex-col gap-1">{toolList}</div>
        </div>
        {toolFooter}
      </div>
    );
  }

  const panelBody = (
    <>
      <div className="px-3 py-2">
        <div className="flex max-h-[300px] flex-col gap-1 overflow-x-hidden overflow-y-auto" onScroll={handleScroll}>
          {toolList}
        </div>
      </div>
      {toolFooter}
    </>
  );

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger
        disabled={disabled}
        aria-label={compact && lastSelectedTool ? `工具：${lastSelectedTool.name}` : "工具"}
        title={compact ? (lastSelectedTool ? `工具：${lastSelectedTool.name}` : "工具") : undefined}
        className={cn(triggerClass, (open || selectedCount > 0) && COMPOSER_TOOLBAR_PILL_ACTIVE)}
      >
        {/* 折叠态按 selectedToolIds 的末项显示最后启用工具；无启用项时回退通用图标。 */}
        <span className="relative flex shrink-0 items-center">
          {compact && lastSelectedTool ? (
            <ToolIcon
              key={lastSelectedTool.id}
              src={lastSelectedTool.iconSrc}
              fallback={lastSelectedTool.fallbackEmoji}
              className={cn(iconSizeClass, "rounded-sm text-[10px]")}
            />
          ) : (
            <ComposerIconImg name="link" className={iconSizeClass} />
          )}
        </span>
        {compact ? null : (
          <>
            <span>工具</span>
            {selectedCount > 0 ? (
              <span className="grid min-w-[16px] place-items-center rounded-full bg-[color:var(--mw-brand)] px-1 text-[11px] font-medium leading-4 text-white">
                {selectedCount}
              </span>
            ) : null}
            <ChevronDown className="size-3 shrink-0 opacity-60" />
          </>
        )}
      </PopoverTrigger>

      <PopoverContent
        side="top"
        align="start"
        sideOffset={8}
        className={`w-[283px] min-w-0 gap-0 overflow-x-hidden rounded-2xl bg-[var(--mw-dropdown-surface)] p-0 ring-0 ${COMPOSER_DROPDOWN_PANEL_CHROME}`}
      >
        {panelBody}
      </PopoverContent>
    </Popover>
  );
}

/* ──────────────────────────────────────────────────────────── */

function ToolRow({
  item,
  selected,
  pending,
  onSelect,
}: {
  item: ToolItem;
  selected: boolean;
  /** 该工具的 MCP 配置未生效：不可启用（已启用的仍可关闭），见 pending-config-selectable。 */
  pending?: boolean;
  onSelect: (next: boolean) => void;
}) {
  const hoverTip = getToolPickerHoverTip(item);
  const blocked = isPendingSelectionBlocked(pending === true, selected);
  return (
    <PickerHoverTip title={hoverTip.title} description={hoverTip.description}>
      <div
        className={cn(
          "flex min-w-0 w-full items-center gap-1.5 rounded-[3px] px-2 py-1.5 transition-colors",
          selected
            ? "bg-[color:var(--mw-brand-bg)] hover:bg-[color:var(--mw-brand-bg)] dark:bg-[var(--mw-dropdown-row-selected)] dark:hover:bg-[var(--mw-dropdown-row-selected)]"
            : "hover:bg-[color:var(--mw-divider)] dark:hover:bg-[var(--mw-dropdown-row-hover)]",
        )}
      >        <ToolIcon src={item.iconSrc} fallback={item.fallbackEmoji} className="size-6" />
        <span className="min-w-0 flex-1 truncate text-[14px] text-[color:var(--mw-gray-1)]">
          {item.name}
        </span>

        {item.connecting ? (
          <span className="flex shrink-0 items-center gap-1.5 text-[13px] text-[color:var(--mw-brand)]">
            <span
              className="size-1.5 rounded-full bg-[#FAAD14] motion-safe:animate-pulse"
              aria-hidden="true"
            />
            连接中…
          </span>
        ) : item.connected ? (
          <>
            <span
              className={`size-1.5 shrink-0 rounded-full ${
                selected ? "bg-[color:var(--mw-success)]" : "bg-[color:var(--mw-gray-5)]"
              }`}
            />
            <Switch
              size="sm"
              className="dark:data-unchecked:!bg-[var(--mw-settings-nav-surface)]"
              checked={selected}
              disabled={blocked}
              onCheckedChange={(v) => {
                if (blocked) return;
                onSelect(v === true);
              }}
              aria-label={selected ? "取消选择" : "选择工具"}
            />
            {pending ? <PendingConfigBadge onApplyNow={() => applyPendingConfigNow()} /> : null}
          </>
        ) : (
          <button
            type="button"
            onClick={() => item.connect()}
            className="shrink-0 rounded-md px-1 text-[13px] text-[color:var(--mw-brand)] transition-colors hover:underline"
          >
            连接
          </button>
        )}
      </div>
    </PickerHoverTip>
  );
}

/** 连接器图标：优先 PNG，加载失败回退 emoji（与配置页一致）。 */
function ToolIcon({
  src,
  fallback,
  className,
}: {
  src: string;
  fallback: string;
  className?: string;
}) {
  const [failed, setFailed] = useState(false);
  if (failed) {
    return (
      <span
        className={cn(
          "flex shrink-0 items-center justify-center rounded-lg bg-[color:var(--mw-gray-9)] text-[16px]",
          className,
        )}
      >
        {fallback}
      </span>
    );
  }
  return (
    <img
      className={cn("shrink-0 rounded-lg object-contain", className)}
      src={src}
      alt=""
      aria-hidden
      onError={() => setFailed(true)}
    />
  );
}

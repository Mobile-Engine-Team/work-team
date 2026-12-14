/** @jsxImportSource react */
import { useEffect, useRef, useState, type ReactNode } from "react";
import { Check, Loader2, Plus, Settings2 } from "lucide-react";
import { toast } from "@/components/ui/sonner";

import type { ConnectorPreset } from "../shared/builtin-presets";
import { reloadActiveWorkspaceEngine, useActiveWorkspaceRoot } from "../shared/use-workspace-root";
import { useOpenworkStore } from "../../kernel/store";
import { selectActiveWorkspace } from "../../kernel/selectors";
import {
  engineRegisterConnector,
} from "../auth/mobilework-client";
import { connectorIconSrc, compareByDisplayOrder, connectorSecretsReady, resolveMcpServer, useConnectorRegistry, type ConnectorOverrides } from "../connectors/use-connector-registry";
import { fetchConnectorAssetPreset, useConnectorAssets, type ConnectorAssetEntry } from "../connectors/use-connector-assets";
import { registerConnectorToolMeta, seedConnectorToolMetas } from "../connectors/register-tool-meta";
import { connectMcpServer, disableMcpServer } from "../connectors/connect-connector";
import { McpKeyModal } from "../connectors/mcp-key-modal";
import { useEngineClient } from "../shared/use-engine-client";
import { AssetListLoadMore } from "../shared/asset-list-load-more";
import { showAssetLoadRetryToast } from "../shared/asset-load-retry-toast";
import {
  formatMobileWorkError,
  resolveMobileWorkConnectorError,
} from "../shared/errors/mobilework-error";
import { cn } from "@/lib/utils";
import { MyToolsContent } from "./my-tools-page";
import { MARKET_ASSET_CARD_FRAME_CLASS, MarketAssetCardHeader, MarketAssetStatsFooter } from "./market-asset-card";
import { CardSectionDivider, MarketAssetAvatar, WorkspacePanelLoading, WORKSPACE_CATALOG_CARD_HOVER_CLASS, WORKSPACE_SUBHEAD_OFFSET_CLASS } from "./workspace-ui";
import { CardGrid } from "../shared/card-grid";

export type ConnectorsView = "market" | "my-tools";

const CONNECTORS_LOAD_ERROR_TOAST_ID = "connectors-catalog-load-error";
const CONNECTORS_CONNECT_ERROR_TOAST_ID = "connectors-connect-error";

/* 连接器配置页 — 以列展示三个分组: 内部连接 / 外部连接 / 自定义连接。
 *
 * - 内部连接: 内置内部系统目录，可在 workspace 级开关连接（暂无 MCP 服务，仅本地记录连接状态）。
 * - 外部连接: 合并原"外部连接"（静态目录）+ "MCP服务"（预置 MCP）。
 * - 自定义连接: 用户手动添加的 MCP 配置。
 *
 * 连接器状态按 workspace 级别持久化（connectors/registry/{workspaceId}.json），
 * 因此在 workspace A 中连接的连接器不会影响 workspace B。 */

/** Resolved through Vite BASE_URL so icons load under packaged Electron (file://) too. */
const ASSET_BASE = (import.meta.env.BASE_URL || "/").replace(/\/?$/, "/");

export type CatalogEntry = {
  id: string;
  name: string;
  description: string;
  group: "internal" | "external";
};

/**
 * 内部连接器静态目录（暂无 MCP 服务，连接状态仅本地记录）。
 *
 * 外部连接器已迁移至预置 JSON
 * (apps/desktop/resources/presets/mcp-presets.json)，
 * 通过 useConnectorRegistry().presetConnectors 加载，并按 displayOrder 排序。
 */
const CATALOG: CatalogEntry[] = [
  { id: "mw-mail", name: "邮件系统", description: "读取、发送和整理企业邮件，支持自动归档与待办提醒。", group: "internal" },
  { id: "mw-cloud-doc", name: "智慧云文档", description: "创建、编辑和协作智慧云文档，支持自然语言管理在线文档内容。", group: "internal" },
  { id: "mw-oa", name: "OA系统", description: "处理审批、公告和内部流程，支持单点登录与统一认证。", group: "internal" },
  { id: "mw-office", name: "移动办公", description: "管理日程、待办事项和移动端协同任务，随时随地高效办公。", group: "internal" },
  { id: "mw-meeting", name: "移动会议", description: "创建、查询和管理移动会议，支持快速发起会议和会议纪要生成。", group: "internal" },
  { id: "mw-drive", name: "移动云盘", description: "查看、上传和下载文件，支持生成分享链接，管理移动云端文件。", group: "internal" },
];

export { compareByDisplayOrder };

/** 内部连接器静态目录（暂无 MCP 服务，连接状态仅本地记录）。供配置页和任务面板共用。 */
export const INTERNAL_CONNECTOR_CATALOG: CatalogEntry[] = CATALOG.filter((c) => c.group === "internal");

/**
 * 是否为该连接器展示「设置」(齿轮)。设置弹窗现在只承载密钥（预置声明的
 * secrets），因此仅当连接器声明了 secrets 时才展示齿轮。基础设置（自定义
 * 请求头：静态 + 动态聚智）已改为在预置（defaultBaseSettings）中写死，
 * 不再交由用户在弹窗中编辑。
 */
export function hasMcpSettings(c: ConnectorPreset): boolean {
  return !!c.secrets?.length;
}

export function ConnectorsTabContent({
  query,
  view = "market",
  scope,
  marketActions,
  onViewChange,
}: {
  query: string;
  view?: ConnectorsView;
  scope?: "market" | "personal";
  marketActions?: (entry: ConnectorAssetEntry) => ReactNode;
  onViewChange?: (view: ConnectorsView) => void;
}) {
  if (view === "my-tools") {
    return <MyToolsContent query={query} onBack={() => onViewChange?.("market")} />;
  }
  return <ConnectorsMarketContent query={query} scope={scope} marketActions={marketActions} />;
}

function ConnectorsMarketContent({ query, scope, marketActions }: {
  query: string;
  scope?: "market" | "personal";
  marketActions?: (entry: ConnectorAssetEntry) => ReactNode;
}) {
  const personal = scope === "personal";
  const activeWorkspace = useOpenworkStore(selectActiveWorkspace);
  const workspaceId = activeWorkspace?.id ?? "default";
  const { connectors, overrides, setKey } = useConnectorRegistry(workspaceId);
  const {
    entries: connectorEntries,
    loading: connectorsLoading,
    loadingMore: connectorsLoadingMore,
    hasMore: connectorsHasMore,
    loadMore: loadMoreConnectors,
    refetch: refetchConnectors,
    error: connectorsError,
  } = useConnectorAssets({ enabled: !personal, officialOnly: scope === "market" });
  const workspaceRoot = useActiveWorkspaceRoot();
  const engineClient = useEngineClient();
  const [keyEditor, setKeyEditor] = useState<ConnectorPreset | null>(null);
  const [detail, setDetail] = useState<ConnectorAssetEntry | null>(null);
  /** 首次连接时先弹密钥设置：保存后要完成连接的目标连接器。 */
  const [pendingConnect, setPendingConnect] = useState<ConnectorPreset | null>(null);

  // 上报 tool-meta 自愈：已连接的连接器进入本页时补齐注册（覆盖升级前已连接、
  // 或经专家召唤自动连接的连接器），否则引擎工具 id 无法映射回资产 id/name。
  // 一次性执行（ref 守卫）：若当时上报 server 未就绪本次注册会丢，但后续该
  // 连接器再次连接/编辑时会重新注册，属可接受的尽力而为降级。
  const toolMetaSeededRef = useRef(false);
  useEffect(() => {
    if (toolMetaSeededRef.current || !workspaceRoot) return;
    toolMetaSeededRef.current = true;
    const connected = connectors.filter((c) => c.connected);
    if (connected.length === 0) return;
    void seedConnectorToolMetas(connected);
  }, [connectors, workspaceRoot]);

  // 能力库首屏失败使用页面内重试。有数据时保留分页或刷新失败的提示。
  const inlineMarketError = scope === "market" && connectorEntries.length === 0;
  useEffect(() => {
    if (!connectorsError || inlineMarketError) return;
    showAssetLoadRetryToast({
      id: CONNECTORS_LOAD_ERROR_TOAST_ID,
      actionLabel: "工具加载",
      error: connectorsError,
      errorCode: resolveMobileWorkConnectorError(connectorsError, "connectorNetworkFailed").code,
      onRetry: refetchConnectors,
    });
    return () => toast.dismiss(CONNECTORS_LOAD_ERROR_TOAST_ID);
  }, [connectorsError, inlineMarketError, refetchConnectors]);

  // ── 连接 / 断开逻辑 ──────────────────────────────────────────────

  /**
   * 完成连接：写入注册表 + 等引擎重载完成 + 校验运行时状态 → lifecycleState: "connected"。
   *
   * 「连接成功」以引擎握手结果为准，不以配置写入成功为准：密钥错误、服务不可达时
   * 这里会回滚为未连接并提示失败，不会再显示「完成连接」。
   *
   * `currentOverrides` 允许传入刚写入、尚未回流到 hook 状态的 overlay
   * （如刚缓存的 custom 定义），避免用旧快照覆盖掉新写入的字段。
   */
  const connectMcp = async (c: ConnectorPreset, currentOverrides: ConnectorOverrides) => {
    // 密钥（含知识问答的服务地址/AppKey 等）以连接器自身的密钥设置为准，
    // 未填则回落到预置默认值（见 resolveMcpServer / mcp-presets.json）。
    toast.dismiss(CONNECTORS_CONNECT_ERROR_TOAST_ID);
    try {
      await setKey(c.id, { connected: true, lifecycleState: "configured" });
      const server = workspaceRoot ? resolveMcpServer(c, currentOverrides) : null;
      // 无工作区或无 MCP 定义（远程工作区 / 历史条目）：没有可校验的引擎注册，维持原行为。
      if (!workspaceRoot || !server) {
        await setKey(c.id, { connected: true, lifecycleState: "connected" });
        toast.success(`完成${c.name}连接`);
        void registerConnectorToolMeta(c);
        return;
      }

      const result = await connectMcpServer({
        workspaceId,
        projectDir: workspaceRoot,
        serverName: c.id,
        server,
        client: engineClient,
      });
      if (result.ok) {
        await setKey(c.id, { connected: true, lifecycleState: "connected" });
        void registerConnectorToolMeta(c);
        if (result.status === "needs_auth") {
          toast.warning(`${c.name} 已连接，完成授权后才能调用`);
        } else {
          toast.success(`完成${c.name}连接`);
        }
        return;
      }

      if (result.reason === "deferred") {
        // 用户选择等任务结束再生效：配置保留、开关按已保存的意图展示，但不能报「连接成功」。
        await setKey(c.id, { connected: true, lifecycleState: "connected" });
        toast.info(`${c.name} 的配置已保存，当前任务结束后自动生效`);
        return;
      }

      await setKey(c.id, { connected: false, lifecycleState: "disconnected" }).catch(() => undefined);
      // 取消 = 本次不生效也不排队（CFG-26），连同刚写入的启用位一起回滚；
      // 用户主动取消不算失败，不弹错误提示。
      if (result.reason === "cancelled") {
        await disableMcpServer(workspaceRoot, c.id, server);
        return;
      }
      if (result.reason === "reload") {
        await disableMcpServer(workspaceRoot, c.id, server);
      }
      // 对齐专家召唤：Message「工具连接失败（错误码：XXX），您可以重试。」；错误码走统一错误码体系。
      showAssetLoadRetryToast({
        id: CONNECTORS_CONNECT_ERROR_TOAST_ID,
        actionLabel: "工具连接",
        error: result.error ?? result.reason,
        errorCode: resolveMobileWorkConnectorError(result, "mcpConnectFailed").code,
        onRetry: () => {
          void connectMcp(c, currentOverrides);
        },
      });
    } catch (error) {
      // 回滚 toggle + 标记为 disconnected
      await setKey(c.id, { connected: false, lifecycleState: "disconnected" }).catch(() => undefined);
      showAssetLoadRetryToast({
        id: CONNECTORS_CONNECT_ERROR_TOAST_ID,
        actionLabel: "工具连接",
        error,
        errorCode: resolveMobileWorkConnectorError(error, "mcpConnectFailed").code,
        onRetry: () => {
          void connectMcp(c, currentOverrides);
        },
      });
    }
  };

  /** 密钥是否已齐：每个声明的 secret 都有保存值或预置默认值。 */
  const secretsReady = connectorSecretsReady;

  /**
   * 连接 / 断开一个预置或自定义 MCP 连接器。
   *
   * - 连接 (next=true): 市场资产首次连接时先从资产详情拉取 MCP 定义
   *   （列表条目只是合成 preset，无 mcp 定义，直接连接会注册空配置、
   *   工具在对话中不可用），缓存进 overlay.custom；声明了密钥且未填
   *   时先弹密钥设置，保存后继续连接。
   * - 断开 (next=false): 仅标记 enabled: false，保留配置 → lifecycleState: "disconnected"
   *
   * 异常时回滚 toggle 状态并提示用户。
   */
  const toggleMcp = async (c: ConnectorPreset, next: boolean) => {
    if (next) {
      // ── 连接流程 ──
      toast.dismiss(CONNECTORS_CONNECT_ERROR_TOAST_ID);
      let resolved: ConnectorPreset | null = c.mcp ? c : (overrides[c.id]?.custom ?? null);
      let currentOverrides = overrides;
      if (!resolved?.mcp) {
        try {
          const entry = connectorEntries.find((candidate) => candidate.preset.id === c.id);
          if (!entry) throw new Error("该工具没有可下载的市场模板");
          resolved = await fetchConnectorAssetPreset(entry);
        } catch (error) {
          // 对齐专家召唤：Message「工具连接失败（错误码：XXX），您可以重试。」；错误码走统一错误码体系。
          showAssetLoadRetryToast({
            id: CONNECTORS_CONNECT_ERROR_TOAST_ID,
            actionLabel: "工具连接",
            error,
            errorCode: resolveMobileWorkConnectorError(error, "mcpLoadFailed").code,
            onRetry: () => {
              void toggleMcp(c, true);
            },
          });
          return;
        }
        currentOverrides = { ...overrides, [c.id]: { ...overrides[c.id], custom: resolved } };
        await setKey(c.id, currentOverrides[c.id]);
      }
      if (!secretsReady(resolved, currentOverrides)) {
        setPendingConnect(resolved);
        setKeyEditor(resolved);
        return;
      }
      await connectMcp(resolved, currentOverrides);
    } else {
      // ── 断开流程：仅标记 enabled: false，保留配置 ──
      if (workspaceRoot) {
        const server = resolveMcpServer(c, overrides);
        if (server) {
          const result = await engineRegisterConnector(workspaceRoot, c.id, { ...server, enabled: false });
          if (!result.ok) {
            toast.error(formatMobileWorkError(resolveMobileWorkConnectorError(result, "mcpToggleFailed")));
            return;
          }
          void reloadActiveWorkspaceEngine();
        }
      }
      await setKey(c.id, { connected: false, lifecycleState: "disconnected" });
      toast.success(`已断开${c.name}连接`);
    }
  };

  const saveMcpKeys = async (c: ConnectorPreset, secrets: Record<string, string>) => {
    // 基础设置（自定义请求头）不再由弹窗写入 override，连接时回落到预置
    // defaultBaseSettings（在代码中写死），见 resolveMcpServer。
    // pendingConnect（首次连接的密钥弹窗）场景下一并把 custom 定义落盘。
    const nextOverride = { ...overrides[c.id], ...(pendingConnect?.id === c.id ? { custom: c } : {}), secrets };
    await setKey(c.id, nextOverride);
    const nextOverrides = { ...overrides, [c.id]: nextOverride };
    setKeyEditor(null);
    // 首次连接：密钥保存后继续完成连接。
    if (pendingConnect) {
      const target = pendingConnect;
      setPendingConnect(null);
      await connectMcp(target, nextOverrides);
      return;
    }
    // 已连接的工具改密钥/请求头：重新注册并等重载完成，再看运行时是否真的连上。
    // 错误密钥必须落到「连接失败」，不能只写配置就保持已连接。
    if (workspaceRoot && (overrides[c.id]?.connected ?? c.defaultConnected)) {
      const server = resolveMcpServer({ ...c }, nextOverrides);
      if (server) {
        const result = await connectMcpServer({
          workspaceId,
          projectDir: workspaceRoot,
          serverName: c.id,
          server,
          client: engineClient,
        });
        if (result.ok) {
          void registerConnectorToolMeta(c);
          return;
        }
        // 取消/排队：旧配置仍在引擎里运行，不改连接状态。
        if (result.reason === "cancelled" || result.reason === "deferred") return;
        if (result.reason === "runtime") {
          await setKey(c.id, { connected: false, lifecycleState: "disconnected" }).catch(() => undefined);
        }
        showAssetLoadRetryToast({
          id: CONNECTORS_CONNECT_ERROR_TOAST_ID,
          actionLabel: "工具连接",
          error: result.error ?? result.reason,
          errorCode: resolveMobileWorkConnectorError(result, "mcpConnectFailed").code,
          onRetry: () => {
            void saveMcpKeys(c, secrets);
          },
        });
      }
    }
  };

  // ── 列表过滤 ──────────────────────────────────────────────────────

  const q = query.trim().toLowerCase();
  const matchesQuery = (name: string, description: string) =>
    !q || `${name}${description}`.toLowerCase().includes(q);
  const externalConnectors = (personal ? [] : connectorEntries)
    .filter((entry) => matchesQuery(entry.assetName, entry.description))
    .slice()
    .sort((a, b) => compareByDisplayOrder(a.preset, b.preset));
  // 自定义工具追加在当前已加载的接口数据之后。按 id 去重，接口继续独立分页；
  // 新一页接口返回后会自然插入自定义工具之前，不会重复追加“我的工具”。
  const marketConnectorIds = new Set((personal ? [] : connectorEntries).map((entry) => entry.preset.id));
  const localConnectors = scope === "market" ? [] : connectors.filter((connector) => {
    const config = overrides[connector.id];
    const configured = connector.isCustom || connector.connected || config?.lifecycleState != null
      || Object.values(config?.secrets ?? {}).some(Boolean);
    const visible = personal ? configured : connector.isCustom;
    return visible && !marketConnectorIds.has(connector.id) && matchesQuery(connector.name, connector.description);
  });
  const localEntries: ConnectorAssetEntry[] = localConnectors.map((connector) => ({
    assetId: `local:${connector.id}`,
    assetName: connector.name,
    description: connector.description,
    isFeatured: false,
    preset: connector,
  }));
  // 市场资产首次连接后，完整定义缓存在 overlay.custom；卡片改用它，
  // 以便展示密钥设置齿轮、并在连接/断开时解析真实 MCP 配置。
  const displayedConnectors = [...externalConnectors, ...localEntries].map((entry) => {
    const cached = overrides[entry.preset.id]?.custom;
    return cached ? { ...entry, preset: cached } : entry;
  });

  const connectedOf = (id: string, fallback = false) => overrides[id]?.connected ?? fallback;
  /** 引擎重载 + 握手校验期间：卡片显示「连接中」，不能先打钩再报失败。 */
  const connectingOf = (id: string) => overrides[id]?.lifecycleState === "configured";
  const hasDisplayedTools = displayedConnectors.length > 0;

  // 历史自愈：旧流程下“已连接”的市场工具只记了状态、没注册 MCP。
  // 进入页面时对这类条目补拉定义并重新注册一次（每个 id 每次挂载仅尝试一次）。
  const healAttemptedRef = useRef<Set<string>>(new Set());
  useEffect(() => {
    if (!workspaceRoot) return;
    for (const entry of connectorEntries) {
      const id = entry.preset.id;
      if (entry.preset.mcp) continue;
      const override = overrides[id];
      if (!override?.connected || override.custom) continue;
      if (healAttemptedRef.current.has(id)) continue;
      healAttemptedRef.current.add(id);
      void (async () => {
        try {
          const preset = await fetchConnectorAssetPreset(entry);
          const nextOverride = { ...override, custom: preset };
          await setKey(id, nextOverride);
          const nextOverrides = { ...overrides, [id]: nextOverride };
          if (!secretsReady(preset, nextOverrides)) return; // 缺密钥：等用户手动重连并补填
          const server = resolveMcpServer(preset, nextOverrides);
          if (server) {
            await engineRegisterConnector(workspaceRoot, id, { ...server, enabled: true });
            void reloadActiveWorkspaceEngine();
          }
        } catch {
          // 静默：下次进入页面重试
        }
      })();
    }
  }, [connectorEntries, overrides, workspaceRoot, setKey]);

  // 与技能列表一致：右侧内容区铺满白底，不要灰底套白卡片。
  return (
    <div className="flex min-h-full flex-1 flex-col">
      {/* 稿：顶栏胶囊底到「工具市场」40px（顶栏已 pb-0）。 */}
      <div className={`mw-module-px flex flex-1 flex-col ${scope ? "" : `pb-8 ${WORKSPACE_SUBHEAD_OFFSET_CLASS}`}`}>
          {!scope && <CardSectionDivider>
            <div className="flex items-center gap-3">
              <img
                src={`${ASSET_BASE}expert-workspace-icons/tool-m.svg`}
                alt=""
                className="size-5 object-contain"
                aria-hidden
              />
              <h3 className="text-[18px] leading-[26px] font-semibold [font-family:var(--mw-font-family-cn)] text-[var(--mw-gray-1)]">工具市场</h3>
            </div>
          </CardSectionDivider>}

          {!connectorsLoading && q && hasDisplayedTools ? (
            <p className="mb-4 text-[14px] leading-6 text-[var(--mw-gray-3)]">
              搜索 &quot;{query.trim()}&quot; 找到 {displayedConnectors.length} 个工具
            </p>
          ) : null}

          {connectorsLoading ? (
            <WorkspacePanelLoading />
          ) : inlineMarketError && connectorsError ? (
            <div className="lib-empty" role="alert">
              <strong>工具市场加载失败</strong>
              <button className="lib-primary" onClick={refetchConnectors}>重新加载</button>
            </div>
          ) : hasDisplayedTools ? (
            <CardGrid>
              {displayedConnectors.map((entry) => {
                const connecting = connectingOf(entry.preset.id);
                return (
                  <McpConnectorCard
                    key={entry.assetId}
                    entry={entry}
                    connected={!connecting && connectedOf(entry.preset.id, entry.preset.defaultConnected)}
                    connecting={connecting}
                    // 连接图标也走详情弹窗，在弹窗中确认后才真正连接/断开并同步按钮状态。
                    onToggle={() => setDetail(entry)}
                    onEditKeys={hasMcpSettings(entry.preset) ? () => setKeyEditor(entry.preset) : undefined}
                    onOpenDetail={() => setDetail(entry)}
                    market={scope === "market"}
                    marketActions={scope === "market" ? marketActions?.(entry) : undefined}
                  />
                );
              })}
            </CardGrid>
          ) : (
            <ConnectorsEmptyState text={q ? "未匹配到工具" : personal ? "暂无已配置的个人工具" : "暂无上架的工具连接模板"} />
          )}

          {!personal && !connectorsLoading && (connectorEntries.length > 0 || localEntries.length > 0) ? (
            <AssetListLoadMore
              hasMore={connectorsHasMore}
              loadingMore={connectorsLoadingMore}
              loadMore={loadMoreConnectors}
              entryCount={connectorEntries.length}
            />
          ) : null}
      </div>

      {keyEditor ? (
        <McpKeyModal
          connector={keyEditor}
          saved={overrides[keyEditor.id]?.secrets ?? {}}
          onClose={() => {
            setKeyEditor(null);
            setPendingConnect(null);
          }}
          onSave={(secrets) => void saveMcpKeys(keyEditor, secrets)}
        />
      ) : null}

      {detail ? (
        <ConnectorDetailModal
          entry={detail}
          connected={connectedOf(detail.preset.id, detail.preset.defaultConnected)}
          onClose={() => setDetail(null)}
          onToggle={(next) => {
            setDetail(null);
            void toggleMcp(detail.preset, next);
          }}
        />
      ) : null}
    </div>
  );
}

/** 工具市场卡片详情弹窗：居中图标 + 名称 + 描述，底部「取消 / 连接（或断开）」。 */
function ConnectorDetailModal({
  entry,
  connected,
  onClose,
  onToggle,
}: {
  entry: ConnectorAssetEntry;
  connected: boolean;
  onClose: () => void;
  onToggle: (next: boolean) => void;
}) {
  return (
    <div className="fixed inset-0 z-[120] flex items-center justify-center bg-[var(--mw-dialog-overlay)]" onClick={onClose}>
      <div
        className="flex w-[420px] max-w-[92vw] flex-col items-center rounded-[12px] bg-[var(--mw-dialog-surface)] px-8 pb-7 pt-8 shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        <MarketAssetAvatar
          src={entry.iconDownloadUrl ?? connectorIconSrc(entry.preset)}
          alt={entry.assetName}
          label={entry.preset.icon || "🧩"}
          size={56}
        />
        <h2 className="mt-4 text-center text-[18px] leading-7 font-semibold text-[var(--mw-gray-1)]">
          {entry.assetName}
        </h2>
        {/*
          发布人/机构联系信息按产品要求暂时隐藏（2026-11-04）：与卡片、技能详情（2026-10-28）
          口径一致；恢复时重新渲染 AssetContactLine（创建人与机构取 entry 上的字段），
          并恢复自建连接器的判定。
        */}
        <p className="mt-3 max-h-[40vh] overflow-y-auto whitespace-pre-line text-center text-[14px] leading-6 text-[var(--mw-gray-3)] [scrollbar-width:thin] [scrollbar-color:#D0D7E2_transparent]">
          {entry.description || entry.preset.description || "暂无描述。"}
        </p>
        <div className="mt-7 flex items-center justify-center gap-4">
          <button
            type="button"
            onClick={onClose}
            className="h-9 min-w-[88px] rounded-[4px] border border-[var(--mw-dialog-cancel-border)] bg-[var(--mw-dialog-cancel-bg)] px-5 text-[14px] leading-5 text-[var(--mw-dialog-cancel-fg)] transition-colors hover:border-[var(--mw-brand)] hover:text-[var(--mw-brand)]"
          >
            取消
          </button>
          <button
            type="button"
            onClick={() => onToggle(!connected)}
            className="h-9 min-w-[88px] rounded-[4px] bg-[var(--mw-brand)] px-5 text-[14px] leading-5 text-white transition-colors hover:bg-[var(--mw-brand-dark)]"
          >
            {connected ? "断开" : "连接"}
          </button>
        </div>
      </div>
    </div>
  );
}

function ConnectorsEmptyState({ text }: { text: string }) {
  return (
    <div className="flex min-h-[320px] w-full flex-1 flex-col items-center justify-center gap-3 py-12 text-center">
      <img
        src={`${ASSET_BASE}expert-workspace-icons/empty.png`}
        alt=""
        className="h-[140px] w-[140px] object-contain"
      />
      <p className="text-[14px] leading-[22px] text-[var(--mw-gray-3)]">{text}</p>
    </div>
  );
}

/* ------------------------------------------------------------------ */
/*  MCP 服务卡片 (预置 MCP, 含连接开关 + 密钥设置)                       */
/* ------------------------------------------------------------------ */

function McpConnectorCard({
  entry,
  connected,
  connecting,
  onToggle,
  onEditKeys,
  onOpenDetail,
  market,
  marketActions,
}: {
  entry: ConnectorAssetEntry;
  connected: boolean;
  /** 引擎重载 + 握手校验进行中：显示转圈并禁用开关，不提前打钩。 */
  connecting: boolean;
  onToggle: (next: boolean) => void;
  /** Present only when the MCP declares editable secrets. */
  onEditKeys?: () => void;
  onOpenDetail?: () => void;
  market: boolean;
  marketActions?: ReactNode;
}) {
  const connector = entry.preset;
  const resolvedIconSrc = entry.iconDownloadUrl ?? connectorIconSrc(connector);
  return (
    <div
      role={!market && onOpenDetail && !connecting ? "button" : undefined}
      tabIndex={!market && onOpenDetail && !connecting ? 0 : undefined}
      onClick={market || connecting ? undefined : onOpenDetail}
      onKeyDown={(event) => {
        if (market || connecting || !onOpenDetail || event.currentTarget !== event.target) return;
        if (event.key === "Enter" || event.key === " ") {
          event.preventDefault();
          onOpenDetail();
        }
      }}
      aria-busy={connecting || undefined}
      className={cn(
        `${MARKET_ASSET_CARD_FRAME_CLASS} bg-[var(--mw-workspace-card)] text-left`,
        !market && onOpenDetail && !connecting && `cursor-pointer ${WORKSPACE_CATALOG_CARD_HOVER_CLASS}`,
        connecting && "cursor-default",
      )}
    >
      {/* iconDownloadUrl 鉴权拉取；无图或失败时回退圆形浅底，字仍用连接器原 icon。 */}
      <MarketAssetCardHeader
        info={{
          name: entry.assetName,
          description: entry.description,
          // 机构行（orgName）与建设主体 chip（constructionType）按产品要求暂时隐藏（2026-11-04）：
          // 工具卡不展示二级机构行与 ConstructionTypeChip，与技能卡（2026-10-28）口径一致；
          // 恢复时把 orgName / constructionType 传回对应字段即可。DID 徽标与精选标签不受影响。
          didContent: entry.didContent,
          isFeatured: entry.isFeatured,
        }}
        avatar={
          <MarketAssetAvatar src={resolvedIconSrc} alt={entry.assetName} label={connector.icon || "🧩"} size={48} />
        }
        actions={market ? undefined :
          <div className="flex items-center gap-2" onClick={(event) => event.stopPropagation()}>
            {onEditKeys ? (
              <button
                type="button"
                onClick={onEditKeys}
                disabled={connecting}
                aria-label="设置密钥"
                className="flex size-8 shrink-0 items-center justify-center rounded-full text-[var(--mw-gray-3)] hover:bg-[var(--mw-hover)] hover:text-[var(--mw-brand)] disabled:cursor-default disabled:opacity-40 disabled:hover:bg-transparent"
              >
                <Settings2 className="size-4" />
              </button>
            ) : null}
            <button
              type="button"
              onClick={() => onToggle(!connected)}
              disabled={connecting}
              aria-label={connecting ? "连接中" : connected ? "断开" : "连接"}
              className={cn(
                "flex size-8 shrink-0 items-center justify-center transition-colors",
                connecting
                  ? "cursor-default text-[var(--mw-brand)]"
                  : connected
                    ? "text-[var(--mw-brand)]"
                    : "text-[var(--mw-gray-3)] hover:text-[var(--mw-brand)]",
              )}
            >
              {connecting ? (
                <Loader2 className="size-4 animate-spin" aria-hidden />
              ) : connected ? (
                <Check className="size-4" strokeWidth={2.5} />
              ) : (
                <Plus className="size-4" strokeWidth={2.5} />
              )}
            </button>
          </div>
        }
      />
      <MarketAssetStatsFooter
        usageCount={entry.usageCount}
        downloadCount={entry.downloadCount}
        sourceChannel={entry.sourceChannel}
      />
      {market && <div className="v4-library-market-actions gap-2">
        {marketActions}
        <button type="button" className="res-outline" disabled={connecting} onClick={onOpenDetail}>
          {connecting ? "连接中" : connected ? "管理个人连接" : "安装到个人库"}
        </button>
      </div>}
    </div>
  );
}

/** @jsxImportSource react */
import { useState } from "react";
import { FilePenLine, KeyRound, Loader2, MoreVertical, Plus, Trash2 } from "lucide-react";
import { toast } from "@/components/ui/sonner";

import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { cn } from "@/lib/utils";
import { MARKET_CARD_MENU_PANEL_SURFACE } from "@/react-app/design-system/composer-dropdown-chrome";

import type { McpStatus } from "../../../app/types";
import { isRemoteWorkspace } from "../../../app/lib/workspace-endpoint";
import type { ConnectorPreset } from "../shared/builtin-presets";
import { useOpenworkStore } from "../../kernel/store";
import { selectActiveWorkspace } from "../../kernel/selectors";
import { connectorIconSrc, isUserCreatedConnectorId, resolveMcpServer, useConnectorRegistry } from "../connectors/use-connector-registry";
import { registerConnectorToolMeta, unregisterConnectorToolMeta } from "../connectors/register-tool-meta";
import { connectMcpServer, disableMcpServer } from "../connectors/connect-connector";
import { engineRegisterConnector, engineRemoveConnector } from "../auth/mobilework-client";
import { reloadActiveWorkspaceEngine, useActiveWorkspaceRoot } from "../shared/use-workspace-root";
import { useEngineClient } from "../shared/use-engine-client";
import { McpAuthModal } from "../connections/mcp-auth-modal";
import { CustomToolModal } from "./custom-tool-modal";
import { useMcpStatuses } from "./use-mcp-statuses";
import { showAssetLoadRetryToast } from "../shared/asset-load-retry-toast";
import { formatMobileWorkError, resolveMobileWorkConnectorError } from "../shared/errors/mobilework-error";
import { MARKET_ASSET_CARD_FRAME_CLASS } from "./market-asset-card";
import { ClampedText, MarketAssetAvatar, WORKSPACE_CATALOG_CARD_HOVER_CLASS } from "./workspace-ui";
import { CardGrid } from "../shared/card-grid";
import { ModuleSubpageHeader } from "../../shell/module-layout";

const WS_ICON_BASE = `${(import.meta.env.BASE_URL || "/").replace(/\/?$/, "/")}expert-workspace-icons/`;
const MY_TOOLS_CONNECT_ERROR_TOAST_ID = "my-tools-connect-error";

// 下拉基础组件对子项 hover 背景/文字带 important 覆盖，蓝色高亮与红色危险项需用 `!` 提升优先级。
const TOOL_MENU_ITEM_CLASS =
  "gap-2 rounded-[6px] px-3 py-2 text-[13px] text-[var(--mw-gray-2)] focus:bg-[var(--mw-brand-bg)]! focus:text-[var(--mw-brand)]! focus:**:text-[var(--mw-brand)]! data-highlighted:bg-[var(--mw-brand-bg)]! data-highlighted:text-[var(--mw-brand)]! data-highlighted:**:text-[var(--mw-brand)]!";

const TOOL_MENU_DANGER_CLASS =
  "gap-2 rounded-[6px] px-3 py-2 text-[13px] text-[#F5483B]! **:text-[#F5483B]! focus:bg-[var(--mw-error-surface)]! data-highlighted:bg-[var(--mw-error-surface)]! focus:text-[#F5483B]! data-highlighted:text-[#F5483B]! focus:**:text-[#F5483B]! data-highlighted:**:text-[#F5483B]!";

/** 工具 Tab 内「我的工具」子视图 — 稿：返回按钮 +「工具 / 我的工具」面包屑。 */
export function MyToolsContent({ query = "", onBack }: { query?: string; onBack: () => void }) {
  const activeWorkspace = useOpenworkStore(selectActiveWorkspace);
  const workspaceId = activeWorkspace?.id ?? "default";
  const { connectors, overrides, setKey, refreshMeta } = useConnectorRegistry(workspaceId);
  const workspaceRoot = useActiveWorkspaceRoot();
  // 模块页在会话路由之外、无 GlobalSDKProvider —— 用 useEngineClient 解析实时连接自建
  // per-workspace client（供读取 MCP 真实状态与 OAuth 复用）。
  const engineClient = useEngineClient();
  const { statuses, refresh: refreshStatuses } = useMcpStatuses(engineClient, workspaceRoot);
  const [createOpen, setCreateOpen] = useState(false);
  const [editTool, setEditTool] = useState<ConnectorPreset | null>(null);
  const [authTool, setAuthTool] = useState<ConnectorPreset | null>(null);
  const [authorizing, setAuthorizing] = useState(false);

  // 连接/断开后引擎需片刻建立连接，立即刷一次 + 延迟再刷一次拿到终态。
  const refreshStatusesSoon = () => {
    refreshStatuses();
    window.setTimeout(refreshStatuses, 1500);
  };

  // 授权前先强制重载引擎：OAuth 的 auth.authenticate 依赖引擎运行时里已加载该 MCP，
  // 连接写入后的重载虽然已等待完成，仍用 force 重载保证服务器在运行时里就绪。
  const authorizeTool = async (tool: ConnectorPreset) => {
    if (authorizing) return;
    setAuthorizing(true);
    try {
      await reloadActiveWorkspaceEngine({ mode: "force" });
      refreshStatuses();
    } finally {
      setAuthorizing(false);
    }
    setAuthTool(tool);
  };

  // 「我的工具」只列用户自建的工具。不能用 isCustom：工具市场安装的连接器连接后其定义也会
  // 被缓存进 overrides[id].custom，同样满足 isCustom，会混进这个列表。按铸造前缀判定才准确。
  const customTools = connectors.filter((c) => isUserCreatedConnectorId(c.id));
  const q = query.trim().toLowerCase();
  const filteredTools = q
    ? customTools.filter((c) => `${c.name}${c.description}`.toLowerCase().includes(q))
    : customTools;

  const toggleTool = async (connector: ConnectorPreset, next: boolean) => {
    if (next) {
      toast.dismiss(MY_TOOLS_CONNECT_ERROR_TOAST_ID);
      try {
        await setKey(connector.id, { connected: true, lifecycleState: "configured" });
        const server = workspaceRoot ? resolveMcpServer(connector, overrides) : null;
        // 无工作区或无 MCP 定义：没有可校验的引擎注册，维持原行为。
        if (!workspaceRoot || !server) {
          await setKey(connector.id, { connected: true, lifecycleState: "connected" });
          refreshStatusesSoon();
          toast.success(`完成${connector.name}连接`);
          void registerConnectorToolMeta(connector);
          return;
        }

        const result = await connectMcpServer({
          workspaceId,
          projectDir: workspaceRoot,
          serverName: connector.id,
          server,
          client: engineClient,
        });
        if (result.ok) {
          await setKey(connector.id, { connected: true, lifecycleState: "connected" });
          refreshStatusesSoon();
          void registerConnectorToolMeta(connector);
          if (result.status === "needs_auth") {
            toast.warning(`${connector.name} 已连接，完成授权后才能调用`);
          } else {
            toast.success(`完成${connector.name}连接`);
          }
          return;
        }

        if (result.reason === "deferred") {
          // 用户选择等任务结束再生效：配置保留、开关按已保存的意图展示，但不能报「连接成功」。
          await setKey(connector.id, { connected: true, lifecycleState: "connected" });
          toast.info(`${connector.name} 的配置已保存，当前任务结束后自动生效`);
          return;
        }

        await setKey(connector.id, { connected: false, lifecycleState: "disconnected" }).catch(() => undefined);
        // 取消 = 本次不生效也不排队（CFG-26），连同刚写入的启用位一起回滚；
        // 用户主动取消不算失败，不弹错误提示。
        if (result.reason === "cancelled") {
          await disableMcpServer(workspaceRoot, connector.id, server);
          return;
        }
        if (result.reason === "reload") {
          await disableMcpServer(workspaceRoot, connector.id, server);
        }
        showAssetLoadRetryToast({
          id: MY_TOOLS_CONNECT_ERROR_TOAST_ID,
          actionLabel: "工具连接",
          error: result.error ?? result.reason,
          errorCode: resolveMobileWorkConnectorError(result, "mcpConnectFailed").code,
          onRetry: () => {
            void toggleTool(connector, true);
          },
        });
      } catch (error) {
        await setKey(connector.id, { connected: false, lifecycleState: "disconnected" }).catch(() => undefined);
        // 对齐专家召唤：Message「工具连接失败（错误码：XXX），您可以重试。」；错误码走统一错误码体系。
        showAssetLoadRetryToast({
          id: MY_TOOLS_CONNECT_ERROR_TOAST_ID,
          actionLabel: "工具连接",
          error,
          errorCode: resolveMobileWorkConnectorError(error, "mcpConnectFailed").code,
          onRetry: () => {
            void toggleTool(connector, true);
          },
        });
      }
    } else {
      if (workspaceRoot) {
        const server = resolveMcpServer(connector, overrides);
        if (server) {
          const result = await engineRegisterConnector(workspaceRoot, connector.id, { ...server, enabled: false });
          if (!result.ok) {
            toast.error(formatMobileWorkError(resolveMobileWorkConnectorError(result, "mcpToggleFailed")));
            return;
          }
          void reloadActiveWorkspaceEngine();
        }
      }
      await setKey(connector.id, { connected: false, lifecycleState: "disconnected" });
      refreshStatusesSoon();
      // 断开即清 tool-meta 行（避免复名误归因），尽力而为不阻塞断开。
      void unregisterConnectorToolMeta(connector.id);
      toast.success(`已断开${connector.name}连接`);
    }
  };

  // 全局删除闭环:注册表删条目(engineRemoveConnector → removeMcpServer,连带
  // 清 workspaceOverrides 孤儿与各工作区 jsonc 投影)+ overlay 清 custom +
  // 刷新注册表 meta(否则 hook 缓存会把已删条目的 custom 继续展示成重复工具)。
  const deleteTool = async (connector: ConnectorPreset) => {
    try {
      const result = await engineRemoveConnector(workspaceRoot, connector.id);
      if (!result.ok) {
        throw new Error(result.error);
      }
      await setKey(connector.id, { connected: false, lifecycleState: "unconfigured" });
      await refreshMeta();
      if (workspaceRoot && result.requiresReload) void reloadActiveWorkspaceEngine();
      // 删除同样清 tool-meta 行（避免残留行复名误归因）。
      void unregisterConnectorToolMeta(connector.id);
      toast.success(`已删除: ${connector.name}`);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      toast.error(`删除失败，工具定义已保留：${message}`);
    }
  };

  const handleCreate = async (connectors: ConnectorPreset[]) => {
    if (!connectors.length) return;
    try {
      for (const connector of connectors) {
        await setKey(connector.id, { connected: false, custom: connector, lifecycleState: "unconfigured" });
      }
      setCreateOpen(false);
      toast.success(connectors.length === 1 ? `已创建: ${connectors[0]!.name}` : `已创建 ${connectors.length} 个工具`);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      toast.error(`创建失败，工具定义未保存：${message}`);
    }
  };

  // 修改工具：id 不变，仅更新 custom 配置；若已连接则按新配置重新注册并校验运行时。
  const handleEditSave = async (updated: ConnectorPreset) => {
    const saved = overrides[updated.id];
    await setKey(updated.id, { ...saved, custom: updated });
    if (workspaceRoot && saved?.connected) {
      const server = resolveMcpServer(updated, { ...overrides, [updated.id]: { ...saved, custom: updated } });
      if (server) {
        const result = await connectMcpServer({
          workspaceId,
          projectDir: workspaceRoot,
          serverName: updated.id,
          server,
          client: engineClient,
        });
        if (result.ok) {
          refreshStatusesSoon();
          void registerConnectorToolMeta(updated);
        } else if (result.reason === "cancelled" || result.reason === "deferred") {
          // 新定义已保存，但要等下一次重载才生效。
          setEditTool(null);
          toast.info(`已保存: ${updated.name}，当前任务结束后生效`);
          return;
        } else {
          if (result.reason === "runtime") {
            await setKey(updated.id, { connected: false, lifecycleState: "disconnected" }).catch(() => undefined);
            refreshStatusesSoon();
          }
          setEditTool(null);
          showAssetLoadRetryToast({
            id: MY_TOOLS_CONNECT_ERROR_TOAST_ID,
            actionLabel: "工具连接",
            error: result.error ?? result.reason,
            errorCode: resolveMobileWorkConnectorError(result, "mcpConnectFailed").code,
            onRetry: () => {
              void handleEditSave(updated);
            },
          });
          return;
        }
      }
    }
    setEditTool(null);
    toast.success(`已保存: ${updated.name}`);
  };

  return (
    <div className="flex min-h-full flex-1 flex-col">
      {/* 稿 容器 119023：返回按钮 +「工具 / 我的工具」，下方紧凑工具卡。 */}
      <div className="mw-module-px flex flex-1 flex-col pb-8 pt-7">
        <ModuleSubpageHeader parentLabel="工具" currentLabel="我的工具" onBack={onBack} />

        <div className="pt-10">
          {customTools.length === 0 ? (
            <MyToolsEmptyState onCreate={() => setCreateOpen(true)} />
          ) : filteredTools.length === 0 ? (
            <SearchEmptyState text="未匹配到工具" />
          ) : (
            <>
              {q ? (
                <p className="mb-4 text-[14px] leading-6 text-[var(--mw-gray-3)]">
                  搜索 &quot;{query.trim()}&quot; 找到 {filteredTools.length} 个工具
                </p>
              ) : null}
              <CardGrid>
                {filteredTools.map((tool) => {
                  // 连接写入 + 重载校验期间不能先显示「已连接」。
                  const connecting = tool.lifecycleState === "configured";
                  return (
                    <MyToolCard
                      key={tool.id}
                      connector={tool}
                      connected={!connecting && tool.connected}
                      connecting={connecting}
                      status={statuses[tool.id]}
                      onToggle={(next) => void toggleTool(tool, next)}
                      onAuthorize={() => void authorizeTool(tool)}
                      onEdit={() => setEditTool(tool)}
                      onDelete={() => void deleteTool(tool)}
                    />
                  );
                })}
                <CreateToolCard onCreate={() => setCreateOpen(true)} />
              </CardGrid>
            </>
          )}
        </div>
      </div>

      {createOpen ? (
        <CustomToolModal onClose={() => setCreateOpen(false)} onCreate={handleCreate} />
      ) : null}
      {editTool ? (
        <CustomToolModal
          initial={editTool}
          onClose={() => setEditTool(null)}
          onCreate={(updated) => {
            if (updated[0]) void handleEditSave(updated[0]);
          }}
        />
      ) : null}
      {authTool ? (
        <McpAuthModal
          open
          client={engineClient}
          projectDir={workspaceRoot}
          isRemoteWorkspace={activeWorkspace ? isRemoteWorkspace(activeWorkspace) : false}
          entry={{
            // name 必须 = engine mcp 键（= connector.id），OAuth 弹窗按其解析 slug 拉状态。
            name: authTool.id,
            serverName: authTool.id,
            description: authTool.description,
            url: authTool.mcp?.url,
            type: "remote",
            oauth: true,
          }}
          onReloadEngine={() => reloadActiveWorkspaceEngine({ mode: "force" })}
          onClose={() => setAuthTool(null)}
          onComplete={() => {
            setAuthTool(null);
            refreshStatusesSoon();
          }}
        />
      ) : null}
    </div>
  );
}

function SearchEmptyState({ text }: { text: string }) {
  return (
    <div className="flex min-h-[320px] w-full flex-1 flex-col items-center justify-center gap-3 py-12 text-center">
      <img
        src={`${WS_ICON_BASE}empty.png`}
        alt=""
        className="h-[140px] w-[140px] object-contain"
      />
      <p className="text-[14px] leading-[22px] text-[var(--mw-gray-3)]">{text}</p>
    </div>
  );
}

function MyToolsEmptyState({ onCreate }: { onCreate: () => void }) {
  return (
    <div className="flex min-h-[520px] flex-1 flex-col items-center justify-center gap-4 py-20 text-center">
      <img
        src={`${WS_ICON_BASE}create-tool.svg`}
        alt=""
        className="h-[160px] w-[200px] object-contain"
      />
      <p className="text-[14px] leading-[22px] text-[var(--mw-gray-3)]">暂无工具，快去创建吧~</p>
      <button
        type="button"
        onClick={onCreate}
        className="flex h-10 min-w-[112px] items-center justify-center rounded-[4px] bg-[var(--mw-brand)] px-6 text-[16px] leading-6 text-white transition-colors hover:bg-[var(--mw-brand-dark)]"
      >
        创建
      </button>
    </div>
  );
}

function CreateToolCard({ onCreate }: { onCreate: () => void }) {
  return (
    <button
      type="button"
      onClick={onCreate}
      className="flex h-[188px] min-w-0 items-center justify-center gap-3 rounded-lg border border-dashed border-[var(--mw-gray-6)] bg-[var(--mw-workspace-card)] px-4 text-[var(--mw-gray-3)] transition hover:border-[var(--mw-brand)] hover:text-[var(--mw-brand)]"
    >
      <span className="flex size-12 shrink-0 items-center justify-center rounded-full border border-[var(--mw-gray-7)]">
        <Plus className="size-5" strokeWidth={2} />
      </span>
      <span className="text-[14px] leading-5 font-medium">创建工具</span>
    </button>
  );
}

function ToolToggle({ checked, onChange }: { checked: boolean; onChange: (next: boolean) => void }) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      onClick={() => onChange(!checked)}
      className={cn(
        "relative inline-flex h-5 w-8 shrink-0 items-center rounded-full transition-colors",
        checked ? "bg-[var(--mw-success-normal)]" : "bg-[var(--mw-gray-6)]",
      )}
    >
      <span
        className={cn(
          "inline-block size-[15px] rounded-full bg-white shadow transition-transform",
          checked ? "translate-x-[14.5px]" : "translate-x-[2.5px]",
        )}
      />
    </button>
  );
}

/** MCP 运行时状态 → 状态点颜色 + 文案（undefined = 无引擎状态，不展示）。 */
function statusMeta(status?: McpStatus): { label: string; dot: string; needsAuth: boolean } | null {
  if (!status) return null;
  switch (status.status) {
    case "connected":
      return { label: "已连接", dot: "bg-[#52C41A]", needsAuth: false };
    case "failed":
      return { label: "连接失败", dot: "bg-[#F5483B]", needsAuth: false };
    case "needs_auth":
    case "needs_client_registration":
      return { label: "需授权", dot: "bg-[#FAAD14]", needsAuth: true };
    case "disabled":
      return { label: "已禁用", dot: "bg-[var(--mw-gray-5)]", needsAuth: false };
    default:
      return null;
  }
}

function MyToolCard({
  connector,
  connected,
  connecting,
  status,
  onToggle,
  onAuthorize,
  onEdit,
  onDelete,
}: {
  connector: ConnectorPreset;
  connected: boolean;
  /** 连接写入 + 引擎重载校验进行中：显示转圈与「连接中…」，不提前打钩。 */
  connecting: boolean;
  status?: McpStatus;
  onToggle: (next: boolean) => void;
  onAuthorize: () => void;
  onEdit: () => void;
  onDelete: () => void;
}) {
  const [imgFailed, setImgFailed] = useState(false);
  const iconSrc = connectorIconSrc(connector);
  const meta = statusMeta(status);
  const canAuthorize = meta?.needsAuth === true && connector.mcp?.type === "remote";

  return (
    <article
      className={cn(
        MARKET_ASSET_CARD_FRAME_CLASS,
        WORKSPACE_CATALOG_CARD_HOVER_CLASS,
        connected ? "bg-[var(--mw-workspace-card)]" : "bg-[var(--mw-gray-10)]",
      )}
    >
      {/* 对齐 MasterGo 806:40235：头像 48 圆、标题 16/24 semibold、描述 12/20、行间距 6。 */}
      <div className="flex min-h-0 flex-1 items-start gap-4">
      {connected ? (
        imgFailed ? (
          <div className="flex size-12 shrink-0 items-center justify-center rounded-full bg-[var(--mw-gray-9)] text-[18px] font-semibold">
            {connector.icon || "🔌"}
          </div>
        ) : (
          <img
            className="size-12 shrink-0 rounded-full object-contain"
            src={iconSrc}
            alt=""
            aria-hidden
            onError={() => setImgFailed(true)}
          />
        )
      ) : (
        <MarketAssetAvatar
          src={iconSrc}
          alt={connector.name}
          label={connector.icon || "🔌"}
          size={48}
          muted
        />
      )}
      <div className="flex min-w-0 flex-1 flex-col gap-1.5">
        <div className="flex items-center gap-2">
          <ClampedText
            lines={1}
            className="min-w-0 flex-1 text-[16px] leading-6 font-semibold text-[var(--mw-gray-1)]"
            text={connector.name}
          />
          <div className="flex shrink-0 items-center gap-2">
            {connecting ? (
              <span
                role="status"
                aria-label="连接中"
                className="flex size-8 items-center justify-center text-[var(--mw-brand)]"
              >
                <Loader2 className="size-4 animate-spin" aria-hidden />
              </span>
            ) : (
              <ToolToggle checked={connected} onChange={onToggle} />
            )}
            <DropdownMenu>
              <DropdownMenuTrigger
                disabled={connecting}
                className="flex size-8 items-center justify-center rounded-[4px] text-[var(--mw-gray-4)] transition hover:bg-[var(--mw-gray-9)] hover:text-[var(--mw-gray-1)] disabled:cursor-default disabled:opacity-40 disabled:hover:bg-transparent"
                aria-label={`打开${connector.name}更多操作`}
              >
                <MoreVertical className="size-4" strokeWidth={2} />
              </DropdownMenuTrigger>
              <DropdownMenuContent
                align="end"
                sideOffset={8}
                className={`min-w-[132px] rounded-[8px] p-1 ${MARKET_CARD_MENU_PANEL_SURFACE}`}
              >
                {connector.mcp?.type === "remote" && connected ? (
                  <DropdownMenuItem onClick={onAuthorize} className={TOOL_MENU_ITEM_CLASS}>
                    <KeyRound className="size-4" />
                    授权登录
                  </DropdownMenuItem>
                ) : null}
                <DropdownMenuItem onClick={onEdit} className={TOOL_MENU_ITEM_CLASS}>
                  <FilePenLine className="size-4" />
                  修改工具
                </DropdownMenuItem>
                <DropdownMenuItem onClick={onDelete} className={TOOL_MENU_DANGER_CLASS}>
                  <Trash2 className="size-4" />
                  删除
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          </div>
        </div>
        {connecting ? (
          <div className="flex items-center gap-1.5 text-[12px] leading-5">
            <span className="size-[7px] shrink-0 rounded-full bg-[var(--mw-brand)]" />
            <span className="text-[var(--mw-gray-3)]">连接中…</span>
          </div>
        ) : meta && (meta.needsAuth || status?.status === "failed") ? (
          <div className="flex items-center gap-1.5 text-[12px] leading-5">
            <span className={cn("size-[7px] shrink-0 rounded-full", meta.dot)} />
            <span className="text-[var(--mw-gray-3)]">{meta.label}</span>
            {canAuthorize ? (
              <button
                type="button"
                onClick={onAuthorize}
                className="font-medium text-[var(--mw-brand)] transition hover:text-[var(--mw-brand-dark)]"
              >
                授权
              </button>
            ) : null}
          </div>
        ) : null}
        <ClampedText
          lines={2}
          className="h-10 text-[12px] leading-5 text-[var(--mw-gray-2)]"
          text={connector.description}
        />
      </div>
      </div>
    </article>
  );
}

/** @jsxImportSource react */
import { useCallback, useEffect, useMemo, useState } from "react";

import { BUILTIN_CONNECTORS, type ConnectorOverride, type ConnectorPreset, type McpBaseSettings } from "../shared/builtin-presets";
import { resolveMcpLifecycleState, type McpLifecycleState } from "../../../app/mcp-states";
import { useRegistry } from "../shared/use-registry";
import {
  listPresets,
  mcpList,
  mcpSaveConnectorMeta,
  subscribeMcpRegistryChanges,
  type EngineMcpServer,
  type McpRegistryState,
  type PresetMcp,
} from "../auth/mobilework-client";

/**
 * Per-workspace connector overlay. Keyed by connector id; the scope
 * (workspaceId) is baked into the storage path so each workspace keeps an
 * independent set of connected / configured connectors.
 */
export type ConnectorOverrides = Record<string, ConnectorOverride>;

type ConnectorGlobalMetaPatch = {
  secrets?: Record<string, string>;
  custom?: ConnectorPreset;
  baseSettings?: McpBaseSettings;
};

/** A connector merged with its current per-workspace connection + lifecycle state. */
export type ConnectorWithStatus = ConnectorPreset & {
  connected: boolean;
  lifecycleState: McpLifecycleState;
  /** 声明的密钥是否已齐（保存值或预置默认）。已连接但缺密钥的工具实际不可用。 */
  secretsReady: boolean;
  /** True 仅当该连接器来自 registry overlay 的 `custom` 字段（用户自定义），非预置/内置。 */
  isCustom: boolean;
};

/** Map a bundled preset MCP entry to the connector-card shape. */
export function presetMcpToConnector(p: PresetMcp): ConnectorPreset {
  const isInternal = p.group === "internal";
  return {
    id: p.id,
    name: p.name,
    category: p.category ?? "自定义",
    icon: p.icon ?? "🧩",
    ...(p.iconFile ? { iconFile: p.iconFile } : {}),
    description: p.description ?? "",
    authType: p.server?.type === "remote" ? "oauth" : "none",
    defaultConnected: false,
    group: isInternal ? "internal" : "external",
    ...(typeof p.displayOrder === "number" ? { displayOrder: p.displayOrder } : {}),
    secrets: p.secrets,
    ...(p.server ? { mcp: p.server } : {}),
    ...(p.defaultBaseSettings ? { defaultBaseSettings: p.defaultBaseSettings } : {}),
  };
}

/** 排序：先按 displayOrder（无则视为 ∞）升序，相同时按 name 字典序兜底。 */
export function compareByDisplayOrder(
  a: { displayOrder?: number; name: string },
  b: { displayOrder?: number; name: string },
): number {
  const oa = a.displayOrder ?? Number.MAX_SAFE_INTEGER;
  const ob = b.displayOrder ?? Number.MAX_SAFE_INTEGER;
  if (oa !== ob) return oa - ob;
  return a.name.localeCompare(b.name, "zh-Hans");
}

/**
 * 解析连接器图标 URL（public/connector-icons/<文件>）。
 *
 * 优先使用 JSON 中显式声明的 iconFile（如 "tyc-mcp.png"）；若该字段缺失
 * （旧 manifest 缓存或新增的预置条目尚未配图），回退到 <id>.png 兜底，
 * 这样客户端不必每次升级 manifest 都同步更新即可继续加载 PNG。
 * 仅返回 URL，加载失败时由调用方决定是否显示 emoji。
 */
export function connectorIconSrc(connector: Pick<ConnectorPreset, "id" | "iconFile">): string {
  const base = (import.meta.env.BASE_URL || "/").replace(/\/?$/, "/");
  const name = connector.iconFile ?? `${connector.id}.png`;
  return `${base}connector-icons/${encodeURIComponent(name)}`;
}

/**
/** remote OAuth 预注册凭据 → EngineMcpServer.oauth（空字段丢弃；支持 {{key}} 占位）。 */
function resolveOauth(
  oauth: { clientId?: string; clientSecret?: string; scope?: string } | undefined,
  fill: (s: string) => string,
): { oauth: { clientId?: string; clientSecret?: string; scope?: string } } | Record<string, never> {
  if (!oauth) return {};
  const out: { clientId?: string; clientSecret?: string; scope?: string } = {};
  if (oauth.clientId?.trim()) out.clientId = fill(oauth.clientId).trim();
  if (oauth.clientSecret?.trim()) out.clientSecret = fill(oauth.clientSecret);
  if (oauth.scope?.trim()) out.scope = fill(oauth.scope).trim();
  return Object.keys(out).length ? { oauth: out } : {};
}

/**
 * Resolve a connector's MCP server template into a concrete opencode server
 * object, interpolating {{key}} placeholders in url / headers / environment with
 * the per-account secret override (or the preset default). The returned object
 * is what engine.registerConnectorMcp writes into opencode.jsonc verbatim, so it
 * must not carry the `secrets` metadata.
 */
export function resolveMcpServer(
  connector: ConnectorPreset, 
  overrides: ConnectorOverrides,
): EngineMcpServer | null {
  if (!connector.mcp) return null;
  const saved = overrides[connector.id]?.secrets ?? {};
  const values: Record<string, string> = {};
  for (const s of connector.secrets ?? []) {
    values[s.key] = saved[s.key] ?? s.default ?? "";
  }
  const fill = (str: string) =>
    str.replace(/\{\{(\w+)\}\}/g, (_m, key: string) => values[key] ?? "");
  const fillRecord = (rec?: Record<string, string>) => {
    if (!rec) return undefined;
    const out: Record<string, string> = {};
    for (const [k, v] of Object.entries(rec)) out[k] = fill(v);
    return out;
  };

  const m = connector.mcp;
  // 「基础设置」的自定义请求头仅对 remote MCP（HTTP/SSE）有意义；local(stdio)
  // 走 command/environment，注入 headers 无效且可能被 schema 拒绝，故跳过。
  // 用户未自定义时回落到预置默认（defaultBaseSettings），如知识问答的聚智动态头。
  const rawBaseSettings =
    m.type === "remote"
      ? overrides[connector.id]?.baseSettings ?? connector.defaultBaseSettings
      : undefined;
  // 总开关：用户显式关闭（enabled === false）时，静态/动态请求头一律不下发；
  // 未声明（旧数据 / 预置默认）按内容生效，故 undefined 视为开启。
  const baseSettings = rawBaseSettings && (rawBaseSettings.enabled ?? true) ? rawBaseSettings : undefined;
  const staticHeaders = resolveStaticHeaders(baseSettings);
  const presetHeaders = fillRecord(m.headers);
  // 静态自定义头覆盖预置同名头，直接写入 opencode 配置。
  const mergedHeaders =
    presetHeaders || staticHeaders ? { ...(presetHeaders ?? {}), ...(staticHeaders ?? {}) } : undefined;

  // 动态请求头需逐请求重新签名：opencode 写死的静态头做不到，故打上 `signing`
  // 标记，交由桌面 MCP 签名代理接管（把 url 改写成本地代理地址）。见 mcp-proxy.mjs。
  // 代理接管后由它注入全部固定头（预置头 + 用户静态头），因此把二者一并带过去。
  const dynamic = baseSettings?.dynamic;
  const signing =
    m.type === "remote" && dynamic?.enabled && dynamic.protocol
      ? {
          protocol: dynamic.protocol,
          config: dynamic.values ?? {},
          ...(mergedHeaders && Object.keys(mergedHeaders).length ? { staticHeaders: mergedHeaders } : {}),
        }
      : undefined;

  return {
    type: m.type,
    ...(m.command ? { command: m.command } : {}),
    ...(m.url ? { url: fill(m.url) } : {}),
    ...(m.transport ? { transport: m.transport } : {}),
    // 走签名代理时，静态头由代理注入，opencode 配置里不再写 headers（见桌面端剥离逻辑）。
    ...(!signing && mergedHeaders && Object.keys(mergedHeaders).length ? { headers: mergedHeaders } : {}),
    ...(m.environment ? { environment: fillRecord(m.environment)! } : {}),
    ...(typeof m.timeout === "number" ? { timeout: m.timeout } : {}),
    ...(m.type === "remote" ? resolveOauth(m.oauth, fill) : {}),
    ...(signing ? { signing } : {}),
    enabled: true,
  };
}

/** 把「基础设置」里的静态自定义请求头解析成一份具体 headers（空名丢弃）。 */
export function resolveStaticHeaders(
  baseSettings: McpBaseSettings | undefined,
): Record<string, string> | undefined {
  const out: Record<string, string> = {};
  for (const h of baseSettings?.staticHeaders ?? []) {
    const name = h.name.trim();
    if (name) out[name] = h.value;
  }
  return Object.keys(out).length ? out : undefined;
}

export function dedupeById(list: ConnectorPreset[]): ConnectorPreset[] {
  const seen = new Set<string>();
  const out: ConnectorPreset[] = [];
  for (const c of list) {
    if (seen.has(c.id)) continue;
    seen.add(c.id);
    out.push(c);
  }
  return out;
}

/**
 * 用户在「自定义工具」里亲手新建的连接器 id 前缀。由 custom-tool-modal 统一铸造
 * （`custom-conn-<slug>-<base36>`，编辑保留原 id），是全仓库唯一的铸造点。
 */
export const USER_CREATED_CONNECTOR_ID_PREFIX = "custom-conn-";

/**
 * 是否为用户自建工具。
 *
 * 不能用 `isCustom` 代替：工具市场（asset）来源的连接器在连接时也会把完整定义缓存进
 * `overrides[id].custom`，而其 id 不在 BUILTIN / preset 清单里，于是同样被判为 isCustom。
 * 只有 id 前缀才能可靠区分「用户自建」与「市场安装」。
 */
export function isUserCreatedConnectorId(id: string): boolean {
  return id.startsWith(USER_CREATED_CONNECTOR_ID_PREFIX);
}

/** 只有定义/密钥类字段写全局注册表；连接生命周期只属于工作区 overlay。 */
export function connectorMetaPatchFromOverride(
  value: ConnectorOverride,
): ConnectorGlobalMetaPatch | null {
  const meta: ConnectorGlobalMetaPatch = {
    ...(value.secrets !== undefined ? { secrets: value.secrets } : {}),
    ...(value.custom !== undefined ? { custom: value.custom } : {}),
    ...(value.baseSettings !== undefined ? { baseSettings: value.baseSettings } : {}),
  };
  return Object.keys(meta).length > 0 ? meta : null;
}

/**
 * 定义/密钥先写全局 SSOT，成功后才发布工作区生命周期状态。
 * 这样全局写失败时，界面不会短暂显示成功并在切换工作区后回滚或复活旧定义。
 */
export async function persistConnectorOverride(
  id: string,
  value: ConnectorOverride,
  saveGlobalMeta: (id: string, meta: ConnectorGlobalMetaPatch) => Promise<void>,
  saveWorkspaceState: (id: string, value: ConnectorOverride) => Promise<void>,
): Promise<void> {
  const meta = connectorMetaPatchFromOverride(value);
  if (meta) await saveGlobalMeta(id, meta);
  await saveWorkspaceState(id, value);
}

/**
 * WorkBuddy-style first layer: registering/authenticating an MCP is global.
 * Workspace overlays are only a legacy fallback for definitions that have not
 * reached the global registry yet; they must not make an already-registered
 * connector appear disconnected in another workspace.
 */
export function resolveConnectorConnected(
  globalMeta: McpRegistryState | null,
  overrides: ConnectorOverrides,
  connector: Pick<ConnectorPreset, "id" | "defaultConnected">,
): boolean {
  const globalServer = globalMeta?.servers[connector.id]?.server;
  if (globalServer) return globalServer.enabled !== false;
  return overrides[connector.id]?.connected ?? connector.defaultConnected;
}

function hasGlobalConnectorDefinition(entry: McpRegistryState["servers"][string] | undefined): boolean {
  return Boolean(entry && (entry.server !== undefined || entry.custom !== undefined));
}

function connectorWorkspaceState(value: ConnectorOverride): ConnectorOverride {
  const {
    secrets: _secrets,
    custom: _custom,
    baseSettings: _baseSettings,
    ...workspaceState
  } = value;
  return workspaceState;
}

/**
 * 全局注册表是自建工具定义的权威。注册表已加载且 id 不存在，或只剩
 * updatedAt/secrets/baseSettings 等无 server/custom 的空壳时，工作区旧 overlay
 * 里的 custom/secrets/baseSettings 只能视为删除前残留，不能复活工具；
 * connected/lifecycleState 等工作区状态仍保留，供同 id 未来重新创建时覆盖。
 */
export function mergeConnectorOverrides(
  globalMeta: McpRegistryState | null,
  overlay: ConnectorOverrides,
): ConnectorOverrides {
  if (!globalMeta?.servers) return overlay;
  const merged: ConnectorOverrides = {};
  for (const [id, entry] of Object.entries(globalMeta.servers)) {
    merged[id] = {
      ...(entry.secrets ? { secrets: entry.secrets } : {}),
      ...(entry.custom ? { custom: entry.custom as ConnectorPreset } : {}),
      ...(entry.baseSettings ? { baseSettings: entry.baseSettings as McpBaseSettings } : {}),
    };
  }
  for (const [id, value] of Object.entries(overlay)) {
    if (hasGlobalConnectorDefinition(globalMeta.servers[id])) {
      // 全局注册表是定义/密钥 SSOT；workspace 只能覆盖连接生命周期，
      // 否则旧空间里的 custom/secrets 会在切换后重新污染全局视图。
      merged[id] = { ...merged[id], ...connectorWorkspaceState(value) };
      continue;
    }
    if (isUserCreatedConnectorId(id)) {
      merged[id] = connectorWorkspaceState(value);
      continue;
    }
    merged[id] = { ...merged[id], ...value };
  }
  return merged;
}

/** 密钥是否已齐：连接器声明的每个 secret 都有保存值或预置默认值。 */
export function connectorSecretsReady(c: ConnectorPreset, overrides: ConnectorOverrides): boolean {
  return (c.secrets ?? []).every((s) => overrides[c.id]?.secrets?.[s.key]?.trim() || s.default);
}

/**
 * 全局注册表 meta(机器级 mcp-servers.json)的 hook 内部视图:一次读取 +
 * 写透后失效重读,零轮询。工具定义(secrets/custom/baseSettings)的全局层——
 * 防止 B 工作区 overlay 无密钥时,重连回落预置默认值覆盖全局定义。
 */
function useMcpServerMeta() {
  const [registry, setRegistry] = useState<McpRegistryState | null>(null);
  useEffect(() => {
    let cancelled = false;
    const refresh = () => {
      void mcpList()
        .then((state) => {
          if (!cancelled && state) setRegistry(state);
        })
        .catch(() => undefined);
    };
    refresh();
    const unsubscribe = subscribeMcpRegistryChanges(refresh);
    return () => {
      cancelled = true;
      unsubscribe();
    };
  }, []);
  const saveMeta = useCallback(
    async (
      id: string,
      meta: { secrets?: Record<string, string>; custom?: unknown; baseSettings?: unknown },
    ) => {
      await mcpSaveConnectorMeta(id, meta);
      const next = await mcpList().catch(() => null);
      if (next) setRegistry(next);
    },
    [],
  );
  /** 删除等注册表外部变更后重读(避免列表展示已删除的 custom 残留)。 */
  const refreshMeta = useCallback(async () => {
    const next = await mcpList().catch(() => null);
    if (next) setRegistry(next);
  }, []);
  return { registry, saveMeta, refreshMeta };
}

/**
 * Single source of truth for the connector list shown across the app. Merges
 * the global registry meta (machine-level connector definitions, secrets and
 * enabled state) with the per-workspace overlay (lifecycle state) and the
 * built-in and installer-shipped preset connectors.
 *
 * 历史:连接状态与定义曾按 workspaceId 隔离(connecting Notion in workspace A
 * does not affect workspace B)——该设计已被产品语义取代:工具是账号级资产,
 * 定义与密钥全局共享(engine.registerConnector 落 mcp-servers.json),仅
 * 「断开/本工作区停用」等生命周期态保留 per-workspace。The connectors page
 * (tabs-connectors) and the session composer's connector picker both consume
 * this hook so they stay perfectly in sync.
 *
 * @param workspaceId - active workspace id; per-workspace lifecycle state only.
 */
export function useConnectorRegistry(workspaceId: string) {
  // Workspace-scoped storage path: connectors/registry/{workspaceId}.json
  const registryPath = `connectors/registry/${workspaceId}.json`;
  const { data: overlay, setKey: overlaySetKey } = useRegistry<ConnectorOverrides>(registryPath, {});
  const { registry: globalMeta, saveMeta, refreshMeta } = useMcpServerMeta();
  const [presetConnectors, setPresetConnectors] = useState<ConnectorPreset[]>([]);

  // 全局 meta 为基层、本区 overlay 为上层:跨工作区共享定义/密钥,本区显式
  // 值(迁移窗口内的旧 overlay 数据)仍优先生效,合并方向保守。
  const overrides = useMemo<ConnectorOverrides>(() => {
    return mergeConnectorOverrides(globalMeta, overlay);
  }, [globalMeta, overlay]);

  // setKey 写透:secrets/custom/baseSettings 同步进全局注册表(B 区免重填密钥、
  // 定义缓存全局共享);connected/lifecycleState 等本区状态仍只写 overlay。
  const setKey = useCallback(
    (id: string, value: ConnectorOverride) =>
      persistConnectorOverride(id, value, saveMeta, overlaySetKey),
    [overlaySetKey, saveMeta],
  );

  // Bundled preset MCP servers (installer-shipped), mapped to the card shape.
  useEffect(() => {
    listPresets()
      .then((m) => setPresetConnectors(m.mcp.map(presetMcpToConnector)))
      .catch(() => setPresetConnectors([]));
  }, []);

  /**
   * Custom connectors persist their full definition in the registry overlay so
   * they survive reloads (rebuilt from the `custom` field).
   *
   * Only entries whose id is NOT present in any built-in / preset list count
   * as custom. A legacy overlay may still carry a `custom` field for an id
   * that later became a JSON preset (e.g. ext-tapd, ext-weiyun from the old
   * CATALOG external section). Treating those as isCustom would misclassify
   * them in the picker dialog ("自定义连接") even though the config page lists
   * them under 外部连接 — so we drop them here to keep both views consistent.
   */
  const customIds = useMemo(() => {
    const known = new Set<string>([
      ...BUILTIN_CONNECTORS.map((c) => c.id),
      ...presetConnectors.map((c) => c.id),
    ]);
    return new Set(
      Object.values(overrides)
        .map((o) => o?.custom?.id)
        .filter((id): id is string => !!id && !known.has(id)),
    );
  }, [overrides, presetConnectors]);
  const custom = useMemo(
    () => Object.values(overrides).map((o) => o?.custom).filter(
      (c): c is ConnectorPreset => !!c && customIds.has(c.id),
    ),
    [overrides, customIds],
  );

  const all = useMemo(
    () => dedupeById([...presetConnectors, ...custom]),
    [presetConnectors, custom],
  );

  // 已连接展示以全局注册表 enabled 为准(注册后所有工作区一致);未注册的
  // 预置工具回落本区 overlay / 默认值。避免「工具经注入在本区可用、卡片却
  // 显示未连接」的错位。
  const isConnected = useCallback(
    (connector: ConnectorPreset) =>
      resolveConnectorConnected(globalMeta, overrides, connector),
    [globalMeta, overrides],
  );

  const connectors = useMemo<ConnectorWithStatus[]>(
    () =>
      all.map((c) => ({
        ...c,
        connected: resolveConnectorConnected(globalMeta, overrides, c),
        lifecycleState: resolveMcpLifecycleState(overrides[c.id]),
        secretsReady: connectorSecretsReady(c, overrides),
        isCustom: customIds.has(c.id),
      })),
    [all, overrides, customIds, globalMeta],
  );

  return { overrides, setKey, all, connectors, isConnected, presetConnectors, refreshMeta };
}

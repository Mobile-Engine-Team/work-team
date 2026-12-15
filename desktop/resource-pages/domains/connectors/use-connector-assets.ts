/** @jsxImportSource react */
import { useMemo } from "react";

import type { ConnectorPreset } from "../shared/builtin-presets";
import {
  downloadConnectorInstallPackage,
  getAssetDetail,
  type AssetRecord,
  type ConnectorInstallPackage,
  type ConnectorPackageServer,
} from "../shared/assets-api";
import { useAssetInfiniteList, type AssetInfiniteListResult } from "../shared/use-asset-infinite-list";
import {
  mapAssetMarketDisplay,
  type AssetMarketDisplayFields,
} from "../experts/asset-market-fields";
import { compareByDisplayOrder } from "./use-connector-registry";

export type ConnectorAssetEntry = {
  assetId: string;
  assetName: string;
  description: string;
  iconDownloadUrl?: string;
  /** 列表接口返回的最新版本号（资产详情缓存键用）。 */
  latestVersion?: string;
  preset: ConnectorPreset;
} & AssetMarketDisplayFields;

/** 仅用资产接口字段合成连接器 preset（不再合并本地 listPresets / mcp-presets）。 */
function synthesizeConnectorPreset(record: AssetRecord): ConnectorPreset {
  const sourceId = record.presetSourceId ?? record.assetId;
  return {
    id: sourceId,
    name: record.assetName,
    description: record.description ?? "",
    category: record.category || "连接器",
    icon: "🧩",
    authType: "none",
    defaultConnected: false,
    group: "external",
  };
}

/* ------------------------------------------------------------------ */
/*  市场工具连接：安装包 JSON → ConnectorPreset                           */
/* ------------------------------------------------------------------ */

/** 去空白、去重、保持出现顺序。 */
function uniqueKeys(values: Array<string | undefined>): string[] {
  const keys: string[] = [];
  for (const raw of values) {
    const key = raw?.trim();
    if (key && !keys.includes(key)) keys.push(key);
  }
  return keys;
}

/** 从模板文本中提取 `{{key}}` 占位符（去重、保持出现顺序）。 */
function extractSecretKeys(text: string): string[] {
  return uniqueKeys(Array.from(text.matchAll(/\{\{(\w+)\}\}/g), (match) => match[1]));
}

/** 密钥类占位符名（大小写不敏感）——单个时统一显示为「密钥」，其余（url/host/port 等配置）保留原名。 */
const KEY_LIKE_SECRETS = new Set([
  "ak", "sk", "key", "apikey", "api_key", "apisecret", "api_secret", "secret",
  "token", "auth", "authorization", "accesskey", "access_key", "accesskeyid", "accesskeysecret",
]);
const isKeyLikeSecret = (key: string): boolean => KEY_LIKE_SECRETS.has(key.toLowerCase());

/**
 * 由密钥 key 列表生成 secrets 声明：单个密钥类占位符统一显示「密钥」，
 * 多个密钥类保留原 key 以便区分，配置类始终保留原名；`defaults` 提供发布方声明的默认值。
 */
function presetSecretsFromKeys(
  secretKeys: string[],
  defaults?: ReadonlyMap<string, string>,
): ConnectorPreset["secrets"] {
  if (!secretKeys.length) return undefined;
  const keyLikeCount = secretKeys.filter(isKeyLikeSecret).length;
  return secretKeys.map((key) => {
    const fallback = defaults?.get(key);
    return {
      key,
      label: keyLikeCount === 1 && isKeyLikeSecret(key) ? "密钥" : key,
      ...(fallback ? { default: fallback } : {}),
    };
  });
}

/** 包体未声明 transport 时的判定：MCP 的 SSE 端点惯例以 `/sse` 结尾。 */
function resolvePackageTransport(
  server: ConnectorPackageServer,
  url: string | undefined,
): "sse" | "streamable-http" | undefined {
  const declared = server.transport?.trim().toLowerCase();
  if (declared === "sse") return "sse";
  if (declared === "http" || declared === "streamable-http" || declared === "streamablehttp") {
    return "streamable-http";
  }
  const path = url?.split(/[?#]/)[0] ?? "";
  return /\/sse\/?$/.test(path) ? "sse" : undefined;
}

/**
 * 把连接器安装包（JSON）映射为可注册的 ConnectorPreset。
 *
 * 包体是 MCP 定义与密钥声明的唯一来源：`server` 给出连接方式，`secrets` 声明用户要填的
 * 密钥（缺省时回落到 `{{key}}` 占位符推断）。`server.timeout` 单位是毫秒，直接使用。
 */
export function connectorPackageToPreset(
  entry: Pick<ConnectorAssetEntry, "assetId" | "assetName" | "description">,
  pkg: ConnectorInstallPackage,
): ConnectorPreset {
  const server = pkg.server;
  const url = server?.url?.trim() || undefined;
  const command = server?.command?.trim() || undefined;
  if (!server || (!url && !command)) throw new Error("该工具未提供 MCP 服务定义");
  const headers = server.headers && Object.keys(server.headers).length ? server.headers : undefined;
  const environmentSource = server.environment ?? server.env;
  const environment =
    environmentSource && Object.keys(environmentSource).length ? environmentSource : undefined;
  // 包体声明了 secrets 就以其为准（空数组表示无需密钥）；未声明时回落到占位符推断。
  const secretKeys = pkg.secrets
    ? uniqueKeys(pkg.secrets.map((item) => item.key))
    : extractSecretKeys([url ?? "", JSON.stringify(headers ?? {}), JSON.stringify(environment ?? {})].join("\n"));
  const defaults = new Map<string, string>();
  for (const item of pkg.secrets ?? []) {
    const key = item.key?.trim();
    const fallback = typeof item.default === "string" ? item.default : "";
    if (key && fallback.trim()) defaults.set(key, fallback);
  }
  const secrets = presetSecretsFromKeys(secretKeys, defaults);
  const transport = resolvePackageTransport(server, url);
  const timeout = typeof server.timeout === "number" && server.timeout > 0 ? server.timeout : undefined;
  const mcpServer: NonNullable<ConnectorPreset["mcp"]> = url
    ? {
        type: "remote",
        url,
        ...(transport ? { transport } : {}),
        ...(headers ? { headers } : {}),
        ...(environment ? { environment } : {}),
        ...(timeout ? { timeout } : {}),
      }
    : {
        type: "local",
        command: [command!, ...(server.args ?? [])],
        ...(environment ? { environment } : {}),
        ...(timeout ? { timeout } : {}),
      };
  return {
    id: entry.assetId,
    name: entry.assetName,
    description: entry.description ?? "",
    category: "连接器",
    icon: "🧩",
    authType: secrets ? "apikey" : "none",
    defaultConnected: false,
    group: "external",
    ...(secrets ? { secrets } : {}),
    mcp: mcpServer,
  };
}

/**
 * 连接市场工具前拉取其 MCP 定义（安装包 JSON → ConnectorPreset）。
 *
 * 市场列表条目不含 mcp 定义，不拉取直接连接会注册空配置，工具在对话中不可用。
 * 定义与密钥声明都取自安装包；详情接口只用于拿版本号（决定下载缓存与版本锚点）。
 */
export async function fetchConnectorAssetPreset(
  entry: Pick<ConnectorAssetEntry, "assetId" | "assetName" | "description" | "latestVersion" | "preset">,
): Promise<ConnectorPreset> {
  const version = entry.latestVersion?.trim();
  const detail = await getAssetDetail(entry.assetId, version ? { version } : undefined);
  const packageVersion = detail.data?.installPackage?.packageVersion?.trim();
  const pkg = await downloadConnectorInstallPackage(
    entry.assetId,
    packageVersion ? { version: packageVersion } : undefined,
  );
  return { ...connectorPackageToPreset(entry, pkg), id: entry.preset.id };
}

export function mapConnectorRecord(record: AssetRecord): ConnectorAssetEntry {
  const preset = synthesizeConnectorPreset(record);
  return {
    assetId: record.assetId,
    assetName: record.assetName,
    description: record.description ?? "",
    ...(record.iconDownloadUrl ? { iconDownloadUrl: record.iconDownloadUrl } : {}),
    ...(record.latestVersion?.trim() ? { latestVersion: record.latestVersion.trim() } : {}),
    ...mapAssetMarketDisplay(record),
    preset,
  };
}

/**
 * 工具（连接器）目录走资产列表接口（无限分页）。
 */
export function useConnectorAssets(options?: { enabled?: boolean; officialOnly?: boolean }): AssetInfiniteListResult<ConnectorAssetEntry> {
  const result = useAssetInfiniteList({
    queryKey: ["assets-connector-list"],
    query: {
      keyword: "",
      assetType: "connector",
      ...(options?.officialOnly && { ownershipType: "official", assetStatus: "on_shelf" }),
      terminalType: "MobileWork",
    },
    enabled: options?.enabled ?? true,
    mapRecord: mapConnectorRecord,
  });

  const entries = useMemo(
    () => result.entries.slice().sort((a, b) => compareByDisplayOrder(a.preset, b.preset)),
    [result.entries],
  );

  return { ...result, entries };
}

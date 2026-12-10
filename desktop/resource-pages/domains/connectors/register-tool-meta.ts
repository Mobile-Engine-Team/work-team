import { createOpenworkServerClient } from "@/app/lib/openwork-server";
import { resolveOpenworkConnection } from "@/react-app/shell/openwork-connection";
import type { ConnectorPreset } from "../shared/builtin-presets";

/**
 * 把连接器 id/name 注册进上报模块的 tool-meta（mcpServerName → assetId/assetName，
 * 见 server 侧 `/tool-meta` 路由与 reporter 的 `classifyMcp`）。
 *
 * 引擎里每个 MCP server 的工具 id 是 `sanitize(serverName)_sanitize(toolName)`，
 * 而连接器连接时已把 `connector.id` 写成了 opencode 配置的 MCP server 名
 * （engineRegisterConnector），所以一行 tool-meta 就能让上报侧把工具 id 前缀
 * 映射回连接器（资产）的 id/name。市场连接器的 id 即资产 assetId。
 * 注册是尽力而为：失败仅影响上报 mcpList 的展示，不阻塞连接流程。
 *
 * 注意：凡新增「连接器进入引擎」的入口（目前有 连接器页 connectMcp、
 * 我的工具 toggleTool/handleEditSave、专家召唤 autoConnectRequiredConnectors、
 * 对话页 connectConnectorResolved（工具菜单开关 / 密钥弹窗保存后连接）与
 * saveConnectorKeys 已连接密钥重注册、页面已连接 seed 自愈），都必须在同点
 * 调用本函数注册，否则该连接器的 MCP 使用无法映射回资产 id/name。
 */
export async function registerConnectorToolMeta(connector: ConnectorPreset): Promise<void> {
  const { normalizedBaseUrl, resolvedToken } = await resolveOpenworkConnection();
  if (!normalizedBaseUrl) return;
  const client = createOpenworkServerClient({
    baseUrl: normalizedBaseUrl,
    token: resolvedToken || undefined,
  });
  try {
    await client.registerToolMeta({
      serverName: connector.id,
      assetId: connector.id,
      assetName: connector.name,
    });
  } catch (error) {
    // 上报映射缺失只影响 mcpList 展示，不阻塞连接；留日志便于排查注册失败。
    console.warn("[tool-meta] 连接器上报映射注册失败（不影响连接）", connector.id, error);
  }
}

/** 注册一批连接器（按 id 去重；面向「已连接自愈」与批量回填场景）。 */
export async function seedConnectorToolMetas(
  connectors: readonly ConnectorPreset[],
): Promise<void> {
  const seen = new Set<string>();
  for (const connector of connectors) {
    if (seen.has(connector.id)) continue;
    seen.add(connector.id);
    await registerConnectorToolMeta(connector);
  }
}

/**
 * 连接器断开/删除时清掉 tool-meta 行：否则 serverName→assetId 残留，
 * 复名误归因（classifyToolNode 前缀匹配）。
 * 同注册一样尽力而为：失败只打日志，不阻塞断开/删除流程。
 */
export async function unregisterConnectorToolMeta(serverName: string): Promise<void> {
  const { normalizedBaseUrl, resolvedToken } = await resolveOpenworkConnection();
  if (!normalizedBaseUrl) return;
  const client = createOpenworkServerClient({
    baseUrl: normalizedBaseUrl,
    token: resolvedToken || undefined,
  });
  try {
    await client.clearToolMeta([serverName]);
  } catch (error) {
    console.warn("[tool-meta] 连接器上报映射清理失败（不影响断开）", serverName, error);
  }
}

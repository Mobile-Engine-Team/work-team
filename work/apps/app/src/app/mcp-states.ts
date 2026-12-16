/**
 * MCP 生命周期四态状态机。
 *
 * 四态用于 UI 层（连接器配置页 & 任务界面连接器面板）统一描述一个 MCP
 * 连接器从"未配置"到"已连接"的完整生命周期，屏蔽 opencode SDK 运行时
 * 6 态（connected / needs_auth / needs_client_registration / failed /
 * disabled / disconnected）的差异。
 *
 * 状态流转图：
 *
 *   Unconfigured ──[配置保存]──▶ Configured ──[Toggle ON]──▶ Connected
 *        ▲                           │                         │
 *        │                     [Toggle OFF]              [Toggle OFF]
 *        │                           ▼                         │
 *        │                      Disconnected ◀────────────────┘
 *        │                           │
 *                     [删除配置]     │
 *                     ───────────────┘
 */

/** MCP 四态枚举。 */
export type McpLifecycleState =
  | "unconfigured"
  | "configured"
  | "connected"
  | "disconnected";

/**
 * opencode SDK 运行时状态（6 态），对应 `McpStatus.status` 字段。
 * 仅用于映射到四态，UI 层不应直接消费。
 */
export type McpRuntimeStatus =
  | "connected"
  | "needs_auth"
  | "needs_client_registration"
  | "failed"
  | "disabled"
  | "disconnected";

/**
 * 将 opencode 运行时 6 态映射为四态中的 "connected" | "disconnected"。
 *
 * - connected → connected
 * - needs_auth / needs_client_registration / failed / disabled /
 *   disconnected → disconnected（已配置但当前未连接）
 */
export function mapRuntimeStatusToLifecycle(
  runtime: McpRuntimeStatus,
): "connected" | "disconnected" {
  if (runtime === "connected") return "connected";
  return "disconnected";
}

/** 连接中（configured）等待运行时认证完成的上限；超时回落到未连接。 */
export const MCP_CONNECT_AUTH_TIMEOUT_MS = 3 * 60 * 1000;

/** 连接中轮询 `mcp.status` 的间隔。 */
export const MCP_CONNECT_AUTH_POLL_INTERVAL_MS = 2_000;

/**
 * 根据缓存 overlay 中的记录解析连接器的完整四态。
 *
 * @param override - registry overlay 中该连接器的条目（可能为 undefined）
 * @returns 四态之一
 */
export function resolveMcpLifecycleState(
  override: { connected?: boolean; lifecycleState?: McpLifecycleState } | undefined,
): McpLifecycleState {
  if (!override) return "unconfigured";
  if (override.lifecycleState === "connected") return "connected";
  if (override.lifecycleState === "configured") return "configured";
  if (override.lifecycleState === "disconnected") return "disconnected";
  if (override.connected === true) return "configured";
  return "unconfigured";
}

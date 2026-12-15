import {
  MCP_CONNECT_AUTH_POLL_INTERVAL_MS,
  MCP_CONNECT_AUTH_TIMEOUT_MS,
} from "../../../app/mcp-states";
import type { McpStatus } from "../../../app/types";

export type McpConnectOutcome =
  | { status: "connected" }
  | { status: "needs_auth" }
  | { status: "failed"; error: string }
  | { status: "timeout" };

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * 连接写入引擎并完成一次重载后，轮询运行时状态直到落定。
 *
 * 调用方必须先等本次重载真正完成再调用本函数，否则读到的是旧实例的状态：
 * 改密钥重连时旧实例仍是 `connected`，会被误判成本次连接成功。
 *
 * 重载之后的 `failed` 是权威结果（引擎已完成握手/列工具并失败），立即返回，
 * 不再按「热加载中的旧失败」等待到超时；`needs_auth` 同样已落定，交给调用方
 * 引导用户授权。`undefined`（引擎状态里还没有这个 server）表示仍在连接，继续轮询。
 */
export async function waitForMcpConnect(input: {
  fetchStatus: () => Promise<McpStatus | undefined>;
  timeoutMs?: number;
  intervalMs?: number;
}): Promise<McpConnectOutcome> {
  const timeoutMs = input.timeoutMs ?? MCP_CONNECT_AUTH_TIMEOUT_MS;
  const intervalMs = input.intervalMs ?? MCP_CONNECT_AUTH_POLL_INTERVAL_MS;
  const deadline = Date.now() + timeoutMs;

  for (;;) {
    let status: McpStatus | undefined;
    try {
      status = await input.fetchStatus();
    } catch {
      status = undefined;
    }
    switch (status?.status) {
      case "connected":
        return { status: "connected" };
      case "needs_auth":
      case "needs_client_registration":
        return { status: "needs_auth" };
      case "failed":
        return { status: "failed", error: status.error };
      case "disabled":
        return { status: "failed", error: "disabled" };
      default:
        break;
    }

    const remaining = deadline - Date.now();
    if (remaining <= 0) return { status: "timeout" };
    await sleep(Math.min(intervalMs, remaining));
  }
}

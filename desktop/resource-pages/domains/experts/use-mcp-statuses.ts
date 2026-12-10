import { useCallback, useEffect, useState } from "react";

import { unwrap } from "../../../app/lib/opencode";
import type { Client, McpStatusMap } from "../../../app/types";

const REFRESH_INTERVAL_MS = 30_000;

/**
 * 某 workspace 下全部 MCP server 的真实运行时状态（engine `GET /mcp`，经 SDK
 * `client.mcp.status({ directory })`），供自定义工具卡片展示连没连上。key = engine
 * mcp 名 = connector.id（写入时 `["mcp", connector.id]`）。状态 6 态见 McpStatus。
 * 无 client / 无 workspace 时返回空 map（不阻断创建/连接）。`refresh` 供连接/断开后主动刷新。
 */
export function useMcpStatuses(client: Client | null, directory: string): { statuses: McpStatusMap; refresh: () => void } {
  const [statuses, setStatuses] = useState<McpStatusMap>({});
  const [tick, setTick] = useState(0);
  const refresh = useCallback(() => setTick((t) => t + 1), []);

  useEffect(() => {
    if (!client || !directory.trim()) {
      setStatuses({});
      return;
    }
    let cancelled = false;
    const run = async () => {
      try {
        const status = unwrap(await client.mcp.status({ directory }));
        if (!cancelled) setStatuses(status as McpStatusMap);
      } catch {
        if (!cancelled) setStatuses({});
      }
    };
    void run();
    const interval = window.setInterval(() => void run(), REFRESH_INTERVAL_MS);
    return () => {
      cancelled = true;
      window.clearInterval(interval);
    };
  }, [client, directory, tick]);

  return { statuses, refresh };
}

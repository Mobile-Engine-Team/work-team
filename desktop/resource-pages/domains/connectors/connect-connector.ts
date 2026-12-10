import { unwrap } from "../../../app/lib/opencode";
import type { Client, McpStatus } from "../../../app/types";
import { requestEngineReload, type EngineReloadResult } from "../../kernel/engine-reload";
import { engineRegisterConnector, type EngineMcpServer } from "../auth/mobilework-client";
import { waitForMcpConnect } from "./wait-mcp-connected";

/**
 * 连接/重新应用一个 MCP 连接器的统一编排。
 *
 * 连接成功与否只由引擎运行时状态决定，不由「配置写入成功」决定：
 * 写注册表 → 等本次引擎重载真正完成 → 轮询该 server 的运行时状态。
 * 少了「等重载完成」这一步，改密钥重连会读到旧实例的 `connected`，把错误密钥
 * 判成连接成功（见 docs/fix-records/2026-11-06-mcp-connect-runtime-verification.md）。
 */
export type ConnectMcpResult =
  | { ok: true; status: "connected" | "needs_auth" }
  | {
      ok: false;
      /**
       * - engine-unavailable：拿不到引擎客户端，无法校验
       * - register：写注册表失败
       * - reload：引擎重载失败
       * - cancelled：用户在忙时门禁里取消
       * - deferred：用户选择等任务结束后再生效
       * - runtime：重载后运行时明确失败或超时（已回滚为未连接）
       */
      reason: "engine-unavailable" | "register" | "reload" | "cancelled" | "deferred" | "runtime";
      error?: string;
    };

type McpConnectDeps = {
  register: () => Promise<{ ok: boolean; error?: string }>;
  reload: () => Promise<EngineReloadResult>;
  fetchStatus: () => Promise<McpStatus | undefined>;
  /** 运行时判失败后回滚成「未连接」，避免界面继续显示已连接。 */
  disable: () => Promise<unknown>;
  timeoutMs?: number;
  intervalMs?: number;
};

export async function runMcpConnect(deps: McpConnectDeps): Promise<ConnectMcpResult> {
  const registered = await deps.register();
  if (!registered.ok) {
    return { ok: false, reason: "register", error: registered.error };
  }

  let reload: EngineReloadResult;
  try {
    reload = await deps.reload();
  } catch (error) {
    return { ok: false, reason: "reload", ...(error instanceof Error ? { error: error.message } : {}) };
  }
  // 用户取消 = 本次不生效也不排队；排队 = 生效推迟到空闲后。两者都不算连接成功，
  // 也不在这里回滚：取消是否需要回滚由调用方按场景决定，排队必须保留配置。
  if (reload.cancelled) return { ok: false, reason: "cancelled" };
  if (reload.deferred) return { ok: false, reason: "deferred" };
  if (!reload.reloaded) {
    return { ok: false, reason: "reload", error: reload.message ?? reload.failure };
  }

  const outcome = await waitForMcpConnect({
    fetchStatus: deps.fetchStatus,
    ...(deps.timeoutMs === undefined ? {} : { timeoutMs: deps.timeoutMs }),
    ...(deps.intervalMs === undefined ? {} : { intervalMs: deps.intervalMs }),
  });
  if (outcome.status === "connected") return { ok: true, status: "connected" };
  if (outcome.status === "needs_auth") return { ok: true, status: "needs_auth" };

  await deps.disable().catch(() => undefined);
  return {
    ok: false,
    reason: "runtime",
    error: outcome.status === "failed" ? outcome.error : "timeout",
  };
}

/** 把连接器回滚成「未连接」（保留定义与密钥）。 */
export function disableMcpServer(
  projectDir: string,
  serverName: string,
  server: EngineMcpServer,
): Promise<{ ok: boolean; error?: string }> {
  return engineRegisterConnector(projectDir, serverName, { ...server, enabled: false });
}

/**
 * 连接动作的完整入口：注册 → 引擎重载 → 运行时校验 → 失败回滚。
 *
 * `client` 为 null（引擎客户端尚未就绪 / 无运行时连接）时明确返回不可校验，
 * 不回到「配置写完就显示已连接」。
 */
export function connectMcpServer(input: {
  workspaceId: string;
  projectDir: string;
  serverName: string;
  server: EngineMcpServer;
  client: Client | null;
  timeoutMs?: number;
}): Promise<ConnectMcpResult> {
  const { workspaceId, projectDir, serverName, server, client } = input;
  if (!client) return Promise.resolve({ ok: false, reason: "engine-unavailable" });

  const enabledServer: EngineMcpServer = { ...server, enabled: true };
  return runMcpConnect({
    register: () => engineRegisterConnector(projectDir, serverName, enabledServer),
    reload: () => requestEngineReload(workspaceId),
    fetchStatus: async () => {
      const statuses = unwrap(await client.mcp.status({ directory: projectDir }));
      return statuses[serverName];
    },
    disable: () => disableMcpServer(projectDir, serverName, server),
    ...(input.timeoutMs === undefined ? {} : { timeoutMs: input.timeoutMs }),
  });
}

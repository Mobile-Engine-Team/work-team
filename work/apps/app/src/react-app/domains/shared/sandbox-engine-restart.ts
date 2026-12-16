import type { SandboxStatus } from "@/app/lib/engine-sandbox";
import { runWithBudget } from "@/app/lib/backoff";
import { createOpenworkServerClient } from "@/app/lib/openwork-server";
import {
  deriveBusySessionCount,
  useSessionActivityStore,
} from "@/react-app/domains/session/status/session-activity-store";
import { resolveOpenworkConnection } from "@/react-app/shell/openwork-connection";

/**
 * 沙箱总开关的生效通道：`sandbox.enabled` 只在引擎后端启动时读一次并冻结，
 * 工作区级 reload（只 dispose 实例）不会重新读取，必须重启托管引擎进程。
 * 忙碌判据直接复用会话活动态 SSOT，与退出确认、引擎 reload 门禁同一口径。
 */
type SandboxEngineRestartClient = Pick<
  ReturnType<typeof createOpenworkServerClient>,
  "restartEngineRuntime"
>;

let restartClientResolverForTests: (() => Promise<SandboxEngineRestartClient | null>) | null = null;

/** 仅测试用：替换重启引擎的 openwork-server client 解析；传 null 恢复真实连接。 */
export function setSandboxEngineRestartClientResolverForTests(
  resolver: (() => Promise<SandboxEngineRestartClient | null>) | null,
): void {
  restartClientResolverForTests = resolver;
}

/** 当前是否有正在占用引擎的任务（跨工作区）；用于重启前提示。 */
export function countRunningSandboxTasks(): number {
  return deriveBusySessionCount(useSessionActivityStore.getState().statusesByWorkspaceId);
}

/** React 版本：任务数变化时触发重渲染，确认弹窗可显示实时数量。 */
export function useRunningSandboxTaskCount(): number {
  return useSessionActivityStore((state) => deriveBusySessionCount(state.statusesByWorkspaceId));
}

/** 保存这个开关值后是否需要重启引擎才能生效。 */
export function sandboxToggleNeedsEngineRestart(status: SandboxStatus | null, enabled: boolean): boolean {
  return status !== null && status.effective !== enabled;
}

async function resolveRestartClient(): Promise<SandboxEngineRestartClient | null> {
  if (restartClientResolverForTests) return restartClientResolverForTests();
  const { normalizedBaseUrl, resolvedToken, resolvedHostToken } = await resolveOpenworkConnection();
  if (!normalizedBaseUrl) return null;
  return createOpenworkServerClient({
    baseUrl: normalizedBaseUrl,
    token: resolvedToken || undefined,
    hostToken: resolvedHostToken || undefined,
  });
}

/** 请求 openwork-server 重启托管引擎；调用前必须已经处理忙碌任务的提示。 */
export async function restartSandboxEngine(): Promise<void> {
  const client = await resolveRestartClient();
  if (!client) throw new Error("sandbox engine restart client unavailable");
  await client.restartEngineRuntime();
}

const APPLY_DELAYS = [0, 300, 600, 1200, 2400, 4800, 8000] as const;

/**
 * 等待新引擎读到这个开关值。用沙箱状态的 `effective` 做判据，而不是只看重启接口
 * 已返回——重启请求是异步受理的，立即查询可能仍是旧进程。引擎重启窗口内请求会
 * 短暂失败，按预算重试；超出预算返回 false，由调用方提示稍后生效。
 */
export async function waitForSandboxEngineApplied(
  client: { sandbox: { status(): Promise<SandboxStatus | null> } },
  enabled: boolean,
): Promise<boolean> {
  const applied = await runWithBudget({
    label: "sandbox.engine-restart",
    delays: APPLY_DELAYS,
    attempt: async () => {
      try {
        const status = await client.sandbox.status();
        return status !== null && status.effective === enabled ? true : undefined;
      } catch {
        return undefined;
      }
    },
  });
  return applied === true;
}

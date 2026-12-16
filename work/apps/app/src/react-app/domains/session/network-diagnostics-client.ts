/**
 * 会话异常网络检测：渲染层 ↔ 主进程桥封装（window.__MOBILEWORK__）。
 *
 * SRS v1.1 4.2.7：五项只读探测在主进程一次跑完，渲染层只负责发起与展示。
 * 走 `mobilework:invoke`（与权限审计、意见箱上报同一条通道）——`mobilework:desktop`
 * 那条通道没有这个动作，误用只会得到「bridge method is not implemented」。
 */
import type { NetworkCheckReport } from "@openwork/types/network-diagnostics";

type NetworkDiagnosticsBridge = {
  invoke: (action: string, payload?: unknown) => Promise<unknown>;
};

function bridge(): NetworkDiagnosticsBridge | null {
  if (typeof window === "undefined") return null;
  const candidate = (window as unknown as { __MOBILEWORK__?: NetworkDiagnosticsBridge }).__MOBILEWORK__;
  return candidate && typeof candidate.invoke === "function" ? candidate : null;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

/**
 * 取一次检测报告。
 *
 * `endpoint` 为空时由主进程用运行时网关端点；桥不可用（Web 运行）或主进程
 * 返回非成功结构时抛错，由弹窗按统一失败文案兜底。
 */
export async function runNetworkDiagnostics(endpoint?: string | null): Promise<NetworkCheckReport> {
  const target = bridge();
  if (!target) throw new Error("network diagnostics unavailable: bridge missing");
  const result: unknown = await target.invoke("networkDiagnostics:run", { endpoint: endpoint ?? null });
  if (!isRecord(result)) throw new Error("network diagnostics unavailable: empty response");
  // preload 边界会把主进程的错误体抛成异常，`ok:false` 只是兜底分支。
  if (result.ok !== true || !result.report) {
    console.warn("[network-diagnostics]", {
      code: typeof result.code === "string" ? result.code : null,
      traceId: typeof result.traceId === "string" ? result.traceId : null,
      error: typeof result.error === "string" ? result.error : null,
    });
    throw new Error(
      typeof result.error === "string" ? result.error : "network diagnostics unavailable",
    );
  }
  return result.report as NetworkCheckReport;
}

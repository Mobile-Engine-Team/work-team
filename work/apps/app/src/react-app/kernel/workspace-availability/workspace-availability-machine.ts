import type { RuntimeRequestPhase } from "@/app/lib/runtime-availability";

/**
 * 工作区运行时可用性状态机（纯函数）。
 *
 * 设计见 docs/designs/workspace-runtime-availability.md §3.2：
 * - 输入是传输层 choke point 上报的**已分类证据**，不是业务数据——机器不是第二份
 *   业务事实源（INV3 的前提）。
 * - `business-failure` 迁移到 reachable：运行时应答了 HTTP（哪怕 401/404）就证明它
 *   活着，业务失败是请求维度的事实，不降级可用性（INV1）。这同时保证探活必然
 *   终结 degraded（不会因业务错误无限空探）。
 * - `aborted-no-evidence`：调用方主动取消，不构成任何证据。
 */

export type RuntimeAvailabilityStatus = "unknown" | "reachable" | "degraded";

export function nextAvailabilityStatus(
  current: RuntimeAvailabilityStatus,
  evidence: RuntimeRequestPhase,
): RuntimeAvailabilityStatus {
  switch (evidence) {
    case "success":
    case "business-failure":
      return "reachable";
    case "transient-failure":
      return "degraded";
    case "aborted-no-evidence":
      return current;
  }
}

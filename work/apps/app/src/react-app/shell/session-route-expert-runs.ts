import type { InspectMyExpertResult } from "@/react-app/domains/auth/mobilework-client";

/**
 * 提交或取消提案后读回源包，判断它到底是提案前的样子还是提案后的样子。
 *
 * 只在「主进程没返回结果」这种未知态使用：绝不靠猜，读回真实 revision 与身份再定性。
 */
export function expertManagerSourceMatches(
  inspected: InspectMyExpertResult | null,
  identity: { kind: "expert" | "team"; primaryAgentId: string },
  revision: string,
): boolean {
  return Boolean(
    inspected?.ok
    && inspected.revision === revision
    && inspected.kind === identity.kind
    && inspected.primaryAgentId === identity.primaryAgentId,
  );
}

import { useMemo } from "react";
import type { PermissionController } from "./permission-controller";
import { useHitlPresentationVersion } from "./hitl-presentation";

export function useActivePermission(
  controller: PermissionController,
  { pendingList, workspaceId, sessionId }: Parameters<PermissionController["findActivePermission"]>[0],
) {
  const version = useHitlPresentationVersion();
  // 授权、失败及判定上下文变化时，请求列表可以仍是同一个对象。
  return useMemo(
    () => controller.findActivePermission({ pendingList, workspaceId, sessionId }),
    [controller, pendingList, workspaceId, sessionId, version],
  );
}

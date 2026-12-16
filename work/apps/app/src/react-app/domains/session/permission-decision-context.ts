/**
 * 权限判定的上下文装配（唯一入口）。
 *
 * 判定不只依赖请求本身：工作区根、AI 写入过的文件、工具入参都要按「请求自己的
 * 会话」查（SRS 4.1.13：父级的档位/授权/写入事实不向子智能体传播）。这三项在
 * 控制器、后台应答器、路由与工具观测四处都要用；各写一遍会随改动漂移（例如某处
 * 漏了工具入参，`curl … | bash` 就会被拆段后漏判），所以收敛到这里。
 */
import type { PendingPermission } from "@/app/types";
import { classifyPermissionRequest, type PermissionDecision } from "./permission-decision";
import { getAiWrittenFiles, getToolInput } from "./permission-observation";
import { resolvePermissionWorkspaceRoot } from "./permission-workspace-root";

/**
 * 判定一条权限请求。
 *
 * @param workspaceId 工作区（工具入参缓存按工作区 + callID 建键）。
 * @param cacheSessionId 权限缓存键对应的会话（子智能体请求上浮时是根会话）；
 *   请求自身没有 sessionID 时才用它兜底。
 * @param overrides.workspaceRoot 测试/调用方已解析好的空间根（`undefined` 才回退解析）。
 */
export function classifyPendingPermission(
  workspaceId: string,
  cacheSessionId: string,
  permission: PendingPermission,
  overrides: { workspaceRoot?: string | null } = {},
): PermissionDecision {
  const ownerSessionId = permission.sessionID || cacheSessionId;
  // 显式传 null 表示调用方已解析过且确认拿不到根，不能再回退重解析（否则「拿不到」
  // 会被悄悄换成一个可能属于别的会话的目录）；只有 undefined 才由这里解析。
  const workspaceRoot = overrides.workspaceRoot !== undefined
    ? overrides.workspaceRoot
    : resolvePermissionWorkspaceRoot(workspaceId, ownerSessionId);
  return classifyPermissionRequest(permission, {
    workspaceRoot,
    aiWrittenFiles: getAiWrittenFiles(ownerSessionId),
    toolInput: getToolInput(workspaceId, permission.tool?.callID),
  });
}

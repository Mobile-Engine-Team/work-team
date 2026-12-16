import {
  createOpenworkServerClient,
  type OpenworkServerClient,
} from "@/app/lib/openwork-server";
import {
  resolveWorkspaceListSelectedId,
} from "@/app/lib/desktop";
import { isDesktopRuntime, normalizeDirectoryPath } from "@/app/utils";
import { resolveOpenworkConnection } from "./openwork-connection";
import { DEFAULT_WORKSPACE_NAME } from "./scratch-workspace";
import { writeActiveWorkspaceId, writeDefaultWorkspaceId } from "./session-memory";
import { WORKSPACE_SESSIONS_CHANGED_EVENT } from "../domains/session/sync/workspace-sessions-changed";

/**
 * 「修改默认工作区路径」的落地路径,供设置页共用:
 *  - createAndSwitchDefaultWorkspace(不迁移):在新路径新建默认工作区,并 setDefault
 *    强制单默认 → 旧默认自动降为普通工作区(数据留原地)。不搬文件。
 * 放在 shell 层而非 kernel/engine-reload:后者是内核,不应让内核反向依赖 shell 的
 * session-memory / desktop 桥。
 */

export type RelocateOutcome =
  | { ok: true; workspaceId?: string }
  | { ok: false; error: "web_unsupported" | "busy" | "no_connection" | "failed"; message?: string };

async function connectHostClient(): Promise<OpenworkServerClient | null> {
  const { normalizedBaseUrl, resolvedToken, resolvedHostToken } = await resolveOpenworkConnection();
  if (!normalizedBaseUrl) return null;
  return createOpenworkServerClient({
    baseUrl: normalizedBaseUrl,
    token: resolvedToken || undefined,
    hostToken: resolvedHostToken || undefined,
  });
}

function notifySettingsChanged(): void {
  try {
    window.dispatchEvent(new CustomEvent("openwork-server-settings-changed"));
  } catch {
    // ignore
  }
}

/**
 * 让指定工作区的会话列表重新拉取。
 *
 * 泛化的 settings-changed 不够:refreshRouteState 只会重新拉取「当前选中」或「从未加载过」
 * 的工作区(见其 workspacesToLoad 过滤,为避免刷新风暴)。切换默认空间后,被降级的旧默认
 * 既不是选中项、又早已加载过,于是它的会话列表会一直停在切换前那份(实测表现为
 * 「原默认空间下没有任务」,而服务端其实返回得好好的)。故对受影响的工作区显式定向刷新。
 */
function notifyWorkspaceSessionsChanged(workspaceIds: Array<string | undefined | null>): void {
  for (const workspaceId of workspaceIds) {
    const id = workspaceId?.trim();
    if (!id) continue;
    try {
      window.dispatchEvent(
        new CustomEvent(WORKSPACE_SESSIONS_CHANGED_EVENT, { detail: { workspaceId: id } }),
      );
    } catch {
      // ignore
    }
  }
}

function describe(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** 当前唯一的本地默认工作区(isDefault),无则 null。UI 据此决定弹「迁移/不迁移」还是回退。 */
export async function getDefaultWorkspace(): Promise<{ id: string; path: string } | null> {
  try {
    const client = await connectHostClient();
    if (!client) return null;
    const list = await client.listWorkspaces();
    const items = list.items ?? list.workspaces ?? [];
    const found = items.find(
      (workspace) => workspace.isDefault === true && workspace.workspaceType !== "remote",
    );
    return found ? { id: found.id, path: found.path ?? "" } : null;
  } catch {
    return null;
  }
}

/** 在新路径新建默认工作区,旧默认降为普通并改名(避免出现两个「默认工作空间」)。不搬文件。 */
export async function createAndSwitchDefaultWorkspace(input: {
  newPath: string;
  /** 旧默认工作区(将被降级 + 改名),避免与新默认重名。 */
  oldDefault?: { id: string; path: string };
}): Promise<RelocateOutcome> {
  if (!isDesktopRuntime()) return { ok: false, error: "web_unsupported" };
  const newPath = input.newPath.trim();
  if (!newPath) return { ok: false, error: "failed" };
  try {
    const client = await connectHostClient();
    if (!client) return { ok: false, error: "no_connection" };
    const list = await client.createLocalWorkspace({
      folderPath: newPath,
      name: DEFAULT_WORKSPACE_NAME,
      preset: "starter",
      isDefault: true,
    });
    const normalized = normalizeDirectoryPath(newPath);
    const items = list.workspaces ?? [];
    const newId =
      items.find((workspace) => normalizeDirectoryPath(workspace.path ?? "") === normalized)?.id ||
      resolveWorkspaceListSelectedId(list) ||
      items[items.length - 1]?.id ||
      "";
    if (!newId) return { ok: false, error: "failed" };
    // 强制单默认:setDefault 会清掉旧默认的 isDefault(POST /local 只置新的、不清旧的)。
    await client.setDefaultWorkspace(newId);
    // 旧默认已降为普通工作区,但显示名仍是「默认工作空间」——改成「{文件夹名}(原默认)」
    // (取不到文件夹名时退化到「原默认工作空间」),既可读又能与新默认区分,避免侧栏出现
    // 两个同名「默认工作空间」。
    const old = input.oldDefault;
    if (old?.id && old.id !== newId) {
      const folderName = old.path.split(/[\\/]/).filter(Boolean).pop() ?? "";
      const oldName = folderName ? `${folderName}(原默认)` : "原默认工作空间";
      await client.updateWorkspaceDisplayName(old.id, oldName).catch(() => undefined);
    }
    // 切到新默认(否则 refreshRouteState 会按 localStorage 的旧 active 重选)。
    writeDefaultWorkspaceId(newId);
    writeActiveWorkspaceId(newId);
    notifySettingsChanged();
    // 新默认与被降级的旧默认都要重新拉:前者可能刚建好还没列过,后者会被上面那条过滤跳过。
    notifyWorkspaceSessionsChanged([newId, old?.id]);
    return { ok: true, workspaceId: newId };
  } catch (error) {
    return { ok: false, error: "failed", message: describe(error) };
  }
}

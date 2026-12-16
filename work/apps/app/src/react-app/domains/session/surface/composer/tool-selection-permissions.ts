import { engineRunsSandbox } from "@/react-app/domains/shared/sandbox-status";
import { unwrap, type createClient } from "@/app/lib/opencode";
import { SEARCH_NATIVE_DENY_RULE } from "@openwork/types/search-contract";
import { mcpList, type McpRegistryState } from "../../../auth/mobilework-client";
import type { ConnectorOverrides } from "../../../connectors/use-connector-registry";
import type {
  SessionPermissionRule,
  SessionPermissionRuleset,
} from "../../permission-ruleset";
import { registryKeyOf, useRegistryStore } from "../../../shared/registry-store";

type OpencodeClient = ReturnType<typeof createClient>;

/**
 * WorkBuddy 两层语义：全局注册/鉴权只决定连接器是否可用；当前会话是否可以
 * 调用它，由会话工具开关决定。迁移期保留 workspace connected 标记作为 web
 * 与旧数据的回退，但桌面端以全局 MCP 注册表为权威。
 */
export function collectConnectedConnectorIds(
  globalRegistry: McpRegistryState | null,
  overlay: ConnectorOverrides,
): string[] {
  const connected = new Set<string>();
  for (const [id, entry] of Object.entries(globalRegistry?.servers ?? {})) {
    if (entry.server && entry.server.enabled !== false) connected.add(id);
  }
  for (const [id, override] of Object.entries(overlay)) {
    if (override?.connected === true) connected.add(id);
  }
  return [...connected];
}

/** 发送链非 hook 地读取当前可用连接器；桌面 IPC 失败时阻断本次发送，避免漏禁用。 */
export async function getConnectedConnectorIds(
  accountId: string,
  workspaceId: string,
): Promise<string[]> {
  const path = `connectors/registry/${workspaceId}.json`;
  const key = registryKeyOf(accountId, path);
  const store = useRegistryStore.getState();
  if (!store.entries[key]?.loaded) {
    await store.reload(accountId, path, {});
  }
  const overrides = (useRegistryStore.getState().entries[key]?.data ?? {}) as ConnectorOverrides;
  return collectConnectedConnectorIds(await mcpList(), overrides);
}

/** 与 OpenCode `McpCatalog.toolName` 同源的 serverName 清洗规则。 */
function connectorToolPermission(connectorId: string): string {
  return `${connectorId.replace(/[^a-zA-Z0-9_-]/g, "_")}_*`;
}

/**
 * 把全局可用性 + 当前会话选择翻译成 OpenCode 原生 session permission。
 * 权限 key 支持通配符，因此无需枚举 MCP 的几百个具体工具。
 */
export function buildToolSelectionPermissionRules({
  connectedIds,
  selectedIds,
}: {
  connectedIds: readonly string[];
  selectedIds: readonly string[];
}): SessionPermissionRuleset {
  const selected = new Set(selectedIds);
  const actionByPermission = new Map<string, SessionPermissionRule["action"]>();
  for (const id of new Set(connectedIds)) {
    const permission = connectorToolPermission(id);
    const action = selected.has(id) ? "allow" : "deny";
    const previous = actionByPermission.get(permission);
    // 两个 ID 清洗后完全碰撞时无法区分来源，任一未启用即保守 deny。
    actionByPermission.set(permission, previous === "deny" || action === "deny" ? "deny" : "allow");
  }
  return [...[...actionByPermission.entries()]
    // 前缀重叠时 OpenCode 后追加者优先：先写 broad，再写 specific。
    .sort(([left], [right]) => left.length - right.length || left.localeCompare(right))
    .map(([permission, action]) => ({ permission, pattern: "*", action })), SEARCH_NATIVE_DENY_RULE];
}

function wildcardMatches(value: string, pattern: string): boolean {
  const escaped = pattern
    .replace(/[.+^${}()|[\]\\]/g, "\\$&")
    .replace(/\*/g, ".*")
    .replace(/\?/g, ".");
  return new RegExp(`^${escaped}$`).test(value);
}

function effectiveToolAction(
  ruleset: readonly SessionPermissionRule[],
  permission: string,
): SessionPermissionRule["action"] | null {
  const sampleTool = permission.endsWith("*")
    ? `${permission.slice(0, -1)}sample`
    : permission;
  for (let index = ruleset.length - 1; index >= 0; index -= 1) {
    const rule = ruleset[index];
    if (!rule || rule.pattern !== "*") continue;
    if (wildcardMatches(sampleTool, rule.permission)) return rule.action;
  }
  return null;
}

/** OpenCode 的 session.update 是追加语义；只追加实际发生变化的末尾覆盖规则。 */
export function toolSelectionRulesNeedingAppend(
  current: readonly SessionPermissionRule[],
  desired: readonly SessionPermissionRule[],
): SessionPermissionRuleset {
  return desired.filter(
    (rule) => effectiveToolAction(current, rule.permission) !== rule.action,
  );
}

/**
 * 在 prompt/command 前把当前会话开关同步进引擎权限。规则同步失败必须阻断发送，
 * 否则 UI 显示关闭时仍可能把 MCP 工具下发给模型。
 */
export async function syncSessionToolSelectionPermissions({
  client,
  directory,
  sessionId,
  connectedIds,
  selectedIds,
  command = false,
}: {
  client: OpencodeClient;
  command?: boolean;
  directory?: string;
  sessionId: string;
  connectedIds: readonly string[];
  selectedIds: readonly string[];
}): Promise<SessionPermissionRuleset> {
  const desired = buildToolSelectionPermissionRules({ connectedIds, selectedIds });
  if (desired.length === 0) return [];

  const session = unwrap(await client.session.get({ sessionID: sessionId, directory }));
  const pending = toolSelectionRulesNeedingAppend(session.permission ?? [], desired);
  if (await engineRunsSandbox(client)) {
    // command 合同没有 tools 字段，不能静默使用旧工具选择。
    if (command && pending.length > 0) throw new Error("当前引擎暂不支持命令执行前修改工具权限，请先用普通对话应用工具选择后再执行命令");
    client.sandbox.stageTools(sessionId, Object.fromEntries(desired.map(rule => [rule.permission, rule.action === "allow"])));
    return pending;
  }
  if (pending.length === 0) return [];
  unwrap(await client.session.update({
    sessionID: sessionId,
    directory,
    permission: pending,
  }));
  return pending;
}

import { subscribeIdentityRevocation } from "@/app/lib/execution-identity";
import { notifyHitlPresentation } from "./hitl-presentation";
/**
 * 权限策略层：档位 × 会话级授权 → 系统处置（SRS v1.1 4.1.7 / 4.1.8 / R-09）。
 *
 * 为什么在客户端而不是引擎规则集：引擎规则只有 `permission/pattern/action` 三态，
 * 没有等级与影响类别，无法表达「完全访问下 L2/L3 都不弹窗」「授权限于同等级同类别」。
 * 规则集因此与档位无关（见 `@openwork/types/session-permission`），档位与授权都在
 * 这里，且是**唯一**事实源。
 *
 * 档位按父子链继承：子智能体跑在独立子会话里，档位是任务级设置（所有写入口都落到
 * 根会话），读取时沿父链继承 —— 子智能体（含更深层子会话）没有自己的显式档位时，
 * 沿用最近的父级档位。会话级授权（「在会话期间允许」）不参与继承：父级允许过的
 * 类别不向子智能体传播（SRS 4.1.13）。
 *
 * 生命周期（SRS 4.1.7）：档位只活在本次进程内；新建、应用重启、从历史记录恢复
 * 都会回到默认 —— 本模块的 Map 随应用重启清空，新会话读不到值即默认。
 */

import { resolveSessionParent } from "@/app/lib/session-parent-registry";
import {
  isSessionGrantableLevel,
  permissionLevelDisposition,
  type PermissionDisposition,
  type PermissionLevel,
} from "@openwork/types/permission-levels";
import type { SessionPermissionMode } from "@openwork/types/session-permission";

// 档位与处置的枚举只有一份（`@openwork/types`）；这里只做本地别名，避免 UI 与判定层
// 各写一条字面量联合。
export type PermissionMode = SessionPermissionMode;

export type { PermissionDisposition };

export type PermissionGrant = {
  level: PermissionLevel;
  categoryKey: string;
};

/** 档位状态：`changedAt` 供上报包记录「档位与开启时间」（SRS 4.1.7）。 */
export type PermissionModeState = {
  mode: PermissionMode;
  changedAt?: number;
};

function policyKey(workspaceId: string, sessionId: string): string {
  return `${workspaceId}::${sessionId}`;
}

const modes = new Map<string, PermissionModeState>();
const grants = new Map<string, Set<string>>();
const listeners = new Set<() => void>();
let version = 0;

function notify(): void {
  version += 1;
  for (const listener of listeners) listener();
  notifyHitlPresentation();
}

/** 版本号：React 侧 useSyncExternalStore 的 snapshot，切档后触发重渲染。 */
export function getPermissionPolicyVersion(): number {
  return version;
}

/** 订阅策略变化（React 侧用 useSyncExternalStore 读档位）。 */
export function subscribePermissionPolicy(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/**
 * 沿父子链取最近的显式档位状态；没有登记过时返回 undefined（由调用方决定默认值）。
 *
 * 上溯深度由 `resolveSessionParent` 的成环保护兜底，这里再加一层 seen 防御脏数据，
 * 避免共享给判定/结算两条高频路径后出现死循环。
 */
function findModeState(workspaceId: string, sessionId: string): PermissionModeState | undefined {
  if (!workspaceId || !sessionId) return undefined;
  const seen = new Set<string>();
  let current: string | null = sessionId;
  while (current && !seen.has(current)) {
    seen.add(current);
    const state = modes.get(policyKey(workspaceId, current));
    if (state) return state;
    current = resolveSessionParent(workspaceId, current);
  }
  return undefined;
}

/**
 * 会话的有效档位：自己的显式档位优先，没有则沿父链继承（子智能体沿用根任务的完全
 * 访问）；整条链都没登记过时为默认档。
 */
export function getSessionPermissionMode(
  workspaceId: string,
  sessionId: string,
): PermissionMode {
  return findModeState(workspaceId, sessionId)?.mode ?? "default";
}

/**
 * 一条权限请求 / 沙箱审批的有效档位。
 *
 * 请求自己的会话（子智能体）沿父链解析；父链尚未登记时退到缓存键会话 —— 子智能体
 * 的请求统一上浮到根会话缓存，缓存键就是用户实际选择的那个任务。这条兜底只影响档位，
 * 授权仍按请求自己的会话查。
 */
export function resolvePermissionModeForRequest(
  workspaceId: string,
  requestSessionId: string,
  cacheSessionId: string,
): PermissionMode {
  const own = findModeState(workspaceId, requestSessionId);
  if (own) return own.mode;
  // 父链还没登记（重连/竞态窗口）：回落到缓存键会话 —— 子智能体的请求统一上浮到
  // 根会话缓存，缓存键就是用户实际操作的根任务。
  return getSessionPermissionMode(workspaceId, cacheSessionId);
}

/** 档位 + 开启时间（上报包用；沿父链继承，未记录过时 changedAt 为空）。 */
export function getSessionPermissionModeState(
  workspaceId: string,
  sessionId: string,
): PermissionModeState {
  return findModeState(workspaceId, sessionId) ?? { mode: "default" };
}

export function setSessionPermissionMode(
  workspaceId: string,
  sessionId: string,
  mode: PermissionMode,
): void {
  if (!workspaceId || !sessionId) return;
  const key = policyKey(workspaceId, sessionId);
  const current = modes.get(key);
  if (current?.mode === mode) return;
  modes.set(key, { mode, changedAt: Date.now() });
  notify();
}

/** 会话结束/删除时清掉档位与授权（防止同 id 复用把状态带过去）。 */
export function clearSessionPermissionPolicy(workspaceId: string, sessionId: string): void {
  if (!workspaceId || !sessionId) return;
  const key = policyKey(workspaceId, sessionId);
  // 两处都要删：档位与授权是两张表，短路（`||`）会让「有档位时授权留着」。
  const modeRemoved = modes.delete(key);
  const grantsRemoved = grants.delete(key);
  if (modeRemoved || grantsRemoved) notify();
}

export function getSessionGrants(workspaceId: string, sessionId: string): ReadonlySet<string> {
  if (!workspaceId || !sessionId) return new Set();
  return grants.get(policyKey(workspaceId, sessionId)) ?? new Set();
}

/**
 * 记住「在会话期间允许」：接受 L2/L3（产品 20261027 确认红线也保留该功能）。
 * L0/L1 本来就不弹窗；非法等级一律拒绝，调用方据此决定是否清卡。
 */
export function grantSessionCategory(
  workspaceId: string,
  sessionId: string,
  grant: PermissionGrant,
): boolean {
  if (!workspaceId || !sessionId) return false;
  if (!isSessionGrantableLevel(grant.level) || !grant.categoryKey) return false;
  const key = policyKey(workspaceId, sessionId);
  const current = grants.get(key) ?? new Set<string>();
  if (current.has(grant.categoryKey)) return true;
  current.add(grant.categoryKey);
  grants.set(key, current);
  notify();
  return true;
}

/**
 * 最终处置。产品 20261027 确认：完全访问档下 L2/L3 都不再弹窗；默认档下 L2/L3
 * 都可以被「在会话期间允许」覆盖。L0/L1 恒放行。
 */
export function decidePermissionDisposition(input: {
  level: string;
  categoryKey: string;
  mode: PermissionMode;
  grants: ReadonlySet<string>;
}): PermissionDisposition {
  const base = permissionLevelDisposition(input.level);
  if (base === "auto") return "auto";
  if (input.mode === "full") return "auto";
  if (input.grants.has(input.categoryKey)) return "auto";
  return base;
}

/** 测试专用：清空全部策略状态。 */
export function __resetPermissionPolicyForTest(): void {
  modes.clear();
  grants.clear();
  listeners.clear();
  version = 0;
}

// 身份撤销只清本轮内存，保留订阅者。连接交接不会触发此清理。
subscribeIdentityRevocation(() => {
  modes.clear();
  grants.clear();
  notify();
});

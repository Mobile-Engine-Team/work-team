import { create } from "zustand";

import {
  notePendingConfigItemAdded,
  notePendingConfigItemsCleared,
} from "./pending-change-signature";

/**
 * 「有未生效改动」的按项标记 —— 技能之外的重载原因（MCP / 插件 / 专家 / 连接器…）。
 *
 * 为什么是**扁平集合、不按工作区也不按原因分片**：一次引擎重载覆盖全部本地工作区与已触达
 * 目录（见 docs/fix-records/2026-09-24-skill-pending-indicator-and-cancel-rollback.md），
 * 状态本身就是全局的「有哪些项还没生效」；分片只会让清单和缓存各自漂移。
 *
 * 来源：`reload-coordinator` 的 `markReloadRequired(reason, trigger)`（服务端 reload 事件）；
 * 清空：任意一次引擎重载成功（`engine-reload` 的 `reloadWorkspaceEngineById`）。
 * 技能的未生效状态不在这里——它由服务端 `pendingSkillIds` 精确给出（skill-application-query.ts）。
 */
export type PendingConfigItemsState = {
  items: string[];
  /**
   * 每项「是为哪个工作区标记的」。缺省（无归属）表示与工作区无关（全局池/不区分）。
   *
   * 为什么需要：一次重载只覆盖**被重载的那个工作区**（deferred runner / 徽标「立即生效」都是
   * per-workspace），而引擎实例是 per-directory 的——A 工作区重载成功不代表 B 也拾取到了全局
   * 专家池里的新投影。旧实现任何一次重载成功就清空全部项，于是「未生效」标识出现一下又消失
   * （用户实测）。现在：无归属项任何重载都清（保持旧语义），有归属项只由**它自己工作区**的重载清。
   */
  itemWorkspaces: Record<string, string>;
  mark: (item: string, workspaceId?: string) => void;
  clear: (workspaceId?: string) => void;
};

export function pendingConfigItemKey(kind: string, name: string): string {
  return `${kind}:${name}`;
}

export const usePendingConfigItemsStore = create<PendingConfigItemsState>((set) => ({
  items: [],
  itemWorkspaces: {},
  mark: (item, workspaceId) =>
    set((state) => {
      const owner = workspaceId?.trim();
      // 只在**真正新增**时推进变更签名：重复事件不是新变更，弹窗据此不重复问（见
      // shared/pending-change-signature.ts）。已有项可以补上归属（先无归属标记、后拿到工作区）。
      const isNew = !state.items.includes(item);
      const workspaces = owner
        ? { ...state.itemWorkspaces, [item]: owner }
        : state.itemWorkspaces;
      if (!isNew) {
        return workspaces === state.itemWorkspaces ? state : { itemWorkspaces: workspaces };
      }
      notePendingConfigItemAdded();
      return { items: [...state.items, item], itemWorkspaces: workspaces };
    }),
  clear: (workspaceId) =>
    set((state) => {
      if (state.items.length === 0) return state;
      const owner = workspaceId?.trim();
      // 只带工作区的重载清「归属该工作区」与「无归属」的项；全局重载（不传工作区）清全部。
      const retained = owner
        ? state.items.filter((item) => {
            const itemOwner = state.itemWorkspaces[item];
            return itemOwner !== undefined && itemOwner !== owner;
          })
        : [];
      if (retained.length === state.items.length) return state;
      const itemWorkspaces = Object.fromEntries(
        retained.filter((item) => state.itemWorkspaces[item]).map((item) => [item, state.itemWorkspaces[item]]),
      );
      if (retained.length === 0) notePendingConfigItemsCleared();
      return { items: retained, itemWorkspaces };
    }),
}));

/** 标记某一项配置未生效（幂等）。`workspaceId` 给出时该项只由该工作区的重载清除。 */
export function markPendingConfigItem(kind: string, name: string, workspaceId?: string): void {
  const key = pendingConfigItemKey(kind, name);
  usePendingConfigItemsStore.getState().mark(key, workspaceId);
}

/**
 * 一次重载成功后清账。
 * - `workspaceId` 给出 = 只清了那个工作区（per-workspace 重载）：清「归属它」与「无归属」的项；
 * - 不给 = 全局重载（技能 apply 会重载全部本地工作区）：清全部。
 */
export function clearPendingConfigItems(workspaceId?: string): void {
  usePendingConfigItemsStore.getState().clear(workspaceId);
}

/** 该配置项是否有未生效改动（供列表项显示「未生效」徽标）。 */
export function usePendingConfigItem(kind: string, name?: string | null): boolean {
  const key = name ? pendingConfigItemKey(kind, name) : null;
  return usePendingConfigItemsStore((state) => (key ? state.items.includes(key) : false));
}

/**
 * 列表行版：同一个项在不同入口可能有多个身份（显示名 / slug / 资产 id / 文件名），
 * 任一个命中即视为未生效。行组件用一次订阅完成匹配，避免为每个候选调用一次 hook。
 */
export function usePendingConfigItemMatch(
  kind: string,
  names: readonly (string | null | undefined)[],
): boolean {
  return usePendingConfigItemsStore((state) => {
    if (state.items.length === 0) return false;
    return names.some((name) => {
      const trimmed = name?.trim();
      return trimmed ? state.items.includes(pendingConfigItemKey(kind, trimmed)) : false;
    });
  });
}

/**
 * 从重载事件触发器解析「按项」键：优先用 trigger.name；没有 name 时退回路径文件名
 * （如 `.opencode/agent/foo.md` → `foo`，专家/子代理这类只带 path 的事件）。
 */
export function pendingConfigItemFromTrigger(trigger: {
  type?: string;
  name?: string;
  path?: string;
}): { kind: string; name: string } | null {
  const kind = trigger.type?.trim() ?? "";
  if (!kind) return null;
  const explicit = trigger.name?.trim();
  if (explicit) return { kind, name: explicit };
  const fromPath = trigger.path?.trim().split(/[\\/]/).pop()?.replace(/\.[^.]+$/, "").trim();
  return fromPath ? { kind, name: fromPath } : null;
}

/**
 * 从台账取出某一类（kind）的项名集合 —— 列表批量匹配用（行多时不要逐行挂 hook）。
 *
 * 传进来的 `items` 必须是 store 里的原数组引用（`usePendingConfigItemsStore((state) => state.items)`）：
 * 在选择器里现造集合会让每次渲染都是新引用。
 */
export function pendingConfigItemNames(items: readonly string[], kind: string): Set<string> {
  const prefix = `${kind}:`;
  return new Set(
    items.filter((item) => item.startsWith(prefix)).map((item) => item.slice(prefix.length)),
  );
}

/**
 * 由「重载原因 + 触发器」标记未生效项 —— 唯一写入口。
 *
 * `reload-coordinator` 的 `markReloadRequired` 是全部来源的汇合点（服务端 reload 事件、
 * MCP/插件/连接器保存、配置写入…），因此标记也放在那里，而不是各个保存点自己记——
 * 否则新增来源就会忘记标记（历史缺陷：标记曾挂在一个从未派发的 `window` 事件监听上，
 * 于是列表项徽标在生产里永远不亮）。
 */
export function markPendingConfigItemFromTrigger(input: {
  reason?: string;
  trigger?: { type?: string; name?: string; path?: string } | null;
  /** 该变更要在哪个工作区生效（per-workspace 重载的清除依据）。 */
  workspaceId?: string;
}): void {
  const item = pendingConfigItemFromTrigger({
    type: input.trigger?.type ?? input.reason,
    name: input.trigger?.name,
    path: input.trigger?.path,
  });
  if (!item) return;
  markPendingConfigItem(item.kind, item.name, input.workspaceId);
}

export function resetPendingConfigItemsForTests(): void {
  usePendingConfigItemsStore.setState({ items: [], itemWorkspaces: {} });
}

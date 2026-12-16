import { useEffect, useState } from "react";

import type { Client, ProviderListItem } from "@/app/types";
import type { ProviderListResponse } from "@opencode-ai/sdk/v2/client";
import { unwrap } from "@/app/lib/opencode";
import type { OpenworkServerClient } from "@/app/lib/openwork-server";
import {
  filterProviderList,
  isOpenWorkCloudProvider,
  isOpencodeZenProvider,
} from "@/app/utils/providers";
import { hasModelEngineBridge } from "@/react-app/domains/auth/mobilework-client";
import { ensureProviderListQuery } from "@/react-app/domains/connections/provider-list-query";
import type {
  WorkspaceModelReadinessSnapshot,
  WorkspaceModelRuntimeOption,
} from "@/react-app/domains/connections/workspace-model-readiness";
import { getReactQueryClient } from "@/react-app/infra/query-client";

/**
 * 会话页的服务商状态读取（片 21 / `H4-01b` 剩余部分）。
 *
 * 会话页原来在挂载/切工作区时为「服务商列表 + 禁用列表 + 已连接列表」直接读引擎
 * （`config.get({directory: 工作区根})` + 全量 `ensureProviderListQuery(工作区根)`），
 * 两者都会为工作区根创建 opencode 实例 —— 打开/切换一个冷工作区就把根焐热了。
 *
 * 本模块把这条读取拆成两条路径，用「模型就绪快照的用途」当门闩（见
 * `shouldReadProviderStateFromEngine`）：
 * - **热路径**：`runtime` 用途的就绪读回已经证明引擎刚被本页读过，逐字保留原来的
 *   引擎读取（不新增初始化）。
 * - **冷路径**：catalog 就绪只证明本地配置可见，此时零引擎请求 —— 禁用列表改从
 *   服务端 `GET /workspace/:id/config`（只读文件/DB，不建实例）取，已连接列表由
 *   模型就绪读回派生，全量服务商列表置空。
 *
 * 冷路径**绝不静默清零**：读不到 `disabled_providers` 时保留上一次值（把它当成
 * 「没有禁用」会让被禁用的服务商在模型选择器里重新可点）。
 */

/**
 * 是否允许向引擎读取服务商状态（`true` = 热路径）。
 *
 * 判据只有一条：**本地工作区 + 有桌面桥** 时，引擎必须已经被读过 —— 即模型就绪
 * 快照是 `status === "ready" && purpose === "runtime"`。`purpose` 必须显式判定：
 * catalog 就绪的 `status` **同样是 `"ready"`**（`WorkspaceModelReadinessSnapshot`
 * 的既定语义），只看 status 会把冷工作区误判成热，缺陷原样保留。
 *
 * fail-open：无桌面桥（Web/dev、无本地配置）或远端工作区时本地配置回答不了冷热，
 * 一律回落引擎路径，不声称「冷」。`workspaceType` 为 `undefined`（`selectedWorkspace`
 * 尚未就绪）按本地处理，**不**当作 remote。
 */
export function shouldReadProviderStateFromEngine(input: {
  hasEngineBridge: boolean;
  workspaceType: "local" | "remote" | null | undefined;
  readiness: Pick<WorkspaceModelReadinessSnapshot, "status" | "purpose">;
}): boolean {
  if (!input.hasEngineBridge) return true;
  if (input.workspaceType === "remote") return true;
  return input.readiness.status === "ready" && input.readiness.purpose === "runtime";
}

/**
 * 从模型就绪读回派生「已连接的服务商」：按 `providerID` 首次出现顺序去重，剔除
 * 云托管（`openwork` / `lpr_*`）与引擎内置 Zen（`opencode`）——与
 * `filterProviderList` 的剔除口径一致（白标不暴露上游引擎名与云托管条目）。
 */
export function connectedProviderIdsFromModelOptions(
  options: WorkspaceModelRuntimeOption[],
): string[] {
  const seen = new Set<string>();
  const ids: string[] = [];
  for (const option of options) {
    const id = option.providerID;
    if (!id || seen.has(id)) continue;
    seen.add(id);
    if (isOpenWorkCloudProvider(id) || isOpencodeZenProvider(id)) continue;
    ids.push(id);
  }
  return ids;
}

export type SessionProviderState = {
  providers: ProviderListItem[];
  providerDefaults: Record<string, string>;
  providerConnectedIds: string[];
  disabledProviderIds: string[];
  setProviders: (value: ProviderListItem[]) => void;
  setProviderDefaults: (value: Record<string, string>) => void;
  setProviderConnectedIds: (value: string[]) => void;
  setDisabledProviderIds: (value: string[]) => void;
};

export type SessionProviderStateInput = {
  /** OpenCode SDK 客户端（热路径用）。null 时与改动前一致：清空且不读任何东西。 */
  client: Client | null;
  /** 引擎 baseUrl（热路径的全量 catalog 缓存键）。 */
  baseUrl: string;
  /** 工作区根目录（热路径的 `directory`）。 */
  workspaceRoot: string;
  /** 工作区 id（冷路径 `GET /workspace/:id/config` 的路径参数）。 */
  workspaceId: string;
  /** OpenWork 服务端客户端（冷路径读合并后的 config；不建引擎实例）。 */
  serverClient: Pick<OpenworkServerClient, "getConfig"> | null;
  /** 工作区形态；`undefined` 视为本地（不当作 remote）。 */
  workspaceType: "local" | "remote" | null | undefined;
  /** 当前工作区的模型就绪快照（`status` / `purpose` / `options`）。 */
  readiness: Pick<WorkspaceModelReadinessSnapshot, "status" | "purpose" | "options">;
};

export function useSessionProviderState(
  input: SessionProviderStateInput,
): SessionProviderState {
  const {
    client,
    baseUrl,
    workspaceRoot,
    workspaceId,
    serverClient,
    workspaceType,
    readiness,
  } = input;
  const { status: readinessStatus, purpose: readinessPurpose } = readiness;

  const [providers, setProviders] = useState<ProviderListItem[]>([]);
  const [providerDefaults, setProviderDefaults] = useState<Record<string, string>>({});
  const [providerConnectedIds, setProviderConnectedIds] = useState<string[]>([]);
  const [disabledProviderIds, setDisabledProviderIds] = useState<string[]>([]);

  // 冷路径的已连接集合由就绪读回的 options 派生。这里把它序列化成稳定键当 effect
  // 依赖：`readiness.options` 每次快照更新都会换数组引用，直接依赖它会让热路径在
  // 每次就绪快照变化时重复打 `config.get`（一次引擎请求），而内容其实没变。
  const coldConnectedKey = connectedProviderIdsFromModelOptions(readiness.options).join("\n");

  useEffect(() => {
    if (!client) {
      setProviders([]);
      setProviderDefaults({});
      setProviderConnectedIds([]);
      return;
    }

    let cancelled = false;

    const applyProviderState = (value: ProviderListResponse) => {
      if (cancelled) return;
      // 云端托管 provider（lpr_*/openwork）已随 Den 下线，残留条目一律隐藏，
      // 避免旧会话遗留的托管服务商出现在模型列表里。
      const all = (value.all ?? []).filter((provider) => !isOpenWorkCloudProvider(provider.id));
      const connected = (value.connected ?? []).filter((id) => !isOpenWorkCloudProvider(id));
      setProviders(all);
      setProviderConnectedIds(connected);
      // New-provider detection is handled globally by the provider auth
      // store's applyProviderListState, which fires dispatchNewProviders.
    };

    const readFromEngine = shouldReadProviderStateFromEngine({
      hasEngineBridge: hasModelEngineBridge(),
      workspaceType,
      readiness: { status: readinessStatus, purpose: readinessPurpose },
    });

    void (async () => {
      if (!readFromEngine) {
        // 冷路径：零引擎请求。全量服务商列表置空（它唯一的消费方是授权弹窗，弹窗
        // 自己在打开时刷新，见 provider-auth store 的 openProviderAuthModal）；
        // 已连接列表由本地可见的模型就绪读回派生。
        setProviders([]);
        setProviderDefaults({});
        setProviderConnectedIds(coldConnectedKey ? coldConnectedKey.split("\n") : []);
        if (!serverClient) return;
        try {
          const config = await serverClient.getConfig(workspaceId);
          if (cancelled) return;
          const disabled: unknown = config.opencode.disabled_providers;
          if (Array.isArray(disabled)) {
            setDisabledProviderIds(
              disabled.filter((id): id is string => typeof id === "string"),
            );
          }
        } catch {
          // 读取失败保留上一次值：写成 [] 等于声称「没有禁用」，被禁用的服务商会在
          // 模型选择器里重新可点。
        }
        return;
      }

      // 热路径：与改动前逐字一致。
      let disabledProviders: string[] = [];
      try {
        const config = unwrap(
          await client.config.get({
            directory: workspaceRoot || undefined,
          }),
        );
        disabledProviders = Array.isArray(config.disabled_providers)
          ? config.disabled_providers
          : [];
        if (!cancelled) setDisabledProviderIds(disabledProviders);
      } catch {
        // ignore config read failures and continue with provider discovery
      }

      try {
        applyProviderState(
          filterProviderList(
            await ensureProviderListQuery(getReactQueryClient(), {
              client,
              baseUrl,
              directory: workspaceRoot || undefined,
            }),
            disabledProviders,
          ),
        );
      } catch {
        if (cancelled) return;
        setProviders([]);
        setProviderDefaults({});
        setProviderConnectedIds([]);
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [
    baseUrl,
    client,
    coldConnectedKey,
    readinessPurpose,
    readinessStatus,
    serverClient,
    workspaceId,
    workspaceRoot,
    workspaceType,
  ]);

  return {
    providers,
    providerDefaults,
    providerConnectedIds,
    disabledProviderIds,
    setProviders,
    setProviderDefaults,
    setProviderConnectedIds,
    setDisabledProviderIds,
  };
}

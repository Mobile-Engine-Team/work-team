import { useCallback, type RefObject } from "react";
import { createClient } from "@/app/lib/opencode";
import {
  workspaceOpencodeAuth,
  type ResolvedWorkspaceEndpoint,
} from "@/app/lib/workspace-endpoint";
import {
  fetchProviderList,
} from "@/react-app/domains/connections/provider-list-query";
import {
  WORKSPACE_MODEL_PURPOSES,
  loadWorkspaceModels,
  workspaceModelPrepareKey,
  workspaceRuntimeModels,
  type WorkspaceModelEndpointRef,
  type WorkspaceModelPrepareOptions,
  type WorkspaceModelReadinessCoordinator,
  type WorkspaceModelReadinessSnapshot,
} from "@/react-app/domains/connections/workspace-model-readiness";
import {
  hasModelEngineBridge,
  listModels,
  listNativeModelCatalog,
} from "@/react-app/domains/auth/mobilework-client";
import type { RouteWorkspace } from "./session-route-workspaces";
import { logModelReadinessDiagnostic } from "@/react-app/domains/connections/model-readiness-diagnostics";

export function useModelReadinessWiring({
  endpointForWorkspace,
  modelReadinessCoordinatorRef,
  modelPrepareInFlightRef,
}: {
  endpointForWorkspace: (workspace: RouteWorkspace | null | undefined) => ResolvedWorkspaceEndpoint | null;
  modelReadinessCoordinatorRef: RefObject<WorkspaceModelReadinessCoordinator>;
  modelPrepareInFlightRef: RefObject<Map<string, Promise<WorkspaceModelReadinessSnapshot>>>;
}): {
  prepareWorkspaceModels: (
    target: RouteWorkspace,
    options?: WorkspaceModelPrepareOptions,
  ) => Promise<WorkspaceModelReadinessSnapshot>;
  invalidateWorkspaceModels: (
    workspaceId: string,
    options?: { preserveInFlight?: boolean },
  ) => boolean;
} {
  // 目录展示与发送前核对共用读取入口：endpoint 与
  // opencode client 都在调用时现场解析,不依赖 React state 已提交 —— refreshRouteState
  // 在 setWorkspaces 之后、渲染提交之前就要能调用。按「工作区 + 用途」去重在飞调用
  // (见 workspaceModelPrepareKey 注释);非 ready 终态不短路,与 coordinator 语义一致。
  //
  // endpoint 来源有两条(见 WorkspaceModelPrepareOptions.endpoint)：调用方给了就用
  // 它(发送路径已同步解析过，同一逻辑动作内只解析一次)；没给才现场解析。
  const prepareWorkspaceModels = useCallback(
    (
      target: RouteWorkspace,
      options?: WorkspaceModelPrepareOptions,
    ): Promise<WorkspaceModelReadinessSnapshot> => {
      const workspaceId = target.id;
      const purpose = options?.purpose ?? "runtime";
      const explicitEndpoint: WorkspaceModelEndpointRef | null = options?.endpoint ?? null;
      const inFlightKey = workspaceModelPrepareKey(workspaceId, purpose);
      const inFlight = modelPrepareInFlightRef.current.get(inFlightKey);
      if (inFlight) return inFlight;
      const promise = modelReadinessCoordinatorRef.current
        .prepare(
          workspaceId,
          (context) => {
            const endpoint = explicitEndpoint ?? endpointForWorkspace(target);
            if (!endpoint) {
              // 诊断：端点解析不出来。`explicitEndpoint=no` 说明是现场解析读到的
              // endpoint ref 为空（断开态窗口）；这一步的频次就是本类缺陷的发生率。
              logModelReadinessDiagnostic({
                event: "endpoint-unresolved",
                workspaceId,
                workspaceKind: target.workspaceType === "remote" ? "remote" : "local",
                purpose,
                explicitEndpoint: explicitEndpoint !== null,
                attempt: context.attempt,
              });
              throw new Error("Workspace model runtime is unreachable");
            }
            const workspaceRoot = endpoint.opencodeDirectory;
            // providerListSlice：就绪热路径只取 connected+custom 的模型（服务端代理
            // 裁剪，全量 5.49MB → <200KB，见 provider-slice 契约）。直接 fetch、不经
            // ensureProviderListQuery——切片数据不得写入全量 catalog 的共享缓存键
            // （独立模型选择器/知识库模型选择/设置页仍消费该键，需要全量）。
            // 切片保留 connected provider 的模型对象原样，故 options.metadata 里的
            // capabilities/variants 足够驱动行为档位与附件直传判定。
            const runtimeClient = createClient(
              endpoint.opencodeBaseUrl,
              workspaceRoot || undefined,
              workspaceOpencodeAuth(endpoint),
              { providerListSlice: true, assertCurrent: endpoint.assertCurrent },
            );
            return loadWorkspaceModels(
              {
                workspaceId,
                workspaceKind:
                  target.workspaceType === "remote" ? "remote" : "local",
                workspaceRoot,
                hasLocalBridge: hasModelEngineBridge(),
                listConfiguredModels: listModels,
                listNativeCatalog: listNativeModelCatalog,
                readRuntime: async ({ signal }) => {
                  if (signal.aborted) {
                    throw new DOMException("Aborted", "AbortError");
                  }
                  const value = await fetchProviderList({
                    client: runtimeClient,
                    baseUrl: endpoint.opencodeBaseUrl,
                    directory: workspaceRoot || undefined,
                  });
                  if (signal.aborted) {
                    throw new DOMException("Aborted", "AbortError");
                  }
                  return workspaceRuntimeModels(value);
                },
              },
              context,
            );
          },
          {
            purpose,
            force: options?.force,
            preserveReady: options?.preserveReady,
          },
        )
        // 诊断：非 ready 终态才是用户实际看到错误的那一刻。记录 reason/attempt/error
        // 三类事实，使「模型运行时不可达」这条通用文案在现场可分类、可计数。
        // 放在 finally 之前：finally 不携带 settle 值。
        .then((snapshot) => {
          if (snapshot.status !== "ready") {
            logModelReadinessDiagnostic({
              event: "prepare-not-ready",
              workspaceId,
              workspaceKind: target.workspaceType === "remote" ? "remote" : "local",
              purpose,
              status: snapshot.status,
              failureReason: snapshot.failureReason,
              attempt: snapshot.attempt,
              maxRetries: snapshot.maxRetries,
              explicitEndpoint: explicitEndpoint !== null,
              error: snapshot.error,
            });
          }
          return snapshot;
        })
        .finally(() => {
          if (modelPrepareInFlightRef.current.get(inFlightKey) === promise) {
            modelPrepareInFlightRef.current.delete(inFlightKey);
          }
        });
      modelPrepareInFlightRef.current.set(inFlightKey, promise);
      return promise;
    },
    [endpointForWorkspace],
  );

  // 取消协调器请求时同步撤销去重条目，避免下一次准备复用已取消的 Promise。
  //
  // preserveInFlight（连接恢复等非配置变更的失效）交给协调器判定：在途准备由它
  // 自己收尾，去重条目必须一起保留——删掉会让下一次准备复用到被取消的 Promise。
  // 返回是否真的失效了快照（false = 在途准备仍在跑，不重跑）。
  const invalidateWorkspaceModels = useCallback((
    workspaceId: string,
    options?: { preserveInFlight?: boolean },
  ) => {
    const invalidated = modelReadinessCoordinatorRef.current.invalidate(workspaceId, {
      preserveInFlight: options?.preserveInFlight === true,
    });
    if (!invalidated) return false;
    for (const purpose of WORKSPACE_MODEL_PURPOSES) {
      modelPrepareInFlightRef.current.delete(workspaceModelPrepareKey(workspaceId, purpose));
    }
    return true;
  }, []);

  return { prepareWorkspaceModels, invalidateWorkspaceModels };
}

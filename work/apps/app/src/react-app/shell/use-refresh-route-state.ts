import { useAppStartup } from "./app-startup-controller";
import { publishWorkspaceRegistrations } from "@/app/lib/workspace-registration";
import type { StartupTicket } from "./startup-coordinator";
import { getIdentitySnapshot } from "@/app/lib/execution-identity";
import { sameExecutionIdentity } from "@openwork/types/execution-identity";
import { useCallback, useEffect, type Dispatch, type RefObject, type SetStateAction } from "react";

import { workspaceBootstrap, type OpenworkServerInfo, type WorkspaceList } from "@/app/lib/desktop";
import { showWorkspaceNotices } from "./workspace-notices";
import { createOpenworkServerClient, type OpenworkServerClient } from "@/app/lib/openwork-server";
import { withTimeout } from "@/app/lib/with-timeout";
import { isDesktopRuntime } from "@/app/utils";
import { requestWorkspaceActivate } from "@/react-app/kernel/engine-reload";
import { recordInspectorEvent } from "./app-inspector";
import type { BootErrorInput } from "./boot-state";
import type { BootModelState, BootStepId } from "./boot-state-model";
import { resolveOpenworkConnection } from "./openwork-connection";
import { readActiveWorkspaceId, writeActiveWorkspaceId } from "./session-memory";
import { describeRouteError } from "./session-route-errors";
import { BEARER_RETRY_LIMIT, CONNECT_RETRY_LIMIT } from "./session-route-session-utils";
import {
  buildRouteRefreshSnapshot,
  mapDesktopWorkspace,
  orderRouteWorkspaces,
  pruneRouteWorkspaceErrors,
  type RouteWorkspace,
} from "./session-route-workspaces";
import { orderTaskIndexLoads, type TaskIndexLoadResult } from "./task-index-load";

// session-route 的路由刷新本体(P3c Slice 2 零行为变化拆出):连接解析 → 工作区/
// 会话列表加载 → 任务索引调度 → boot 门控。Slice 1 已把「工作区列表合并 + 会话
// 缓存合并 + 已加载记账」纯数据流提进 session-route-workspaces.ts 的
// buildRouteRefreshSnapshot,这里只剩 IO 与调度。
//
// 共享 ref / setter 仍归组件所有,经分组参数注入 —— force-clear 路径
// (visibilitychange / settings-changed / 重试定时器)、任务加载与其它 effect
// 也在读写同一份 ref/state。ref 与 useState setter 渲染间稳定,不进 deps;
export function useRefreshRouteState({
  refs,
  setters,
  boot,
  routeWorkspaceId,
}: {
  refs: {
    refreshInFlightRef: RefObject<boolean>;
    refreshGenerationRef: RefObject<number>;
    workspacesRef: RefObject<RouteWorkspace[]>;
    workspaceOrderIdsRef: RefObject<string[]>;
    sessionsByWorkspaceIdRef: RefObject<Record<string, any[]>>;
    loadedWorkspaceIdsRef: RefObject<Set<string>>;
    localServerRef: RefObject<{ baseUrl: string; token: string }>;
    connectRetryCountRef: RefObject<number>;
    connectRetryTimerRef: RefObject<number | null>;
    bearerRetryCountRef: RefObject<number>;
    launchActivatedWorkspaceIdsRef: RefObject<Set<string>>;
    // selectedSessionId 经 ref 注入(而非值参数/依赖):依赖值参会使其落在
    // refreshRouteState 的 deps 里,同工作区切会话 → 回调身份变化 → 挂载 effect
    // 整轮重跑 → setLoading(true) → 状态条闪 boot 级 "Preparing workspace"。
    // ref 化后回调身份稳定,会话归属 pin 仍读现值。权威源仍是 URL param,
    // ref 只是读取通道(与 localServerRef 同模式)。
    selectedSessionIdRef: RefObject<string | null>;
  };
  setters: {
    setLoading: Dispatch<SetStateAction<boolean>>;
    setRouteError: Dispatch<SetStateAction<string | null>>;
    setOpenworkServerHostInfoState: Dispatch<SetStateAction<OpenworkServerInfo | null>>;
    setClient: Dispatch<SetStateAction<OpenworkServerClient | null>>;
    setBaseUrl: Dispatch<SetStateAction<string>>;
    setToken: Dispatch<SetStateAction<string>>;
    setWorkspaces: Dispatch<SetStateAction<RouteWorkspace[]>>;
    setSessionsByWorkspaceId: Dispatch<SetStateAction<Record<string, any[]>>>;
    setErrorsByWorkspaceId: Dispatch<SetStateAction<Record<string, string | null>>>;
    setRetryingWorkspaceIds: Dispatch<SetStateAction<string[]>>;
    setLegacySelectedWorkspaceId: Dispatch<SetStateAction<string>>;
    setBootError: (error: BootErrorInput) => void;
  };
  boot: {
    bootSetStep: (stepId: BootStepId, detail?: string | null) => void;
    getBootStatus: () => BootModelState["status"];
    markBootRouteReady: () => void;
    loadWorkspaceSessionsInBackground: (
      workspaces: RouteWorkspace[],
      options?: { requireFresh?: boolean },
    ) => Promise<TaskIndexLoadResult[]>;

  };
  routeWorkspaceId: string;
}): () => Promise<void> {
  const {
    refreshInFlightRef,
    refreshGenerationRef,
    workspacesRef,
    workspaceOrderIdsRef,
    sessionsByWorkspaceIdRef,
    loadedWorkspaceIdsRef,
    localServerRef,
    connectRetryCountRef,
    connectRetryTimerRef,
    bearerRetryCountRef,
    launchActivatedWorkspaceIdsRef,
    selectedSessionIdRef,
  } = refs;
  const {
    setLoading,
    setRouteError,
    setOpenworkServerHostInfoState,
    setClient,
    setBaseUrl,
    setToken,
    setWorkspaces,
    setSessionsByWorkspaceId,
    setErrorsByWorkspaceId,
    setRetryingWorkspaceIds,
    setLegacySelectedWorkspaceId,
    setBootError,
  } = setters;
  const {
    bootSetStep,
    getBootStatus,
    markBootRouteReady,
    loadWorkspaceSessionsInBackground,
  } = boot;

  const { coordinator } = useAppStartup();
  const readRoute = useCallback(async (ticket: StartupTicket) => {
    const generation = ++refreshGenerationRef.current;
    const identity = getIdentitySnapshot().identity;
    const isStaleRefresh = () => !ticket.isCurrent() || generation !== refreshGenerationRef.current
      || (isDesktopRuntime() && !sameExecutionIdentity(identity, getIdentitySnapshot().identity));
    if (isStaleRefresh()) return;
    refreshInFlightRef.current = true;
    setLoading(true);
    setRouteError(null);
    let desktopList: WorkspaceList | null = null;
    let desktopWorkspaces = workspacesRef.current;
    try {
      if (isDesktopRuntime()) {
        try {
          // 硬超时:正常是一次文件读、瞬时返回;超时只会在主进程被引擎冷启动
          // 拖住时触发,走下方 catch 的既有错误路径,不再让 boot 无限等待。
          desktopList = await withTimeout(workspaceBootstrap(), 10_000, "workspaceBootstrap") as WorkspaceList;
          if (isStaleRefresh()) return;
          desktopWorkspaces = (desktopList.workspaces ?? []).map(mapDesktopWorkspace);
          // 登录期产生的一次性提示（旧数据领取）随本次刷新下发；为空时无副作用。
          showWorkspaceNotices(desktopList.notices);
        } catch (error) {
          if (isStaleRefresh()) return;
          const message = describeRouteError(error);
          console.error("[session-route] workspaceBootstrap failed", error);
          recordInspectorEvent("route.workspace_bootstrap.error", {
            route: "session",
            message,
            preservedWorkspaceCount: workspacesRef.current.length,
          });
          desktopWorkspaces = workspacesRef.current;
          if (desktopWorkspaces.length === 0 && getBootStatus() !== "ready") {
            setBootError({
              title: "无法加载工作区",
              message,
              actions: ["retry", "restart-app"],
              blocking: true,
            });
            return;
          }
        }
      }

      const { normalizedBaseUrl, resolvedToken, resolvedHostToken, hostInfo } = await resolveOpenworkConnection(identity ? { expectedIdentity: identity } : undefined);
      if (isStaleRefresh()) return;
      setOpenworkServerHostInfoState(hostInfo);
      if (!normalizedBaseUrl || !resolvedToken) {
        // Keep `localServerRef` in lockstep with the disconnected state.
        // Otherwise a previously-cached baseUrl/token would still resolve a
        // (now invalid) endpoint for any callback that consults the ref.
        localServerRef.current = { baseUrl: "", token: "" };
        setClient(null);
        setBaseUrl("");
        setToken("");
        const orderedDesktopWorkspaces = orderRouteWorkspaces(desktopWorkspaces, workspaceOrderIdsRef.current);
        publishWorkspaceRegistrations(orderedDesktopWorkspaces);
        setWorkspaces(orderedDesktopWorkspaces);
        sessionsByWorkspaceIdRef.current = {};
        setSessionsByWorkspaceId({});
        loadedWorkspaceIdsRef.current.clear();
        setErrorsByWorkspaceId({});
        setLegacySelectedWorkspaceId(orderedDesktopWorkspaces[0]?.id || "");
        // The local engine/server is likely still starting (common right after
        // first sign-in). Poll a few times so the route — and the first-launch
        // default-workspace auto-create below — self-heal without a restart.
        // 轮询有硬上限(CONNECT_RETRY_LIMIT,约 120s,覆盖引擎冷启动 P95):
        // 旧逻辑里 `|| bootStatus === "running"` 对 boot 期间创建的闭包恒真,
        // 等于无限轮询。预算耗尽后给出非阻塞错误(「重新连接」= 整页重载),
        // 而不是把用户永远留在遮罩上。
        if (
          isDesktopRuntime() &&
          connectRetryCountRef.current < CONNECT_RETRY_LIMIT &&
          connectRetryTimerRef.current === null
        ) {
          connectRetryCountRef.current += 1;
          connectRetryTimerRef.current = window.setTimeout(() => {
            connectRetryTimerRef.current = null;
            if (!isStaleRefresh()) void refreshRouteState();
          }, 1_500);
        } else if (
          isDesktopRuntime() &&
          connectRetryCountRef.current >= CONNECT_RETRY_LIMIT &&
          getBootStatus() !== "ready"
        ) {
          setBootError({
            title: "无法连接工作区",
            message: describeRouteError(new Error("local server did not become reachable in time")),
            actions: ["reconnect", "enter-app"],
            blocking: false,
          });
        }
        return;
      }
      // Connected — stop the startup connect-retry loop.
      connectRetryCountRef.current = 0;
      if (connectRetryTimerRef.current !== null) {
        window.clearTimeout(connectRetryTimerRef.current);
        connectRetryTimerRef.current = null;
      }

      // Update the local-server ref synchronously, BEFORE we kick off any
      // workspace-scoped requests below. `endpointForWorkspace` reads from
      // this ref synchronously; the `useEffect` that mirrors `[baseUrl,
      // token]` into the ref doesn't run until after the next React commit,
      // which is too late for the `activateWorkspace` and
      // `loadWorkspaceSessionsInBackground` calls that fire later in this
      // function. Stale ref => `resolveWorkspaceEndpoint` returns null for
      // local workspaces => sidebar gets stuck in "loading" forever.
      localServerRef.current = { baseUrl: normalizedBaseUrl, token: resolvedToken };
      if (getBootStatus() !== "ready") bootSetStep("connecting-workspace");

      const openworkClient = createOpenworkServerClient({
        baseUrl: normalizedBaseUrl,
        token: resolvedToken,
        hostToken: resolvedHostToken || undefined,
        expectedIdentity: identity || undefined,
      });
      const list = await openworkClient.listWorkspaces();
      if (isStaleRefresh()) return;
      const {
        nextWorkspaces,
        nextWorkspaceId,
        nextSessionsByWorkspaceId,
        retryingWorkspaceIds: nextRetryingWorkspaceIds,
        workspacesToLoad,
      } = buildRouteRefreshSnapshot({
        serverWorkspaces: list.items,
        serverActiveId: list.activeId,
        desktopWorkspaces,
        workspaceOrderIds: workspaceOrderIdsRef.current,
        loadedWorkspaceIds: loadedWorkspaceIdsRef.current,
        sessionsByWorkspaceId: sessionsByWorkspaceIdRef.current,
        routeWorkspaceId,
        storedActiveId: readActiveWorkspaceId(),
        selectedSessionId: selectedSessionIdRef.current,
      });

      setClient(openworkClient);
      setBaseUrl(normalizedBaseUrl);
      setToken(resolvedToken);
      publishWorkspaceRegistrations(nextWorkspaces);
      setWorkspaces(nextWorkspaces);
      sessionsByWorkspaceIdRef.current = nextSessionsByWorkspaceId;
      setSessionsByWorkspaceId(nextSessionsByWorkspaceId);
      setErrorsByWorkspaceId((previous) => pruneRouteWorkspaceErrors(previous, nextWorkspaces));
      setRetryingWorkspaceIds(nextRetryingWorkspaceIds);
      setLegacySelectedWorkspaceId(nextWorkspaceId);
      writeActiveWorkspaceId(nextWorkspaceId || null);
      // Mark the chosen workspace as active on the server so that the
      // MobileWork engine bound to it re-reads opencode.jsonc and applies
      // permissions. Fire-and-forget; the route is idempotent and any
      // transport failure is non-fatal. See issue #870.
      if (nextWorkspaceId && list.activeId !== nextWorkspaceId && !launchActivatedWorkspaceIdsRef.current.has(nextWorkspaceId)) {
        launchActivatedWorkspaceIdsRef.current.add(nextWorkspaceId);
        void requestWorkspaceActivate(nextWorkspaceId, { mode: "defer" });
      }
      recordInspectorEvent("route.refresh.complete", {
        workspaces: nextWorkspaces.length,
        selectedWorkspaceId: nextWorkspaceId,
        errors: {},
      });

      const { selected, background } = orderTaskIndexLoads(workspacesToLoad, nextWorkspaceId);
      if (getBootStatus() !== "ready") bootSetStep("loading-task-index");
      if (selected) {
        // boot 期间 requireFresh:不接受 5s 去重的假 ok,任务列表必须真实加载。
        const [result] = await loadWorkspaceSessionsInBackground([selected], {
          requireFresh: getBootStatus() !== "ready",
        });
        if (isStaleRefresh()) return;
        if (!result.ok) {
          // bug #845: 与 loadWorkspaceSessionsInBackground 内部口径对齐——本地工作
          // 空间加载失败不盖永久错误戳(新目录引擎冷启动可长达数分钟是常态,重试 +
          // 自愈会兜底;错误戳会把 opencodeClient 钉成 null 且自愈耗尽后永不消失)。
          // remote 才保留错误戳:侧边栏依赖它给出精确的连接诊断。
          if (selected.workspaceType === "remote") {
            setErrorsByWorkspaceId((current) => ({
              ...current,
              [selected.id]: result.message,
            }));
          }
          if (getBootStatus() !== "ready") {
            setBootError({
              title: "任务列表暂时无法加载",
              message: describeRouteError(new Error(result.message)),
              actions: ["reload-tasks", "enter-app"],
              blocking: false,
            });
            // Non-blocking: still dismiss the boot overlay so the shell is usable
            // while background retry / engine cold-start continues.
            markBootRouteReady();
          }
        } else {
          markBootRouteReady();
        }
      } else {
        markBootRouteReady();
      }
      if (background.length > 0) void loadWorkspaceSessionsInBackground(background);
      // 成功一次即清零瞬态鉴权重试计数,下次首启竞态才有完整重试预算。
      bearerRetryCountRef.current = 0;
    } catch (error) {
      if (isStaleRefresh()) return;
      const message = describeRouteError(error);
      console.error("[session-route] refreshRouteState failed", error);
      recordInspectorEvent("route.refresh.error", {
        route: "session",
        message,
        preservedWorkspaceCount: desktopWorkspaces.length,
      });
      // 首启 owner-token 握手竞态:客户端可能在桌面端(重)发 owner token 前拿到过期 token,
      // 服务端 requireClient 返回 401「Invalid bearer token」。这是可自愈的瞬态错误 —— 有界
      // 重试(每次 refreshRouteState 会重新 resolveOpenworkConnection 取到新 token),而不是把
      // routeError / bootError 定死逼用户手动重启。超出预算才如常报错。
      if (/invalid bearer token|unauthorized/i.test(message) && bearerRetryCountRef.current < BEARER_RETRY_LIMIT) {
        bearerRetryCountRef.current += 1;
        const delay = Math.min(400 * bearerRetryCountRef.current, 2000);
        console.warn(
          `[session-route] transient auth error, retry ${bearerRetryCountRef.current}/${BEARER_RETRY_LIMIT} in ${delay}ms`,
        );
        recordInspectorEvent("route.refresh.auth-retry", {
          route: "session",
          attempt: bearerRetryCountRef.current,
          delay,
        });
        window.setTimeout(() => {
          if (!isStaleRefresh()) void refreshRouteState();
        }, delay);
        return;
      }
      bearerRetryCountRef.current = 0;
      setRouteError(message);
      // boot 仍在 running(登录后引擎启动窗口期)时不抢报连接错误,避免覆盖
      // boot 遮罩的步骤进度;真正的启动失败由 boot 序列自身呈现。
      const currentBootStatus = getBootStatus();
      if (currentBootStatus !== "ready") {
        setBootError({
          title: "无法连接工作区",
          message,
          actions: ["reconnect", "restart-engine"],
          blocking: true,
        });
      }
      if (desktopWorkspaces.length > 0) {
        const orderedDesktopWorkspaces = orderRouteWorkspaces(desktopWorkspaces, workspaceOrderIdsRef.current);
        publishWorkspaceRegistrations(orderedDesktopWorkspaces);
        setWorkspaces(orderedDesktopWorkspaces);
        setLegacySelectedWorkspaceId((current) =>
          current || orderedDesktopWorkspaces[0]?.id || "",
        );
      }
    } finally {
      // 过期调用不得清旗标 —— 旗标由当前(最新 generation)调用持有,
      // 旧调用若清掉会破坏去重,再次放进并发 refresh。loading 同理,
      // 由当前调用的 finally 统一收尾。
      if (!isStaleRefresh()) {
        setLoading(false);
        refreshInFlightRef.current = false;
      }
    }
  }, [bootSetStep, getBootStatus, loadWorkspaceSessionsInBackground, markBootRouteReady, routeWorkspaceId, setBootError]);

  const refreshRouteState = useCallback(() => coordinator.requestRefresh(readRoute), [coordinator, readRoute]);
  useEffect(() => coordinator.attach(readRoute), [coordinator, readRoute]);
  return refreshRouteState;
}

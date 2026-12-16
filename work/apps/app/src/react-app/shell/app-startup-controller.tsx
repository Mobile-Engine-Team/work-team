import { sameExecutionIdentity } from "@openwork/types/execution-identity";
import type { DefaultWorkspaceBootstrapResult } from "@openwork/types/workspace-bootstrap";
/** @jsxImportSource react */
import { createContext, useContext, useEffect, useCallback, useRef, useState, type ReactNode } from "react";
import { engineRestart, runtimeBootstrap, runtimeStatus, notifyAutoUpdateCheckReady } from "@/app/lib/desktop";
import { createOpenworkServerClient } from "@/app/lib/openwork-server";
import { acceptRuntimeConnectionSnapshot, assertExecutionIdentityCurrent, captureExecutionIdentity, currentLocalRuntimeAuthority, getIdentitySnapshot } from "@/app/lib/execution-identity";
import { isDesktopRuntime } from "@/app/utils";
import { useAuth } from "../domains/auth/auth-provider";
import { onRuntimeSnapshot } from "../domains/auth/mobilework-client";
import { useLocal } from "../kernel/local-provider";
import { useBootState } from "./boot-state";
import { assertRuntimeBootstrapResult, bootRecoveryActions, resolveBootServerRestartErrorPresentation } from "./desktop-runtime-boot";
import { resolveOpenworkConnection } from "./openwork-connection";
import { resolveScratchFolderPath } from "../domains/shared/default-workspace-path";
import { StartupCoordinator, type StartupTicket } from "./startup-coordinator";

type StartupContext = { coordinator: StartupCoordinator; retry: (restart?: boolean) => Promise<void> };
const Context = createContext<StartupContext | null>(null);

/** Auth 之内、路由之外的唯一启动入口。页面只登记读取意图。 */
export function AppStartupController({ children }: { children: ReactNode }) {
  const auth = useAuth();
  const local = useLocal();
  const boot = useBootState();
  const [coordinator] = useState(() => new StartupCoordinator());
  const identity = auth.identityState.identity;
  const scope = auth.status !== "signed-in" ? null : !isDesktopRuntime() ? "web"
    : identity && local.ready && local.hydratedAccountId === identity.accountId
      ? `${identity.accountId}:${identity.authSessionId}:${identity.identityGeneration}` : null;
  const prepare = async (ticket: StartupTicket) => {
    if (!isDesktopRuntime()) { boot.markRuntimeReady(); return; }
    const expectedIdentity = captureExecutionIdentity();
    const assertCurrent = () => { ticket.assertCurrent(); assertExecutionIdentityCurrent(expectedIdentity); };
    boot.markBootStarted();
    const startRuntime = async () => {
      let failure: unknown = new Error("运行时未能启动");
      // 保持既有预算：最多三轮，轮间两秒；换目录兜底仍由主进程负责。
      for (let attempt = 0; attempt < 3; attempt += 1) {
        assertCurrent();
        if (attempt > 0) {
          boot.setStep("starting-engine", "正在重试启动工作区…");
          await new Promise((resolve) => window.setTimeout(resolve, 2_000));
          assertCurrent();
        }
        try {
          const result = await runtimeBootstrap();
          assertCurrent();
          assertRuntimeBootstrapResult(result);
          return;
        } catch (error) { assertCurrent(); failure = error; }
      }
      throw failure;
    };
    boot.setStep("loading-workspaces");
    boot.setStep("starting-engine");
    await startRuntime();
    assertCurrent();
    const connection = await resolveOpenworkConnection({ expectedIdentity });
    assertCurrent();
    if (!connection.normalizedBaseUrl || !connection.resolvedToken) throw new Error("工作区服务尚未就绪");
    // 远程手动配置沿原协议使用，不在远端进行本机首次准备。
    if (connection.source === "desktop-runtime") {
      const rootPath = await resolveScratchFolderPath(local.prefs.scratchFolderPath).catch(() => null);
      assertCurrent();
      let result: DefaultWorkspaceBootstrapResult | undefined;
      let failure: unknown;
      for (let attempt = 0; attempt < 12; attempt++) {
        if (attempt > 0) await new Promise((resolve) => window.setTimeout(resolve, 3_000));
        assertCurrent();
        try {
          const currentConnection = await resolveOpenworkConnection({ expectedIdentity });
          assertCurrent();
          if (currentConnection.source !== "desktop-runtime") throw new Error("工作区服务尚未就绪");
          const client = createOpenworkServerClient({ baseUrl: currentConnection.normalizedBaseUrl,
            token: currentConnection.resolvedToken, hostToken: currentConnection.resolvedHostToken || undefined, expectedIdentity });
          result = await client.bootstrapDefaultWorkspace({ rootPath: rootPath || undefined });
          assertCurrent();
          break;
        } catch (error) { assertCurrent(); failure = error; }
      }
      if (!result) throw failure;
      assertCurrent();
      if (result.outcome === "created") await startRuntime();
      assertCurrent();
      local.setPrefs((previous) => ({ ...previous, hasCompletedOnboarding: true }));
    }
    boot.setStep("connecting-workspace");
    boot.markRuntimeReady();
  };
  coordinator.configure(scope, prepare, (error) => {
    const presentation = resolveBootServerRestartErrorPresentation(error);
    boot.setBootError({ ...presentation, actions: bootRecoveryActions(error), blocking: true });
  }, () => !isDesktopRuntime() || (getIdentitySnapshot().phase === "idle" && sameExecutionIdentity(identity, getIdentitySnapshot().identity)));

  const updateCheckedScope = useRef<string | null>(null);
  useEffect(() => {
    if (!scope || boot.status !== "ready" || !coordinator.isPrepared() || updateCheckedScope.current === scope) return;
    updateCheckedScope.current = scope;
    void notifyAutoUpdateCheckReady();
  }, [scope, boot.status, coordinator]);

  const lastSnapshot = useRef(-1);
  const lastConnection = useRef("");
  useEffect(() => {
    const accept = (value: unknown) => {
      acceptRuntimeConnectionSnapshot(value);
      if (!value || typeof value !== "object") return;
      const version = Reflect.get(value, "snapshotVersion");
      if (typeof version !== "number" || version <= lastSnapshot.current) return;
      lastSnapshot.current = version;
      const key = JSON.stringify([Reflect.get(value, "serverConnectionRevision"), Reflect.get(value, "engineConnectionRevision")]);
      if (key === lastConnection.current) return;
      lastConnection.current = key;
      void coordinator.notifyConnectionChanged();
    };
    const unsubscribe = onRuntimeSnapshot(accept);
    if (isDesktopRuntime()) void runtimeStatus().then(accept).catch(() => {});
    void coordinator.notifyConnectionChanged();
    return unsubscribe;
  }, [coordinator, scope]);

  const retry = async (restart = false) => {
    boot.retryStep();
    await coordinator.retry(restart ? { restart: engineRestart } : {
      reprepare: isDesktopRuntime() && !currentLocalRuntimeAuthority()?.engineReady,
    });
  };
  return <Context.Provider value={{ coordinator, retry }}>{children}</Context.Provider>;
}

export function useAppStartup() {
  const context = useContext(Context);
  if (!context) throw new Error("启动控制器未挂载");
  return context;
}

/** 没有会话索引需求的页面也登记当前路由，准备完成后才能放行。 */
export function useStartupRouteWithoutTaskIndex() {
  const { coordinator } = useAppStartup();
  const { markRouteReady } = useBootState();
  const read = useCallback(async (ticket: StartupTicket) => {
    if (ticket.isCurrent()) markRouteReady();
  }, [markRouteReady]);
  useEffect(() => coordinator.attach(read), [coordinator, read]);
}

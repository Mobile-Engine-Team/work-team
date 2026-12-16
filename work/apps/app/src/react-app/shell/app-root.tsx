/** @jsxImportSource react */

import { useEffect, type ReactNode } from "react";
import { Navigate, Route, Routes, useLocation, useNavigate, useParams } from "react-router-dom";

import { captureAnalyticsEvent, initAnalytics } from "../../app/lib/analytics";
import { getPresetModelInfo, setDesktopActiveSessionCount } from "../../app/lib/desktop";
import { MODEL_PREF_KEY } from "../../app/constants";
import {
  deriveBusySessionCount,
  useSessionActivityStore,
} from "../domains/session/status/session-activity-store";
import { writeStoredDefaultModel } from "../kernel/model-config";
import { useLocal } from "../kernel/local-provider";
import { useDesktopFontZoomBehavior } from "./font-zoom";
import { LoadingOverlay } from "./loading-overlay";
import { BrandProgressOverlay } from "./brand-progress-overlay";
import {
  AUTH_CHECKING_OVERLAY_STATE,
  resolveAuthGateView,
} from "./app-root-gate";
import { DevProfiler, DevProfilerOverlay } from "./dev-profiler";
import { ReactRenderWatchdogOverlay } from "./react-render-watchdog-overlay";
import { AppMenuProvider } from "./app-menu";
import { AutomationCreationHost } from "../domains/automation/automation-creation-host";
import { OpenworkControlProvider, OpenworkRouteControlActions } from "./control/control-provider";
import { InnerBrowserPanelSync } from "./inner-browser-panel-sync";
import { SessionRoute } from "./session-route";
import { showWorkspaceNoticesOnce } from "./workspace-notices";
import { UpdatePromptLayer } from "./update-prompt-layer";
import { WindowCaptionControls } from "./window-caption-controls";
import { MwSettingsModal, MwSettingsDeepLink } from "../domains/settings/mobilework/mw-settings-route";
import { ShellConfigProvider } from "./shell-config";
import { CreateExpertPage } from "../domains/experts/create-expert-page";
import { ExpertWorkspacePage } from "../domains/experts/expert-workspace-page";
import { MyExpertsPage } from "../domains/experts/my-experts-page";
import { EmployeeCreatePage } from "../domains/staff/employee4.0/employeeCreate/employee-create-page";
import { FilesPage } from "../domains/files/files-page";
import { KnowledgePage } from "../domains/knowledge/knowledge-page";
import { isKnowledgeCenterEnabled } from "../kernel/mock-flags";
import { EngineRuntimeWatcher } from "./engine-runtime-watcher";
import { DesktopComponentHost } from "../domains/desktop-component/desktop-component-host";
import { AutomationPage } from "../domains/automation/automation-page";
import { ConsolePage } from "../domains/console/console-page";
import { LoginPage } from "../domains/auth/login-page";
import { ProductSelectPage } from "../domains/auth/product-select-page";
import { useAuth } from "../domains/auth/auth-provider";

/**
 * MobileWork local-account gate. Holds the UI at `/login` until a built-in
 * account is authenticated, and bounces signed-in users off `/login`. Runs in
 * front of the route table so no module renders before auth resolves.
 * 判定逻辑在 app-root-gate.ts(纯函数);2026-08-03 安全决策:checking 期间
 * 不渲染任何路由内容(改为品牌启动画面),不做乐观放行。
 */
function MobileWorkAuthGate({ children }: { children: ReactNode }) {
  const auth = useAuth();
  const location = useLocation();
  const navigate = useNavigate();

  // 一次性启动提示（旧数据领取 / 被账号隔离过滤掉的登记）：主进程 drain，只消费一次。
  useEffect(() => {
    void showWorkspaceNoticesOnce();
  }, []);

  const onLogin = location.pathname.toLowerCase() === "/login";
  const onPublicAuth = onLogin;
  const view = resolveAuthGateView(auth.status, onPublicAuth);

  useEffect(() => {
    if (auth.status === "checking") return;
    if (auth.status === "signed-out" && !onPublicAuth) {
      navigate("/login", { replace: true, state: { from: location.pathname + location.search } });
    } else if (auth.status === "signed-in" && onPublicAuth) {
      navigate("/session", { replace: true });
    }
  }, [auth.status, onLogin, location.pathname, location.search, navigate]);

  // auth 未解析时只呈现品牌启动画面(boot 状态机尚未开始,静态展示,不驱动它)。
  if (view === "checking") {
    return <BrandProgressOverlay state={AUTH_CHECKING_OVERLAY_STATE} />;
  }
  // Signed out and not yet redirected: render only the public auth routes.
  if (view === "redirect-login") return null;

  return <>{children}</>;
}

let appOpenedCaptured = false;

export function AppRoot() {
  useDesktopFontZoomBehavior();
  const { setPrefs } = useLocal();

  // quit 偏好下的退出确认计数（P1-5）：派生 busy 会话数推给主进程（仅变化时推），
  // 主进程 close 拦截据此决定是否弹确认。链路其余部分（preload 通道/close 状态机/
  // 确认弹窗）均为既有存活代码。
  useEffect(() => {
    if (!window.__MOBILEWORK_ELECTRON__) return;
    let last = -1;
    const push = () => {
      const count = deriveBusySessionCount(useSessionActivityStore.getState().statusesByWorkspaceId);
      if (count === last) return;
      last = count;
      void setDesktopActiveSessionCount(count);
    };
    push();
    return useSessionActivityStore.subscribe(push);
  }, []);

  // Module-level dedupe keeps StrictMode double-mounts from double-counting.
  useEffect(() => {
    if (appOpenedCaptured) return;
    appOpenedCaptured = true;
    initAnalytics();
    captureAnalyticsEvent("app_opened", {});
  }, []);

  // 打包预置模型:首启若本次打包预置了模型、且本地默认模型尚未设置,则把默认设为
  // 预置模型(仅在未设时写一次,用户之后自行改默认仍生效)。未预置则 no-op。
  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const info = await getPresetModelInfo();
        if (cancelled || !info?.enabled || !info.defaultModel) return;
        if (typeof window === "undefined") return;
        if (window.localStorage.getItem(MODEL_PREF_KEY)) return; // 已有默认,不覆盖
        writeStoredDefaultModel(info.defaultModel);
        // 同步更新已缓存的 prefs —— local-provider 只在 init 读一次 localStorage,
        // 不更新的话首个会话仍用旧默认,得重启才生效。
        setPrefs((previous) => ({ ...previous, defaultModel: info.defaultModel }));
      } catch {
        /* best-effort */
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [setPrefs]);

  return (
    <>
      <WindowCaptionControls />
      <DevProfiler id="AppRoot">
        <ShellConfigProvider>
        <AppMenuProvider>
        <OpenworkControlProvider>
          <OpenworkRouteControlActions />
          <AutomationCreationHost />
          <InnerBrowserPanelSync />
          <MobileWorkAuthGate>
            <Routes>
              <Route
                path="/login"
                element={
                  <DevProfiler id="LoginRoute">
                    <LoginPage />
                  </DevProfiler>
                }
              />
              <Route
                path="/product-select"
                element={
                  <DevProfiler id="ProductSelectRoute">
                    <ProductSelectPage />
                  </DevProfiler>
                }
              />
              <Route
                path="/signin"
                element={<Navigate to="/session" replace />}
              />
              <Route
                path="/onboarding"
                element={<Navigate to="/session" replace />}
              />
              {/* Unified app shell. SessionRoute owns the persistent left
                  nav (AppShellSidebar / ModuleFunctionNav) and renders an
                  <Outlet/> for the feature modules whose path is listed in
                  MODULE_SHELL_PATH_PREFIXES (see session-route.tsx). Mounting
                  these as nested children keeps the sidebar mounted when the
                  user switches between 任务 and a module — navigating no
                  longer tears down the shell. The session paths render
                  SessionRoute's own SessionPage (showModuleOutlet=false), so
                  their child `element` is intentionally null. /console stays a
                  standalone full-screen route below (not a shell path). */}
              <Route
                element={
                  <DevProfiler id="SessionRoute">
                    <SessionRoute />
                  </DevProfiler>
                }
              >
                <Route path="/session" element={null} />
                <Route path="/session/:sessionId" element={null} />
                <Route path="/workspace/:workspaceId/session" element={null} />
                <Route path="/workspace/:workspaceId/session/:sessionId" element={null} />
                <Route
                  path="/experts/new"
                  element={
                    <DevProfiler id="CreateExpertRoute">
                      <CreateExpertPage />
                    </DevProfiler>
                  }
                />
                <Route
                  path="/experts/my"
                  element={
                    <DevProfiler id="MyExpertsRoute">
                      <MyExpertsPage />
                    </DevProfiler>
                  }
                />
                 <Route
                  path="/experts/myStaff"
                  element={
                    <DevProfiler id="EmployeeCreateRoute">
                      <EmployeeCreatePage />
                    </DevProfiler>
                  }
                />
                <Route
                  path="/experts"
                  element={
                    <DevProfiler id="ExpertWorkspaceRoute">
                      <ExpertWorkspacePage />
                    </DevProfiler>
                  }
                />
                <Route
                  path="/experts/:tab"
                  element={
                    <DevProfiler id="ExpertWorkspaceRoute">
                      <ExpertWorkspacePage />
                    </DevProfiler>
                  }
                />
                <Route
                  path="/automation"
                  element={
                    <DevProfiler id="AutomationRoute">
                      <AutomationPage />
                    </DevProfiler>
                  }
                />
                <Route
                  path="/knowledge"
                  element={
                    // VITE_MOBILEWORK_KNOWLEDGE_ENABLED=0 时入口已隐藏，深链直达也重定向回 /session。
                    isKnowledgeCenterEnabled() ? (
                      <DevProfiler id="KnowledgeRoute">
                        <KnowledgePage />
                      </DevProfiler>
                    ) : (
                      <Navigate to="/session" replace />
                    )
                  }
                />
                <Route
                  path="/files"
                  element={
                    <DevProfiler id="FilesRoute">
                      <FilesPage />
                    </DevProfiler>
                  }
                />
              </Route>
              {/* 设置 is a state-driven popup (MwSettingsModal). Legacy
                  /settings/* and workspace-scoped settings URLs open the modal
                  via MwSettingsDeepLink then bounce to /session. The legacy
                  SettingsRoute full-page shell is kept in-tree but unmounted. */}
              <Route path="/workspace/:workspaceId/settings/*" element={<MwSettingsDeepLink />} />
              <Route path="/settings/mw/*" element={<MwSettingsDeepLink />} />
              <Route path="/settings/*" element={<MwSettingsDeepLink />} />
              {/* 技能 / 连接器 moved into the unified 专家工作区 — keep the old
                  paths as redirects so deep links and saved routes still work. */}
              <Route path="/skills" element={<Navigate to="/experts/skills" replace />} />
              <Route path="/connectors" element={<Navigate to="/experts/connectors" replace />} />
              {/* /projects, /experts, /automation, /knowledge, /files and
                  other modules now render inside the SessionRoute shell above. */}
              <Route
                path="/console"
                element={
                  <DevProfiler id="ConsoleRoute">
                    <ConsolePage />
                  </DevProfiler>
                }
              />
              <Route
                path="/models"
                element={<Navigate to="/settings/mw/models" replace />}
              />
              {/* Default + fallback: land on the session view. Users open
                  settings deliberately via the sidebar or command palette. */}
              <Route path="/" element={<Navigate to="/session" replace />} />
              <Route path="*" element={<Navigate to="/session" replace />} />
            </Routes>
            {/* 设置 popup — state-driven, layered above whatever page is
                current. Mounted once here so opening 设置 never navigates. */}
            <MwSettingsModal />
            <UpdatePromptLayer />
            {/* 托管引擎运行时看护：引擎崩溃重拉进度 / 停止自动重试时给手动
                「重启引擎」出口（服务端 /engine/runtime*，见组件头注释）。 */}
            <EngineRuntimeWatcher />
            {/* LibreOffice 外置组件的全局状态同步：拉一次状态 + 订阅下载进度，
                让知识中心与会话预览看到同一次下发（客户端瘦身需求 4.2）。 */}
            <DesktopComponentHost />
            </MobileWorkAuthGate>
        </OpenworkControlProvider>
        </AppMenuProvider>
        </ShellConfigProvider>
        <LoadingOverlay />
      </DevProfiler>
      {/*
        DevProfilerOverlay sits OUTSIDE the AppRoot <Profiler> zone on
        purpose. The overlay re-renders on every emit() to refresh its
        table, and any commit inside a <Profiler> is recorded as a
        commit on that zone. Mounting the overlay inside AppRoot would
        inflate AppRoot's commit count by hundreds of overlay
        self-renders for every real user-visible commit, masking the
        true app-level signal.
      */}
      {/*
        NewProvidersToast(上游 OpenWork 的「N new providers available」提示)刻意不挂载:
        MobileWork 的模型由用户在 设置 → 模型 显式添加,添加完还弹一条英文 toast 让人
        「去选个模型」既冗余又出戏(且是未国际化的英文)。组件文件保留 —— session-route /
        settings-route 仍在用它导出的 openModelPickerEvent 与 pendingModelPickerProviderIdsKey。
      */}
      <DevProfilerOverlay />
      <ReactRenderWatchdogOverlay />
    </>
  );
}

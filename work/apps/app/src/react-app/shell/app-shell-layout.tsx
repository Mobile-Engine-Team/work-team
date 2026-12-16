/** @jsxImportSource react */
import { startTransition, useEffect, useState, type CSSProperties, type ReactNode } from "react";

import { isDesktopRuntime } from "@/app/utils";
import { SidebarInset, SidebarProvider } from "@/components/ui/sidebar";
import { cn } from "@/lib/utils";
import { BRAND_HOME_BG_SRC } from "./brand";
import { useShellConfig } from "./shell-config";
import { useUiStateStore } from "./ui-state-store";
import { resolveSidebarPresentation, resolveSidebarViewportMode } from "./sidebar-responsive";

function readViewport() {
  return {
    width: window.innerWidth,
    height: window.innerHeight,
  };
}

/**
 * SidebarProvider must wrap both AppSidebar and the main pane (SidebarInset).
 * Nesting the provider only around the sidebar leaves `w-full` on the wrapper
 * and collapses the content column to zero width.
 */
export function AppShellLayout({ sidebar, children }: { sidebar: ReactNode; children: ReactNode }) {
  const { config: shellConfig } = useShellConfig();
  const sidebarOpen = useUiStateStore((state) => state.sidebarOpen);
  const sidebarOverlayOpen = useUiStateStore((state) => state.sidebarOverlayOpen);
  const setSidebarOpen = useUiStateStore((state) => state.setSidebarOpen);
  const toggleSidebar = useUiStateStore((state) => state.toggleSidebar);
  const setSidebarConstraintMode = useUiStateStore((state) => state.setSidebarConstraintMode);
  const setSidebarOverlayOpen = useUiStateStore((state) => state.setSidebarOverlayOpen);
  // 会话画布（首页 new-task 与进行中会话）。激活时 shell 铺 --mw-home-page，
  // 白面板左上圆角弧外与侧栏同色连片。
  const homeSurfaceActive = useUiStateStore((state) => state.homeSurfaceActive);
  // 新手指引可见时强制停靠展开，缩窗不收起左栏。
  const homeGuideActive = useUiStateStore((state) => state.homeGuideActive);
  const desktop = isDesktopRuntime();
  const [viewportMode, setViewportMode] = useState(() => {
    const viewport = readViewport();
    return resolveSidebarViewportMode({
      ...viewport,
      desktop,
      previouslyConstrained: false,
    });
  });
  const sidebarPresentation = resolveSidebarPresentation({
    viewportMode,
    sidebarOpen,
    forceDockedOpen: homeGuideActive,
  });

  useEffect(() => {
    const update = () => {
      const viewport = readViewport();
      setViewportMode((current) => resolveSidebarViewportMode({
        ...viewport,
        desktop,
        previouslyConstrained: current.constrained,
      }));
    };
    window.addEventListener("resize", update);
    return () => window.removeEventListener("resize", update);
  }, [desktop]);

  useEffect(() => {
    setSidebarConstraintMode({
      forceCollapsed: sidebarPresentation.forceCollapsed,
      overlayMode: sidebarPresentation.overlayMode,
    });
  }, [
    setSidebarConstraintMode,
    sidebarPresentation.forceCollapsed,
    sidebarPresentation.overlayMode,
  ]);

  useEffect(() => () => {
    setSidebarConstraintMode({ forceCollapsed: false, overlayMode: false });
  }, [setSidebarConstraintMode]);

  const sidebarProviderStyle: CSSProperties & Record<"--sidebar-width", string> = {
    "--sidebar-width": "var(--mw-sidebar-width)",
  };

  return (
    <SidebarProvider
      open={sidebarPresentation.open}
      onOpenChange={(open) => {
        // Defer non-urgent subscribers (collapsed chrome) so the 200ms width
        // animation stays on the main thread without competing React work.
        startTransition(() => setSidebarOpen(open));
      }}
      overlayMode={sidebarPresentation.overlayMode}
      overlayOpen={sidebarOverlayOpen}
      onOverlayOpenChange={setSidebarOverlayOpen}
      onToggleSidebar={toggleSidebar}
      sidebarWidth="var(--mw-sidebar-width)"
      toggleDisabled={homeGuideActive}
      className={cn(
        // 用 h-full 填满 #root 内容盒。Windows #root 有 titlebar padding-top 时，
        // h-screen(100vh) 会再高出 32px，被 #root overflow:hidden 裁掉底栏/卡片 padding。
        "relative flex h-full w-full overflow-hidden",
        homeSurfaceActive ? "mw-home-active bg-transparent" : "bg-dls-app-bg mac:bg-transparent",
        !shellConfig.sidebar && "**:data-[slot=sidebar-container]:hidden **:data-[slot=sidebar-gap]:hidden",
      )}
      style={sidebarProviderStyle}
    >
      {homeSurfaceActive ? (
        <div
          aria-hidden
          className="pointer-events-none absolute inset-0 z-0 mw-home-bg bg-cover bg-center bg-no-repeat"
          style={{ backgroundColor: "var(--mw-home-canvas)", backgroundImage: `url(${BRAND_HOME_BG_SRC})` }}
        />
      ) : null}
      {sidebar}
      <SidebarInset
        className={cn(
          "min-h-0 min-w-0 flex-1 overflow-hidden",
          // 首页页面底色（与侧栏同色）铺满内容区：白面板左上圆角弧外的角垫
          // 露此色、与侧栏连片；其余页面维持原有 app 底。
          homeSurfaceActive ? "bg-[var(--mw-home-page)] mac:bg-[var(--mw-home-page)]" : "bg-dls-app-bg mac:bg-background/80",
        )}
      >
        {children}
      </SidebarInset>
    </SidebarProvider>
  );
}

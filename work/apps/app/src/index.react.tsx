/** @jsxImportSource react */
import * as React from "react";
import ReactDOM from "react-dom/client";
import { QueryClientProvider } from "@tanstack/react-query";
import { BrowserRouter, HashRouter } from "react-router-dom";

import { TooltipProvider } from "@/components/ui/tooltip";
import { cleanupLegacyDenLocalStorage } from "./app/lib/legacy-den-cleanup";
import { getOpenWorkDeployment } from "./app/lib/openwork-deployment";
import { bootstrapTheme } from "./app/theme";
import { isDesktopRuntime } from "./app/utils";
import { initLocale } from "./i18n";
import { getReactQueryClient } from "./react-app/infra/query-client";
import { bootstrapFontSizePreference } from "./react-app/shell/font-size";
import {
  createDefaultPlatform,
  PlatformProvider,
} from "./react-app/kernel/platform";
import { AppProviders } from "./react-app/shell/providers";
import { AppRoot } from "./react-app/shell/app-root";
import { IssueFeedbackHost } from "./react-app/domains/settings/mobilework/components/issue-feedback-host";
import "./app/index.css";

performance.mark("mw-entry-start");
bootstrapTheme();
bootstrapFontSizePreference();
initLocale();
cleanupLegacyDenLocalStorage();

const root = document.getElementById("root");

if (!root) {
  throw new Error("Root element not found");
}

root.dataset.openworkDeployment = getOpenWorkDeployment();

const platform = createDefaultPlatform();
const queryClient = getReactQueryClient();
const Router = isDesktopRuntime() ? HashRouter : BrowserRouter;

performance.mark("mw-entry-ready");
performance.measure("mw-entry-bootstrap", "mw-entry-start", "mw-entry-ready");

ReactDOM.createRoot(root).render(
  <React.StrictMode>
    <QueryClientProvider client={queryClient}>
      <TooltipProvider>
        <PlatformProvider value={platform}>
          <AppProviders>
            <Router>
              <AppRoot />
              {/* 全局一键上报弹窗宿主：各模块异常提示（toast/错误卡）经 openIssueFeedbackReport 触发 */}
              <IssueFeedbackHost />
            </Router>
          </AppProviders>
        </PlatformProvider>
      </TooltipProvider>
    </QueryClientProvider>
  </React.StrictMode>,
);

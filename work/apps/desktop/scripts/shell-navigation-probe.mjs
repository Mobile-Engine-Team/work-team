// 隔离的 Electron 导航实验：不加载业务页面、不连接 prod、不操作 dev 的子进程。
// 用法（仓库根）：pnpm --filter @mobilework/desktop exec electron
// ./scripts/shell-navigation-probe.mjs <normal|network-before-response|network-after-load|reload> [--without-trace]
import { app, BrowserWindow } from "electron";
import { createServer } from "node:http";
import { mkdirSync, mkdtempSync, appendFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { createShellDiagnostics } from "../electron/shell-diagnostics.mjs";
import { createShellRecovery } from "../electron/security/shell-recovery.mjs";
import { createDevelopmentShellDocumentPolicy } from "../electron/security/shell-document-policy.mjs";

const mode = process.argv[2];
if (!["normal", "network-before-response", "network-after-load", "reload"].includes(mode)
    || process.argv.slice(3).some((arg) => arg !== "--without-trace")) {
  console.error("需要指定实验场景：normal、network-before-response、network-after-load 或 reload；可选 --without-trace。");
  app.exit(2);
} else {
  const outputRoot = fileURLToPath(new URL("../../../outputs/shell-navigation-probe/", import.meta.url));
  mkdirSync(outputRoot, { recursive: true });
  const output = mkdtempSync(join(outputRoot, `${mode}-`));
  const profile = join(output, "profile");
  mkdirSync(profile);
  app.setPath("userData", profile);
  app.on("window-all-closed", () => {});
  let win = null;
  const eventsPath = join(output, "events.ndjson");
  const log = (scope, level, data) => appendFileSync(eventsPath, JSON.stringify({ scope, level, data }) + "\n");
  const diagnostics = process.argv.includes("--without-trace")
    ? { observeWindow() {}, loadURL: (window, url) => window.webContents.loadURL(url) }
    : createShellDiagnostics({ app, fileLog: { log }, getMainWindow: () => win });
  console.log(`实验输出：${output}`);
  const deadline = setTimeout(() => {
    console.error("隔离实验超时，终止本实验进程。");
    process.kill(process.pid, "SIGKILL");
  }, 40_000);
  app.whenReady().then(async () => {
    let seen;
    const requestSeen = new Promise((resolve) => { seen = resolve; });
    let requests = 0;
    const server = createServer(async (_req, res) => {
      const request = ++requests;
      seen();
      if (request === 1) await delay(250);
      log("fixture", "info", { event: "response-sent", request, destroyed: res.destroyed, at: new Date().toISOString() });
      res.writeHead(200, { "Content-Type": "text/html" });
      res.end("<!doctype html><title>导航实验</title><p>页面已加载</p>");
    });
    let exitCode = 0;
    try {
      await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
      const address = server.address();
      if (!address || typeof address === "string") throw new Error("实验 HTTP 端口不可用");
      const url = `http://127.0.0.1:${address.port}/`;
      win = new BrowserWindow({ show: false, webPreferences: { backgroundThrottling: false } });
      diagnostics.observeWindow(win);
      const recovery = createShellRecovery({
        getMainWindow: () => win, fileLog: { log }, appName: "MobileWork",
        shellDocumentUrl: url, shellDocumentPolicy: createDevelopmentShellDocumentPolicy(url),
        getShellQuitState: () => ({ isQuitting: false, shutdownDocumentUrl: null }),
        setQuitting: () => {}, createBrowserTab: () => {}, openUserInitiatedExternalLink: () => {},
        hideEmbeddedBrowserSurfaces: () => {},
        loadShellDocument: (window, source) => diagnostics.loadURL(window, url, source),
      });
      recovery.installMainWindowRequestGuard(win);
      recovery.installMainWindowNavigationGuards(win);
      app.on("child-process-gone", (_event, details) => recovery.handleChildProcessGone(details));
      let result = "pending";
      const loaded = recovery.loadInitialDocument(win).then((ok) => {
        result = ok ? "resolved" : "closed";
      });
      await requestSeen;
      let killedPid = null;
      if (mode.startsWith("network-")) {
        if (mode === "network-after-load") await loaded;
        // 只选该实验 Electron 自己报告的 Network Service，绝不按名称扫描系统进程。
        const child = app.getAppMetrics().find((item) => item.serviceName === "network.mojom.NetworkService");
        if (!child) throw new Error("实验进程未报告自己的 Network Service");
        killedPid = child.pid;
        process.kill(killedPid, "SIGKILL");
      } else if (mode === "reload") {
        win.webContents.reload();
      }
      await Promise.race([loaded.then(() => delay(1000)), delay(30_000)]);
      let subsequentRequest = null;
      if (mode === "network-after-load" && result === "resolved") {
        subsequentRequest = await win.webContents.executeJavaScript(`fetch(${JSON.stringify(url)}).then(r => r.status)`);
      }
      const summary = { mode, subsequentRequest, trace: !process.argv.includes("--without-trace"), result, killedPid,
        requests, documentPresent: Boolean(win.webContents.getURL()), loading: win.webContents.isLoadingMainFrame() };
      writeFileSync(join(output, "summary.json"), JSON.stringify(summary, null, 2));
      console.log(JSON.stringify(summary));
      if (result !== "resolved" || !summary.documentPresent || summary.loading || (mode === "network-after-load" && subsequentRequest !== 200)) exitCode = 1;
      win.destroy();
      await loaded;
    } catch (error) {
      exitCode = 1;
      console.error(error);
    } finally {
      if (win && !win.isDestroyed()) win.destroy();
      server.closeAllConnections();
      await new Promise((resolve) => server.close(resolve));
      clearTimeout(deadline);
      app.exit(exitCode);
    }
  });
}

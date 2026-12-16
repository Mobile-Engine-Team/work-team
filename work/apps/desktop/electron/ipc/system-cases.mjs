import { mkdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { app, clipboard, dialog, net as electronNet, screen, shell } from "electron";
import { checkInternetNetwork, resolvePortalBaseUrl } from "../mobilework/network-check.mjs";
import { readEngineOtelLog, managedEngineLogDir } from "../mobilework/engine-otel-log.mjs";
import { getRecentModelProxyStreamOutcomes } from "../mobilework/model-proxy.mjs";
import { runtimeEndpoints, portalDomainNameBase } from "../mobilework/endpoints.mjs";
import { presetModelDefaultRef as mwPresetModelDefaultRef } from "../mobilework/store.mjs";
import {
  ensureGuideSidebarOpenContentWidth,
  ensureRightPanelOpenContentWidth,
  ensureSidebarDockedContentWidth,
  restoreRightPanelClosedContentWidth,
} from "../window-content-size.mjs";
import { NOT_HANDLED } from "./not-handled.mjs";
import { DESKTOP_PATH_ACTION } from "../security/desktop-capability-policy.mjs";
import { activeAccountWorkspaceDir } from "../account-scoped-env.mjs";
import { resolveDialogDefaultDir } from "../system-desktop-dir.mjs";

// dev 重定向 HOME 后，Windows 个别 shell 路径解析会直接抛（实测
// getPath("desktop"/"documents"/"downloads")）；home 也要按可失败处理，
// 不能让一次解析异常炸掉整个 IPC case。
function currentHomeDir() {
  try {
    return app.getPath("home");
  } catch {
    return null;
  }
}

// 系统 / 网络 / 窗口 / 文件对话框 / 杂项簇 case,从 main.mjs 的
// handleDesktopInvoke 整块拆出(零行为变化的纯代码搬运)。
// 与 main.mjs 模块状态耦合处做了最小改写(行为等价):
//   - windowClosePref 读取 → getWindowClosePref()(状态仍归 main 所有)
//   - activeSessionCount 写入 → setActiveSessionCount()(注入 setter 返回存入值)
//   - 开机启动 get/set → 注入的 login-item 控制器(平台逻辑不进本簇)
export function createSystemCases({
  ensureOfficeNetworkCheck,
  readBuildInfo,
  isPresetModelEnabled,
  saveWindowClosePref,
  ensureTray,
  activeWindowFromEvent,
  applyNativeTheme,
  setApplicationMenuVisible,
  getWindowClosePref,
  setActiveSessionCount,
  desktopPaths,
  workspaceStatePath,
  getLoginItemSettings,
  setLoginItemSettings,
  // 安全整改 #60：主进程侧路径 / 出网能力收敛（见 security/desktop-capability-policy.mjs）。
  pathAccess = null,
  saveFileGrants = null,
  fetchOriginPolicy = null,
  securityLog = null,
  setBrowserUiZoomFactor = null,
  setMinimumContentWidth = null,
  setMinimumContentHeight = null,
  setGuideSidebarWidthMinimum = null,
}) {
  const logSecurity = (level, message) => {
    if (typeof securityLog === "function") securityLog(level, message);
    else console.warn(message);
  };

  /** 路径授权：依赖缺失时 fail-closed（生产链路始终注入）。 */
  async function authorizePath(action, targetPath) {
    if (!pathAccess || typeof pathAccess.authorize !== "function") {
      return { ok: false, reason: "policy_unavailable" };
    }
    return pathAccess.authorize({ action, targetPath });
  }

  function deniedPathMessage(result) {
    if (result.reason === "user_denied") return "操作已取消：未允许访问该本机路径。";
    return "该本机路径已被安全策略拒绝。";
  }

  return async function handleSystemCases(event, command, args) {
    switch (command) {
      case "officeNetworkCheck":
        return ensureOfficeNetworkCheck();
      case "internetNetworkCheck":
        return checkInternetNetwork({
          systemOnline: electronNet.isOnline(),
          request: (url, options) => electronNet.fetch(url, options),
        });
      // 渲染层归因「网关掐流 vs 普通网络故障」的只读查询：返回 model-proxy 近期
      // 转发言流结局（含 reason=idle-timeout）。旧版主进程无此 case，渲染层 fail-open。
      case "modelProxyStreamOutcomes":
        return { outcomes: getRecentModelProxyStreamOutcomes() };
      case "portalBaseUrl":
        return resolvePortalBaseUrl();
      // 服务条款 / 隐私政策挂在独立域名（`MOBILEWORK_DOMAIN_NAME`），与
      // `portalBaseUrl`（CMCC_BASE → OIDC_BASE_URL 的内网网关 origin）不同源。
      // 主进程未配置时返回 null，渲染层据此禁用协议页外链。
      case "portalBaseDomainName":
        return portalDomainNameBase();
      // 渲染进程读不到 env 文件，凡是要拼内网地址的地方都从这里取（门户外链 / 模型
      // 网关 / 资产平台）。未配置的项为 null，渲染层据此禁用对应入口。
      case "runtimeEndpoints":
        return runtimeEndpoints();
      case "engineOtelLog":
        // 设置 → 软件配置 → 调试日志「otel」分类的数据源：读最新引擎日志文件中
        // openwork-otel / opencode-plugin-otel 两个 service 的条目（遥测上报状态）。
        return readEngineOtelLog({ logRoot: process.env.MOBILE_CODER_LOG_ROOT?.trim() || managedEngineLogDir(path.join(desktopPaths.userDataDir, "logs")) });
      case "appBuildInfo": {
        // Prefer the stamped build-info.json (packaged builds); fall back to env
        // vars for un-stamped dev runs so the field is never silently empty.
        const stamped = await readBuildInfo();
        return {
          version: stamped?.version ?? app.getVersion(),
          productVersion: stamped?.productVersion ?? null,
          gitSha: stamped?.gitSha ?? process.env.MOBILEWORK_GIT_SHA ?? null,
          buildEpoch: stamped?.buildEpoch ?? process.env.MOBILEWORK_BUILD_EPOCH ?? null,
          buildId: stamped?.buildId ?? null,
          tagName: stamped?.tagName ?? null,
          dirty: stamped?.dirty ?? null,
          openworkDevMode: process.env.MOBILEWORK_DEV_MODE === "1",
          os: stamped?.os ?? process.platform,
          arch: stamped?.arch ?? process.arch,
        };
      }
      case "presetModel": {
        // 渲染层首启用:是否预置了模型 + 其默认引用。仅 enabled 时给 defaultModel,
        // 渲染层据此在 localStorage 默认模型未设时写入(见 kernel/model-config)。
        const enabled = isPresetModelEnabled();
        return { enabled, defaultModel: enabled ? mwPresetModelDefaultRef() : null };
      }
      case "getUiControlBridgeInfo":
        try {
          const raw = await readFile(path.join(app.getPath("userData"), "openwork-ui-control.json"), "utf8");
          return JSON.parse(raw);
        } catch {
          return null;
        }
      case "getOpenworkUiMcpCommand": {
        if (process.env.MOBILEWORK_DEV_MODE === "1") {
          return ["node", path.resolve(__dirname, "../../../..", "packages/openwork-ui-mcp/index.mjs")];
        }
        return ["npx", "-y", "openwork-ui-mcp"];
      }
      case "getLoginItemSettings":
        return getLoginItemSettings();
      case "setLoginItemSettings":
        return setLoginItemSettings(args[0] === true);
      case "getWindowClosePref": {
        return { closeBehavior: getWindowClosePref() };
      }
      case "setWindowClosePref": {
        saveWindowClosePref(args[0] === "quit" ? "quit" : "minimize");
        // 切到「直接退出」后确保托盘按需存在/清理:minimize 才需要托盘。
        if (getWindowClosePref() === "minimize") ensureTray();
        return { closeBehavior: getWindowClosePref() };
      }
      case "windowChrome": {
        const win = activeWindowFromEvent(event);
        if (!win || win.isDestroyed()) return { maximized: false };
        const action = args[0];
        if (action === "minimize") win.minimize();
        else if (action === "toggleMaximize") {
          if (win.isMaximized()) win.unmaximize();
          else win.maximize();
        } else if (action === "close") {
          // 走窗口 close 事件：按关闭偏好最小化到托盘或退出，不直接销毁。
          win.close();
          return { maximized: false };
        }
        return { maximized: win.isMaximized() === true };
      }
      case "setRightPanelOpenMinimum": {
        if (typeof setMinimumContentWidth !== "function") return { width: null };
        const input = args[0];
        // 渲染层传 { rightPanelOpen, sidebarOpen }；旧调用仍传 boolean。
        if (input && typeof input === "object") {
          return setMinimumContentWidth({
            rightPanelOpen: input.rightPanelOpen === true,
            sidebarOpen: input.sidebarOpen === true,
          });
        }
        return setMinimumContentWidth(input === true);
      }
      case "setGuideMinimumContentHeight": {
        if (typeof setMinimumContentHeight !== "function") return { height: null };
        const input = args[0];
        if (input == null || input === false) return setMinimumContentHeight(null);
        return setMinimumContentHeight(input);
      }
      case "setGuideSidebarWidthMinimum": {
        if (typeof setGuideSidebarWidthMinimum !== "function") return { width: null };
        return setGuideSidebarWidthMinimum(args[0] === true);
      }
      case "setActiveSessionCount": {
        const next = Number(args[0]);
        const activeSessionCount = setActiveSessionCount(Number.isFinite(next) ? Math.max(0, Math.floor(next)) : 0);
        return { activeSessionCount };
      }
      case "pickDirectory": {
        const options = args[0] ?? {};
        /** @type {import("electron").OpenDialogOptions["properties"]} */
        const properties = options.multiple
          ? ["openDirectory", "createDirectory", "multiSelections"]
          : ["openDirectory", "createDirectory"];
        // Linux/GTK: without an initial path the SELECT_FOLDER chooser treats the
        // state as "no filename" and keeps the Open button insensitive — inside an
        // empty folder (nothing to click-highlight) it stays gray forever, which is
        // exactly the "无法选中文件夹" users hit on Kylin arm64. Seeding
        // defaultPath keeps the button enabled from the moment the dialog opens,
        // through navigation; clicking Open then returns the current folder.
        // Verified on Kylin V10 SP1 aarch64 / GTK 3.24.23-kylin / Electron 35.7.5.
        //
        // 种子路径逐个做存在性校验（调用方指定 > 进程 home > 重定向前系统真实
        // home）：Windows dev 重定向 USERPROFILE 后，shell 对话框的「上次访问位
        // 置」会展开到虚拟 home 下不存在的 Desktop，报「位置不可用」。给确定存
        // 在的初始目录，用户首次选中后对话框记忆自愈。
        // 见 docs/fix-records/2026-10-17-windows-dev-home-folder-dialog.md。
        const result = await dialog.showOpenDialog(activeWindowFromEvent(event), {
          title: options.title,
          defaultPath: resolveDialogDefaultDir(options.defaultPath, {
            homeDir: currentHomeDir(),
            systemHomeDir: desktopPaths.systemHomeDir,
          }),
          properties,
        });
        if (result.canceled) return null;
        // 系统对话框选择即用户授权：登记本会话可打开/显示的路径（与 saveFile 同口径）。
        pathAccess?.rememberUserSelectedPaths?.(result.filePaths);
        return options.multiple ? result.filePaths : (result.filePaths[0] ?? null);
      }
      case "pickFile": {
        const options = args[0] ?? {};
        /** @type {import("electron").OpenDialogOptions["properties"]} */
        const properties = options.multiple ? ["openFile", "multiSelections"] : ["openFile"];
        const result = await dialog.showOpenDialog(activeWindowFromEvent(event), {
          title: options.title,
          defaultPath: options.defaultPath,
          filters: options.filters,
          properties,
        });
        if (result.canceled) return null;
        pathAccess?.rememberUserSelectedPaths?.(result.filePaths);
        return options.multiple ? result.filePaths : (result.filePaths[0] ?? null);
      }
      case "saveFile": {
        const options = args[0] ?? {};
        const result = await dialog.showSaveDialog(activeWindowFromEvent(event), {
          title: options.title,
          defaultPath: options.defaultPath,
          filters: options.filters,
        });
        if (result.canceled || !result.filePath) return null;
        // 「另存为」是主进程签发的一次性写入凭据：渲染层随后只能写这一条路径。
        const granted = saveFileGrants?.grant?.(result.filePath) ?? null;
        if (!granted) {
          logSecurity("warn", "[security] saveFile 结果无法登记为写入凭据，已按失败处理");
          return null;
        }
        return result.filePath;
      }
      case "saveFileBytes": {
        // 「另存为」落盘：路径来自 saveFile 对话框（用户自选），字节经 IPC
        // structured clone 直传。接受 ArrayBuffer 与任意 TypedArray 视图，
        // 拒绝字符串以免意外写入文本。reason 携带诊断后缀（收到的实际类型 /
        // OS 错误码与消息），渲染层原样透出，便于失败时自报原因。
        const targetPath = String(args[0] ?? "").trim();
        const bytes = args[1];
        const bytesOk = bytes instanceof ArrayBuffer || ArrayBuffer.isView(bytes);
        if (!targetPath || !bytesOk) {
          const receivedType = bytes == null ? "null" : (bytes.constructor?.name ?? typeof bytes);
          return { ok: false, reason: `invalid_input:${receivedType}` };
        }
        // 只接受刚刚由 saveFile 对话框签发的一次性路径；绕过对话框的任意写一律拒绝。
        if (!saveFileGrants?.consume?.(targetPath)) {
          logSecurity("warn", "[security] 拒绝未授权的 saveFileBytes 写入（未经另存为对话框签发）");
          return { ok: false, reason: "not_granted" };
        }
        try {
          // fs/promises 只接受 Buffer / 具体视图：ArrayBuffer 包一层，视图按其窗口取 Buffer。
          const payload = bytes instanceof ArrayBuffer
            ? Buffer.from(new Uint8Array(bytes))
            : Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
          await writeFile(targetPath, payload);
          return { ok: true };
        } catch (error) {
          const code = error && typeof error === "object" && "code" in error ? String(error.code) : "";
          if (code === "EACCES" || code === "EPERM" || code === "EROFS") {
            return { ok: false, reason: `permission_denied:${code}` };
          }
          const detail = error instanceof Error ? error.message : String(error);
          return { ok: false, reason: `write_failed:${code || "unknown"}:${detail.slice(0, 200)}` };
        }
      }
      case "clipboardHasContent": {
        // 输入框右键「粘贴」可用态探测：Electron 渲染进程的 navigator.clipboard
        // 读不到图片与文件，改由主进程按剪贴板格式判断是否有内容。部分平台
        // Explorer 复制文件不进 availableFormats，显式探测文件格式兜底。
        const formats = clipboard.availableFormats();
        if (formats.length > 0) return true;
        return clipboard.has("FileNameW") || clipboard.has("public.file-url");
      }
      case "webContentsPaste": {
        // 右键粘贴：向调用方渲染进程派发原生粘贴（等同 Ctrl+V，文本 / 图片 /
        // 文件 / 富文本全类型走既有 paste 管线）。渲染层调用前已把焦点还原到
        // 目标编辑元素；无聚焦可编辑元素时空操作。
        event.sender.paste();
        return undefined;
      }
      case "resetOpenworkState": {
        await rm(workspaceStatePath(), { force: true });
        return undefined;
      }
      case "resetOpencodeCache":
        return { removed: [], missing: [], errors: [] };
      case "setWindowDecorations":
        return undefined;
      case "__openPath": {
        const target = String(args[0] ?? "").trim();
        if (!target) return "Path is required.";
        const authorized = await authorizePath(DESKTOP_PATH_ACTION.OPEN_PATH, target);
        if (!authorized.ok) return deniedPathMessage(authorized);
        return shell.openPath(authorized.path);
      }
      case "__openDirectory": {
        const target = String(args[0] ?? "").trim();
        if (!target) return { ok: false, reason: "create_failed" };
        const authorized = await authorizePath(DESKTOP_PATH_ACTION.OPEN_DIRECTORY, target);
        if (!authorized.ok) return { ok: false, reason: "permission_denied" };
        try {
          await mkdir(authorized.path, { recursive: true });
          const targetStat = await stat(authorized.path);
          if (!targetStat.isDirectory()) return { ok: false, reason: "path_is_file" };
        } catch (error) {
          const code = error && typeof error === "object" && "code" in error ? String(error.code) : "";
          if (code === "EACCES" || code === "EPERM" || code === "EROFS") {
            return { ok: false, reason: "permission_denied" };
          }
          if (code === "EEXIST" || code === "ENOTDIR") {
            return { ok: false, reason: "path_is_file" };
          }
          return { ok: false, reason: "create_failed" };
        }
        try {
          const errorMessage = await shell.openPath(authorized.path);
          return errorMessage ? { ok: false, reason: "open_failed" } : { ok: true };
        } catch {
          return { ok: false, reason: "open_failed" };
        }
      }
      case "__pathExists": {
        // 只回答「授权通过后的路径是否存在」；用于侧栏「打开文件夹」置灰等，不创建、不打开。
        const target = String(args[0] ?? "").trim();
        if (!target) return false;
        const authorized = await authorizePath(DESKTOP_PATH_ACTION.REVEAL_ITEM, target);
        if (!authorized.ok) return false;
        try {
          await stat(authorized.path);
          return true;
        } catch {
          return false;
        }
      }
      case "__revealItemInDir": {
        const target = String(args[0] ?? "").trim();
        if (!target) return false;
        const authorized = await authorizePath(DESKTOP_PATH_ACTION.REVEAL_ITEM, target);
        // 「在文件夹中显示」：拒绝或不存在时都不打开。
        // Electron showItemInFolder 对缺失路径会回落到父目录（常见即工作区根），必须先 stat。
        if (!authorized.ok) return false;
        try {
          await stat(authorized.path);
        } catch {
          return false;
        }
        shell.showItemInFolder(authorized.path);
        return true;
      }
      case "__fetch": {
        const url = String(args[0] ?? "").trim();
        const init = args[1] ?? {};
        if (!url) throw new Error("URL is required.");
        // 主进程代发请求只允许 loopback / 端点派生 origin / 已登记远程工作区等显式登记项；
        // 否则渲染层内被注入的脚本可借主进程网络栈外传数据、探测内网（#60）。
        if (!fetchOriginPolicy || typeof fetchOriginPolicy.check !== "function") {
          throw new Error("网络请求能力未就绪（安全策略缺失）");
        }
        const originCheck = await fetchOriginPolicy.check(url);
        if (!originCheck.ok) {
          logSecurity("warn", `[security] 拒绝 __fetch reason=${originCheck.reason} origin=${originCheck.origin ?? "(invalid)"}`);
          throw new Error("该网络请求地址未被允许（安全策略）");
        }
        const timeoutMs = Number(init.timeoutMs);
        const response = await fetch(url, {
          method: typeof init.method === "string" ? init.method : undefined,
          headers: init.headers && typeof init.headers === "object" ? init.headers : undefined,
          body: typeof init.body === "string" ? init.body : undefined,
          signal: Number.isFinite(timeoutMs) && timeoutMs > 0 ? AbortSignal.timeout(timeoutMs) : undefined,
        });
        return {
          status: response.status,
          statusText: response.statusText,
          headers: Array.from(response.headers.entries()),
          body: await response.text(),
        };
      }
      case "__homeDir":
        return desktopPaths.systemHomeDir;
      case "__pathRoots":
        return {
          homeDir: desktopPaths.systemHomeDir,
          dataDirName: desktopPaths.persistent.dataDirName,
          dataRootDir: desktopPaths.persistent.rootDir,
          defaultWorkspaceDir: activeAccountWorkspaceDir() ?? "",
          defaultWorkspaceName: desktopPaths.persistent.defaultWorkspaceName,
        };
      case "__joinPath":
        return path.join(...args.map((value) => String(value ?? "")));
      case "__setZoomFactor": {
        const factor = Number(args[0]);
        const window = activeWindowFromEvent(event);
        if (!window || !Number.isFinite(factor) || factor <= 0) {
          return false;
        }
        window.webContents.setZoomFactor(factor);
        setBrowserUiZoomFactor?.(factor);
        return true;
      }
      case "__setNativeTheme":
        return applyNativeTheme(String(args[0]));
      case "__setApplicationMenuVisible":
        return setApplicationMenuVisible(args[0]);
      case "__ensureSidebarDockedContentWidth": {
        const window = activeWindowFromEvent(event);
        const workArea = window
          ? screen.getDisplayMatching(window.getBounds()).workArea
          : undefined;
        return ensureSidebarDockedContentWidth(window, workArea);
      }
      case "__ensureGuideSidebarOpenContentWidth": {
        const window = activeWindowFromEvent(event);
        const workArea = window
          ? screen.getDisplayMatching(window.getBounds()).workArea
          : undefined;
        return ensureGuideSidebarOpenContentWidth(window, workArea);
      }
      case "__ensureRightPanelOpenContentWidth": {
        const window = activeWindowFromEvent(event);
        const workArea = window
          ? screen.getDisplayMatching(window.getBounds()).workArea
          : undefined;
        return ensureRightPanelOpenContentWidth(window, workArea, args[0]);
      }
      case "__restoreRightPanelClosedContentWidth":
        return restoreRightPanelClosedContentWidth(activeWindowFromEvent(event));
      default:
        return NOT_HANDLED;
    }
  };
}

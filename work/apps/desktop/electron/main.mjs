import { createBeforeQuitHandler } from "./quit-orchestrator.mjs";
import { resolveRuntimeAppIdentity } from "./runtime-app-identity.mjs";
import { retainsExistingRuntime } from "./runtime-retained-error.mjs";
import appIdentity from "./app-identity.cjs";
import { readBuildEnvSync } from "./mobilework/build-info.mjs";
import { randomBytes } from "node:crypto";
import { execFileSync } from "node:child_process";
import { createServer } from "node:http";
import { existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import {
  cp,
  mkdir,
  open,
  readFile,
  rename,
  rm,
  writeFile,
} from "node:fs/promises";
import { createRequire, enableCompileCache } from "node:module";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { app, BrowserWindow, Menu, Tray, crashReporter, dialog, ipcMain, nativeImage, nativeTheme, protocol, screen, session, shell, systemPreferences } from "electron";
import { createBrowserAutomationGateway } from "./browser-automation-gateway.mjs";
import { localizeApplicationMenu } from "./application-menu-locale.mjs";
import { isAllowedExternalUrl } from "./browser-links.mjs";
import { createBrowserPanel } from "./browser-panel.mjs";
import { initSharedFileLog } from "./file-log.mjs";
import { initMafFileLog } from "./mobilework/maf-log.mjs";
import { initMafSessionDegrade, stopMafSessionDegrade } from "./mobilework/maf-session-degrade.mjs";
import { initModelTraceRegistry } from "./mobilework/model-trace-registry.mjs";
import { initEngineTraceRegistry } from "./mobilework/engine-trace-registry.mjs";
import { configureFakeMediaForTests, installMediaPermissionHandlers } from "./media-permissions.mjs";
import { registerMigrationIpc } from "./migration.mjs";
import { registerMobileWorkIpc } from "./mobilework/ipc.mjs";
import { readNativeModelCatalog } from "./mobilework/native-model-catalog.mjs";
import { createDesktopPromptEnhancement } from "./mobilework/prompt-enhancement-desktop.mjs";
import { resolveSystemDesktopDir } from "./system-desktop-dir.mjs";
import { createExpertManagerControlHost } from "./mobilework/expert-manager-control-host.mjs";
import { logger } from "./mobilework/logger.mjs";
import { routeExpertManagerControl } from "./mobilework/expert-manager-control-router.mjs";
import { ensurePackagedResourceArchives, extractResourceArchives } from "./mobilework/resource-archives.mjs";
import { setComponentExtractionLogger, startComponentExtraction } from "./mobilework/components-extraction.mjs";
import * as mwOidc from "./mobilework/oidc.mjs";
import { cancelSimLogin as cancelSimLoginPoll } from "./mobilework/sim-login.mjs";
import { activeAccountRoot } from "./account-scoped-env.mjs";
import { createMafCredentials } from "./mobilework/maf-credentials.mjs";
import { MafConfigUnavailableError, setMafAccessTokenResolver, setMafConfigResolver, setMafModelsPath, setMafExecutionBoundary, revokeMafRequests, moderateFromRequest as moderateMafFromRequest } from "./mobilework/maf.mjs";
import { MAF_CONFIG_UNAVAILABLE_CODE, MAF_MODERATE_PATH, stripMafCloudEnv } from "@openwork/maf-shield/host-contract";
import { tagMobileWorkRuntimeError } from "@openwork/types/runtime-errors";
import { createSearchCredentials } from "./mobilework/search-credentials.mjs";
import { createCloudModelPolicies } from "./mobilework/cloud-model-policies.mjs";
import {
  clearModelPolicySessions,
  forgetModelPolicySession,
  resolveModelPolicyCapability,
  setModelPolicySession,
} from "./mobilework/model-policy-sessions.mjs";
import {
  accountWithSkillDigitalEmployeeDid as mwAccountWithSkillDigitalEmployeeDid,
  configureMobileworkStore,
  currentSession,
  currentIdentityGeneration,
  identitySnapshot,
  captureExecutionIdentity,
  assertExecutionIdentityCurrent,
  withIdentityFileGroup,
  drainIdentityFileGroups,
  subscribeIdentity,
  applySkillIdentityEnv,
  setBeforeIdentityChange,
  setAfterSessionCleared,
  listModels as mwListModels,
  vlBackendProxyEntry as mwVlBackendProxyEntry,
  saveOidcSession as mwSaveOidcSession,
  seedPresetModelFromEnv as mwSeedPresetModelFromEnv,
  syncBuiltinModelProjections as mwSyncBuiltinModelProjections,
  projectCanonicalModelsForBoot as mwProjectCanonicalModelsForBoot,
  refreshOfficialModels as mwRefreshOfficialModels,
  setOfficialModelAuthResolver as mwSetOfficialModelAuthResolver,
} from "./mobilework/store.mjs";
import {
  startModelProxy,
  stopModelProxy,
  hydrateFromStore,
  setGatewayTokenResolver,
  setModelProxyExecutionBoundary,
  revokeModelProxyRequests,
  setAutoRouterAllowedModelsResolver,
  upsertProxyProvider,
} from "./mobilework/model-proxy.mjs";
import {
  startVlBackendCredentialSync,
  stopVlBackendCredentialSync,
  runVlBackendCredentialRoundNow,
} from "./mobilework/vl-backend-credentials.mjs";
import { startMcpProxy, stopMcpProxy } from "./mobilework/mcp-proxy.mjs";
import { resetLingxiForIdentityChange, shutdownLingxi } from "./mobilework/lingxi-kb.mjs";
import {
  absorbLegacyWorkspaceMcp,
  setMcpServersRegistryPath,
  setMcpServersWorkspaceListProvider,
  syncMcpServersToWorkspaces,
} from "./mobilework/mcp-servers.mjs";
import { checkSecureStorage, logVaultStatus, warmupVaultKey } from "./mobilework/secret-vault.mjs";
import { registerSeedanceIpc, abortSeedanceForIdentityChange } from "./mobilework/seedance.mjs";
import { checkOfficeNetwork } from "./mobilework/network-check.mjs";
import { reconcileExpertStore } from "./mobilework/expert-reconcile.mjs";
import { cleanupExpertWorkspaceLegacy } from "./mobilework/expert-legacy-cleanup.mjs";
import { bootstrapKnowledgeDirs } from "./mobilework/knowledge-bootstrap.mjs";
import { createDesktopPathContext, desktopPathHostEnv } from "./desktop-path-context.mjs";
import {
  createLoginItemController,
  shouldStartHidden,
} from "./login-item.mjs";
import { readBuildIdSync, readProductVersionSync } from "./mobilework/build-info.mjs";
import { detectUpgradedBuild } from "./mobilework/upgrade-restart.mjs";
import {
  createRuntimeManager,
  listRegisteredLocalWorkspacePaths,
  prefetchEmbeddedServerModule,
  readServerWorkspaceEntries,
  resolveOpenworkServerConfigPath,
} from "./runtime.mjs";
import { createLibreofficeComponentService } from "./mobilework/component-service.mjs";
import { isComponentMockEnabled, provisionComponentMock } from "./mobilework/component-provision-mock.mjs";
import {
  createUpdateCoordinator,
  DEFAULT_CHECK_TIMEOUT_MS,
} from "./update/coordinator.mjs";
import {
  createUpdateAutoCheckTimer,
  resolveAutoCheckIntervalMs,
} from "./update/auto-check-timer.mjs";
import { makeStateEmitter, registerUpdateIpc } from "./update/ipc.mjs";
import { registerInstallerLaunch } from "./update/installer-launch.mjs";
import { revealPackageInFolder } from "./update/reveal-package.mjs";
import { buildUpdateRequest, resolveUpdateIdentity } from "./update/identity.mjs";
import { checkForceUpdate } from "./update/force-update-check.mjs";
import { resolveUpdateRecoveryPaths } from "./update/recovery-paths.mjs";
import { collectOsVersion } from "./update/os-info.mjs";
import { getOrCreateDeviceId } from "./update/device-id.mjs";
import { createAuthorizedFetch } from "./update/auth-fetch.mjs";
import { configureOtelRuntime, emitEgressEvent, shutdownOtel } from "./mobilework/otel.mjs";
import {
  cloudConfigResolveUrl,
  cloudWebOrigin,
  gatewayOrigin,
  originOf,
  portalBaseUrl,
  preloginUpdateCheckUrl,
  readRuntimeEnv,
  updateApiBaseUrl,
  updateDownloadHosts,
} from "./mobilework/endpoints.mjs";
import {
  enforceMinimumRendererContentSize,
  setActiveMinimumContentWidth,
  setActiveMinimumContentHeight,
  setGuideAddsSidebarWidth,
} from "./window-content-size.mjs";
import {
  INITIAL_WINDOW_MARGIN,
  normalizeMainWindowState,
  resolveInitialMainWindowState,
} from "./window-state.mjs";
import { createWorkspaceStore } from "./workspace-store.mjs";
import { createDesktopInvoke } from "./ipc/index.mjs";
import { createWorkspaceNoticeQueue } from "./workspace-notices.mjs";
import { registerComponentIpc, COMPONENT_PROGRESS_CHANNEL } from "./ipc/component-cases.mjs";
import {
  hasLocalWorkspaceForPrewarm,
} from "./workspace-registry.mjs";
import { resolveElectronUserDataDir } from "@openwork/mobilework-paths";
import {
  MOBILEWORK_SHELL_DOCUMENT_URL,
  MOBILEWORK_SHELL_SCHEME,
} from "@openwork/mobilework-paths/constants";
import { createMobileWorkIpcErrorBody } from "@openwork/types/ipc-errors";
import { modelPolicyIdsForCapability } from "@openwork/types/model-policy-contract";
import { bootRuntimeWithRequiredSystemSkills, ensureRequiredSystemSkills } from "./mobilework/system-skill-startup.mjs";
import { applyPendingRequiredSkillPackages } from "./mobilework/required-skill-asset-sync.mjs";
import { installSkillPackage, removeSkill, clearExpertManagerProposals } from "./mobilework/engine.mjs";
import { resetExpertSessionBindings } from "./mobilework/expert-session-bindings.mjs";
import { sharedSkillRoot, runInSkillFileScope } from "./mobilework/skill-filesystem.mjs";
import { createIdentityPreparation } from "./identity-preparation.mjs";
import {
  runKnowledgeCloudSyncOnce,
  startKnowledgeCloudSync,
  stopKnowledgeCloudSync,
} from "./mobilework/knowledge-cloud-sync.mjs";
import {
  installShellProtocol,
  SHELL_PRIVILEGES,
} from "./mobilework/shell-protocol.mjs";
import {
  normalizeShellStorageEntries,
  SHELL_STORAGE_MIGRATION_DONE,
  SHELL_STORAGE_MIGRATION_MARKER,
  SHELL_STORAGE_MIGRATION_REQUEST,
} from "./mobilework/shell-storage-migration.mjs";
import {
  cleanupPreviewResources,
  setPreviewServerLogger,
} from "./mobilework/preview-http-server.mjs";
import {
  createShellDocumentPolicy,
  isSameDocumentUrl,
  isTrustedShellDocumentUrl,
  shellDocumentPolicyAdditionalArgument,
} from "./security/shell-document-policy.mjs";
import { ShellWindowClosedError } from "./security/shell-document-lifecycle.mjs";
import { createShellRecovery } from "./security/shell-recovery.mjs";
import { createShellDiagnostics } from "./shell-diagnostics.mjs";
import { sanitizedUrlForLog } from "./security/url-log.mjs";
import {
  createFetchOriginPolicy,
  createOneShotPathGrants,
  createPathAccessBroker,
} from "./security/desktop-capability-policy.mjs";
import { createQuitLifecycle } from "./quit-lifecycle.mjs";
import { createUserQuitHandler } from "./user-quit.mjs";
import {
  IPC_SENDER_ROLES,
  createIpcSenderAuthorizer,
  createTrustedIpcMainFacade,
} from "./security/trusted-ipc.mjs";
import {
  RAW_CDP_SWITCHES,
  isForbiddenRawCdpSwitch,
  resolveUnsafeRawCdpPort,
} from "./security/raw-cdp-policy.mjs";
import { browserWindowManager } from "./browser/app.mjs";
import { INNER_BROWSER_OPEN_EXTERNAL_LINK_CHANNEL } from "./browser/constants.mjs";
import { INNER_BROWSER_TOOLS_PATH } from "@openwork/types/inner-browser-tools";

// electron configuration
app.commandLine.appendSwitch("disable-backgrounding-occluded-windows", "true");
app.commandLine.appendSwitch("disable-renderer-backgrounding", "true");
app.commandLine.appendSwitch("disable-background-timer-throttling", "true");
// 每 host 连接上限 6 → 24。会话同步按工作区各持一条 SSE（切走后默认保留
// 10 分钟，见 domains/session/sync/sync-registry.ts retainedSessionTtlMs）；
// 多工作区快速切换后存活 SSE 数超过 6，占满 Chromium 默认每 host 连接池，
// 渲染层到本地 server 的一切请求（探活/查询/恢复动作）无限排队——2026-09-04
// CDP 实测由此引发整面卡死。上限 24 覆盖 ~20 个工作区的保留窗口，配合
// opencode.ts 的 Request.signal 继承修复（dispose 时真正断流）双保险。
app.commandLine.appendSwitch("max-connections-per-host", "24");
app.commandLine.appendSwitch(
  "disable-features",
  `LocalNetworkAccessChecks,BlockInsecurePrivateNetworkRequests,PrivateNetworkAccessSendPreflights,PrivateNetworkAccessRespectPreflightResults,PrivateNetworkAccessForNavigations,PrivateNetworkAccessForWorkers${process.platform === "win32" ? ",NetworkServiceSandbox" : ""}`,
);

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const require = createRequire(import.meta.url);
const { IN_APP_PRODUCT_NAME } = appIdentity;

// Linux 文件对话框 portal 门槛。老版 xdg-desktop-portal（FileChooser D-Bus 接口
// 版本 3，如 deepin/UOS 15 底座的 xdg-desktop-portal-dde 1.0.3.2）不支持「选择
// 文件夹」模式，却恰好过 Electron 默认门槛（>=3 即用 portal），文件夹对话框被路由
// 给坏后端：文件夹只能进入不能选中，进到空目录后「打开」永久置灰——用户无法新建
// 工作空间。版本 4 起 portal 才支持 current_folder/目录语义。抬到 4 的效果：
// 老 portal（=3）自动回退进程内 GTK 对话框（实测行为正确），现代 portal（>=4）
// 继续走 portal，无 portal 的系统（麒麟等）完全无感。必须在 app ready 前设置。
// 实测：deepin 老底座 + Electron 35.7.5，2026-08-19 在用户机器验证
// --xdg-portal-required-version=4 后选文件夹恢复正常。
if (process.platform === "linux") {
  app.commandLine.appendSwitch("xdg-portal-required-version", "4");
  // 「钉到桌面」悬浮窗等 Linux 透明窗的前置条件：让 Chromium 选用 ARGB 可视，
  // 否则透明窗退化为不透明/黑底。与下方 disableHardwareAcceleration() 是
  // Electron 官方文档要求的配套组合（GPU 已关，这里只补可视选择）。
  app.commandLine.appendSwitch("enable-transparent-visuals");
}

// build-info.json is stamped into the package by scripts/release/build-stamp.mjs
// (Build ID / git tag / build time). Read once and cache; missing in dev.
let buildInfoCache;
async function readBuildInfo() {
  if (buildInfoCache !== undefined) return buildInfoCache;
  const candidates = [
    app.isPackaged && process.resourcesPath
      ? path.join(process.resourcesPath, "build-info.json")
      : null,
    path.resolve(__dirname, "..", "resources", "build-info.json"),
  ].filter(Boolean);
  for (const file of candidates) {
    try {
      buildInfoCache = JSON.parse(await readFile(file, "utf8"));
      return buildInfoCache;
    } catch {
      /* try next candidate */
    }
  }
  buildInfoCache = null;
  return buildInfoCache;
}

function configureNativeAboutVersion() {
  const productVersion = readProductVersionSync({ isPackaged: app.isPackaged });
  if (!productVersion) return;
  // 作为 OIDC authorize 请求里的客户端版本单一来源（oidc.mjs 不再自己读文件）。
  process.env.MOBILEWORK_PRODUCT_VERSION = productVersion;
  if (process.platform === "darwin") {
    app.setAboutPanelOptions({
      applicationName: IN_APP_PRODUCT_NAME,
      version: productVersion,
      copyright: `Copyright © 2026 ${IN_APP_PRODUCT_NAME}`,
    });
  }
}

configureNativeAboutVersion();

// 是否禁用开发者工具(打包禁止用户 F12/菜单打开 DevTools)。优先级:
//   1) env MOBILEWORK_DISABLE_DEVTOOLS=1/true —— 本地/CI 覆盖;
//   2) build-info.json 的 disableDevTools(打包时由 CI 参数 disable_devtools baked 进来);
//   3) 默认 false(不禁用,dev / 未 baked 的构建不受影响)。
// 同步读取(build-info 读盘一次并缓存),供菜单构建 + 窗口 webPreferences 同步取用。
let devToolsDisabledCache;
function isDevToolsDisabled() {
  if (devToolsDisabledCache !== undefined) return devToolsDisabledCache;
  const env = process.env.MOBILEWORK_DISABLE_DEVTOOLS;
  if (env === "1" || env === "true") {
    devToolsDisabledCache = true;
    return devToolsDisabledCache;
  }
  const candidates = [
    app.isPackaged && process.resourcesPath ? path.join(process.resourcesPath, "build-info.json") : null,
    path.resolve(__dirname, "..", "resources", "build-info.json"),
  ].filter(Boolean);
  for (const file of candidates) {
    try {
      devToolsDisabledCache = JSON.parse(readFileSync(file, "utf8"))?.disableDevTools === true;
      return devToolsDisabledCache;
    } catch {
      /* try next candidate */
    }
  }
  devToolsDisabledCache = false;
  return devToolsDisabledCache;
}

// 是否启用「打包预置模型」。优先级:env MOBILEWORK_PRESET_MODEL=1/true(本地/CI 覆盖)
// → build-info.json 的 presetModel(打包时由 CI 参数 preset_model baked)→ 默认 false。
let presetModelEnabledCache;
function isPresetModelEnabled() {
  if (presetModelEnabledCache !== undefined) return presetModelEnabledCache;
  const env = process.env.MOBILEWORK_PRESET_MODEL;
  if (env === "1" || env === "true") {
    presetModelEnabledCache = true;
    return presetModelEnabledCache;
  }
  const candidates = [
    app.isPackaged && process.resourcesPath ? path.join(process.resourcesPath, "build-info.json") : null,
    path.resolve(__dirname, "..", "resources", "build-info.json"),
  ].filter(Boolean);
  for (const file of candidates) {
    try {
      presetModelEnabledCache = JSON.parse(readFileSync(file, "utf8"))?.presetModel === true;
      return presetModelEnabledCache;
    } catch {
      /* try next candidate */
    }
  }
  presetModelEnabledCache = false;
  return presetModelEnabledCache;
}

// 打包版是否允许开启裸 Electron CDP。**仅供需要远程诊断的特制包**,常规发布包必须为 false。
// 裸 CDP 暴露的是有 Node 权限的主窗口,连上即可执行任意代码,故此处只认构建期 baked 的
// 许可(CI 参数 enable_cdp → build-info.json 的 packagedCdpAllowed),不提供 env 覆盖 ——
// 否则任何能设环境变量的进程都能在用户机器上把它打开。
// 注意:baked 允许只是「解锁」,仍需显式提供合法端口才会真正监听(见 raw-cdp-policy)。
let packagedCdpAllowedCache;
function isPackagedCdpAllowed() {
  if (packagedCdpAllowedCache !== undefined) return packagedCdpAllowedCache;
  const candidates = [
    app.isPackaged && process.resourcesPath ? path.join(process.resourcesPath, "build-info.json") : null,
    path.resolve(__dirname, "..", "resources", "build-info.json"),
  ].filter(Boolean);
  for (const file of candidates) {
    try {
      packagedCdpAllowedCache = JSON.parse(readFileSync(file, "utf8"))?.packagedCdpAllowed === true;
      return packagedCdpAllowedCache;
    } catch {
      /* try next candidate */
    }
  }
  packagedCdpAllowedCache = false;
  return packagedCdpAllowedCache;
}

const NATIVE_MENU_OPEN_SETTINGS_EVENT = "openwork:native-menu:open-settings";
const NATIVE_MENU_TOGGLE_SIDEBAR_EVENT = "openwork:native-menu:toggle-sidebar";
protocol.registerSchemesAsPrivileged([
  {
    // 打包壳文档与静态资源由该 standard + codeCache 协议提供；file:// 默认不写
    // V8 code cache。origin 迁移见 mobilework/shell-storage-migration.mjs。
    scheme: MOBILEWORK_SHELL_SCHEME,
    privileges: SHELL_PRIVILEGES,
  },
]);
const isDevMode = process.env.MOBILEWORK_DEV_MODE === "1";
// 打包包以 build-info.buildEnv 为准；dev 走独立 identity，不跟 MOBILEWORK_ENV 拆数据根。
const packagedBuildEnv = isDevMode ? null : readBuildEnvSync();
const APP_IDENTITY = resolveRuntimeAppIdentity();
const APP_NAME = APP_IDENTITY.productName;
const APP_IDENTIFIER = APP_IDENTITY.appId;
const DESKTOP_PROTOCOL_SCHEME = APP_IDENTITY.protocolScheme;
const LOCAL_SHELL_INDEX_PATH = path.resolve(__dirname, "../../app/dist/index.html");
const CONFIGURED_SHELL_START_URL = app.isPackaged
  ? ""
  : process.env.MOBILEWORK_ELECTRON_START_URL?.trim() ||
  process.env.ELECTRON_START_URL?.trim() ||
  "";
const SHELL_DOCUMENT_URL = CONFIGURED_SHELL_START_URL || (app.isPackaged
  ? MOBILEWORK_SHELL_DOCUMENT_URL
  : pathToFileURL(LOCAL_SHELL_INDEX_PATH).href);
const SHELL_DOCUMENT_POLICY = createShellDocumentPolicy({
  isPackaged: app.isPackaged,
  packagedDocumentUrl: SHELL_DOCUMENT_URL,
  developmentDocumentUrl: CONFIGURED_SHELL_START_URL || undefined,
  localFileDocumentUrl: CONFIGURED_SHELL_START_URL ? undefined : SHELL_DOCUMENT_URL,
});
const SHELL_DOCUMENT_POLICY_ARGUMENT = shellDocumentPolicyAdditionalArgument(
  SHELL_DOCUMENT_POLICY,
);
const earlySecurityWarnings = [];
if (
  app.isPackaged &&
  (process.env.MOBILEWORK_ELECTRON_START_URL?.trim() || process.env.ELECTRON_START_URL?.trim())
) {
  earlySecurityWarnings.push("Ignored packaged shell start URL override.");
}
// Electron on-disk state follows the resolved app identity (prod / uat / dev).
// UAT packages use com.chinamobile.mobilework.uat + ~/cmcc/.mobilework_uat so they can sit
// beside production. Dev keeps com.chinamobile.mobilework.dev + its own cmcc/.mobilework_dev
// persistent root (Electron userData 段仍是 electron-dev).
//
// Override via MOBILEWORK_ELECTRON_USERDATA so dogfooders can isolate their
// Electron install.
app.setName(APP_NAME);
app.setAppUserModelId(APP_IDENTIFIER);
if (app.isPackaged) {
  app.setAsDefaultProtocolClient(DESKTOP_PROTOCOL_SCHEME);
}
const userDataOverride = process.env.MOBILEWORK_ELECTRON_USERDATA?.trim();
if (userDataOverride) {
  app.setPath("userData", userDataOverride);
} else {
  app.setPath(
    "userData",
    resolveElectronUserDataDir(process.env, {
      dev: isDevMode,
      dirName: APP_IDENTITY.dataDirName,
      // 主进程落盘锚定系统真实 home（与下方 createDesktopPathContext 的
      // systemHomeDir 同源）；不能让 env.HOME 把 userData 劈到别处——HOME 重定向
      // 只是父进程给子进程的机制（dev 虚拟 home），主进程自身不适用。
      homeDir: app.getPath("home"),
    }),
  );
}

// Node 编译缓存：内嵌 server（server/dist 的 ESM 模块图）在主进程里加载，冷启动每次
// 都要重新编译。server/dist 经 electron-builder 的 asarUnpack 落到 app.asar.unpacked，
// 让 Node 把字节码缓存到 userData；后续启动直接复用，省掉这段编译。
// 必须在任何 `import(server/dist/embedded.js)` 之前调用。
try {
  const compileCache = enableCompileCache(path.join(app.getPath("userData"), "compile-cache"));
  console.log(`[compile-cache] ${JSON.stringify(compileCache)}`);
} catch (error) {
  console.warn("[compile-cache] enable failed", error);
}

const desktopPaths = createDesktopPathContext({
  systemHomeDir: process.env.MOBILEWORK_MC_SDK_HOME?.trim() || app.getPath("home"),
  userDataDir: app.getPath("userData"),
  dev: isDevMode,
  dataDirName: APP_IDENTITY.dataDirName,
  defaultWorkspaceName: APP_IDENTITY.defaultWorkspaceName,
});
configureMobileworkStore(desktopPaths.persistent.rootDir);
// 主进程 OTel 出站追踪的当前账号路径（权威路径注入，不从重定向后的 HOME 派生）。
configureOtelRuntime({ currentAccountPath: desktopPaths.persistent.currentAccountJsonPath });
const searchCredentials = createSearchCredentials({
  tokenResolver: () => mwOidc.resolveOidcAccessToken(),
  getGeneration: currentIdentityGeneration,
  resolveUrl: () => cloudConfigResolveUrl(),
});
stripMafCloudEnv(process.env);
const mafCredentials = createMafCredentials({
  tokenResolver: () => mwOidc.resolveOidcAccessToken(),
  getGeneration: currentIdentityGeneration,
  resolveUrl: () => cloudConfigResolveUrl(),
});
setMafConfigResolver(() => mafCredentials.resolve());
// 旁路检测 API 用登录后的 OIDC access token 做 Bearer 鉴权（不落盘、每次实时解析）。
setMafAccessTokenResolver(() => mwOidc.resolveOidcAccessToken());
// 云端模型策略（auto-router 候选清单）：与搜索/MAF 凭据同一套 token / 网关地址 /
// 身份代次来源。启动恢复登录态与登录成功各预取一次；失败后由渲染层发送前的
// modelPolicy:prepareSession 补拉；换号/登出清缓存并取消在途（迟到响应不回填）。
const modelPolicies = createCloudModelPolicies({
  tokenResolver: () => mwOidc.resolveOidcAccessToken(),
  getGeneration: currentIdentityGeneration,
  resolveUrl: () => cloudConfigResolveUrl(),
});
// 模型代理只在 auto 目标模型请求上调用这个解析器（见 model-proxy.mjs）：按会话/
// 父会话查出能力，再读对应策略的缓存值；未命中返回 null，代理回退内置清单。
// 代理不直接 import 云策略模块，装配只在主进程这一处。
setAutoRouterAllowedModelsResolver(({ sessionId, parentSessionId }) => {
  const capabilityId = resolveModelPolicyCapability({ sessionId, parentSessionId });
  if (!capabilityId) return null;
  for (const policyId of modelPolicyIdsForCapability(capabilityId)) {
    const allowedModels = modelPolicies.peek(policyId);
    if (Array.isArray(allowedModels) && allowedModels.length > 0) return allowedModels;
  }
  return null;
});
// 渲染层发送前的会话能力登记（mobilework:invoke 的 modelPolicy:prepareSession）。
// 登记立即完成，注册表对新身份的模型请求马上生效；云端补拉 fire-and-forget，
// 不 await——IPC 在发送热路径上，不能被配置拉取阻塞。未缓存时如实返回 cached:false，
// 本次请求回退内置清单，后续发送/启动再补。
// forgetSession 用于会话内切换/退出专家后撤销登记：否则该会话后续的 auto 调用仍会
// 命中旧能力，把云端清单错误地用到已不是深度洞察的会话上。
const modelPolicyIpc = {
  prepareSession: ({ sessionId, capabilityId }) => {
    const registration = setModelPolicySession({ sessionId, capabilityId });
    if (!registration.ok) return registration;
    const policyIds = modelPolicyIdsForCapability(registration.capabilityId);
    for (const policyId of policyIds) void modelPolicies.prefetch(policyId);
    return {
      ok: true,
      capabilityId: registration.capabilityId,
      policies: policyIds.map((id) => ({ id, cached: modelPolicies.peek(id) !== null })),
    };
  },
  forgetSession: ({ sessionId }) => ({ ok: true, cleared: forgetModelPolicySession(sessionId) }),
};
// 逐模型 MAF 开关的路径注入：宿主闸门要在**拉云端配置之前**按本机开关拦下送检
// （关掉就不拉云、不出网），dev 下 HOME 被重定向，必须用持久目录的绝对路径，
// 且与运行时注入引擎的 MAF_MODEL_POLICY_PATH 是同一份文件。
setMafModelsPath(() => desktopPaths.persistent.modelsJsonPath);
// MCP connector 全局注册表路径注入(mcp-servers.mjs 是唯一路径权威;未注入时
// 它按 ~/cmcc/.mobilework 等渠道根自行派生,注入保证 dev/UAT dataDirName 差异也被覆盖)。
setMcpServersRegistryPath(desktopPaths.persistent.mcpServersRegistryPath);
// 必须在 createRuntimeManager 之前注入：factory 在模块加载期就算 expertsDir /
// 后续 resolveServerConfigPath 也读这些 env。UAT 的 dataDirName 只在这里进进程。
Object.assign(process.env, desktopPathHostEnv(desktopPaths));

// File logging is the only diagnostics channel in packaged builds (main-process
// console output is invisible on Windows). Initialize as early as possible —
// right after the userData path is known — so startup failures are captured.
// Everything under logs/ plus Crashpad dumps is capped at a fixed total budget
// with periodic cleanup; see file-log.mjs.
crashReporter.start({ uploadToServer: false, compress: true });
const fileLog = initSharedFileLog({
  logDir: path.join(app.getPath("userData"), "logs"),
  extraDirs: [path.join(app.getPath("userData"), "Crashpad")],
});
// MAF 送检日志（maf.log）：缓冲批量写，与 main.log 等同目录，由 file-log 的目录
// 总量预算一并收口。渲染层输出面流式送检经 maf:moderate 全走主进程，逐条同步写会
// 堵事件循环，故独立成缓冲通道（maf-log.mjs）。
initMafFileLog({ logDir: fileLog.logDir });
// 会话级 MAF 降级的跨进程共享（<日志目录>/maf-session-degrade.ndjson）：引擎插件
// 与主进程桥各自追加，轮询到变化就推给渲染层，让「任意送检点耗尽重试」后该会话在
// 所有送检点（含渲染层流式输出门控）立即跳过，而不是各自再失败一轮。
initMafSessionDegrade({
  dir: fileLog.logDir,
  onSessions: (sessions) => sendToRenderer("mobilework:maf:session-degraded", { sessions, identity: null }),
});
// moma 模型 trace id registry（<运行时数据根>/model-trace-registry.ndjson）：
// model-proxy 在每次模型调用收尾追加 x-trace-id / api-trace-id / modelCallId，
// 二开 OTEL 插件按 MW_MODEL_TRACE_REGISTRY 读它给 api_request / api_error 加属性。
// 与 MAF 降级日志同构——主进程持有、启动即清空（重启即重置）、引擎只读写不清。
initModelTraceRegistry(desktopPaths.runtime.modelTraceRegistryPath);
initEngineTraceRegistry(desktopPaths.runtime.engineTraceRegistryPath);
fileLog.hookConsole();
fileLog.log("main", "info", [
  `MobileWork starting: version=${process.env.MOBILEWORK_PRODUCT_VERSION || app.getVersion()} semver=${app.getVersion()} platform=${process.platform}/${process.arch} packaged=${app.isPackaged} dev=${isDevMode} userData=${app.getPath("userData")}`,
]);

setAfterSessionCleared(() => {
  // 会话清空（登出/失效/清理路径的单一漏斗）后重启运行时，让引擎进程失去旧
  // 登录的身份 env。process.env 已在 clearSession 内同步清出；服务未处于健康
  // 运行态时重启为 no-op（下一次 engineStart 自然携带空身份）。

  // fail-closed 清盘等不经 identity change 的路径也要清掉灵犀授权。
  void resetLingxiForIdentityChange("session-cleared");
});
{
  // Dev 切环境（MOBILEWORK_ENV=uat|prod）时，OIDC 主机必须和所选 env 文件一致。
  // electron-dev 会把 OIDC_BASE_URL 注入 process.env；打到 main.log 方便对账。
  const oidcBase = String(process.env.OIDC_BASE_URL || "").trim();
  let oidcHost = "(unset)";
  try {
    if (oidcBase) oidcHost = new URL(oidcBase).host || oidcBase;
  } catch {
    oidcHost = oidcBase;
  }
  fileLog.log("main", "info", [
    `runtime env: MOBILEWORK_ENV=${process.env.MOBILEWORK_ENV ?? "(default uat)"} buildEnv=${packagedBuildEnv ?? "(dev/unset)"} identity=${APP_IDENTIFIER} OIDC_HOST=${oidcHost}`,
  ]);
}
// 这包是哪个环境打的(prod|uat)。由 scripts/electron-build.mjs 按 MOBILEWORK_ENV 回填进
// build-info.json；未 baked 的构建返回 null，一律按正式版处理。
// Resolve and cache the app icon (reused for BrowserWindow + mac dock).
// Packaged builds ship icons via electron-builder config, but for `dev:electron`
// the Electron default icon is shown without this.
function resolveAppIconPath() {
  // 非生产环境的包用带角标的那套(Win/Linux 标题栏图标；应用包/任务栏图标由
  // electron-builder-run.mjs 覆盖成同一套)。dev 有自己的 DEV 角标，优先级更高。
  const buildEnv = packagedBuildEnv ?? readBuildEnvSync();
  const envIconDir = buildEnv && buildEnv !== "prod" ? buildEnv : null;
  const candidates = [
    // Dev: match Tauri's separate dev icon so the dev app is visibly distinct.
    ...(isDevMode
      ? [
        path.resolve(__dirname, "../resources/icons/dev/icon.png"),
        path.resolve(__dirname, "../resources/icons/dev/128x128@2x.png"),
        path.resolve(__dirname, "../resources/icons/dev/icon-dev.icns"),
      ]
      : []),
    ...(envIconDir
      ? [
        path.join(process.resourcesPath ?? "", "icons", envIconDir, "icon.png"),
        path.resolve(__dirname, `../resources/icons/${envIconDir}/icon.png`),
      ]
      : []),
    // Repo-relative path to the Electron resource icon set.
    path.resolve(__dirname, "../resources/icons/icon.png"),
    // Packaged: electron-builder copies extraResources but we fall back to this
    // if custom packaging ever exposes the icon here.
    path.join(process.resourcesPath ?? "", "icons", "icon.png"),
  ];
  for (const candidate of candidates) {
    if (candidate && existsSync(candidate)) return candidate;
  }
  return null;
}

function normalizeRuntimeArch(value) {
  const normalized = String(value || "").trim().toLowerCase();
  if (["arm64", "aarch64", "arm64e"].includes(normalized)) return "arm64";
  if (["x64", "x86_64", "amd64"].includes(normalized)) return "x64";
  return normalized || "unknown";
}

function isMacRunningUnderRosetta() {
  if (process.platform !== "darwin" || process.arch !== "x64") return false;
  try {
    return execFileSync("/usr/sbin/sysctl", ["-in", "sysctl.proc_translated"], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    }).trim() === "1";
  } catch {
    return false;
  }
}

function resolveSystemArch() {
  if (process.platform === "darwin" && isMacRunningUnderRosetta()) return "arm64";
  if (process.platform === "win32") {
    return normalizeRuntimeArch(
      process.env.PROCESSOR_ARCHITEW6432 || process.env.PROCESSOR_ARCHITECTURE || os.arch(),
    );
  }
  if (typeof os.machine === "function") return normalizeRuntimeArch(os.machine());
  return normalizeRuntimeArch(os.arch());
}

function archLabel(arch) {
  if (arch === "arm64") return "ARM";
  if (arch === "x64") return "Intel";
  return arch;
}

async function resolveArchitectureInfo() {
  const appArch = normalizeRuntimeArch(process.arch);
  const systemArch = resolveSystemArch();
  const version = process.env.MOBILEWORK_PRODUCT_VERSION || app.getVersion();
  return {
    appArch,
    appArchLabel: archLabel(appArch),
    systemArch,
    systemArchLabel: archLabel(systemArch),
    mismatch: false,
    platform: process.platform === "win32" ? "windows" : process.platform,
    version,
    downloadUrl: "",
    releaseUrl: "",
  };
}

const APP_ICON_PATH = resolveAppIconPath();
const APP_ICON_IMAGE = APP_ICON_PATH ? nativeImage.createFromPath(APP_ICON_PATH) : null;

if (process.platform === "darwin" && app.dock) {
  // dev 模式跑的是 Electron.app 的 bundle,Dock 默认是 Electron 自带图标,需要
  // 运行时覆盖;打包后 Dock 图标由 app bundle 的 .icns 提供,无需覆盖。
  // 注意:nativeImage.createFromPath 不支持 .icns(Electron 仅支持 PNG/JPEG,
  // 实测返回空图),因此 dev 直接用同版式的 dev/icon.png(mac 网格内缩 + DEV 角标)。
  // APP_ICON_IMAGE 在 dev 下即 dev/icon.png(见 resolveAppIconPath 候选顺序)。
  if (isDevMode && APP_ICON_IMAGE && !APP_ICON_IMAGE.isEmpty()) {
    app.dock.setIcon(APP_ICON_IMAGE);
  }
}

// --- 窗口关闭行为偏好(设置 → 系统设置)-----------------------------------
// "minimize"（默认）：点关闭最小化到系统托盘，后台常驻；"quit"：直接退出应用。
// 偏好持久化到 userData 下的 JSON，主进程在窗口 close 事件里读取。
/** @type {"minimize" | "quit"} */
let windowClosePref = "minimize";
let persistedMainWindowState = null;
let activeSessionCount = 0;
/** @type {import("electron").Tray | null} */
let appTray = null;

function windowClosePrefPath() {
  return path.join(app.getPath("userData"), "mobilework-window-prefs.json");
}

function loadWindowPreferences() {
  try {
    const raw = readFileSync(windowClosePrefPath(), "utf8");
    const parsed = JSON.parse(raw);
    if (parsed?.closeBehavior === "quit" || parsed?.closeBehavior === "minimize") {
      windowClosePref = parsed.closeBehavior;
    }
    persistedMainWindowState = normalizeMainWindowState(parsed?.windowState);
  } catch {
    /* 首次运行无文件 → 保留默认 minimize */
  }
}

function persistWindowPreferences() {
  const preferencesPath = windowClosePrefPath();
  const temporaryPath = `${preferencesPath}.${process.pid}.tmp`;
  try {
    writeFileSync(
      temporaryPath,
      `${JSON.stringify({
        closeBehavior: windowClosePref,
        ...(persistedMainWindowState ? { windowState: persistedMainWindowState } : {}),
      }, null, 2)}\n`,
    );
    renameSync(temporaryPath, preferencesPath);
  } catch (error) {
    console.warn("[window-preferences] persist failed", error);
  }
}

function saveWindowClosePref(value) {
  windowClosePref = value === "quit" ? "quit" : "minimize";
  persistWindowPreferences();
}

// Read synchronously before any activation/deep-link path can create the window.
loadWindowPreferences();

/** 本次进程由登录项拉起、且用户尚未主动亮窗。macOS 登录后的 activate 不得清掉它。 */
let loginHiddenLaunch = false;

function revealFromLoginHidden() {
  loginHiddenLaunch = false;
}

/** 创建系统托盘(仅一次)。返回是否可用——不可用时「最小化到托盘」退化为不拦截关闭。 */
function ensureTray() {
  if (appTray) return true;
  if (!APP_ICON_IMAGE || APP_ICON_IMAGE.isEmpty()) return false;
  try {
    const trayIcon = APP_ICON_IMAGE.resize({ width: 18, height: 18 });
    if (process.platform === "darwin") trayIcon.setTemplateImage(false);
    appTray = new Tray(trayIcon);
    appTray.setToolTip(APP_NAME);
    appTray.setContextMenu(
      Menu.buildFromTemplate([
        {
          label: "显示主窗口",
          click: () => {
            void showMainWindow().catch(handleWindowEntryFailure);
          },
        },
        { type: "separator" },
        {
          label: "退出",
          click: () => {
            void requestUserQuit();
          },
        },
      ]),
    );
    // 单击托盘图标恢复窗口(Windows/Linux 常见交互)。
    appTray.on("click", () => {
      void showMainWindow().catch(handleWindowEntryFailure);
    });
    return true;
  } catch (error) {
    console.warn("[tray] create failed", error);
    return false;
  }
}

async function showMainWindow() {
  revealFromLoginHidden();
  if (mainWindow?.isDestroyed()) mainWindow = null;
  const win = await createMainWindow();
  if (process.platform === "darwin") await app.dock?.show();
  if (win.isMinimized()) win.restore();
  win.show();
  win.focus();
}

// Process-level CDP exposes the privileged shell as well as browser views.
// Keep it off unless a developer explicitly opts into unsafe shell diagnostics.
// 端口来源:优先 env(开发路径 / 临时覆盖);诊断包没人设 env,故 baked 允许时回落到
// 默认 9223 —— 与既有诊断脚本(_cdp.mjs)约定的端口一致,免去每次还要额外传参。
const PACKAGED_CDP_DEFAULT_PORT = "9223";
const rawCdpPortValue = process.env.MOBILEWORK_ELECTRON_REMOTE_DEBUG_PORT?.trim()
  || (app.isPackaged && isPackagedCdpAllowed() ? PACKAGED_CDP_DEFAULT_PORT : "");
const unsafeRawCdpRequested = envFlagEnabled("MOBILEWORK_UNSAFE_REMOTE_DEBUG");
const remoteDebugPort = resolveUnsafeRawCdpPort({
  isPackaged: app.isPackaged,
  isDevMode,
  unsafeRemoteDebugEnabled: unsafeRawCdpRequested,
  portValue: rawCdpPortValue,
  packagedCdpAllowed: isPackagedCdpAllowed(),
});
const inheritedRawCdpSwitches = [...RAW_CDP_SWITCHES].filter((name) => app.commandLine.hasSwitch(name));
for (const name of RAW_CDP_SWITCHES) app.commandLine.removeSwitch(name);

if (remoteDebugPort > 0) {
  app.commandLine.appendSwitch("remote-debugging-port", String(remoteDebugPort));
  app.commandLine.appendSwitch("remote-debugging-address", "127.0.0.1");
  earlySecurityWarnings.push(
    `UNSAFE raw Electron CDP enabled for local diagnostics on 127.0.0.1:${remoteDebugPort}.`,
  );
} else if (rawCdpPortValue || unsafeRawCdpRequested || inheritedRawCdpSwitches.length > 0) {
  earlySecurityWarnings.push(
    "Ignored raw Electron CDP configuration; it requires an unpackaged MOBILEWORK_DEV_MODE=1 process, MOBILEWORK_UNSAFE_REMOTE_DEBUG=1, and an explicit valid port.",
  );
}
// Do not let child processes inherit a stale raw endpoint when it is disabled.
process.env.MOBILEWORK_ELECTRON_REMOTE_DEBUG_PORT = remoteDebugPort > 0
  ? String(remoteDebugPort)
  : "";

// Apply extra Chromium flags from ELECTRON_EXTRA_LAUNCH_ARGS.
// Used in headless/Daytona environments to pass e.g. --disable-gpu.
const extraLaunchArgs = (process.env.ELECTRON_EXTRA_LAUNCH_ARGS ?? "").trim();
if (extraLaunchArgs) {
  for (const arg of extraLaunchArgs.split(/\s+/)) {
    const cleaned = arg.replace(/^--/, "");
    if (!cleaned) continue;
    const eqIdx = cleaned.indexOf("=");
    const switchName = (eqIdx > 0 ? cleaned.slice(0, eqIdx) : cleaned).toLowerCase();
    if (isForbiddenRawCdpSwitch(switchName)) {
      earlySecurityWarnings.push(
        `Ignored forbidden Chromium switch from ELECTRON_EXTRA_LAUNCH_ARGS: ${switchName}.`,
      );
      continue;
    }
    if (eqIdx > 0) {
      app.commandLine.appendSwitch(switchName, cleaned.slice(eqIdx + 1));
    } else {
      app.commandLine.appendSwitch(switchName);
    }
  }
}
/**
 * Linux 一律关闭硬件加速。
 *
 * 老内核 / 老驱动的发行版(实测 4.19 内核的国产化系统)上,Chromium 认为 GPU 可用但实际
 * 渲染不出正确画面 —— 进程不崩、日志无异常,只是花屏/黑屏,程序**无法自我检测**
 * (`getGPUFeatureStatus()` 反映的正是那份判断错了的结论)。这类组合也不在 Chromium 自带的
 * software_rendering_list.json 里,否则它早就自动降级了。
 *
 * 按内核/驱动版本自建黑名单不可行:真正决定行为的是 GPU 型号 × 驱动版本 × 内核的组合,
 * 而这个组合在最需要它的精简/加固系统上恰恰最难可靠读取(常连 glxinfo 都没有),
 * 且黑名单必然不完整、还会误伤正常机器。VS Code 同样没有自建黑名单,只提供开关让用户自选。
 *
 * 这里取最简方案:Linux 全量关闭。代价是能正常用 GPU 的 Linux 机器损失一些渲染性能,
 * 换取「装上就能看见界面」。Windows / macOS 不受影响。
 * 用 app.disableHardwareAcceleration() 而非 appendSwitch("disable-gpu") —— 前者是 Electron
 * 的官方 API(VS Code 也走这条),且必须在 app ready 之前调用。
 */
if (process.platform === "linux") {
  app.disableHardwareAcceleration();
}

for (const warning of earlySecurityWarnings) {
  fileLog.log("main", "warn", [`[security] ${warning}`]);
}
configureFakeMediaForTests(app, envFlagEnabled("MOBILEWORK_ELECTRON_FAKE_MEDIA"));
const DEFAULT_LOCAL_BASE_URL = "http://127.0.0.1:4096";
let applicationMenuVisible = process.platform === "darwin";
const MINIMUM_CONTENT_SIZE_REFRESH_DELAY_MS = 200;
const WINDOW_STATE_PERSIST_DELAY_MS = 250;
let minimumContentSizeRefreshTimer = null;
let windowStatePersistTimer = null;

function envFlagEnabled(name) {
  const value = process.env[name]?.trim().toLowerCase();
  return value === "1" || value === "true" || value === "yes" || value === "on";
}

const IDLE_ENGINE_INFO = Object.freeze({
  running: false,
  runtime: "direct",
  baseUrl: null,
  projectDir: null,
  hostname: null,
  port: null,
  opencodeUsername: null,
  opencodePassword: null,
  opencodeBinPath: null,
  opencodeBinSource: null,
  pid: null,
  lastStdout: null,
  lastStderr: null,
});

const IDLE_MOBILEWORK_SERVER_INFO = Object.freeze({
  running: false,
  remoteAccessEnabled: false,
  host: null,
  port: null,
  baseUrl: null,
  connectUrl: null,
  mdnsUrl: null,
  lanUrl: null,
  clientToken: null,
  ownerToken: null,
  hostToken: null,
  managedOpencodeBinPath: null,
  managedOpencodeBinSource: null,
  pid: null,
  lastStdout: null,
  lastStderr: null,
});

const IDLE_ROUTER_INFO = Object.freeze({
  running: false,
  version: null,
  workspacePath: null,
  opencodeUrl: null,
  healthPort: null,
  pid: null,
  lastStdout: null,
  lastStderr: null,
});

let mainWindow = null;
let mainWindowCreationPromise = null;
const shellDiagnostics = createShellDiagnostics({ app, fileLog, getMainWindow: () => mainWindow });
let pendingOidcResult = null;
let uiControlServer = null;
let uiControlDiscoveryPath = null;
let uiControlToken = randomBytes(32).toString("hex");

// ── Embedded browser panel ─────────────────────────────────────────────
const browserPanel = createBrowserPanel({
  getMainWindow: () => mainWindow,
  sendToRenderer,
  fileLog,
  shellDocumentUrl: SHELL_DOCUMENT_URL,
});

const browserAutomationGateway = createBrowserAutomationGateway({
  targets: browserPanel.browserAutomationTargets,
  onAudit(details) {
    fileLog.log("main", "info", [`[browser-automation] ${JSON.stringify(details)}`]);
  },
});

const authorizeIpcSender = createIpcSenderAuthorizer({
  getShellWebContents: () => mainWindow?.webContents ?? null,
  shellDocumentPolicy: SHELL_DOCUMENT_POLICY,
  roleWebContents: {
    [IPC_SENDER_ROLES.BROWSER_TAB]: () => browserPanel.listBrowserTabWebContents(),
    [IPC_SENDER_ROLES.INNER_BROWSER]: () =>
      Array.from(browserWindowManager.windowManagerMap.values(), (manager) => manager.view?.webContents)
        .filter(Boolean),
    [IPC_SENDER_ROLES.MENU_OVERLAY]: () => browserPanel.getMenuOverlayWebContents(),
  },
  roleDocumentMatchers: {
    [IPC_SENDER_ROLES.INNER_BROWSER]: (url) =>
      Array.from(browserWindowManager.windowManagerMap.values()).some((manager) =>
        isSameDocumentUrl(url, manager.getBrowserUrl(manager.windowId, "about:blank"))),
    [IPC_SENDER_ROLES.MENU_OVERLAY]: (url) =>
      isSameDocumentUrl(url, browserPanel.menuOverlayDocumentUrl),
  },
});

function logDeniedIpc({ channel, role, method, senderId }) {
  fileLog.log("main", "warn", [
    `[security] blocked IPC channel=${channel} role=${role} method=${method} senderId=${senderId ?? "unknown"}`,
  ]);
}

function serializeIpcHandlerError(error, { channel }) {
  const body = createMobileWorkIpcErrorBody(error, { causeCode: channel });
  fileLog.log("main", "error", [
    `[ipc] channel=${channel} code=${body.code} causeCode=${body.causeCode} traceId=${body.traceId} detail=${body.diagnosticMessage}`,
  ]);
  return body;
}

const shellIpcMain = createTrustedIpcMainFacade(ipcMain, {
  role: IPC_SENDER_ROLES.SHELL_MAIN,
  authorize: authorizeIpcSender,
  onDenied: logDeniedIpc,
  serializeError: serializeIpcHandlerError,
});
const menuOverlayIpcMain = createTrustedIpcMainFacade(ipcMain, {
  role: IPC_SENDER_ROLES.MENU_OVERLAY,
  authorize: authorizeIpcSender,
  onDenied: logDeniedIpc,
});
/** Send an IPC message to the main renderer, guarding against disposed frames. */
function sendToRenderer(channel, payload) {
  if (!mainWindow || mainWindow.isDestroyed() || mainWindow.webContents.isDestroyed()) return;
  try { mainWindow.webContents.send(channel, payload); } catch { /* window closing */ }
}

async function openSettingsFromNativeMenu() {
  revealFromLoginHidden();
  const win = await createMainWindow();
  if (win.isMinimized()) win.restore();
  win.show();
  win.focus();
  win.webContents.send(NATIVE_MENU_OPEN_SETTINGS_EVENT);
}

async function toggleSidebarFromNativeMenu() {
  const win = await createMainWindow();
  win.webContents.send(NATIVE_MENU_TOGGLE_SIDEBAR_EVENT);
}

function installApplicationMenu() {
  const isMac = process.platform === "darwin";
  const template = /** @type {import("electron").MenuItemConstructorOptions[]} */ ([
    ...(isMac
      ? [
        {
          label: IN_APP_PRODUCT_NAME,
          submenu: [
            { role: "about", label: `About ${IN_APP_PRODUCT_NAME}` },
            { type: "separator" },
            {
              id: "settings",
              label: "Settings...",
              accelerator: "Command+,",
              click: () => {
                void openSettingsFromNativeMenu();
              },
            },
            { type: "separator" },
            { role: "services" },
            { type: "separator" },
            { role: "hide", label: `Hide ${IN_APP_PRODUCT_NAME}` },
            { role: "hideOthers" },
            { role: "unhide" },
            { type: "separator" },
            { role: "quit", label: `Quit ${IN_APP_PRODUCT_NAME}` },
          ],
        },
      ]
      : []),
    {
      id: "file",
      label: "File",
      submenu: [
        { role: "close" },
      ],
    },
    {
      id: "edit",
      label: "Edit",
      submenu: [
        { role: "undo" },
        { role: "redo" },
        { type: "separator" },
        { role: "cut" },
        { role: "copy" },
        { role: "paste" },
        ...(isMac
          ? [
            { role: "pasteAndMatchStyle" },
            { role: "delete" },
            { role: "selectAll" },
            { type: "separator" },
            {
              id: "speech",
              label: "Speech",
              submenu: [
                { role: "startSpeaking" },
                { role: "stopSpeaking" },
              ],
            },
          ]
          : [
            { role: "delete" },
            { type: "separator" },
            { role: "selectAll" },
          ]),
      ],
    },
    {
      id: "view",
      label: "View",
      submenu: [
        {
          id: "sidebar",
          label: "Toggle Sidebar",
          accelerator: "CommandOrControl+B",
          click: () => {
            void toggleSidebarFromNativeMenu();
          },
        },
        { type: "separator" },
        { role: "reload" },
        { role: "forceReload" },
        // 禁用 DevTools 时不提供「Toggle Developer Tools」菜单项。
        ...(isDevToolsDisabled() ? [] : [{ role: "toggleDevTools" }]),
        { type: "separator" },
        { role: "resetZoom" },
        { role: "zoomIn" },
        { role: "zoomOut" },
        { type: "separator" },
        { role: "togglefullscreen" },
      ],
    },
    {
      id: "window",
      label: "Window",
      submenu: [
        { role: "minimize" },
        { role: "zoom" },
        ...(isMac
          ? [
            { type: "separator" },
            { role: "front" },
            { type: "separator" },
            { role: "window" },
          ]
          : [
            { role: "close" },
          ]),
      ],
    },
  ]);

  Menu.setApplicationMenu(Menu.buildFromTemplate(isMac
    ? localizeApplicationMenu(template, app.getPreferredSystemLanguages(), APP_NAME)
    : template));
}

function applyApplicationMenuVisibility(window) {
  if (process.platform === "darwin") return;
  window.setAutoHideMenuBar(false);
  window.setMenuBarVisibility(applicationMenuVisible);
}

function mainWindowWorkArea(window, bounds = null) {
  if (!window || window.isDestroyed()) return undefined;
  try {
    return screen.getDisplayMatching(bounds ?? window.getNormalBounds()).workArea;
  } catch {
    return undefined;
  }
}

function stableNormalMainWindow(window) {
  return Boolean(
    window &&
    !window.isDestroyed() &&
    !window.isMinimized() &&
    !window.isMaximized() &&
    !window.isFullScreen(),
  );
}

function captureMainWindowState(window) {
  if (!window || window.isDestroyed() || window.isFullScreen()) {
    return false;
  }
  const nextState = normalizeMainWindowState({
    bounds: window.getNormalBounds(),
    // On Windows a minimized maximized window may report isMaximized() as false.
    maximized: window.isMinimized()
      ? persistedMainWindowState?.maximized === true
      : window.isMaximized(),
  });
  if (!nextState) return false;
  persistedMainWindowState = nextState;
  return true;
}

function persistMainWindowState(window) {
  captureMainWindowState(window);
  persistWindowPreferences();
}

function scheduleMainWindowStatePersist(window) {
  if (windowStatePersistTimer) clearTimeout(windowStatePersistTimer);
  windowStatePersistTimer = setTimeout(() => {
    windowStatePersistTimer = null;
    if (stableNormalMainWindow(window) || window?.isMaximized?.()) {
      persistMainWindowState(window);
    }
  }, WINDOW_STATE_PERSIST_DELAY_MS);
}

function sameWindowBounds(first, second) {
  return Boolean(
    first &&
    second &&
    first.x === second.x &&
    first.y === second.y &&
    first.width === second.width &&
    first.height === second.height,
  );
}

function reconcileMainWindowBounds(window) {
  if (!window || window.isDestroyed() || window.isMinimized() || window.isFullScreen()) return;
  const currentState = normalizeMainWindowState({
    bounds: window.getNormalBounds(),
    maximized: window.isMaximized(),
  });
  if (!currentState) return;
  const resolvedState = resolveInitialMainWindowState({
    persistedState: currentState,
    displays: screen.getAllDisplays(),
    primaryDisplay: screen.getPrimaryDisplay(),
  });
  persistedMainWindowState = resolvedState;
  if (stableNormalMainWindow(window) && !sameWindowBounds(currentState.bounds, resolvedState.bounds)) {
    enforceMinimumRendererContentSize(
      window,
      mainWindowWorkArea(window, resolvedState.bounds),
      INITIAL_WINDOW_MARGIN,
    );
    window.setBounds(resolvedState.bounds);
  }
  persistWindowPreferences();
}

function setMinimumContentWidth(input) {
  const width = setActiveMinimumContentWidth(input);
  if (mainWindow) applyMinimumContentSize(mainWindow);
  return { width };
}

function setMinimumContentHeight(input) {
  const height = setActiveMinimumContentHeight(input);
  if (mainWindow) applyMinimumContentSize(mainWindow);
  return { height };
}

function setGuideSidebarWidthMinimum(active) {
  const width = setGuideAddsSidebarWidth(active);
  if (mainWindow) applyMinimumContentSize(mainWindow);
  return { width };
}

function applyMinimumContentSize(window) {
  enforceMinimumRendererContentSize(
    window,
    mainWindowWorkArea(window),
    INITIAL_WINDOW_MARGIN,
  );
  // Native menu and frame metrics can settle after the visibility call returns.
  setImmediate(() => enforceMinimumRendererContentSize(
    window,
    mainWindowWorkArea(window),
    INITIAL_WINDOW_MARGIN,
  ));
}

function scheduleMinimumContentSizeRefresh(window) {
  if (minimumContentSizeRefreshTimer) {
    clearTimeout(minimumContentSizeRefreshTimer);
  }
  minimumContentSizeRefreshTimer = setTimeout(() => {
    minimumContentSizeRefreshTimer = null;
    applyMinimumContentSize(window);
  }, MINIMUM_CONTENT_SIZE_REFRESH_DELAY_MS);
}

function setApplicationMenuVisible(visible) {
  applicationMenuVisible = visible === true;
  for (const window of BrowserWindow.getAllWindows()) {
    applyApplicationMenuVisibility(window);
  }
  if (mainWindow) applyMinimumContentSize(mainWindow);
  return applicationMenuVisible;
}

// 导航安全与文档恢复归 shell-recovery，窗口关闭结束所属文档操作。
// 退出阶段归 quit-lifecycle；重复意图不能覆盖正在执行的清理阶段。
const quitLifecycle = createQuitLifecycle({
  onUnexpectedTransition: ({ from, event, to }) => {
    const message = `[quit] unexpected quit lifecycle transition: ${from} --${event}--> ${to}`;
    console.warn(message);
    fileLog.log("main", "warn", [message]);
  },
});

const requestUserQuit = createUserQuitHandler({
  lifecycle: quitLifecycle,
  getActiveSessionCount: () => activeSessionCount,
  showMainWindow,
  sendCloseConfirmation: () => mainWindow?.webContents.send("mobilework:window-close-requested"),
  quitApp: () => app.quit(),
  onError: (error) => console.warn("[quit] failed to show close confirmation", error),
});

const shellRecovery = createShellRecovery({
  loadShellDocument: (win, source) => shellDiagnostics.loadURL(win, SHELL_DOCUMENT_URL, source),
  getMainWindow: () => mainWindow,
  fileLog,
  appName: IN_APP_PRODUCT_NAME,
  shellDocumentUrl: SHELL_DOCUMENT_URL,
  shellDocumentPolicy: SHELL_DOCUMENT_POLICY,
  getShellQuitState: () => ({
    isQuitting: quitLifecycle.isQuitting,
    shutdownDocumentUrl: quitLifecycle.shutdownDocumentUrl,
  }),
  setQuitting: () => {
    quitLifecycle.requestQuit();
  },
  createBrowserTab: (url, options) => browserPanel.createBrowserTab(url, options),
  // 用户主动点击、被守卫拦下的外链：把意图交给渲染层（它知道当前任务），由任务
  // 侧栏的内置浏览器新开标签打开；这里只做投递，不触碰 shell 文档。
  openUserInitiatedExternalLink: (url, correlationId) => {
    const win = mainWindow;
    if (!win || win.isDestroyed() || win.webContents.isDestroyed()) return;
    win.webContents.send(INNER_BROWSER_OPEN_EXTERNAL_LINK_CHANNEL, { url, correlationId });
  },
  // 整页恢复前隐藏两块原生浏览器视图：旧工作台浏览器面板 + 灵犀浏览器接管视图。
  hideEmbeddedBrowserSurfaces: () => {
    browserPanel.hideBrowserView();
    browserWindowManager.hideTakeoverViews();
  },
});

function normalizePlatform(value) {
  if (value === "darwin" || value === "linux") return value;
  if (value === "win32") return "windows";
  return "linux";
}

/** 从启动参数里挑出 OIDC 登录回调 URL；其它自定义协议/网页链接一律不处理。 */
function oidcCallbackLinksFromArgv(argv) {
  return argv
    .slice(1)
    .map((entry) => entry.trim())
    .filter((entry) => entry.length > 0 && mwOidc.isOidcCallbackUrl(entry));
}

// ── OIDC result buffering (flush once the renderer is ready) ────────────

/**
 * Queue an OIDC login result for the renderer. If the window's renderer is
 * already loaded, the result is sent immediately; otherwise it is held until
 * `flushPendingOidcResult()` is called from `ready-to-show` or `did-finish-load`.
 * @param {{ ok: boolean, account?: object, errorId?: string, error?: string, channel?: string }} result
 */
function queueOidcResult(result) {
  // 登录结果事件（成功/失败）：与 OTA/MAF 等主进程事件同一条 OTel logs 出口，
  // 失败带 errorId 与文案，Loki 里可按时间/label 检索（无 span context，属独立事件）。
  const ok = Boolean(result?.ok);
  void emitEgressEvent({
    body: ok ? "auth.login_result" : "auth.login_failed",
    attributes: {
      "event.name": ok ? "auth.login_result" : "auth.login_failed",
      "auth.outcome": ok ? "success" : "failure",
      "auth.error_id": ok ? undefined : result?.errorId ?? "",
      "error.message": ok ? undefined : result?.error ?? "",
    },
  });
  pendingOidcResult = result;
  // The loopback callback (http://127.0.0.1) completes inside the browser, which
  // stays focused. Unlike the deep-link path (open-url/second-instance), nothing
  // returns focus to the app, so bring the window to the foreground ourselves.
  void showMainWindow().catch(handleWindowEntryFailure);
  if (mainWindow?.webContents && !mainWindow.webContents.isLoading()) {
    mainWindow.webContents.send("mobilework:oidc:result", result);
    pendingOidcResult = null;
  }
}

/** Flush the buffered OIDC result to the renderer (called after the page loads). */
function flushPendingOidcResult() {
  if (!pendingOidcResult || !mainWindow?.webContents) return;
  mainWindow.webContents.send("mobilework:oidc:result", pendingOidcResult);
  pendingOidcResult = null;
}

/** read-image VL 后端注册回调：凭据就绪（或轮换后值变化）时注册 /p/pz。 */
function registerVlBackendProxyEntry(vlCredentials) {
  const vlBackend = mwVlBackendProxyEntry(vlCredentials);
  if (vlBackend) upsertProxyProvider(vlBackend.providerId, vlBackend.entry);
}

async function finalizeLoginSession(session) {
  // 会话落库 + 运行时重启 span 包进门控：登录结果已到手但尚未落库完成期间，
  // 旧 token 的自动登出不广播（见 oidc.mjs withLoginInProgress）。
  return mwOidc.withLoginInProgress(() => finalizeLoginSessionInner(session));
}

let loginEffectsSessionId = null;
function resumeCommittedIdentity(state) {
  if (state.phase !== "idle" || !state.identity || state.identity.authSessionId === loginEffectsSessionId) return;
  loginEffectsSessionId = state.identity.authSessionId;
  // 旧运行时已结束后再清共享日志；同身份的引擎重载仍保留本轮用户选择。
  const identity = state.identity;
  initMafSessionDegrade({
    dir: fileLog.logDir,
    onSessions: (sessions) => sendToRenderer("mobilework:maf:session-degraded", { sessions, identity }),
  });
  void searchCredentials.prefetch();
  void mafCredentials.prefetch();
  void modelPolicies.prefetchAll();
  mwOidc.ensureTokenValidationTimer();
  // 登录成功补跑知识百科云同步（启动覆盖对账后的首轮；定时器幂等）。
  void ensureRequiredSystemSkillsBootstrap(identity).then(() => {
    assertExecutionIdentityCurrent(identity);
    startKnowledgeCloudSync();
    return runKnowledgeCloudSyncOnce();
  }).catch((error) => console.warn("[skills] 本轮系统技能准备或云同步已结束", error));
  // read-image VL 网关凭据：登录成功重启同步（幂等，兜住循环未在跑的情形）
  // 并立即强制刷新一轮——云端轮换后无需重启应用即生效（值变化才重注册）。
  startVlBackendCredentialSync(registerVlBackendProxyEntry);
  void runVlBackendCredentialRoundNow({ force: true });
}

async function finalizeLoginSessionInner(session) {
  const account = mwOidc.oidcSessionToAccount(session);
  await mwSaveOidcSession(account, session);
  const identity = captureExecutionIdentity();
  const enrichedAccount = await mwAccountWithSkillDigitalEmployeeDid(account);
  assertExecutionIdentityCurrent(identity);
  return { account: enrichedAccount, identity };
}

/**
 * Process an OIDC deep-link callback URL.
 * Called from `open-url` (macOS) and `second-instance` (all platforms) before
 * the URL reaches the generic deep-link pipeline.
 * @param {string} url
 */
async function handleOidcDeepLink(url) {
  try {
    const result = await mwOidc.handleOidcCallback(url);
    if (result.ok && result.session) {
      const committed = await finalizeLoginSession(result.session);
      queueOidcResult({ ok: true, ...committed });
      // 自动检查不在这里触发:统一等渲染层 boot ready(登录成功且工作区全部加载
      // 完毕)信号,见 registerUpdateIpc 的 autoCheckReady 通道。
    } else {
      queueOidcResult({
        ok: false,
        errorId: result.errorId || mwOidc.OIDC_ERROR_ID.fallback,
        error: result.error || "OIDC 登录失败",
      });
    }
  } catch (error) {
    // 透传语义化 errorId（如登录态保存被钥匙串锁定拒绝），裸错误才回落通用失败。
    queueOidcResult(mwOidc.oidcFailureFromError(error, "OIDC 回调处理异常"));
  }
}

mwOidc.setOidcLoginResultHandler(async (result) => {
  if (result.ok && result.session) {
    const committed = await finalizeLoginSession(result.session);
    // channel 透传（sms/sim）：供渲染层审计日志区分登录方式，不写入 session。
    queueOidcResult({ ok: true, ...committed, channel: result.channel });
    // 自动检查不在这里触发:统一等渲染层 boot ready(登录成功且工作区全部加载
    // 完毕)信号,见 registerUpdateIpc 的 autoCheckReady 通道。
    return;
  }

  queueOidcResult({
    ok: false,
    errorId: result.errorId || mwOidc.OIDC_ERROR_ID.fallback,
    error: result.error || "OIDC 登录失败",
    channel: result.channel,
  });
});

// Auto-logout (token expired / probe failure): notify the renderer so it
// returns to the login page without waiting for the next auth:current call.
// 载荷为结构化事件 { reason, errorId }：reason 仅在需要登录页提示的登出场景
// 携带；errorId 是渲染层 mobilework-error registry 的错误 id（见 oidc.mjs
// OIDC_ERROR_ID），定时校验等静默登出两者均为 null。
mwOidc.setAutoLogoutCallback((event) => {
  // 自动登出 = 认证态失效（token 过期/探活失败等）：记录原因，便于在 ops 里
  // 区分「用户主动登出」与「认证失败被踢」。
  void emitEgressEvent({
    body: "auth.auto_logout",
    attributes: {
      "event.name": "auth.auto_logout",
      "auth.outcome": "failure",
      "auth.logout_reason": event?.reason ?? "",
      "auth.error_id": event?.errorId ?? "",
    },
  });
  sendToRenderer("mobilework:auth:auto-logout", { ...event, snapshotVersion: identitySnapshot().snapshotVersion });
});
mwOidc.setBeforeAutoLogout(async () => {
  promptEnhancement.cancelAll();
  browserPanel.closeAutomationBrowserTabs();
  // 自动登出（探活失效/强制更新）同样放弃在途 SIM 等待，迟到确认不得重新落会话。
  cancelSimLoginPoll();
});
async function routeIncomingOidcCallbacks(urls) {
  for (const url of urls) {
    if (!mwOidc.isOidcCallbackUrl(url)) continue;
    await handleOidcDeepLink(url);
  }
}

function legacyDesktopBootstrapPath() {
  return path.join(desktopPaths.persistent.rootDir, "config", "desktop-bootstrap.json");
}

/**
 * 删除 Den（旧云端控制平面）下线前遗留的 bootstrap 配置。
 * 幂等：文件不存在时静默；失败只告警，不阻断启动。
 */
async function removeLegacyDenBootstrapConfig() {
  try {
    await rm(legacyDesktopBootstrapPath(), { force: true });
  } catch (error) {
    console.warn(
      "[desktop-bootstrap] remove legacy config failed",
      error instanceof Error ? error.message : String(error),
    );
  }
}

// 工作区登记表 CRUD + opencode 配置/命令/技能文件操作已整块拆到
// workspace-store.mjs(零行为变化的纯搬运)。这里只做依赖注入与装配;
// P0d 后 dispatch case 已搬进 ipc/(直接经工厂参数取 store 方法),解构收敛到
// 只剩启动编排(bootRuntimeForSelectedWorkspace / whenReady)与
// runtimeManager / registerMobileWorkIpc 装配真正需要的少数几个。
const workspaceStore = createWorkspaceStore({
  desktopPaths,
  execResult,
  getRuntimeManager: () => runtimeManager,
});
// P2 Step2:登记表(selectedId 三别名 / reconcile)已退役,只保留
// listLocalWorkspacePaths(registerMobileWorkIpc 装配用:工程目录准入校验)。
const { listLocalWorkspacePaths } = workspaceStore;

function execResult(ok, stdout = "", stderr = "", status = ok ? 0 : 1) {
  return { ok, status, stdout, stderr };
}

const desktopRoot = path.resolve(__dirname, "..");

/**
 * LibreOffice 外置组件：状态面与下发入口都在 mobilework/component-service.mjs，
 * 这里只做装配（组件根目录、env 读取、日志、进度广播、装好后的 server 刷新）。
 *
 * 触发方式：渲染层在真正需要时（预览 office 文件 / 打开知识库）经 IPC
 * `mobilework:components:provision-libreoffice` 触发。启动路径既不检查也不下载
 * —— 用户不用文档预览/解析就不该吃一次几百 MB 的流量。
 *
 * 装好后**不重启 server**：server 每次请求都读 config.officeConverterBin
 * （apps/server/src/server.ts 的 officePdfConverterFor），这里就地刷新那一个字段
 * （runtime.mjs#refreshOfficeConverter），用户点完就能直接预览。
 *
 * 进度经 `mobilework:components:provision-progress` 推给渲染层（需求 4.2 的整数进度）。
 * 失败只记日志并返回 failed，其它功能不受影响；按钮可以再点一次重试（失败不锁定）。
 * dev/演示可用 MOBILEWORK_COMPONENT_MOCK=1 走模拟下发（见 component-provision-mock.mjs）。
 */
const libreofficeComponentService = createLibreofficeComponentService({
  getComponentsRoot: () => process.env.MOBILEWORK_COMPONENTS_ROOT,
  readEnv: readRuntimeEnv,
  log: (line) => fileLog.log("main", "info", [`[components] ${line}`]),
  onProgress: (event) => sendToRenderer(COMPONENT_PROGRESS_CHANNEL, event),
  refreshOfficeConverter: () => runtimeManager.refreshOfficeConverter(),
  ...(isComponentMockEnabled() ? { provision: provisionComponentMock } : {}),
});

subscribeIdentity((state) => {
  sendToRenderer("mobilework:identity-state", state);
  // 正常登录、同操作重试提交与本版本冷启动恢复共用一次提交通知。
  resumeCommittedIdentity(state);
});
const runtimeManager = createRuntimeManager({
  readIdentity: () => identitySnapshot().identity,
  onRuntimeState: (state) => sendToRenderer("mobilework:runtime-state", state),
  resolveSearchApiKey: () => searchCredentials.resolveApiKey(),
  app,
  desktopRoot,
  desktopPaths,
});

// 引擎侧专家管理工具的处理端（按 sessionID 解析目标包 → 调既有提案事务）。
const expertManagerControlHost = createExpertManagerControlHost();
setModelProxyExecutionBoundary({ capture: captureExecutionIdentity, assertCurrent: assertExecutionIdentityCurrent });
setMafExecutionBoundary({ capture: captureExecutionIdentity, assertCurrent: assertExecutionIdentityCurrent });
browserWindowManager.executionBoundary = { capture: captureExecutionIdentity, assertCurrent: assertExecutionIdentityCurrent };
browserWindowManager.innerBrowserSso.executionBoundary = browserWindowManager.executionBoundary;
setBeforeIdentityChange((event) => {
  revokeModelProxyRequests();
  revokeMafRequests();
  abortSeedanceForIdentityChange();
  stopMafSessionDegrade();
  promptEnhancement.cancelAll();
  browserPanel.destroyBrowserView();
  for (const sessionId of [...browserWindowManager.windowManagerMap.keys()]) browserWindowManager.closeBrowser(sessionId);
  searchCredentials.clear();
  mafCredentials.clear();
  // 云端模型策略随身份生命周期清空：取消在途拉取并清缓存（迟到的旧身份响应不得
  // 回填），同时清掉会话→能力登记，避免新身份沿用旧身份的云端候选清单。
  modelPolicies.clear();
  clearModelPolicySessions();
  // 知识百科云同步轮询跟随登录身份：登出/换号即停，新登录由登录点重新启动。
  stopKnowledgeCloudSync();
  // 灵犀授权跟随登录身份：登出/换号即删除 lingxi-session.json（不读 store，从不 reject）。
  void resetLingxiForIdentityChange(`identity-change:${event.reason}`);
  // read-image VL 凭据循环不停：凭据是环境级而非身份级，未登录的轮次按
  // 「无 token」整轮跳过（零请求），登录点会强制刷新对账轮换。
  // 不读取排队的 store，避免身份屏障与生命周期队列互等。
  return Promise.allSettled([
    runtimeManager.revokeIdentity(),
    drainIdentityFileGroups().then(async () => {
      resetExpertSessionBindings();
      await clearExpertManagerProposals();
    }),
  ]).then((results) => {
    const failures = results.flatMap((result) => result.status === "rejected" ? [result.reason] : []);
    if (failures.length) throw new AggregateError(failures, "账号资源清理未完成");
  });
});

let runtimeBootstrapPromise = null;
let runtimeBootstrapIdentity = null;
// 启动内务链（专家对账/知识目录/登记表迁移/vault 日志/argv 深链）：在
// prepareRuntimePaths 之后启动、与 createMainWindow 并行执行，不占用首窗时间。
// 排序边：引擎引导（bootRuntimeForSelectedWorkspace）与后台服务链消费
// server.json / 专家池 / 工作区列表前必须 await 本链，保证迁移与对账先于
// engineStart / 实例启动完成（「引擎只启动一次」不变量的组成部分）。
let startupHousekeepingPromise = null;
// 登录启动与后台预热共用同一份服务准备结果，不能提前缓存空模型实例。
let modelServicesReady = null;

const ensureRequiredSystemSkillsBootstrap = createIdentityPreparation({
  capture: captureExecutionIdentity,
  files: (identity, operation) => withIdentityFileGroup(identity, () => runInSkillFileScope(operation)),
  prepare: async () => {
    // 先清除已退役技能的存量副本，再把必装系统技能（REQUIRED_SYSTEM_SKILL_IDS）
    // 统一由启动流程从内置包幂等同步到用户技能目录：preflight 逐文件比对，
    // 内容一致则 skip，不一致则以内置包为准
    // 覆盖（staging + 原子 rename），用户零操作。无内置包的 id 由 installSkillPackage
    // 返回 invalid_skill，记录为非致命失败、不阻断启动（该结果目前无 UI 消费）。
    // 本 promise 由 bootRuntimeWithRequiredSystemSkills 在 engineStart 前 await，
    // 让首次技能发现读取已完成安装的系统资源。后续技能变更使用热发布，
    // 不触发实例重载；安装失败只告警不阻断启动。
    return ensureRequiredSystemSkills({
      removeRetiredSkill: async (id) => removeSkill(sharedSkillRoot(), id),
      ensureSkill: async (id) => {
        const result = await installSkillPackage(sharedSkillRoot(), id, { overwrite: true });
        return result.ok
          ? { ok: true, id, action: result.action ?? "installed" }
          : { ok: false, id, errorCode: result.errorCode ?? "install-failed", error: result.error ?? "安装失败" };
      },
    }).catch((error) => {
      console.warn(
        "[skills] shared system skills install failed; continuing boot",
        error instanceof Error ? error.message : String(error),
      );
      return null;
    }).then(async (required) => {
      // 系统技能云更新通道（组 C）：把渲染层预下载到主进程缓存并标记「待应用」的
      // 技能包在 engineStart 前幂等应用（overwrite:true）。必须在引擎启动前完成：
      // 运行中重写被 opencode watcher 监听的共享技能目录会触发实例 reload
      //（违反「引擎只启动一次」不变量）。fail-open，任何失败只告警不阻断启动。
      try {
        await applyPendingRequiredSkillPackages({ projectDir: sharedSkillRoot() });
      } catch (error) {
        console.warn(
          "[skills] pending system skill apply failed; continuing boot",
          error instanceof Error ? error.message : String(error),
        );
      }
      return required;
    });
  },
});

const ensureAccountHousekeeping = createIdentityPreparation({
  capture: captureExecutionIdentity,
  files: withIdentityFileGroup,
  prepare: async () => {
    // 对账和目录初始化都只读写本机文件；换号等待这一组完整收尾。
    await Promise.all([
      reconcileExpertStore({ opencodeConfigDir: process.env.MOBILE_CODER_CONFIG_DIR })
        .then((result) => {
          if (!result.ok) console.warn("[experts] startup reconcile finished with errors", result.errors);
        }).catch((error) => console.warn("[experts] startup reconcile failed; continuing boot", error)),
      bootstrapKnowledgeDirs().then((result) => {
        if (!result.ok) console.warn("[knowledge] startup bootstrap finished with errors", result.error);
      }).catch((error) => console.warn("[knowledge] startup bootstrap failed; continuing boot", error)),
    ]);
  },
});

const ensureAccountServiceFiles = createIdentityPreparation({
  capture: captureExecutionIdentity,
  files: (identity, operation) => withIdentityFileGroup(identity, () => runInSkillFileScope(operation)),
  prepare: async () => {
      const modelWorkspacePaths = await listRegisteredLocalWorkspacePaths();
      await mwSyncBuiltinModelProjections({ workspacePaths: modelWorkspacePaths })
        .then((r) => {
          if (r?.purged?.length) console.log(`[models] purged retired providers: ${r.purged.join(", ")}`);
          // 结构损坏自愈是破坏性动作（坏文件被隔离），必须留下现场线索。
          const recovery = r?.corruptionRecovery;
          if (recovery?.ok) {
            console.warn(
              `[models] providers.jsonc was structurally corrupt; quarantined to ${recovery.quarantinedPath} and rebuilt from models.json + built-ins`,
            );
          } else if (recovery && !recovery.ok) {
            console.warn(`[models] providers.jsonc recovery failed: ${recovery.error}`);
          }
          // provider 改名是破坏性动作，静默执行会让「模型列表凭空多出一个」无从追查。
          if (r?.migrated?.length) {
            console.warn(`[models] renamed colliding providers: ${r.migrated.map((m) => `${m.from}→${m.to}`).join(", ")}`);
          }
          if (r?.orphanCleanup?.removed?.length) {
            console.log(`[models] removed proxy-port-drift orphans: ${r.orphanCleanup.removed.join(", ")}`);
          }
          if (r?.orphanCleanup?.error) {
            console.warn(`[models] proxy-port-drift orphan cleanup failed: ${r.orphanCleanup.error}`);
          }
          if (r?.failed?.length) console.warn("[models] builtin projection failed", r.failed);
          for (const cleanup of r?.workspaceCleanup ?? []) {
            if (!cleanup.ok) {
              console.warn(`[models] skipped legacy workspace provider cleanup: ${cleanup.workspacePath}`, cleanup);
            } else if (cleanup.changed) {
              console.log(`[models] removed legacy workspace providers: ${cleanup.workspacePath}`);
            }
          }
        })
        .catch((error) => console.warn("[models] builtin projection sync failed", error));
      // 专家旧投影残留清理（PRD §9 Phase 3）：逐工作区删 .mobilework-engine 台账、
      // 台账能证明的 .opencode/agents 受管 copy、历史 merge 进 config 的 agent.* 键，
      // 以及共享技能目录的投影台账。幂等（二次启动全部 noop）；与模型投影的
      // workspaceCleanup 先例一致，逐项 log、失败不阻断启动。
      await cleanupExpertWorkspaceLegacy({ workspacePaths: modelWorkspacePaths })
        .then((r) => {
          for (const workspace of r?.workspaces ?? []) {
            if (!workspace.ok) {
              console.warn(`[experts] legacy workspace cleanup incomplete: ${workspace.path}`, workspace.warnings);
            } else if (workspace.changed) {
              console.log(`[experts] removed legacy expert projections: ${workspace.path}`);
            }
            if (workspace.migratedExpertMeta > 0) {
              console.log(`[experts] migrated ${workspace.migratedExpertMeta} report expert-meta rows into the global store: ${workspace.path}`);
            }
          }
          if (r?.removedSharedLedger) console.log("[experts] removed shared skills projection ledger");
          if (r?.warnings?.length) console.warn("[experts] legacy workspace cleanup warnings", r.warnings);
        })
        .catch((error) => console.warn("[experts] legacy workspace cleanup failed", error));
      await mwProjectCanonicalModelsForBoot()
        .then((r) => {
          if (r?.ok === false) {
            console.warn("[models] boot canonical projection failed", r.error ?? r.projection);
          }
        })
        .catch((error) => console.warn("[models] boot canonical projection error", error));
      // 打包预置模型:若本次打包选择了 preset_model,把 .env.demo.local 里的 PRESET_MODEL_*
      // 落地成一个模型并投影(首启一次,幂等)。默认由渲染层首启写入 localStorage。
      if (isPresetModelEnabled()) {
        await mwSeedPresetModelFromEnv()
          .then((ref) => {
            if (ref) console.log(`[preset-model] seeded default = ${ref.providerID}/${ref.modelID}`);
          })
          .catch((error) => console.warn("[preset-model] seed failed", error));
      }
      try {
        setMcpServersWorkspaceListProvider(listRegisteredLocalWorkspacePaths);
        const workspacePaths = await listRegisteredLocalWorkspacePaths();
        const result = await absorbLegacyWorkspaceMcp({
          workspacePaths,
          overlayRoots: [path.join(desktopPaths.persistent.rootDir, "data")],
          serverConfigPath: process.env.MOBILEWORK_SERVER_CONFIG ?? "",
        });
        if (result.workspaces.length > 0 || result.absorbedNames.length > 0) {
          console.log(
            `[mcp-servers] absorb: ${result.absorbedNames.length} entries, ` +
            `${result.workspaces.filter((w) => w.ok).length}/${result.workspaces.length} workspaces cleaned`,
          );
        }
        const synced = await syncMcpServersToWorkspaces({
          workspacePaths,
          serverConfigPath: process.env.MOBILEWORK_SERVER_CONFIG ?? "",
        });
        const changedCount = synced.workspaces.filter((w) => w.changed).length;
        if (changedCount > 0) {
          console.log(`[mcp-servers] projected to ${changedCount}/${synced.workspaces.length} workspaces`);
        }
      } catch (error) {
        console.warn("[mcp-servers] absorb/sync failed (will retry next launch)", error);
      }
  },
});

function showShutdownScreen() {
  const win = mainWindow;
  if (!win || win.isDestroyed()) return;
  try {
    win.show();
    quitLifecycle.setShutdownDocumentUrl(`data:text/html;charset=utf-8,${encodeURIComponent(`<!doctype html>
<html>
  <head>
    <meta charset="utf-8" />
    <style>
      html, body { height: 100%; margin: 0; background: #0b0b0f; color: #f4f4f5; font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif; }
      body { display: grid; place-items: center; }
      main { display: grid; gap: 10px; justify-items: center; }
      .spinner { width: 22px; height: 22px; border: 2px solid rgba(244,244,245,.25); border-top-color: #f4f4f5; border-radius: 50%; animation: spin .9s linear infinite; }
      .title { font-size: 15px; font-weight: 600; }
      .body { font-size: 13px; color: #a1a1aa; }
      @keyframes spin { to { transform: rotate(360deg); } }
    </style>
  </head>
  <body>
    <main>
      <div class="spinner" aria-hidden="true"></div>
      <div class="title">正在关闭 MobileWork 服务</div>
      <div class="body">正在停止本地任务与后台服务…</div>
    </main>
  </body>
</html>`)}`);
    void win.webContents.loadURL(quitLifecycle.shutdownDocumentUrl).catch(() => undefined);
  } catch {
    // Ignore renderer teardown races during quit.
  }
}

function assertOpenworkServerReady(info) {
  if (!info?.running) {
    throw new Error("OpenWork server did not stay running after startup.");
  }
  if (!info.baseUrl) {
    throw new Error("OpenWork server did not report a base URL after startup.");
  }
  if (!info.ownerToken && !info.clientToken) {
    throw new Error("OpenWork server did not report an access token after startup.");
  }
  return info;
}

// P2 Step2:boot 目标只读 server.json(唯一权威);登记表回退分支与
// MOBILEWORK_BOOT_WORKSPACE_SOURCE env 开关已随登记表退役删除。
// 读不到/为空 → 无 boot 目标 → no-local-workspace skip(既有语义)。
async function readBootWorkspaceSource() {
  const entries = await readServerWorkspaceEntries();
  return {
    workspaces: entries ?? [],
    // 形状对齐登记表状态:selectedId/activeId 置空,让下游回退到
    // workspaces[0](server active 序首项)。
    selectedId: "",
    activeId: null,
  };
}

async function bootRuntimeForSelectedWorkspace(expectedIdentity) {
  const assertCurrent = () => assertExecutionIdentityCurrent(expectedIdentity);
  assertCurrent();
  // 排序边：登记表迁移与专家对账在与建窗并行的内务链里执行，读 server.json /
  // engineStart 前必须等其完成；链早已 resolve 时本 await 开销为零。
  await ensureAccountHousekeeping(expectedIdentity);
  await modelServicesReady;
  assertCurrent();
  await ensureAccountServiceFiles(expectedIdentity);
  assertCurrent();
  // 登录身份 env 的启动注入漏斗：引擎 env 在 spawn 时刻固化，任何 engineStart
  // （预热 / 登录后引导 / 换工作区）前都先从 session.json 信封刷新 process.env
  // （内部含旧 skill-userInfo.json → session.json 的信封迁移）。
  await applySkillIdentityEnv();
  assertCurrent();
  const list = await readBootWorkspaceSource();
  assertCurrent();
  const selectedId = list.selectedId || list.activeId || list.workspaces[0]?.id || "";
  const workspace = selectedId
    ? list.workspaces.find((entry) => entry?.id === selectedId)
    : list.workspaces[0];
  const workspaceRoot = String(workspace?.path ?? "").trim();
  if (!workspaceRoot || workspace?.workspaceType === "remote") {
    const openworkServer = await runtimeManager.ensureService();
    assertCurrent();
    return { ok: true, skipped: true, reason: "no-local-workspace", openworkServer };
  }

  // 启动前发布当前账号的本地规范模型；云端目录到达后通过原生配置监听热更新。
  await mwProjectCanonicalModelsForBoot().catch((error) => {
    console.warn(
      "[boot] canonical model projection before engineStart failed",
      error instanceof Error ? error.message : String(error),
    );
  });

  const workspacePaths = [];
  for (const entry of list.workspaces) {
    if (entry?.workspaceType === "remote") continue;
    const workspacePath = String(entry?.path ?? "").trim();
    if (workspacePath && !workspacePaths.includes(workspacePath)) workspacePaths.push(workspacePath);
  }
  if (!workspacePaths.includes(workspaceRoot)) workspacePaths.unshift(workspaceRoot);

  assertCurrent();
  let bootWorkspace = workspace;
  let bootWorkspaceRoot = workspaceRoot;
  let engine;
  try {
    engine = await runtimeManager.ensureRuntime(workspaceRoot, {
      runtime: "direct",
      workspacePaths,
    });
  } catch (error) {
    assertCurrent();
    if (retainsExistingRuntime(error)) throw error;
    const fallback = list.workspaces.find((entry) => {
      const candidatePath = String(entry?.path ?? "").trim();
      return entry?.workspaceType !== "remote" && candidatePath && candidatePath !== workspaceRoot;
    });
    const fallbackRoot = String(fallback?.path ?? "").trim();
    if (!fallback || !fallbackRoot) throw error;
    console.warn("[runtime] selected workspace failed during boot; trying fallback workspace", {
      selectedWorkspaceId: workspace?.id ?? null,
      fallbackWorkspaceId: fallback.id ?? null,
      error: error instanceof Error ? error.message : String(error),
    });
    const fallbackWorkspacePaths = [
      fallbackRoot,
      ...workspacePaths.filter((entry) => entry !== fallbackRoot && entry !== workspaceRoot),
    ];
    try {
      engine = await runtimeManager.ensureRuntime(fallbackRoot, {
        runtime: "direct",
        workspacePaths: fallbackWorkspacePaths,
      });
    } catch (fallbackError) {
      // 两个工作区都失败:错误体携带两次尝试的工作区与各自错误,渲染层据此呈现
      // blocking boot 错误(审查 A5——渲染层不再自行换工作区重试,依赖本信息)。
      const selectedMessage = error instanceof Error ? error.message : String(error);
      const fallbackMessage = fallbackError instanceof Error ? fallbackError.message : String(fallbackError);
      const combined = new Error(
        `Engine start failed for selected workspace (${workspaceRoot}): ${selectedMessage}; ` +
        `fallback workspace (${fallbackRoot}): ${fallbackMessage}`,
      );
      // 透传错误身份(errorId/errorCode/causeCode)供渲染层解析细分错误码。
      // 优先取用户选中工作区的 tag(它是用户意图的主信号),其次 fallback 的。
      for (const source of [error, fallbackError]) {
        if (Reflect.get(combined, "errorId")) break;
        for (const key of ["errorId", "errorCode", "causeCode"]) {
          const value = typeof source === "object" && source !== null
            ? Reflect.get(source, key)
            : undefined;
          if (typeof value === "string" && value.trim()) combined[key] = value.trim();
        }
      }
      throw combined;
    }
    bootWorkspace = fallback;
    bootWorkspaceRoot = fallbackRoot;
  }
  assertCurrent();
  const openworkServer = assertOpenworkServerReady(engine.openworkServer);
  assertCurrent();
  return { ok: true, skipped: false, engine: engine.engine, openworkServer, workspaceId: bootWorkspace.id ?? null };
}

function ensureRuntimeBootstrap() {
  const identity = captureExecutionIdentity();
  if (!runtimeBootstrapPromise || runtimeBootstrapIdentity !== identity) {
    runtimeBootstrapIdentity = identity;
    runtimeBootstrapPromise = bootRuntimeWithRequiredSystemSkills(() => bootRuntimeForSelectedWorkspace(identity), {
      ensureRequiredSystemSkills: ensureRequiredSystemSkillsBootstrap,
    })
      .then((result) => {
        // 失败结果不缓存:渲染层 withBootRetry 的重试必须能真实重跑 engineStart,
        // 否则一次冷启动失败会被永久缓存,用户只能重启整个客户端。
        // skipped(no-local-workspace / remote-only)同样不缓存:用户随后在同一会话
        // 里创建首个本地工作空间时,runtimeBootstrap IPC 必须重新引导引擎,而不是
        // 复用这份跳过快照。

        return result;
      })
      .catch((error) => {
        const taggedError = typeof error === "object" && error !== null
          ? tagMobileWorkRuntimeError(error)
          : error;
        // 透传错误身份,渲染层 boot 错误页据此展示细分错误码(见
        // docs/fix-records/2026-08-12-engine-boot-workspace-unreachable.md)。
        const result = {
          ok: false,
          error: taggedError instanceof Error ? taggedError.message : String(taggedError),
        };
        for (const key of ["errorId", "errorCode", "causeCode"]) {
          const value = typeof taggedError === "object" && taggedError !== null
            ? Reflect.get(taggedError, key)
            : undefined;
          if (typeof value === "string" && value.trim()) result[key] = value.trim();
        }
        if (taggedError && typeof taggedError === "object") {
          result.retryable = Reflect.get(taggedError, "retryable");
          result.action = Reflect.get(taggedError, "action");
        }
        return result;
      });
  }
  const pending = runtimeBootstrapPromise;
  void pending.finally(() => {
    if (runtimeBootstrapPromise === pending) runtimeBootstrapPromise = null;
  }).catch(() => {});
  return pending;
}

function engineDoctor(options = {}) {
  return runtimeManager.engineDoctor(options);
}

function activeWindowFromEvent(event) {
  return BrowserWindow.fromWebContents(event.sender) ?? mainWindow ?? undefined;
}

function macosVibrancyForCurrentTheme() {
  return nativeTheme.shouldUseDarkColors ? "under-window" : "sidebar";
}

/** 窗口未画出内容前的底色，与页面顶栏连片，避免缩放时闪白。 */
function windowsChromeBackground() {
  return nativeTheme.shouldUseDarkColors ? "#2F3034" : "#F8FAFF";
}

function applyWindowsWindowBackground(window) {
  if (process.platform !== "win32" || !window || window.isDestroyed()) return;
  window.setBackgroundColor(windowsChromeBackground());
}

function publishWindowChrome(win) {
  if (!win || win.isDestroyed()) return;
  try {
    win.webContents.send("mobilework:window-chrome", { maximized: win.isMaximized() });
  } catch {
    // 窗口正在关闭。
  }
}

function applyNativeTheme(mode) {
  nativeTheme.themeSource = mode;

  if (process.platform === "darwin") {
    mainWindow?.setVibrancy(macosVibrancyForCurrentTheme());
    mainWindow?.setBackgroundColor("#00000001");
    return true;
  }

  applyWindowsWindowBackground(mainWindow);
  return true;
}

// 内网办公网校验缓存:app.whenReady 预热一次,登录页挂载时的 officeNetworkCheck
// IPC 直接复用在途 promise / 30s 内的结果,不再串行等满 5s 探测。仅缓存可达
// (reachable)或跳过(skipped,fail-open)的结果;探测失败不缓存——否则网络恢复
// 后登录页「重新检测」仍会拿到 30s 前缓存的失败,必须重启应用才能通过。
const OFFICE_NETWORK_CHECK_TTL_MS = 30_000;
let officeNetworkCheckCache = null;
let officeNetworkCheckPromise = null;

function ensureOfficeNetworkCheck() {
  if (officeNetworkCheckCache && Date.now() - officeNetworkCheckCache.ts < OFFICE_NETWORK_CHECK_TTL_MS) {
    return Promise.resolve(officeNetworkCheckCache.result);
  }
  if (!officeNetworkCheckPromise) {
    const startedAt = Date.now();
    officeNetworkCheckPromise = checkOfficeNetwork()
      .then((result) => {
        // 探测结局必须落盘:省侧「门户能开但客户端报网络连接失败」这类工单,
        // 没有目标地址与错误详情就无法归因(代理可达性 / 防火墙 / DNS 各走各的
        // 修复路径)。失败为 warn、成功为 info。
        fileLog.log("main", result.reachable || result.skipped ? "info" : "warn", [
          `[network-check] office probe target=${result.target ?? "(none)"} reachable=${result.reachable} skipped=${result.skipped}` +
          `${result.status ? ` status=${result.status}` : ""}${result.error ? ` error=${result.error}` : ""} (${Date.now() - startedAt}ms)`,
        ]);
        if (result.reachable || result.skipped) {
          officeNetworkCheckCache = { ts: Date.now(), result };
        }
        return result;
      })
      .finally(() => {
        officeNetworkCheckPromise = null;
      });
  }
  return officeNetworkCheckPromise;
}

// handleDesktopInvoke 的 case 簇已按域拆到 ipc/(零行为变化的纯搬运);
// 这里只做依赖注入与装配,channel 注册见下方「mobilework:desktop」。
const loginItemController = createLoginItemController({
  platform: process.platform,
  argv: process.argv,
  execPath: process.execPath,
  isPackaged: app.isPackaged,
  productName: APP_NAME,
  appId: APP_IDENTIFIER,
  systemHomeDir: desktopPaths.systemHomeDir,
  getElectronLoginItemSettings: (options) => app.getLoginItemSettings(options),
  setElectronLoginItemSettings: (settings) => app.setLoginItemSettings(settings),
});
// 一次性工作区提示：渲染层启动后经 workspaceTakeNotices 取一次（旧数据领取、
// 被隔离过滤掉的登记）。放在装配处，登录期产生的提示也能被下一次 drain 取到。
const workspaceNotices = createWorkspaceNoticeQueue();

// ── 渲染层高危能力的路径 / 出网授权（安全整改 #60）──────────────────────
// trusted-ipc 只保证「调用来自主窗口主框架」，无法区分用户意图与渲染层内被注入的
// 脚本。这里在能力入口再做一层主进程侧授权：路径只信主进程登记/确认过的来源，
// 出网只信 loopback + 端点 SSOT 派生 origin + 已登记远程工作区。纯策略在
// security/desktop-capability-policy.mjs，本段只做 Electron 注入（工作区、确认框、日志）。
async function listRegisteredLocalWorkspaceRoots() {
  // 双来源：运行时登记的已知工作区（server-state/token-store 并集）+ server.json 在册
  // 本地工作区。运行时尚不可用时仍能按 server.json 判定，避免终端/路径能力误拒绝。
  const roots = new Set();
  try {
    for (const workspacePath of await listLocalWorkspacePaths()) {
      if (typeof workspacePath === "string" && workspacePath.trim()) roots.add(workspacePath);
    }
  } catch {
    // 运行时未就绪：忽略，继续用 server.json。
  }
  try {
    for (const entry of (await readServerWorkspaceEntries()) ?? []) {
      if (entry.workspaceType !== "remote" && typeof entry.path === "string" && entry.path.trim()) {
        roots.add(entry.path);
      }
    }
  } catch {
    // 登记表不可读：按「未登记」处理（能力侧 fail-closed），不放宽。
  }
  return [...roots];
}

const SECURITY_CONFIRM_BUTTONS = Object.freeze(["允许", "取消"]);

/** 原生确认：默认选中「取消」，回车/关闭都按拒绝处理。 */
async function confirmSecurityAction({ title, message, detail }) {
  const win = mainWindow && !mainWindow.isDestroyed() ? mainWindow : null;
  if (!win) return false;
  const result = await dialog.showMessageBox(win, {
    type: "warning",
    buttons: [...SECURITY_CONFIRM_BUTTONS],
    defaultId: 1,
    cancelId: 1,
    noLink: true,
    title,
    message,
    detail,
  });
  return result.response === 0;
}

/** 允许主进程代发请求的 origin：端点 SSOT 派生 + 已登记远程工作区 + 显式登记项。 */
async function listAllowedFetchOrigins() {
  const origins = [
    originOf(gatewayOrigin()),
    originOf(cloudWebOrigin()),
    originOf(portalBaseUrl()),
    originOf(process.env.OIDC_BASE_URL),
    // 语音实时链路（OpenAI Realtime 的 SDP 交换，见 voice-panel）是显式登记的
    // 第三方出网目标；Den 下线后不再登记遗留云端域名（无渲染层消费者）。
    "https://api.openai.com",
  ];
  try {
    const entries = await readServerWorkspaceEntries();
    for (const entry of entries ?? []) {
      if (entry.workspaceType !== "remote") continue;
      for (const raw of [entry.baseUrl, entry.openworkHostUrl]) {
        if (typeof raw === "string" && raw.trim()) origins.push(originOf(raw));
      }
    }
  } catch {
    // 读不到登记表时按「没有远程工作区」处理：不因此放宽。
  }
  return origins.filter((value) => typeof value === "string" && value.trim());
}

const pathAccess = createPathAccessBroker({
  getWorkspaceRoots: listRegisteredLocalWorkspaceRoots,
  getSensitiveContext: () => ({
    platform: process.platform,
    dataRoots: [
      desktopPaths.persistent.rootDir,
      desktopPaths.runtime?.xdgDataHome,
      fileLog.logDir,
      app.getPath("userData"),
    ].filter((value) => typeof value === "string" && value.trim()),
  }),
  confirm: async ({ label, targetPath }) =>
    confirmSecurityAction({
      title: "确认本机文件操作",
      message: `MobileWork 请求${label}以下工作区之外的本机路径`,
      detail:
        `${targetPath}\n\n该路径不在已登记的工作区中。仅当你确认这是自己发起的操作时才允许；` +
        "被注入的页面内容不应触发此类操作。",
    }),
  log: (level, message) => fileLog.log("main", level, [message]),
});
const saveFileGrants = createOneShotPathGrants();
const fetchOriginPolicy = createFetchOriginPolicy({ getAllowedOrigins: listAllowedFetchOrigins });

const handleDesktopInvoke = createDesktopInvoke({
  assertExecutionIdentityCurrent,
  workspaceStore,
  workspaceNotices,
  execResult,
  openPath: (target) => shell.openPath(target),
  readServerWorkspaceEntries,
  runtimeManager,
  ensureRuntimeBootstrap,
  engineDoctor,
  ensureOfficeNetworkCheck,
  readBuildInfo,
  isPresetModelEnabled,
  saveWindowClosePref,
  ensureTray,
  activeWindowFromEvent,
  applyNativeTheme,
  setApplicationMenuVisible,
  getWindowClosePref: () => windowClosePref,
  setActiveSessionCount: (value) => {
    activeSessionCount = value;
    return activeSessionCount;
  },
  desktopPaths,
  getLoginItemSettings: () => loginItemController.get(),
  setLoginItemSettings: (enabled) => loginItemController.set(enabled),
  setMinimumContentWidth,
  setMinimumContentHeight,
  setGuideSidebarWidthMinimum,
  setBrowserUiZoomFactor: (factor) => browserWindowManager.setUiZoomFactor(factor),
  pathAccess,
  saveFileGrants,
  fetchOriginPolicy,
});

function sendJsonResponse(response, statusCode, payload) {
  response.writeHead(statusCode, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
  });
  response.end(JSON.stringify(payload));
}

/** 取 W3C traceparent 请求头（Node http 的 header 值可能是数组）。 */
function readTraceparentHeader(request) {
  const raw = request?.headers?.traceparent;
  const value = Array.isArray(raw) ? raw[0] : raw;
  return typeof value === "string" ? value.trim() : "";
}

function readJsonRequestBody(request) {
  return new Promise((resolve, reject) => {
    let raw = "";
    request.setEncoding("utf8");
    request.on("data", (chunk) => {
      raw += chunk;
      if (raw.length > 128_000) {
        reject(new Error("Request body too large"));
        request.destroy();
      }
    });
    request.on("end", () => {
      if (!raw.trim()) {
        resolve({});
        return;
      }
      try {
        resolve(JSON.parse(raw));
      } catch {
        reject(new Error("Request body must be JSON"));
      }
    });
    request.on("error", reject);
  });
}

let uiControlDiscoveryRevision = 0;
let uiControlDiscoveryWriteQueue = Promise.resolve(false);

function uiControlDiscoveryDocument(port) {
  return {
    version: 2,
    app: APP_NAME,
    identifier: APP_IDENTIFIER,
    platform: process.platform,
    baseUrl: `http://127.0.0.1:${port}`,
    token: uiControlToken,
  };
}

function queueUiControlDiscoveryWrite() {
  if (!uiControlDiscoveryPath || !uiControlServer) return Promise.resolve(false);
  const address = uiControlServer.address();
  const port = typeof address === "object" && address ? address.port : null;
  if (!port) return Promise.resolve(false);
  uiControlDiscoveryRevision += 1;
  const ticket = uiControlDiscoveryRevision;
  const outputPath = uiControlDiscoveryPath;
  const temporaryPath = `${outputPath}.${process.pid}.${ticket}.tmp`;

  const write = async () => {
    if (ticket !== uiControlDiscoveryRevision || outputPath !== uiControlDiscoveryPath) return false;
    const serialized = `${JSON.stringify(uiControlDiscoveryDocument(port), null, 2)}\n`;
    const handle = await open(temporaryPath, "w", 0o600);
    try {
      await handle.writeFile(serialized, { encoding: "utf8" });
      await handle.sync();
    } finally {
      await handle.close();
    }
    if (ticket !== uiControlDiscoveryRevision || outputPath !== uiControlDiscoveryPath) {
      await rm(temporaryPath, { force: true }).catch(() => undefined);
      return false;
    }
    await rename(temporaryPath, outputPath);
    if (ticket !== uiControlDiscoveryRevision || outputPath !== uiControlDiscoveryPath) {
      void queueUiControlDiscoveryWrite();
      return false;
    }
    return true;
  };
  uiControlDiscoveryWriteQueue = uiControlDiscoveryWriteQueue.then(write, write);
  return uiControlDiscoveryWriteQueue;
}

function authorizedUiControlRequest(request) {
  const auth = request.headers.authorization ?? "";
  return auth === `Bearer ${uiControlToken}`;
}

function jsonForJavaScript(value) {
  return JSON.stringify(JSON.stringify(value === undefined ? null : value));
}

async function evaluateOpenworkControl(expression, options = {}) {
  const win = await createMainWindow();
  options.assertCurrent?.();
  if (options.focus === true) {
    revealFromLoginHidden();
    win.show();
    if (win.isMinimized()) win.restore();
    win.focus();
  }
  return win.webContents.executeJavaScript(expression, true);
}

async function runOpenworkControlCommand(command, args = {}, options = {}) {
  const argsJsonLiteral = jsonForJavaScript(args);
  if (command === "snapshot") {
    return evaluateOpenworkControl(`(async () => {
      const control = window.__openworkControl;
      if (!control) return { ok: false, error: "OpenWork control surface is not available yet." };
      control.setEnabled?.(true);
      return { ok: true, ...control.snapshot() };
    })()`, options);
  }
  if (command === "actions") {
    return evaluateOpenworkControl(`(async () => {
      const control = window.__openworkControl;
      if (!control) return { ok: false, error: "OpenWork control surface is not available yet." };
      control.setEnabled?.(true);
      return { ok: true, actions: control.listActions() };
    })()`, options);
  }
  if (command === "execute") {
    const browserAction = args?.actionId === "browser.open_url";
    return evaluateOpenworkControl(`(async () => {
      const control = window.__openworkControl;
      const input = JSON.parse(${argsJsonLiteral});
      if (!control) return { ok: false, error: "OpenWork control surface is not available yet." };
      if (!input || typeof input.actionId !== "string" || !input.actionId.trim()) {
        return { ok: false, error: "Missing OpenWork actionId." };
      }
      if (input.actionId !== "browser.open_url") control.setEnabled?.(true);
      return control.execute(input.actionId, input.args ?? {}, true);
    })()`, { ...options, focus: !browserAction });
  }
  return { ok: false, error: `Unknown OpenWork control command: ${command}` };
}

async function startUiControlServer() {
  if (uiControlServer) return;
  uiControlServer = createServer(async (request, response) => {
    try {
      const url = new URL(request.url ?? "/", "http://127.0.0.1");
      if (request.method === "GET" && url.pathname === "/health") {
        sendJsonResponse(response, 200, { ok: true, app: APP_NAME, version: 1 });
        return;
      }
      if (!authorizedUiControlRequest(request)) {
        sendJsonResponse(response, 401, { ok: false, error: "Unauthorized" });
        return;
      }
      if (request.method === "POST" && url.pathname === MAF_MODERATE_PATH) {
        try {
          sendJsonResponse(response, 200, await moderateMafFromRequest(() => readJsonRequestBody(request), {
            // 引擎侧 maf-shield 从 run trace registry 查到 traceparent 后注入；主进程把
            // MAF span 挂到该 run 的 trace 下（同一条链路）。缺失/非法时退回独立 trace。
            parentTraceparent: readTraceparentHeader(request),
          }));
        } catch (error) {
          // 两类失败必须分开：配置没拉到 → 机器可读原因码，引擎侧据此立刻降级并换
          // 「配置信息拉取失败，请重试」的话术（不重试，宿主已重试过）；其余（超时/
          // 网络/非 200）→ 保持原样，引擎侧按既有的 fail-close + 退避重试处理。
          sendJsonResponse(response, 503, {
            ok: false,
            error: error instanceof MafConfigUnavailableError
              ? MAF_CONFIG_UNAVAILABLE_CODE
              : "MAF 审核服务暂时不可用",
          });
        }
        return;
      }
      const identity = captureExecutionIdentity();
      const assertCurrent = () => assertExecutionIdentityCurrent(identity);
      const readBody = async () => {
        const input = await readJsonRequestBody(request);
        assertCurrent();
        return input;
      };
      if (request.method === "POST" && url.pathname.startsWith("/expert-manager/")) {
        const input = await readBody();
        const result = await withIdentityFileGroup(identity, () => runInSkillFileScope(() => routeExpertManagerControl({
          method: request.method,
          pathname: url.pathname,
          input,
          host: expertManagerControlHost,
        })));
        assertCurrent();
        sendJsonResponse(response, result.statusCode, result.body);
        return;
      }
      if (request.method === "GET" && url.pathname === "/snapshot") {
        sendJsonResponse(response, 200, await runOpenworkControlCommand("snapshot", {}, { assertCurrent }));
        return;
      }
      if (request.method === "GET" && url.pathname === "/actions") {
        sendJsonResponse(response, 200, await runOpenworkControlCommand("actions", {}, { assertCurrent }));
        return;
      }
      if (request.method === "POST" && url.pathname === "/inner-browser/open-url") {
        const input = await readBody();
        sendJsonResponse(response, 200, await browserWindowManager.openUrlWithSso(
          input?.sourceSessionId, input?.url, input?.sameTab,
        ));
        return;
      }
      if (request.method === "POST" && url.pathname === INNER_BROWSER_TOOLS_PATH) {
        const input = await readBody();
        sendJsonResponse(response, 200, await browserWindowManager.automation.execute(input));
        return;
      }
      if (request.method === "POST" && url.pathname === "/inner-browser/show-takeover") {
        const input = await readBody();
        sendJsonResponse(response, 200, browserWindowManager.noticeManual(input?.sourceSessionId));
        return;
      }
      if (request.method === "POST" && url.pathname === "/inner-browser/close") {
        const input = await readBody();
        sendJsonResponse(response, 200, browserWindowManager.closeBrowser(input?.sourceSessionId));
        return;
      }
      if (request.method === "POST" && url.pathname === "/inner-browser/show-message") {
        const input = await readBody();
        sendJsonResponse(
          response,
          200,
          browserWindowManager.sendMessage(input?.sourceSessionId, input?.message),
        );
        return;
      }
      if (request.method === "POST" && url.pathname === "/inner-browser/sso/systems") {
        const input = await readBody();
        sendJsonResponse(response, 200, await browserWindowManager.listSsoSystems({forceRefresh: input?.forceRefresh === true,}));
        return;
      }
      if (request.method === "POST" && url.pathname === "/inner-browser/sso/open") {
        const input = await readBody();
        const result = await browserWindowManager.openSsoSystem(
          input,
          async (sourceSessionId, url) => {
            assertCurrent();
            const execution = await runOpenworkControlCommand("execute", {
              actionId: "inner_browser.open_url",
              args: { sourceSessionId, url },
            }, { assertCurrent });
            return execution?.ok === true && execution.result?.ok === true;
          },
        );
        sendJsonResponse(response, 200, result);
        return;
      }
      if (request.method === "POST" && url.pathname === "/execute") {
        const input = await readBody();
        sendJsonResponse(response, 200, await runOpenworkControlCommand("execute", input, { assertCurrent }));
        return;
      }
      sendJsonResponse(response, 404, { ok: false, error: "Not found" });
    } catch (error) {
      sendJsonResponse(response, 500, {
        ok: false,
        causeCode: "ui_control_failed",
        message: "界面控制服务暂时无法处理该请求。",
      });
    }
  });
  await new Promise((resolve, reject) => {
    uiControlServer.once("error", reject);
    uiControlServer.listen(0, "127.0.0.1", () => resolve(undefined));
  });
  const address = uiControlServer.address();
  const port = typeof address === "object" && address ? address.port : null;
  if (!port) throw new Error("Could not start OpenWork UI control bridge.");
  uiControlDiscoveryPath = path.join(app.getPath("userData"), "openwork-ui-control.json");
  await queueUiControlDiscoveryWrite();
  // Make the discovery path available to child processes (server → managed OpenCode → plugin).
  process.env.MOBILEWORK_UI_CONTROL_DISCOVERY = uiControlDiscoveryPath;
}

async function stopUiControlServer() {
  if (uiControlDiscoveryPath) {
    await rm(uiControlDiscoveryPath, { force: true }).catch(() => undefined);
    uiControlDiscoveryPath = null;
  }
  if (!uiControlServer) return;
  await new Promise((resolve) => uiControlServer.close(() => resolve(undefined)));
  uiControlServer = null;
}

// ── 壳文档 origin 迁移（file:// → mobilework-shell://）────────────────────
// 旧 origin 的 localStorage 由隐藏的 file:// 空白页读出，壳 preload 在主世界脚本
// 之前写入新 origin；写完 preload 发 done，这里落 marker，后续启动不再读旧 storage。
let shellStorageMigrationSnapshot = null;
let shellStorageMigrationPromise = null;

function shellStorageMigrationMarkerPath() {
  return path.join(app.getPath("userData"), SHELL_STORAGE_MIGRATION_MARKER);
}

function markShellStorageMigrationDone() {
  try {
    writeFileSync(shellStorageMigrationMarkerPath(), `${new Date().toISOString()}\n`, "utf8");
  } catch (error) {
    console.warn("[shell-storage-migration] failed to write marker", error);
  }
}

async function readLegacyShellStorage() {
  if (!app.isPackaged) return null;
  if (existsSync(shellStorageMigrationMarkerPath())) return null;

  const page = path.join(process.resourcesPath, "app-dist", "storage-migration.html");
  if (!existsSync(page)) {
    console.warn("[shell-storage-migration] storage-migration.html missing; skipping");
    markShellStorageMigrationDone();
    return null;
  }

  const win = new BrowserWindow({
    show: false,
    webPreferences: {
      backgroundThrottling: false,
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });
  try {
    await win.loadFile(page);
    const raw = await win.webContents.executeJavaScript(
      "JSON.stringify(Object.entries(localStorage))",
      true,
    );
    const entries = normalizeShellStorageEntries(raw);
    if (!entries) {
      console.warn("[shell-storage-migration] legacy storage snapshot is malformed; retry next launch");
      return null;
    }
    if (entries.length === 0) {
      markShellStorageMigrationDone();
      return null;
    }
    return entries;
  } catch (error) {
    console.warn("[shell-storage-migration] failed to read legacy storage; retry next launch", error);
    return null;
  } finally {
    if (!win.isDestroyed()) win.destroy();
  }
}

function ensureShellStorageMigration() {
  if (!shellStorageMigrationPromise) {
    shellStorageMigrationPromise = readLegacyShellStorage()
      .then((entries) => {
        shellStorageMigrationSnapshot = entries;
      })
      .catch((error) => {
        console.warn("[shell-storage-migration] migration read failed", error);
        shellStorageMigrationSnapshot = null;
      });
  }
  return shellStorageMigrationPromise;
}

// ---- 运行期组件解压：窗口建好之后才启动，解压跑在独立 Node 进程 ----
//
// 历史问题：解压在 app.whenReady() 里以同步 spawnSync 跑在主线程序列上，事件循环被占满
// （实测首窗等 14.5–118s 才出来）。现在组件根路径照旧在建窗前设好（只是路径），解压动作
// 交给 components-extraction.mjs 用 `ELECTRON_RUN_AS_NODE=1` 拉起的 worker 进程。
// 组件根在 whenReady 里就确定（任何依赖组件的功能启动前需设好 env），解压随后由窗口建成触发。
let componentsRootForExtraction = null;

function logComponentExtraction(level, message) {
  fileLog.log("main", level, [`[components] ${message}`]);
  if (level === "warn" || level === "error") console.error(`[components] ${message}`);
  else console.log(`[components] ${message}`);
}

function handleWindowEntryFailure(error) {
  if (error instanceof ShellWindowClosedError) return;
  shellRecovery.handleBootstrapFailure(error instanceof Error ? error.message : String(error));
}

function createMainWindow(source = "create-main-window") {
  shellDiagnostics.windowRequested(mainWindow, source);
  // 窗口对象存在不代表文档已加载；激活、托盘和第二实例必须共用这次完整创建。
  if (!mainWindowCreationPromise) {
    mainWindowCreationPromise = Promise.resolve().then(buildMainWindow);
  }
  return mainWindowCreationPromise;
}

async function buildMainWindow() {

  const preloadPath = path.join(__dirname, "preload.mjs");
  const initialWindowState = resolveInitialMainWindowState({
    persistedState: persistedMainWindowState,
    displays: screen.getAllDisplays(),
    primaryDisplay: screen.getPrimaryDisplay(),
  });
  persistedMainWindowState = initialWindowState;
  const windowAppearanceOptions = {};
  if (process.platform === "darwin") {
    Object.assign(windowAppearanceOptions, {
      backgroundColor: "#00000001",
      titleBarStyle: "hiddenInset",
      vibrancy: macosVibrancyForCurrentTheme(),
      visualEffectState: "active",
    });
  } else if (process.platform === "win32") {
    // 不用 Window Controls Overlay：系统按钮画在网页之上，弹层盖不住。
    // 三颗按钮改由页面绘制。thickFrame 保留缩放边框、阴影和拖到屏幕边缘的吸附。
    Object.assign(windowAppearanceOptions, {
      frame: false,
      thickFrame: true,
      backgroundColor: windowsChromeBackground(),
    });
  }

  const win = new BrowserWindow({
    ...initialWindowState.bounds,
    title: IN_APP_PRODUCT_NAME,
    show: false,
    ...windowAppearanceOptions,
    ...(APP_ICON_IMAGE && !APP_ICON_IMAGE.isEmpty() ? { icon: APP_ICON_IMAGE } : {}),
    webPreferences: {
      // 壳文档走 standard + codeCache 的 mobilework-shell://；让首次执行就写 V8
      // code cache，而不是等 heat check 在后续运行才落盘（实测不开时第二次冷启动
      // 仍要重新编译 9MB 入口 bundle）。
      v8CacheOptions: "bypassHeatCheck",
      // The renderer owns session dispatch + event streams; keep it running
      // while hidden/minimized so background tasks are not interrupted.
      backgroundThrottling: false,
      preload: preloadPath,
      additionalArguments: [SHELL_DOCUMENT_POLICY_ARGUMENT],
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
      // staff 聊天页等第三方页面带 X-Frame-Options: sameorigin，iframe 无法内嵌；
      // webview 是独立 WebContents（顶层导航语义），不受该头限制。
      webviewTag: true,
      // 打包禁用 DevTools 时:devTools:false 让 openDevTools()/F12/菜单一律失效。
      devTools: !isDevToolsDisabled(),
    },
  });
  mainWindow = win;
  shellDiagnostics.observeWindow(win);
  applyApplicationMenuVisibility(win);
  applyMinimumContentSize(win);
  shellRecovery.installMainWindowRequestGuard(win);

  win.on("move", () => {
    scheduleMainWindowStatePersist(win);
    scheduleMinimumContentSizeRefresh(win);
  });
  win.on("resize", () => {
    scheduleMainWindowStatePersist(win);
  });
  win.on("minimize", () => {
    persistMainWindowState(win);
  });
  win.on("maximize", () => {
    persistMainWindowState(win);
    publishWindowChrome(win);
  });
  const refreshRestoredWindow = () => {
    setImmediate(() => {
      reconcileMainWindowBounds(win);
      scheduleMinimumContentSizeRefresh(win);
      scheduleMainWindowStatePersist(win);
    });
  };
  win.on("unmaximize", () => {
    persistMainWindowState(win);
    publishWindowChrome(win);
    refreshRestoredWindow();
  });
  win.on("restore", () => {
    refreshRestoredWindow();
    publishWindowChrome(win);
  });
  win.on("leave-full-screen", refreshRestoredWindow);

  // Mirror renderer diagnostics into renderer.log. console-message captures the
  // page's console without touching apps/app; render-process-gone/unresponsive
  // catch the white-screen class of failures that never reach the console.
  win.webContents.on("console-message", (details) => {
    const location = details.sourceId ? ` (${details.sourceId}:${details.lineNumber})` : "";
    fileLog.log("renderer", details.level ?? "info", [`${details.message}${location}`]);
  });
  win.webContents.on("render-process-gone", (_event, details) => {
    fileLog.log("renderer", "error", [`render process gone: reason=${details.reason} exitCode=${details.exitCode}`]);
  });
  win.webContents.on("unresponsive", () => {
    fileLog.log("renderer", "error", ["renderer became unresponsive"]);
  });

  // 兜底:禁用 DevTools 时拦截 F12 / Ctrl+Shift+I / Cmd+Alt+I 等快捷键(devTools:false
  // 已让它们无效,这里再显式吞掉,避免任何按键副作用)。
  if (isDevToolsDisabled()) {
    win.webContents.on("before-input-event", (event, input) => {
      const key = (input.key ?? "").toLowerCase();
      const mod = input.control || input.meta;
      if (
        key === "f12" ||
        (mod && input.shift && key === "i") ||
        (mod && input.alt && key === "i") ||
        (mod && input.shift && key === "c") ||
        (mod && input.shift && key === "j")
      ) {
        event.preventDefault();
      }
    });
  }

  if (isDevMode) {
    win.on("page-title-updated", (event) => {
      event.preventDefault();
      win?.setTitle(IN_APP_PRODUCT_NAME);
    });
    win.setTitle(IN_APP_PRODUCT_NAME);
  }

  win.once("ready-to-show", () => {
    if (isDevMode) {
      win?.setTitle(IN_APP_PRODUCT_NAME);
    }
    const hideForLogin = loginHiddenLaunch;
    if (!hideForLogin) {
      // maximize 也会亮窗，必须等首屏就绪，不能在 loadURL 前恢复最大化。
      if (initialWindowState.maximized) win?.maximize();
      win?.show();
    } else if (process.platform === "darwin") {
      app.dock?.hide();
    }
    // 首次可见与文档完成的先后不固定，两个事件均投递尚未交付的登录结果。
    flushPendingOidcResult();
  });

  // 关闭按钮响应逻辑(设置 → 系统设置 · 窗口关闭行为偏好):
  //   - minimize(默认):拦截关闭,隐藏到系统托盘,后台常驻
  //   - quit:有执行中的任务时先确认，再退出应用
  // 退出意图已确认或系统退出时不拦截，走正常关闭。
  win.on("close", (event) => {
    persistMainWindowState(win);
    if (quitLifecycle.isQuitting) return;
    if (windowClosePref === "minimize" && ensureTray()) {
      event.preventDefault();
      win?.hide();
      if (process.platform === "darwin") app.dock?.hide();
      return;
    }
    if (windowClosePref === "quit") {
      event.preventDefault();
      void requestUserQuit();
      return;
    }
    // 托盘不可用：保持原有退出兜底。
    quitLifecycle.requestQuit();
    app.quit();
  });

  win.on("closed", () => {
    if (minimumContentSizeRefreshTimer) {
      clearTimeout(minimumContentSizeRefreshTimer);
      minimumContentSizeRefreshTimer = null;
    }
    if (windowStatePersistTimer) {
      clearTimeout(windowStatePersistTimer);
      windowStatePersistTimer = null;
    }
    browserPanel.destroyBrowserView();
    shellRecovery.notifyMainWindowClosed(win);
    if (mainWindow === win) {
      mainWindow = null;
      mainWindowCreationPromise = null;
    }
  });

  shellRecovery.installMainWindowNavigationGuards(win);
  win.webContents.on("did-finish-load", flushPendingOidcResult);
  browserWindowManager.createWindow(
    win,
    () => runOpenworkControlCommand(
      "execute",
      { actionId: "inner_browser.open_url", args: {} },
    ),
    createTrustedIpcMainFacade(ipcMain, {
      role: IPC_SENDER_ROLES.INNER_BROWSER,
      authorize: (event, role) =>
        authorizeIpcSender(event, IPC_SENDER_ROLES.SHELL_MAIN) ||
        authorizeIpcSender(event, role),
      onDenied: logDeniedIpc,
    }),
  );

  // 迁移的隐藏窗口必须在主窗口**存在之后**再创建：否则隐藏窗口销毁时
  // window-all-closed 会在 Linux/Windows 上直接退出应用。此时主窗口尚未 loadURL，
  // preload 也不会执行，快照仍早于页面脚本。
  await ensureShellStorageMigration();

  const loadStartedAt = Date.now();
  console.log("[boot] shell document loading");
  if (!await shellRecovery.loadInitialDocument(win)) throw new ShellWindowClosedError();
  console.log(`[boot] shell document loaded in ${Date.now() - loadStartedAt}ms`);

  return win;
}

// 壳 preload 在页面脚本前同步取一次旧 origin 快照；只对可信壳文档回应。
ipcMain.on(SHELL_STORAGE_MIGRATION_REQUEST, (event) => {
  // 只回应主窗口，避免其他文档先发 done 把快照清掉。
  if (!mainWindow || mainWindow.isDestroyed() || event.sender !== mainWindow.webContents) {
    event.returnValue = null;
    return;
  }
  const senderUrl = event.senderFrame?.url ?? event.sender.getURL();
  if (!isTrustedShellDocumentUrl(senderUrl, SHELL_DOCUMENT_POLICY) || !shellStorageMigrationSnapshot) {
    event.returnValue = null;
    return;
  }
  event.returnValue = { entries: shellStorageMigrationSnapshot };
});
ipcMain.on(SHELL_STORAGE_MIGRATION_DONE, (event) => {
  if (!mainWindow || mainWindow.isDestroyed() || event.sender !== mainWindow.webContents) return;
  const senderUrl = event.senderFrame?.url ?? event.sender.getURL();
  if (!isTrustedShellDocumentUrl(senderUrl, SHELL_DOCUMENT_POLICY)) return;
  if (!shellStorageMigrationSnapshot) return;
  shellStorageMigrationSnapshot = null;
  markShellStorageMigrationDone();
});

shellIpcMain.handle("mobilework:open-logs-directory", async () => {
  const openError = await shell.openPath(fileLog.logDir);
  return { path: fileLog.logDir, error: openError || null };
});
shellIpcMain.handle("mobilework:desktop", handleDesktopInvoke);
shellIpcMain.handle("mobilework:shell:openExternal", async (_event, url) => {
  // 外链协议白名单（序号 61）：只有 http(s)/mailto 可以交给操作系统打开。
  // 壳渲染层失陷时，file:/smb:/openwork:/任意自定义协议会借系统注册的处理器拉起
  // 本机应用；这里统一拒绝并审计。日志用脱敏 URL（不落完整 query/路径）。
  if (!isAllowedExternalUrl(url)) {
    fileLog.log("main", "warn", [
      `[security] external-open blocked reason=blocked_protocol target=${sanitizedUrlForLog(url)}`,
    ]);
    return { ok: false, reason: "blocked_protocol" };
  }
  await shell.openExternal(url.trim());
  return { ok: true };
});
shellIpcMain.handle("mobilework:shell:relaunch", async () => {
  app.relaunch();
  app.exit(0);
});
shellIpcMain.handle("mobilework:shell:quit", async () => {
  // 强制更新场景下「退出系统」按钮：走正常退出链（dispose 引擎/服务端后退出）。
  quitLifecycle.requestQuit();
  app.quit();
});
shellIpcMain.handle("mobilework:system:architecture", async () => resolveArchitectureInfo());
shellIpcMain.handle("mobilework:system:microphoneStatus", async () => {
  if (process.platform !== "darwin") return { platform: process.platform, status: "not-mac" };
  return { platform: process.platform, status: systemPreferences.getMediaAccessStatus("microphone") };
});
shellIpcMain.handle("mobilework:system:askMicrophoneAccess", async () => {
  if (process.platform !== "darwin") return { platform: process.platform, granted: true, status: "not-mac" };
  const before = systemPreferences.getMediaAccessStatus("microphone");
  const granted = await systemPreferences.askForMediaAccess("microphone");
  const after = systemPreferences.getMediaAccessStatus("microphone");
  return { platform: process.platform, before, after, granted };
});

// ── Embedded browser IPC ────────────────────────────────────────────────
browserPanel.registerIpc({
  ipcMain,
  shellIpcMain,
  menuOverlayIpcMain,
  authorizeIpcSender,
  logDeniedIpc,
});
shellRecovery.registerSecurityIpc({ ipcMain, logDeniedIpc });
shellIpcMain.on("mobilework:window-close-response", (event, confirmed) => {
  if (event.sender !== mainWindow?.webContents) return;
  if (!quitLifecycle.resolveCloseConfirmation(confirmed === true)) return;
  if (confirmed !== true) return;
  app.quit();
});

registerMigrationIpc({ app, ipcMain: shellIpcMain });
const promptEnhancement = createDesktopPromptEnhancement({ readWorkspaces: readServerWorkspaceEntries });
registerMobileWorkIpc(shellIpcMain, {
  promptEnhancement,
  restartSecureStorage: () => {
    if (quitLifecycle.isQuitting) return;
    // dev 的 HOME 已被运行时重定向；重启时必须恢复真实 home，才能重新请求系统授权。
    if (process.env.MOBILEWORK_DEV_MODE === "1") {
      process.env.HOME = desktopPaths.systemHomeDir;
      process.env.USERPROFILE = desktopPaths.systemHomeDir;
    }
    app.relaunch();
    quitLifecycle.requestQuit();
    setImmediate(() => app.quit());
  },
  listNativeModelCatalog: () => readNativeModelCatalog({
    opencodeConfigDir: process.env.MOBILE_CODER_CONFIG_DIR?.trim() || desktopPaths.runtime.opencodeConfigDir,
    xdgDataHome: process.env.XDG_DATA_HOME?.trim() || desktopPaths.runtime.xdgDataHome,
  }),
  runtime: runtimeManager,
  listLocalWorkspacePaths,
  shell,
  legacyAgentSkillsDir: desktopPaths.persistent.legacyAgentSkillsDir,
  // 意见箱「打包到桌面」落盘目录：必须在 prepareRuntimePaths 重定向 HOME 之前确定
  // 路径——重定向后 app.getPath("desktop") 会落到 dev 虚拟 home 下不存在的 Desktop，
  // 写入 ENOENT（用户看到的是被吞掉的「一键上报失败」）。见 system-desktop-dir.mjs。
  desktopDir: resolveSystemDesktopDir({ systemHomeDir: desktopPaths.systemHomeDir }),
  beforeAuthLogout: async () => {
    promptEnhancement.cancelAll();
    browserPanel.closeAutomationBrowserTabs();
    // 手动登出：中止在途 SIM 轮询（AUTH-12 等待态与错误提示一并清掉的一面）。
    cancelSimLoginPoll();
  },
  // 渲染层发送前登记「会话 → 云端模型策略能力」的 IPC 用例实现（ipc.mjs 的
  // modelPolicy:prepareSession 委托到这里）；登记立即生效，补拉不阻塞返回。
  modelPolicy: modelPolicyIpc,
  // 预览目录登记等「读取本机路径」的能力走主进程侧路径授权（#60）。
  pathAccess,
});
registerSeedanceIpc(shellIpcMain, { capture: captureExecutionIdentity, assertCurrent: assertExecutionIdentityCurrent });
  // 组件下载的 IPC（mobilework:components:*），LibreOffice 外置功能的核心入口。
  registerComponentIpc({
    ipcMain: shellIpcMain,
    componentService: libreofficeComponentService,
  });

// ── 客户端更新:恢复目录 ──────────────────────────────────────────────────
// 布局的唯一事实源在 update/recovery-paths.mjs（系统临时目录下的 <updateDirName>/）；
// 协调器只接收路径，不自行推导。

/**
 * check-update 请求超时（毫秒）。可用环境变量 MOBILEWORK_UPDATE_CHECK_TIMEOUT_MS 覆盖，
 * 缺省取 coordinator 的 DEFAULT_CHECK_TIMEOUT_MS。网关不可达/无响应时按此超时返回，
 * 避免自动检查长时间挂起拖慢主流程。
 */
function readUpdateCheckTimeout() {
  const raw = process.env.MOBILEWORK_UPDATE_CHECK_TIMEOUT_MS?.trim();
  if (!raw) return DEFAULT_CHECK_TIMEOUT_MS;
  const value = Number.parseInt(raw, 10);
  return Number.isInteger(value) && value > 0 ? value : DEFAULT_CHECK_TIMEOUT_MS;
}

// 「重启更新」(Windows)的 relaunch 登记只能发生一次：登记多次会在客户端退出后
// 起多个安装向导。
let installerLaunchArmed = false;

// 更新协调器（coordinator.mjs）接线。客户端不自动安装:check → 网络探测 →
// download → verify(MD5) → 重命名安装包 → 下载完成上报 → downloaded(提示用户
// 手动安装);交付安装包按平台分叉——Windows「重启更新」经 launch 登记「退出后
// 启动安装包」(见 update/installer-launch.mjs),macOS/Linux「打开安装包」经
// reveal 打开安装包所在文件夹(见 update/reveal-package.mjs)。
async function setupUpdateCoordinator() {
  try {
    const identity = await resolveUpdateIdentity();
    const { transactionPath, downloadDir } = resolveUpdateRecoveryPaths({
      updateDirName: APP_IDENTITY.updateDirName,
    });
    const baseUrl = updateApiBaseUrl() ?? "";
    // 登录前强更「去更新」取下载清单的占位接口(无需鉴权,契约同 check-update);
    // 网关 origin 缺失时为空串,coordinator 视为未配置(登录前「去更新」按检查失败处理)。
    const preloginCheckUrl = preloginUpdateCheckUrl() ?? "";
    // OTA 安装包下载地址的预设主机白名单(env 文件键 MOBILEWORK_UPDATE_DOWNLOAD_HOSTS,
    // 逗号分隔的域名或 host[:port])。更新接口自身主机另由 coordinator 自动放行
    // (同源),清单里其余主机一律拒绝——downloadUrl 来自不可信响应,见
    // update/download-hosts.mjs。
    const allowedDownloadHosts = updateDownloadHosts();

    const coordinator = createUpdateCoordinator({
      baseUrl,
      preloginCheckUrl,
      allowedDownloadHosts,
      transactionPath,
      downloadDir,
      emit: makeStateEmitter(() => mainWindow),
      // 更新链路日志双写:控制台(联调看请求地址/入参/返回值)+ 文件日志(持久排查)。
      log: (message) => {
        console.log(`[updater] ${message}`);
        fileLog.log("updater", "info", [message]);
      },
      checkTimeoutMs: readUpdateCheckTimeout(),
      // 所有更新接口都带登录身份:Authorization: Bearer <OIDC access token>。
      // 在 fetchImpl 这一层注入——check-update / download/report / 下载前探测 /
      // 安装包下载四类请求全部经它发出,一处收口。token 逐请求解析,与模型网关
      // setGatewayTokenResolver 同款(失效即登出);未登录或解析失败按匿名发送,
      // 不阻塞更新链路。
      fetchImpl: createAuthorizedFetch({
        resolveAccessToken: mwOidc.resolveOidcAccessToken,
        log: (message) => {
          console.warn(`[updater] ${message}`);
          fileLog.log("updater", "warn", [message]);
        },
      }),
      // check-update 请求体：userId 取 OIDC 会话的 CMCC 业务 userId（reportUserId），
      // deviceId 本机生成持久化（指纹派生优先，可跨配置删除复原）；osVersion 按 OS
      // 采集（mac 读 SystemVersion.plist 营销版本，win/linux 取 os.release()）；
      // 未登录（无 userId）时 check 由调用方避免触发。
      resolveRequester: async (identity) => {
        const session = await currentSession();
        const userId = session?.account?.reportUserId ?? null;
        const deviceId = await getOrCreateDeviceId(
          desktopPaths.persistent.deviceIdPath,
          {
            onCorrupt: (message) => fileLog.log("updater", "warn", [message]),
            onRecompute: (message) => fileLog.log("updater", "info", [message]),
          },
        );
        const osVersion = await collectOsVersion({ platform: identity.platform });
        return buildUpdateRequest(identity, { userId, deviceId, osVersion });
      },
      // 「打开安装包」（macOS/Linux）：在文件管理器中打开安装包所在文件夹并选中它
      // （用户手动安装）。
      reveal: async (filePath) => {
        const result = await revealPackageInFolder({ filePath, shell });
        if (!result.ok) {
          fileLog.log("updater", "error", [`reveal package failed: ${result.detail}`]);
        }
        return result;
      },
      // 「重启更新」（Windows）：登记「客户端退出后启动安装包」——relaunch 交给
      // Electron 的重启助手进程执行，它会等本进程完全退出才拉起安装包，避免安装器
      // 把收尾中的客户端硬杀（installer.nsh 的 customCheckAppRunning 会 taskkill）。
      launch: async (filePath) => {
        const result = registerInstallerLaunch({
          filePath,
          relaunch: (options) => {
            // 幂等：连点按钮时 relaunch 登记两次会在退出后起两个安装向导。
            if (installerLaunchArmed) return;
            installerLaunchArmed = true;
            app.relaunch(options);
          },
        });
        if (!result.ok) {
          fileLog.log("updater", "error", [`launch installer failed: ${result.detail}`]);
        }
        return result;
      },
    });
    registerUpdateIpc({
      ipcMain: shellIpcMain,
      getMainWindow: () => mainWindow,
      coordinator,
      // 自动检查唯一入口:渲染层「登录成功且工作区全部加载完毕」(boot ready)
      // 信号触发;应用启动与 OIDC 登录回调本身都不再直接发起检查。
      // 周期检查的相位也在此重锚:登录即起算,避免「启动很久后才登录」时首个
      // 周期到点过早或过晚。
      onAutoCheckReady: () => {
        updateAutoCheckTimer?.restart();
        void triggerAutoUpdateCheck();
      },
    });
    // 周期自动检查:登录后每 4 小时再查一次。tick 复用 triggerAutoUpdateCheck,
    // 仍是 trigger=auto 口径(含登录门禁);在途检查/下载/校验与已落包未安装由
    // 跳过规则挡下。应用启动先兜底上弦,登录成功后由 boot ready 重锚相位。
    // 先停旧表:重复接线(未来的窗口重建等)不遗留上一个定时器。
    updateAutoCheckTimer?.disarm();
    updateAutoCheckTimer = createUpdateAutoCheckTimer({
      intervalMs: resolveAutoCheckIntervalMs(),
      getView: () => updateCoordinator?.getState() ?? null,
      onTick: () => triggerAutoUpdateCheck(),
      log: (message) => {
        console.log(`[updater] ${message}`);
        fileLog.log("updater", "info", [message]);
      },
    });
    updateAutoCheckTimer.ensure();
    fileLog.log("updater", "info", [
      `update coordinator wired: appCode=${identity.appCode} env=${identity.env} base=${baseUrl || "(unset)"}`,
    ]);
    updateCoordinator = coordinator;
    return coordinator;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    fileLog.log("updater", "error", [`setup update coordinator failed: ${message}`]);
    return null;
  }
}

/** 已接线的更新协调器（setupUpdateCoordinator 成功后赋值；boot ready 后的自动检查用）。 */
let updateCoordinator = null;

/** 周期自动检查定时器（setupUpdateCoordinator 成功后上弦；退出链停表）。 */
let updateAutoCheckTimer = null;

/**
 * 启动时强更检查（登录前）：用当前版本号调 /notice/force-update/check，
 * 与 IdP 页面同款接口，公开无需鉴权。needForceUpdate 时直接注入
 * force-update-available 视图，渲染层弹不可关闭的强更弹窗。
 * 与登录后的 OTA 4h 轮询互补：登录前拦住，登录后持续守。
 */
async function runPreLoginForceUpdateCheck(coordinator) {
  try {
    const identity = await resolveUpdateIdentity();
    logger.info("[updater] 登录前强更检查开始", { 当前版本: identity.productVersion });
    const result = await checkForceUpdate(identity.productVersion);
    // const result = await checkForceUpdate("MW-V1.0.1");
    void emitEgressEvent({
      body: "ota.prelogin_check_result",
      attributes: {
        "event.name": "ota.prelogin_check_result",
        "ota.status": result.needForceUpdate ? "update-required" : "no-update",
        "ota.need_force_update": result.needForceUpdate,
        "ota.current_version": identity.productVersion,
        ...(typeof result.versionName === "string" && result.versionName
          ? { "ota.target_version": result.versionName }
          : {}),
      },
    });

    if (result.needForceUpdate) {
      const injected = coordinator.injectForceUpdate({
        versionName: result.versionName,
        updateDesc: result.updateDesc,
        publishTime: result.publishTime,
      });
      if (injected) {
        logger.info("[updater] 登录前强更检查命中，已注入强更状态", { 目标版本: result.versionName });
      } else {
        // 服务端把比当前更旧的版本当作强更目标：拒绝注入，避免用户只能降级或退出。
        logger.warn("[updater] 登录前强更检查命中，但目标版本旧于当前版本，已忽略", {
          目标版本: result.versionName,
          当前版本: identity.productVersion,
        });
      }
    } else {
      logger.info("[updater] 登录前强更检查完成", { 需要强更: false });
    }
  } catch (error) {
    // fail-open：身份解析失败或网络不可达不阻断启动，用户仍可进入登录页
    logger.error("[updater] 登录前强更检查异常", {
      errorName: error?.name,
      errorMessage: error instanceof Error ? error.message : String(error),
    });
    void emitEgressEvent({
      body: "ota.prelogin_check_result",
      attributes: {
        "event.name": "ota.prelogin_check_result",
        "ota.status": "failure",
        "error.message": error instanceof Error ? error.message : String(error),
      },
    });
  }
}

/**
 * 自动检查（两个入口共用）：
 *   1. 渲染层 boot ready 信号（见 registerUpdateIpc 的 autoCheckReady）——每次
 *      登录成功且工作区加载完毕后立即检查一次；
 *   2. 周期定时器（updateAutoCheckTimer，登录后每 4 小时）——补上「已发现新版本
 *      但未装成」「重试耗尽仍未装成」两类终态不会自己重来的缺口。
 * 仅已登录（有 CMCC 业务 userId）时检查下载。未登录或协调器未就绪则跳过；失败与
 * 手动检查一致写入 view.error，由设置页内联提示。
 */
async function triggerAutoUpdateCheck() {
  if (!updateCoordinator) return;
  const session = await currentSession().catch(() => null);
  if (!session?.account?.reportUserId) {
    fileLog.log("updater", "info", ["auto update check skipped: not signed in"]);
    return;
  }
  try {
    // trigger=auto 写入 view.checkSource：渲染层仅对自动检查的网络类失败弹全局
    // toast（会话内一次），手动检查失败仍只走设置页内联提示。
    const result = await updateCoordinator.check({ trigger: "auto" });
    fileLog.log("updater", "info", [`auto update check: ${JSON.stringify(result)}`]);
  } catch (err) {
    fileLog.log("updater", "error", [`auto update check failed: ${err instanceof Error ? err.message : String(err)}`]);
  }
}

// 本进程的打包身份快照。必须在覆盖安装发生之前取（模块加载期即是），之后再读
// build-info.json 只会读到新包的内容 —— 详见 mobilework/upgrade-restart.mjs 头注。
// productVersion 复用 configureNativeAboutVersion() 已经落到 env 的那一份，不另起
// 第二次读取。
const runningBuildSnapshot = Object.freeze({
  buildIdentity:
    readBuildIdSync({ isPackaged: app.isPackaged }) || (process.env.MOBILEWORK_PRODUCT_VERSION ?? ""),
  productVersion: process.env.MOBILEWORK_PRODUCT_VERSION ?? "",
});

/** 重启提示同一时刻只开一个：用户可能连点几次新版本图标。 */
let upgradeRestartPromptOpen = false;

/**
 * 覆盖安装后旧实例还占着单实例锁时的处置：告知用户并让其选择是否立即重启。
 *
 * 刻意不自动杀掉本进程 —— 那会无预警丢掉正在跑的会话与后台任务，且无法区分
 * 「覆盖安装」与「用户手滑双击图标」。
 *
 * @param {Electron.BrowserWindow} win
 * @param {unknown} additionalData 第二实例经 requestSingleInstanceLock 递来的载荷
 */
async function promptRestartForUpgradedBuild(win, additionalData) {
  const upgraded = detectUpgradedBuild(runningBuildSnapshot, additionalData);
  // win 可能在前面的 await（deep-link 路由）期间被关掉，此时 showMessageBox 会抛
  // "Object has been destroyed"。
  if (!upgraded || upgradeRestartPromptOpen || win.isDestroyed()) return;
  upgradeRestartPromptOpen = true;
  try {
    const { response } = await dialog.showMessageBox(win, {
      type: "info",
      buttons: ["立即重启", "稍后"],
      defaultId: 0,
      cancelId: 1,
      title: "已安装新版本",
      message: `新版本 ${upgraded.incomingVersion} 已安装完成`,
      detail:
        `当前窗口仍在运行旧版本 ${upgraded.runningVersion}，重启后才会切换到新版本。\n\n` +
        "重启会结束正在进行的会话与后台任务，请先确认没有任务在跑。",
    });
    if (response !== 0) return;
    // Electron 的 relauncher 助手进程会等本进程完全退出后再拉起新版本，届时单实例
    // 锁已释放 —— 不会出现「新实例又被自己挡回去」。
    app.relaunch();
    app.quit();
  } finally {
    upgradeRestartPromptOpen = false;
  }
}

if (!app.requestSingleInstanceLock(runningBuildSnapshot)) {
  console.warn("[single-instance] 已有 MobileWork 实例在运行：本次启动只聚焦旧窗口，不会加载新构建。要加载新构建，请先退出旧窗口（⌘Q）再启动。");
  app.quit();
} else {
  // dev 下停止 pnpm dev 时,electron-dev.mjs 按进程组发 SIGINT;macOS/Linux 上
  // 默认信号处理不会走 before-quit —— 主进程硬退会把引擎/服务端 sidecar 孤儿化
  // (实测一机残留 10 个 opencode serve 共享同一 XDG state,互抢插件安装锁,后续
  // 启动全部卡死)。收到信号改走正常 quit 链路完成 dispose;dispose 挂住时第二个
  // 信号强制退出。
  let signalForceQuitArmed = false;
  const quitOnSignal = () => {
    if (signalForceQuitArmed) {
      quitLifecycle.hardExit();
      process.exit(1);
    }
    signalForceQuitArmed = true;
    app.quit();
  };
  process.on("SIGINT", quitOnSignal);
  process.on("SIGTERM", quitOnSignal);

  app.on("before-quit", createBeforeQuitHandler({
    lifecycle: quitLifecycle,
    prepare: () => {
      updateAutoCheckTimer?.disarm();
      updateAutoCheckTimer = null;
      if (mainWindow) persistMainWindowState(mainWindow);
      shellRecovery.notifyQuitting();
      showShutdownScreen();
      browserWindowManager.destroy();
    },
    stopServices: () => Promise.all([
      () => runtimeManager.dispose().catch((error) => {
        fileLog.log("main", "error", ["[quit] runtime dispose failed", error?.message ?? String(error)]);
      }),
      stopUiControlServer,
      () => browserAutomationGateway.stop(),
      stopModelProxy,
      stopMcpProxy,
      shutdownLingxi,
      cleanupPreviewResources,
      () => mwOidc.stopTokenValidationTimer(),
      stopKnowledgeCloudSync,
      stopVlBackendCredentialSync,
    ].map((stop) => Promise.resolve().then(stop))),
    // 沿用 Promise.all 的失败结算规则；遥测最后收尾，不改变退出时限。
    flush: shutdownOtel,
    quit: () => app.quit(),
    onError: (error) => fileLog.log("main", "error", ["[quit] cleanup failed", error?.message ?? String(error)]),
  }));

  app.on("second-instance", (_event, argv, _workingDirectory, additionalData) => {
    void (async () => {
      revealFromLoginHidden();
      const win = await createMainWindow("second-instance");
      if (win.isMinimized()) win.restore();
      win.show();
      win.focus();
      await routeIncomingOidcCallbacks(oidcCallbackLinksFromArgv(argv));
      await promptRestartForUpgradedBuild(win, additionalData);
    })().catch(handleWindowEntryFailure);
  });

  app.on("open-url", (event, url) => {
    event.preventDefault();
    void (async () => {
      await createMainWindow("open-url");
      if (mwOidc.isOidcCallbackUrl(url)) await handleOidcDeepLink(url);
    })().catch(handleWindowEntryFailure);
  });

  app.on("child-process-gone", (_event, details) => shellRecovery.handleChildProcessGone(details));

  app.whenReady().then(async () => {
    // Den 已下线：删除遗留的云端控制平面 bootstrap 配置（幂等，失败只告警）。
    void removeLegacyDenBootstrapConfig();
    // 首次运行把随包的组件与资源压缩包解到用户数据目录的组件目录：安装期不解压
    // （macOS 整体签名、deb/rpm 逐文件校验都不允许安装期改包内结构），统一放到运行期。
    // 组件根只是路径，必须在任何依赖组件的功能启动前设好；解压动作本身交给窗口建好之后
    // 启动的 worker 进程（见 startComponentExtraction），主进程事件循环不被占住。
    if (app.isPackaged) {
      const componentsRoot = path.join(app.getPath("userData"), "..", "components");
      process.env.MOBILEWORK_COMPONENTS_ROOT = componentsRoot;
      componentsRootForExtraction = componentsRoot;
    }
    loginHiddenLaunch = shouldStartHidden({
      platform: process.platform,
      argv: process.argv,
      loginItemSettings: process.platform === "darwin" ? app.getLoginItemSettings() : null,
    });
    const refreshWindowForDisplayChange = () => {
      if (!mainWindow) return;
      reconcileMainWindowBounds(mainWindow);
      scheduleMinimumContentSizeRefresh(mainWindow);
      scheduleMainWindowStatePersist(mainWindow);
      browserWindowManager.createWindow(
        mainWindow,
        () => runOpenworkControlCommand(
          "execute",
          { actionId: "inner_browser.open_url", args: {} },
        ),
        createTrustedIpcMainFacade(ipcMain, {
          role: IPC_SENDER_ROLES.INNER_BROWSER,
          authorize: (event, role) =>
            authorizeIpcSender(event, IPC_SENDER_ROLES.SHELL_MAIN) ||
            authorizeIpcSender(event, role),
          onDenied: logDeniedIpc,
        }),
      );
      // TODO: Set the manual takeover completion callback.
      // browserWindowManager.setNoticeManualOver(sendTakeCallBack);
    };
    screen.on("display-metrics-changed", refreshWindowForDisplayChange);
    screen.on("display-added", refreshWindowForDisplayChange);
    screen.on("display-removed", refreshWindowForDisplayChange);
    installShellProtocol(
      protocol,
      app.isPackaged
        ? path.join(process.resourcesPath, "app-dist")
        : path.resolve(__dirname, "../../app/dist"),
    );
    // 预览 server 池的并发上限淘汰要留痕（规范：不做静默截断）。
    setPreviewServerLogger({
      log: (message) => fileLog.log("main", "warn", [message]),
    });
    // Warm up safeStorage BEFORE prepareRuntimePaths redirects process.env.HOME
    // (dev mode moves runtime state under userData/mobilework-dev-data/home).
    // Chromium OSCrypt locates the login keychain via $HOME on FIRST use; once
    // initialized it keeps working regardless of later HOME changes. Without
    // this probe the first touch happens after the HOME switch (e.g. OIDC
    // session save), macOS pops 「找不到用于储存的钥匙串」and encryption stays
    // unavailable for the whole session.
    const secureStorageStartedAt = Date.now();
    console.log("[boot] safe-storage probe starting");
    const storage = checkSecureStorage();
    console.log(`[boot] safe-storage probe completed in ${Date.now() - secureStorageStartedAt}ms`);
    if (storage?.state === "unavailable") {
      console.warn("[safe-storage] startup access unavailable", storage.reason);
    }
    // OIDC 启动探活（非阻塞 fire-and-forget）：堵住「渲染层错过 auth:current 则
    // 无探活且 10min 定时校验不启动」的缺口。有 OIDC 会话时立即联网核实——
    // invalid 在 ensureValidOidcSession 内登出清会话并经 autoLogout 广播（此刻
    // 窗口通常未就绪，消息丢失无副作用，渲染层挂载后的 auth:current 兜底）；
    // unknown 暂不登出（2026-08-26 决策：破坏性代价过高从宽），valid 启动 10min
    // 定时校验。置于建窗前串行链的论证：void 异步不占用串行时间、不推迟首窗，
    // 且需赶在渲染层挂载前完成首轮核实（development-guidelines §6.4 两阶段约定
    // 的例外项）；session 存储根路径已在模块加载时由 configureMobileworkStore
    // 固定，此处读取不受后续 HOME 重定向影响。
    void (async () => {
      try {
        // The sync probe above only proves NEW strings can be wrapped; verify the
        // persisted `mw1:` vault DEK too (bounded retries), because the first
        // OSCrypt/keychain touch after an installer-driven restart can still fail
        // and used to pin the whole process to UNAVAILABLE + wipe the OIDC
        // session. Awaited only on this fire-and-forget chain, never before the
        // first window.
        await warmupVaultKey();
        const bootSession = await currentSession();
        if (bootSession?.account?.id && bootSession?.oidc) {
          await mwOidc.ensureValidOidcSession({ account: bootSession.account, oidc: bootSession.oidc });
        }
      } catch (error) {
        console.warn(
          "[boot] oidc session validation failed",
          error instanceof Error ? error.message : String(error),
        );
      }
    })();
    // Explicit UAT opt-in; the private diagnostic checks negative controls
    // before reading identity and also runs after a successful new login.
    // Resolve the final managed HOME/XDG paths before startup skill migrations
    // run. Dev mode moves runtime state under userData/mobilework-dev-data.
    const identityStartedAt = Date.now();
    console.log("[boot] identity preparation starting");
    await warmupVaultKey();
    await currentSession().catch((error) => {
      fileLog.log("main", "warn", ["账号清理未完成，等待界面重试", error?.message ?? String(error)]);
    });
    const runtimePathEnv = await runtimeManager.prepareRuntimePaths();
    console.log(`[boot] identity and runtime paths prepared in ${Date.now() - identityStartedAt}ms`);
    // 启动内务链（§6.4 建窗前瘦身）：以下五项与首窗无依赖，收进一条与
    // createMainWindow 并行的 promise，不再串行占用首窗时间；每项沿用原
    // catch 语义（只告警不阻断）。排序边：引擎引导与后台服务链在消费
    // server.json / 专家池 / 工作区列表前 await startupHousekeepingPromise。
    try { logVaultStatus(); } catch (error) { console.warn("[secret-vault] status log failed", error); }
    const startupIdentity = identitySnapshot().identity;
    startupHousekeepingPromise = startupIdentity
      ? ensureAccountHousekeeping(startupIdentity).catch((error) => console.warn("[boot] 账号内务准备失败", error))
      : Promise.resolve();
    void (async () => {
          // 自定义 scheme 的 OIDC 回调可能以 argv 形式到达（冷启动）：
          // 只挑登录回调处理，结果仍经 queueOidcResult 缓冲到窗口就绪后投递。
          try {
            await routeIncomingOidcCallbacks(oidcCallbackLinksFromArgv(process.argv));
          } catch (error) {
            console.warn(
              "[boot] route OIDC callbacks from argv failed; continuing boot",
              error instanceof Error ? error.message : String(error),
            );
          }
        })();
    // 登录恢复和首次登录共用同身份的「内置包完成 → 云同步」顺序。
    resumeCommittedIdentity(identitySnapshot());
    installMediaPermissionHandlers(session, () => mainWindow);
    installApplicationMenu();
    // 默认「最小化到托盘」时预建托盘；偏好已在启动早期同步读取。
    // 登录隐藏启动无论关窗偏好如何都需要托盘，否则没有入口亮窗。
    if (windowClosePref === "minimize" || loginHiddenLaunch) ensureTray();
    await runtimeManager.prepareFreshRuntime().catch(() => undefined);

    // 后台服务链与引擎预热经逐阶段核实零窗口依赖（gateway/ui-control 仅在请求级
    // 惰性解引用窗口，窗口不在会自建），建窗前 fire-and-forget 启动，与窗口
    // loadURL/渲染加载并行；链内相对顺序与原 whenReady 串行链一致(签名代理 →
    // 模型投影 → MCP 代理 / UI 控制),每项沿用原来的 catch 语义;统一启动入口
    // bootRuntimeForSelectedWorkspace 等待本链(modelServicesReady),保持「签名代理/
    // 投影先于引擎」的原约束——引擎 engineStart 读 providers.jsonc(内置模型
    // baseURL 指向代理端口),opencode 实例启动会连 MCP 代理与 ui-control。
    // 仅真正依赖窗口的步骤（技能目录对话框、did-finish-load、更新协调器）留在建窗后。
    console.log("[boot] background services starting (pre-window)");
    // 预取内嵌服务端模块：它的求值约 0.9s，原本串在 startOpenworkServer 里、
    // engine spawn 之前，纯阻塞关键路径。这里与下面的网络型初始化（OIDC 探测、
    // 官方目录刷新等）重叠；不 await，失败由 startOpenworkServer 的真实 import 兜底。
    const embeddedPrefetchStartedAt = Date.now();
    void prefetchEmbeddedServerModule().then((mod) => {
      console.log(
        `[boot] embedded server module ${mod ? "prefetched" : "prefetch failed"} in ${Date.now() - embeddedPrefetchStartedAt}ms`,
      );
    });
    modelServicesReady = (async () => {
      // 排序边：本链经 listRegisteredLocalWorkspacePaths 消费 server.json 工作区列表，
      // 必须等内务链完成登记表迁移与专家对账（通常早已 resolve，await 开销为零）。
      await startupHousekeepingPromise;
      await browserAutomationGateway.start()
        .catch((error) => {
          fileLog.log("main", "error", [
            `[browser-automation] gateway failed to start: ${error instanceof Error ? error.message : String(error)}`,
          ]);
        });
      await startUiControlServer().catch((error) => {
        console.warn("[ui-control] failed to start", error);
      });
      // Local signing proxy for domestic model platforms (磐智/聚智) whose per-request
      // signatures opencode can't produce. Start it, then hydrate the credential
      // registry from persisted models so proxied providers work right after boot.
      await startModelProxy({ portFilePath: desktopPaths.runtime.modelProxyPortPath }).catch((error) => {
        console.warn("[model-proxy] failed to start", error);
      });
      // 模型网关的 Bearer 用 OIDC 登录态的 access token；逐请求校验，失效即登出，
      // 由签名代理通过这个 resolver 解析——不下发固定 token。
      setGatewayTokenResolver(mwOidc.resolveOidcAccessToken);
      mwSetOfficialModelAuthResolver(mwOidc.resolveOfficialModelsAuth);
      await hydrateFromStore(mwListModels).catch(() => { });
      // read-image 的 VL 后端（pz/qwen3-vl-235b）：只注册签名代理路由 /p/pz，
      // 不进模型列表、不投影 providers.jsonc（见 store.vlBackendProxyEntry）。
      // 网关签名凭据不落在代码里：登录后从云端配置服务拉取（vl-backend-
      // credentials.mjs），拿到才注册 /p/pz；未登录跳过，失败由 60s 重试循环
      // 在网络恢复后自动补注册，登录点另有立即补拉与强制刷新。
      startVlBackendCredentialSync(registerVlBackendProxyEntry);
      // 恢复已有登录态也预取搜索密钥；与后台服务启动并行。
      resumeCommittedIdentity(identitySnapshot());
      // 把代码持有的内置模型重新投影到 providers.jsonc，并清掉已下线的历史条目：
      // 否则换了网关/改了模型清单之后，老机器上的模型选择器仍列着旧模型、旧地址。
      // 必须在签名代理启动之后（内置模型的 baseURL 指向代理端口）。
      // 模型投影与专家遗留清理都按文件路径逐工作区操作，必须用在册原始拼写，
      // 不能混入 listKnownWorkspacePaths 里折叠小写的登记键（见
      // listRegisteredLocalWorkspacePaths 注释）。
      // Local signing proxy for remote MCP servers with dynamic request headers
      // (e.g. 聚智). Restore persisted per-connector listeners so proxied MCPs work
      // right after boot (opencode.jsonc points at their loopback urls).
      await startMcpProxy({
        registryFilePath: desktopPaths.persistent.mcpProxyRegistryPath,
        legacyRegistryFilePaths: [desktopPaths.runtime.legacyMcpProxyRegistryPath],
      }).catch((error) => {
        console.warn("[mcp-proxy] failed to start", error);
      });
      // 存量收编 + 投影同步:各工作区 .opencode/opencode.jsonc 的 mcp 段 +
      // 账号 overlay(custom/secrets/connected)→ 全局注册表(absorb),随后把
      // 注册表按每工作区 effective enabled 投影回全部工作区 jsonc(sync)。
      // jsonc 是活文件,引擎 /instance/dispose 重读即生效——MOBILE_CODER_CONFIG_CONTENT
      // 是 spawn 快照,不能承载运行中变更(见 mcp-servers.mjs 投影区注释)。
      // 必须在 startMcpProxy 之后:签名型条目的 loopback url 依赖代理注册表
      // 已恢复监听。幂等:二次启动 jsonc mcp 段 = 注册表投影 → 全 noop;
      // 逐工作区失败只 log,下轮启动重试(模型 workspaceCleanup 同构)。
      setMcpServersWorkspaceListProvider(listRegisteredLocalWorkspacePaths);
    })()
      .then(() => {
        console.log("[boot] background services ready");
        // 官方目录只在主进程内存中保留，网络失败不清空本次进程快照，
        // 也不阻断内置模型/用户模型的正常启动。
        void mwRefreshOfficialModels()
          .then((result) => {
            if (!result.ok && !result.skipped) {
              const message = result && typeof result === "object" && "error" in result
                ? result.error
                : "unknown error";
              console.warn("[models] official catalog refresh failed", message);
            }
          })
          .catch((error) => console.warn("[models] official catalog refresh failed", error));
      })
      .catch((error) => {
        // 各步已有独立 catch,这里兜底防意外 reject 变成未处理 promise;
        // 与原链语义一致——任一项失败都不阻断启动。
        console.warn("[boot] background services chain failed", error);
      });
    // 引擎预热:建窗前启动,与窗口加载/登录页并行(不再等登录成功)。首启(还没有
    // 本地工作空间)时跳过——首启自动建工作区的流程自己负责引擎启动。MAF/上报身份
    // 不依赖引擎启动时刻的登录态:引擎经 MAF_IDENTITY_DIR 指向真实 home 的
    // ~/.mobilework,每次使用实时读 current-account.json,登录后无需重启引擎。
    // ensureRuntimeBootstrap 带 promise 缓存:登录成功后渲染层的 runtimeBootstrap
    // IPC 复用同一条在途/已完成 promise;失败不缓存,IPC 重试会真实重跑。
    void (async () => {
      try {
        // MW_ENGINE_PREWARM=0:跳过启动引擎预热(08-02 启动分析承诺的调试开关,
        // 默认行为不变)。跳过仅影响预热;登录后 runtimeBootstrap 仍会真实拉起引擎。
        if (process.env.MW_ENGINE_PREWARM === "0") {
          console.log("[boot] engine prewarm disabled by MW_ENGINE_PREWARM=0");
          fileLog.log("main", "info", ["[boot] engine prewarm disabled by MW_ENGINE_PREWARM=0"]);
          return;
        }
        let knownWorkspacePaths = [];
        try {
          knownWorkspacePaths = (await runtimeManager?.listKnownWorkspacePaths?.()) ?? [];
        } catch {
          // 运行时读失败时按首启处理(不预热),等登录后 runtimeBootstrap 真实拉起。
        }
        // P2(A1) 单源判定:运行时已知本地工作区路径非空即非首启,不读桌面登记表。
        const hasLocalWorkspace = hasLocalWorkspaceForPrewarm({
          knownWorkspacePaths,
        });
        if (!hasLocalWorkspace) {
          console.log("[boot] engine prewarm skipped: no local workspace (first launch)");
          return;
        }
        // 准备顺序由统一启动入口负责，预热与登录启动不能各自维护等待关系。
        const result = await ensureRuntimeBootstrap();
        if (result?.ok === true) {
          console.log(result.skipped
            ? "[boot] engine prewarm skipped: no-local-workspace"
            : "[boot] engine prewarm ok");
        } else {
          console.warn("[boot] engine prewarm failed; login-time runtimeBootstrap retry will re-run", result?.error ?? result);
        }
        // 实例级预热:进程级预热只保证引擎进程就绪,opencode 的 per-directory 实例
        // (config parse + plugin init,冷启 60-120s+)仍发生在首个该目录请求上——也就是
        // 启动遮罩下的 listSessions。这里在登录窗口期间 Fire-and-forget 一次
        // listSessions,把实例启动提前到遮罩之前。skipped(无本地工作区)时不预热。
        if (result?.ok === true && !result.skipped && result.workspaceId) {
          const openworkServer = result.openworkServer;
          const baseUrl = String(openworkServer?.baseUrl ?? "").trim();
          const token = String(openworkServer?.ownerToken ?? "").trim()
            || String(openworkServer?.clientToken ?? "").trim();
          if (baseUrl && token) {
            void (async () => {
              try {
                const response = await fetch(
                  `${baseUrl}/workspace/${encodeURIComponent(result.workspaceId)}/sessions?limit=1`,
                  {
                    headers: { Authorization: `Bearer ${token}` },
                    signal: AbortSignal.timeout(120_000),
                  },
                );
                console.log(response.ok
                  ? `[boot] instance prewarm ok (workspace ${result.workspaceId})`
                  : `[boot] instance prewarm got HTTP ${response.status} (workspace ${result.workspaceId})`);
              } catch (error) {
                console.warn("[boot] instance prewarm failed", error instanceof Error ? error.message : String(error));
              }
            })();
          }
        }
      } catch (error) {
        console.warn("[boot] engine prewarm error", error instanceof Error ? error.message : String(error));
      }
    })();
    // 内网办公网校验预热:与登录页并行探测,officeNetworkCheck IPC 复用结果(见
    // ensureOfficeNetworkCheck 的 30s 缓存),登录页不再串行等满 5s。
    void ensureOfficeNetworkCheck();

    const win = await createMainWindow("when-ready");
    // 窗口已经建好（createMainWindow 内 await 了 loadURL）再开始解压：先让界面出来。
    // 解压在独立 Node 进程里跑（components-extraction.mjs），主进程只收消息。
    setComponentExtractionLogger(logComponentExtraction);
    setImmediate(() => startComponentExtraction(componentsRootForExtraction, { packaged: app.isPackaged }));
    void loginItemController.reconcile().catch((error) => {
      console.warn(
        "[login-item] reconcile failed",
        error instanceof Error ? error.message : String(error),
      );
    });


    if (runtimePathEnv.MOBILEWORK_GLOBAL_SKILLS_DISCOVERY_ERROR) {
      void dialog.showMessageBox(win, {
        type: "warning",
        title: "技能目录不可用",
        message: "MobileWork 无法安全接入 OpenCode 的全局技能目录。",
        detail: runtimePathEnv.MOBILEWORK_GLOBAL_SKILLS_DISCOVERY_ERROR,
      });
    }
    // 更新协调器在窗口就绪后接线（dev 与打包均接，检查/下载/手动安装链路）。
    // 接线后只恢复上次下载记录（「已下载待安装」/强制更新阻断）；检查不在启动时
    // 跑 —— 等渲染层登录成功且工作区全部加载完毕（boot ready）后经 autoCheckReady
    // 信号触发（见 registerUpdateIpc），之后由周期定时器每 4 小时再查一次。
    // 启动时强更检查（登录前）例外：不经 OTA check-update API，改调公开的
    // /notice/force-update/check，不需要登录态，命中即弹不可关闭弹窗。
    void (async () => {
      const coordinator = await setupUpdateCoordinator();
      if (coordinator) {
        await coordinator.resume();
        void runPreLoginForceUpdateCheck(coordinator);
      }
    })();
  }).catch(handleWindowEntryFailure);

  app.on("activate", () => {
    void (async () => {
      const win = await createMainWindow("activate");
      if (loginHiddenLaunch) return;
      win.show();
      win.focus();
    })().catch(handleWindowEntryFailure);
  });

  app.on("window-all-closed", () => {
    // Destroy all browser views and browser windows first.
    browserWindowManager.destroy();
    if (process.platform !== "darwin") {
      app.quit();
    }
  });
}

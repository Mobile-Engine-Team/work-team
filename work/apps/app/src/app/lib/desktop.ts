import { toMobileWorkIpcError } from "./ipc-error";
import { runtimeCommandRequiresIdentity } from "@openwork/types/execution-identity";
import { captureIdentityGuard, getIdentitySnapshot } from "./execution-identity";

export type * from "./desktop-types";
export type {
  EngineInfo,
  OpenworkServerInfo,
  EngineDoctorResult,
  WorkspaceInfo,
  WorkspaceList,
  WorkspaceExportSummary,
  OpencodeCommandDraft,
  WorkspaceOpenworkConfig,
  AppBuildInfo,
  OrchestratorDetachedHost,
  SandboxDoctorResult,
  OpenworkDockerCleanupResult,
  ExecResult,
  LocalSkillCard,
  LocalSkillContent,
  OpencodeConfigFile,
  UpdaterEnvironment,
  CacheResetResult,
} from "./desktop-types";

import type { WorkspaceList, WorkspaceNotice } from "./desktop-types";
import type { BrowserPanelTab } from "../../react-app/domains/session/panel/panel-tab-store";

export type BrowserStatePayload = {
  activeTabId: string | null;
  tabs: BrowserPanelTab[];
  scopeProjectId: string | null;
  scopeSessionId: string | null;
  activationRevision: number;
  stateRevision: number;
};

export type BrowserDisplayScope = {
  scopeProjectId: string;
  scopeSessionId: string;
};

// ---------------------------------------------------------------------------
// Electron bridge surface
// ---------------------------------------------------------------------------

declare global {
  interface Window {
    __MOBILEWORK_ZOOM_FACTOR__?: number;
    __MOBILEWORK_ELECTRON__?: {
      invokeDesktop?: (command: string, ...args: unknown[]) => Promise<unknown>;
      shell?: {
        openExternal?: (url: string) => Promise<{ ok: boolean; reason?: string } | void>;
        relaunch?: () => Promise<void>;
        quit?: () => Promise<void>;
        openLogsDirectory?: () => Promise<{ path: string; error: string | null }>;
      };
      system?: {
        getArchitectureInfo?: () => Promise<{
          appArch: string;
          appArchLabel: string;
          systemArch: string;
          systemArchLabel: string;
          mismatch: boolean;
          platform: "darwin" | "linux" | "windows";
          version: string;
          downloadUrl: string;
          releaseUrl: string;
        }>;
        getMicrophoneStatus?: () => Promise<{
          platform: string;
          status: string;
        }>;
        askMicrophoneAccess?: () => Promise<{
          platform: string;
          before?: string;
          after?: string;
          status?: string;
          granted: boolean;
        }>;
      };
      migration?: {
        readSnapshot?: () => Promise<unknown>;
        ackSnapshot?: () => Promise<{ ok: boolean; moved: boolean }>;
      };
      autoUpdate?: {
        getState?: () => Promise<UpdateViewState>;
        checkForUpdates?: (options?: {
          /** true：跳过「强更发现即停」，检查通过后直接开始下载（强更弹窗「去更新」专用）。 */
          apply?: boolean;
        }) => Promise<{ shouldUpdate: boolean; reason?: UpdateCheckReason }>;
        reveal?: () => Promise<{ ok: boolean; detail?: string }>;
        /** Windows「重启更新」：登记「客户端退出后启动安装包」，成功后由渲染层退出客户端。 */
        launchInstaller?: () => Promise<{ ok: boolean; detail?: string }>;
        onState?: (callback: (view: UpdateViewState) => void) => () => void;
        notifyBootReady?: () => Promise<{ ok: boolean; reason?: string }>;
      };
      browser?: {
        show?: (bounds: { x: number; y: number; width: number; height: number }) => Promise<void>;
        hide?: () => Promise<void>;
        openUrl?: (
          url: string,
          provider?: "auto" | "builtin" | "external",
          displayScope?: BrowserDisplayScope | null,
        ) => Promise<{
          provider: "builtin";
          tab_id: string;
          url: string;
        }>;
        navigate?: (url: string) => Promise<void>;
        back?: () => Promise<void>;
        forward?: () => Promise<void>;
        reload?: () => Promise<void>;
        setBounds?: (bounds: { x: number; y: number; width: number; height: number }) => Promise<void>;
        getState?: () => Promise<BrowserStatePayload | null>;
        getStateForScope?: (scope: BrowserDisplayScope) => Promise<BrowserStatePayload | null>;
        activateScope?: (scope: BrowserDisplayScope | null) => Promise<BrowserStatePayload | null>;
        createTab?: (url?: string) => Promise<{ tabId: string }>;
        closeTab?: (tabId: string) => Promise<string | null>;
        closeAllTabs?: () => Promise<string[]>;
        selectTab?: (tabId: string) => Promise<string>;
        reorderTabs?: (tabIds: string[]) => Promise<BrowserPanelTab[]>;
        listTabs?: () => Promise<BrowserPanelTab[]>;
        destroy?: () => Promise<void>;
        onStateChange?: (callback: (state: BrowserStatePayload) => void) => () => void;
        onPanelOpened?: (callback: (state: BrowserStatePayload) => void) => () => void;
        onPanelClosed?: (callback: () => void) => () => void;
      };
      menuOverlay?: {
        show?: (request: {
          source?: string;
          variant?: "default" | "workbench";
          /** 与主窗口已解析主题对齐；overlay 独立 WebContents 不会随切换自动同步。 */
          theme?: "light" | "dark";
          bounds: { x: number; y: number; width: number; height: number };
          items: Array<{
            id: string;
            label: string;
            disabled?: boolean;
            active?: boolean;
            separatorBefore?: boolean;
            iconName?: "copy" | "external" | "close";
            shortcut?: string;
          }>;
        }) => Promise<string | null>;
      };
      windowControl?: {
        onCloseRequested?: (callback: () => void) => () => void;
        respondToClose?: (confirmed: boolean) => void;
        getChromeState?: () => Promise<{ maximized: boolean }>;
        minimize?: () => Promise<{ maximized: boolean }>;
        toggleMaximize?: () => Promise<{ maximized: boolean }>;
        setRightPanelOpenMinimum?: (
          open: boolean | { rightPanelOpen: boolean; sidebarOpen: boolean },
        ) => Promise<{ width: number | null }>;
        setGuideMinimumContentHeight?: (
          height: number | null,
        ) => Promise<{ height: number | null }>;
        setGuideSidebarWidthMinimum?: (
          active: boolean,
        ) => Promise<{ width: number | null }>;
        close?: () => Promise<{ maximized: boolean }>;
        onChromeState?: (callback: (state: { maximized: boolean }) => void) => () => void;
      };
      meta?: {
        initialDeepLinks?: string[];
        platform?: "darwin" | "linux" | "windows";
        version?: string;
      };
    };
  }
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

async function invokeElectronHelper<T>(command: string, ...args: unknown[]): Promise<T> {
  const invokeDesktop = window.__MOBILEWORK_ELECTRON__?.invokeDesktop;
  if (!invokeDesktop) {
    throw toMobileWorkIpcError(`Electron desktop helper is unavailable: ${command}`, {
      unavailable: true,
      causeCode: command,
    });
  }
  try {
    if (runtimeCommandRequiresIdentity(command)) {
      const assertCurrent = captureIdentityGuard();
      const expectedIdentity = getIdentitySnapshot().identity;
      const result = await invokeDesktop("__executionScoped", { command, args, expectedIdentity });
      assertCurrent();
      return result as T;
    }
    return (await invokeDesktop(command, ...args)) as T;
  } catch (error) {
    throw toMobileWorkIpcError(error, { causeCode: command });
  }
}

export function invokeDesktopCommand<T>(command: string, ...args: unknown[]): Promise<T> {
  return invokeElectronHelper<T>(command, ...args);
}

/**
 * 数据上报：写用户停止的中止标记（report:abort-mark）。
 * 用户停止路径必须先调它等回执、再调 session.abort，插件据此把该轮
 * qaStatus 判为 stop 而非 timeout。写失败返回 false 不抛错——停止动作
 * 不能被上报辅助链路阻断，该轮由插件归 timeout（该丢失窗口为显式接受）。
 * 写 IPC 带 500ms 超时——磁盘卡住时 IPC hang 不能卡住停止按钮（「不阻断」
 * 需同时覆盖抛错与 hang）；超时按 false 走，同写失败语义。
 */
export async function reportAbortMark(sessionId: string): Promise<boolean> {
  try {
    await Promise.race([
      invokeDesktopCommand("reportAbortMark", sessionId),
      new Promise<never>((_, reject) => {
        const timer = setTimeout(() => reject(new Error("reportAbortMark timeout")), 500);
        timer.unref?.();
      }),
    ]);
    return true;
  } catch {
    return false;
  }
}

/**
 * 数据上报：读用户停止的中止标记（report:abort-mark 的读侧）。
 *
 * 返回文件原始载荷；判据（`reason=stop` / `at` / 有效期）在 `@openwork/types/reporting`
 * 的 parseAbortMark —— 与上报插件同一份，界面「执行停止」与平台 qaStatus 才同判。
 * 桌面桥不可用（浏览器态）或读失败返回 null，与「没有标记」同义（归 timeout）。
 */
export async function readAbortMark(sessionId: string): Promise<unknown> {
  try {
    const result = await invokeDesktopCommand<{ mark?: unknown } | null>("readAbortMark", sessionId);
    return result?.mark ?? null;
  } catch {
    return null;
  }
}

export type OfficeNetworkStatus = {
  /** 内网办公网是否可达。false 时启动应进入阻塞失败态。 */
  reachable: boolean;
  /** 未配置内网端点或显式禁用校验时为 true(不应据此阻塞启动)。 */
  skipped: boolean;
  /** 实际探测的内网 origin,如 http://gateway.internal:9070。 */
  target: string | null;
  status?: number;
  error?: string;
};

/**
 * 探测本机是否已接入内网办公网(桌面端主进程执行)。
 * 仅在 `reachable === false` 时才应阻塞启动;helper 不可用时会抛错,调用方
 * 应按「跳过」处理(fail-open),避免因校验自身故障锁死用户。
 */
export async function officeNetworkCheck(): Promise<OfficeNetworkStatus> {
  return invokeElectronHelper<OfficeNetworkStatus>("officeNetworkCheck");
}

export type PresetModelInfo = {
  /** 本次打包是否预置了模型(preset_model=true)。 */
  enabled: boolean;
  /** 预置模型的默认引用;enabled 时才有,否则 null。 */
  defaultModel: { providerID: string; modelID: string } | null;
};

/**
 * 读取「打包预置模型」信息(桌面端主进程)。渲染层首启据此在默认模型未设时写入
 * localStorage 默认。helper 不可用 / 非桌面端 → 返回 null(按未预置处理)。
 */
export async function getPresetModelInfo(): Promise<PresetModelInfo | null> {
  try {
    return await invokeElectronHelper<PresetModelInfo>("presetModel");
  } catch {
    return null;
  }
}

/** 知识中心「打开所在文件夹」IPC 结果（electron/ipc/knowledge-cases.mjs 配对）。 */
export type KnowledgeOpenPathResult = {
  ok: boolean;
  /**
   * 失败原因：path_required 空路径 / not_found 目录不存在 / open_failed 系统打开失败 /
   * unauthorized 主进程未授权该路径（工作区外路径需用户在系统确认框中允许）。
   */
  reason?: "path_required" | "not_found" | "open_failed" | "unauthorized";
  /** 主进程实际打开的绝对路径（`~` 已展开为系统 home）。 */
  path?: string;
};

/**
 * 在操作系统文件管理器中打开知识库源目录（桌面端主进程执行）。
 * 支持契约中的 `~` 前缀路径；web 模式 / helper 不可用时抛错，由调用方降级提示。
 */
export async function openKnowledgePath(path: string): Promise<KnowledgeOpenPathResult> {
  return invokeElectronHelper<KnowledgeOpenPathResult>("knowledgeOpenPath", { path });
}

/** 知识中心「移入系统回收站」IPC 结果（electron/ipc/knowledge-cases.mjs 配对）。 */
export type KnowledgeTrashPathResult = {
  ok: boolean;
  /**
   * 失败原因：path_required 空路径 / not_found 目录不存在 / trash_failed 系统回收失败 /
   * unauthorized 主进程未授权该路径（工作区外路径需用户在系统确认框中允许）。
   */
  reason?: "path_required" | "not_found" | "trash_failed" | "unauthorized";
  /** 主进程实际移入回收站的绝对路径（`~` 已展开为系统 home）。 */
  path?: string;
};

/**
 * 将知识库存储目录移入系统回收站（桌面端主进程执行；shell.trashItem 跨平台：
 * macOS 废纸篓 / Windows 回收站 / Linux Trash）。支持契约中的 `~` 前缀路径；
 * web 模式 / helper 不可用时抛错，由调用方降级提示。
 */
export async function trashKnowledgePath(path: string): Promise<KnowledgeTrashPathResult> {
  return invokeElectronHelper<KnowledgeTrashPathResult>("knowledgeTrashPath", { path });
}

function trimTrailingSlash(value: string): string {
  return value.replace(/\/+$/, "");
}

/** 主进程派生出的内网地址集合(见 electron/mobilework/endpoints.mjs)。 */
export type RuntimeEndpoints = {
  /** 门户 origin(协议页 / 管理控制台等外链)。 */
  portal: string | null;
  /** 模型网关 base。 */
  llmGateway: string | null;
  /** 资产平台 admin 基址。 */
  assetsAdmin: string | null;
  /** 云犀平台「我的用量 / 用量余额」页。 */
  yunxiMyUsage: string | null;
};

/**
 * 更新生命周期状态（与 electron/update/state-machine.mjs 的 UPDATE_STATES 同一集合；
 * 渲染层只读展示，不在此处另立状态名）。
 */
export type UpdateLifecycleState =
  | "idle"
  | "checking"
  | "downloading"
  | "verifying"
  | "downloaded"
  | "failed";

/**
 * check() 终态 reason（与 electron/update/coordinator.mjs#check 的返回集合一致；
 * force-update-available = 检查发现强更即停，等待用户确认后以 apply:true 重查下载；
 * already-downloaded = 本地已存在同一目标版本的安装包，跳过下载直接上报成功）。
 */
export type UpdateCheckReason =
  | "already-in-progress"
  | "identity-failed"
  | "check-failed"
  | "download-throttled"
  | "no-update"
  | "version-not-newer"
  | "invalid-manifest"
  | "force-update-available"
  | "downloaded"
  | "already-downloaded"
  | "network-unreachable"
  | "download-failed"
  | "verify-failed"
  | "rename-failed";

/** 更新协调器推给 renderer 的视图状态（对应 electron/update/coordinator.mjs）。 */
export type UpdateViewState = {
  state: UpdateLifecycleState;
  currentProductVersion: string | null;
  targetProductVersion: string | null;
  releaseNote: string | null;
  /** 更新日期（协议 updateDate，可选）。 */
  updateDate: string | null;
  /** 云端提示信息（如「下载人数已满」）。 */
  message: string | null;
  /** 强制更新（协议 isForceUpdate）：不更新则不允许使用客户端。 */
  force: boolean;
  /** 强更来源：pre-login=启动期 /notice/force-update/check 注入；post-login=登录后 OTA check-update 发现；非强更/null。 */
  forceSource: "pre-login" | "post-login" | null;
  /**
   * 内测版发布（协议 releaseType 明确为 1，判定见
   * apps/desktop/electron/update/cloud-client.mjs#normalizeManifest）：为 true 时
   * 「升级就绪」卡片标题标注「（内测版）」；2/3/缺省与非法值均为 false（不标注）。
   */
  betaOnly: boolean;
  packageSize: number | null;
  packageMd5: string | null;
  /** 已下载安装包的绝对路径（state === "downloaded" 时有效，「去更新」用）。 */
  packagePath: string | null;
  /** 已下载安装包的文件名。 */
  packageFileName: string | null;
  progress: { received: number; total: number } | null;
  error: { failReason: string; detail?: string } | null;
  /** 本轮检查触发来源：auto=登录后自动检查 / manual=「我的」下拉框手动检查；初始为 null。 */
  checkSource: "auto" | "manual" | null;
};

/**
 * 更新错误是否属于网络类（check 请求失败 / 下载前探测不通）。
 * 全局错误 toast 与失败卡片/强更失败弹窗共用同一判定（SSOT）。
 */
export function isUpdateNetworkError(error: { failReason: string } | null | undefined): boolean {
  if (!error) return false;
  return error.failReason.includes("request-failed") || error.failReason.includes("network-unreachable");
}

/**
 * 通知主进程「登录成功且工作区全部加载完毕」（渲染层 boot 状态机进入 ready），
 * 主进程据此触发一次自动更新检查 —— 自动检查的唯一入口，应用启动时不检查。
 * web 模式 / bridge 不可用时静默返回 ok:false（无更新链路可触发）。
 */
export async function notifyAutoUpdateCheckReady(): Promise<{ ok: boolean; reason?: string }> {
  try {
    return (
      (await window.__MOBILEWORK_ELECTRON__?.autoUpdate?.notifyBootReady?.()) ?? {
        ok: false,
        reason: "unavailable",
      }
    );
  } catch {
    return { ok: false, reason: "unavailable" };
  }
}

const EMPTY_ENDPOINTS: RuntimeEndpoints = {
  portal: null,
  llmGateway: null,
  assetsAdmin: null,
  yunxiMyUsage: null,
};

/**
 * 读取主进程派生的内网地址。渲染进程读不到 env 文件，所以任何需要拼内网地址的
 * 地方都必须走这里，**不要在渲染层写死任何 origin** —— 写死会让 uat 包连生产。
 * web 模式 / helper 不可用时全为 null，调用方按「未配置」处理。
 */
export async function getRuntimeEndpoints(): Promise<RuntimeEndpoints> {
  try {
    const res = await invokeElectronHelper<Partial<RuntimeEndpoints> | null>("runtimeEndpoints");
    if (!res) return EMPTY_ENDPOINTS;
    const pick = (value: unknown): string | null =>
      typeof value === "string" && value.trim() ? trimTrailingSlash(value.trim()) : null;
    return {
      portal: pick(res.portal),
      llmGateway: pick(res.llmGateway),
      assetsAdmin: pick(res.assetsAdmin),
      yunxiMyUsage: pick(res.yunxiMyUsage),
    };
  } catch {
    return EMPTY_ENDPOINTS;
  }
}

/**
 * 门户基址(协议页 / 登录相关外链)。优先级:
 * 1. `VITE_MOBILEWORK_PORTAL_BASE`(构建注入，web 模式用)
 * 2. 桌面主进程配置(`CMCC_BASE` → `OIDC_BASE_URL` 的 origin)
 *
 * 都取不到返回空串 —— 以前这里兜底到一个写死的内网 IP，等于「配置缺失时静默连
 * 生产」，是最难发现的一类故障。现在宁可让外链打不开并给出明确提示。
 */
export async function getPortalBaseUrl(): Promise<string> {
  const vite = import.meta.env.VITE_MOBILEWORK_PORTAL_BASE;
  if (typeof vite === "string" && vite.trim()) {
    return trimTrailingSlash(vite.trim());
  }
  try {
    const fromDesktop = await invokeElectronHelper<string | null>("portalBaseUrl");
    if (typeof fromDesktop === "string" && fromDesktop.trim()) {
      return trimTrailingSlash(fromDesktop.trim());
    }
  } catch {
    // web / helper 不可用 → 未配置
  }
  return "";
}

/** 门户地址未配置时的统一提示（外链类操作共用）。 */
export const PORTAL_UNCONFIGURED_MESSAGE = "门户地址未配置（缺少 CMCC_BASE）";

/**
 * 门户域名（独立 SSOT：`MOBILEWORK_DOMAIN_NAME`，含 `http(s)://` scheme），
 * 与 `getPortalBaseUrl()`（`CMCC_BASE` → `OIDC_BASE_URL` origin）不同源——
 * 仅供「服务条款 / 隐私政策」这种挂在独立域名下的页面使用，其他外链
 * （门户、资产平台、云犀用量、意见反馈等）继续走 `getPortalBaseUrl()`。
 *
 * 优先级:
 * 1. `VITE_MOBILEWORK_DOMAIN_NAME`（构建注入，web 模式用）
 * 2. 桌面主进程 IPC `portalBaseDomainName`（主进程从 env 读 MOBILEWORK_DOMAIN_NAME）
 *
 * 都取不到返回空串 —— 不向 `CMCC_BASE` 回落，避免把协议页静默切到内网 origin。
 */
export async function getPortalBaseDomainName(): Promise<string> {
  const vite = import.meta.env.VITE_MOBILEWORK_DOMAIN_NAME;
  if (typeof vite === "string" && vite.trim()) {
    return trimTrailingSlash(vite.trim());
  }
  try {
    const fromDesktop = await invokeElectronHelper<string | null>(
      "portalBaseDomainName",
    );
    if (typeof fromDesktop === "string" && fromDesktop.trim()) {
      return trimTrailingSlash(fromDesktop.trim());
    }
  } catch {
    // web / helper 不可用 → 未配置
  }
  return "";
}

/** 门户域名未配置时的统一提示（独立于门户地址 SSOT，区分错误归因）。 */
export const PORTAL_DOMAIN_UNCONFIGURED_MESSAGE =
  "门户域名未配置（缺少 MOBILEWORK_DOMAIN_NAME）";

/** 打开门户服务条款 / 隐私政策页(系统浏览器)。 */
export async function openPortalLegalPage(tab: "terms" | "privacy"): Promise<void> {
  const base = await getPortalBaseDomainName();
  if (!base) throw new Error(PORTAL_DOMAIN_UNCONFIGURED_MESSAGE);
  await openDesktopUrl(`${base}/#/p/login/legal?tab=${tab}`);
}

/** 打开门户注册页(系统浏览器):与协议页同一域名与打开方式,带 `type=register` 参数。 */
export async function openPortalRegisterPage(): Promise<void> {
  const base = await getPortalBaseDomainName();
  if (!base) throw new Error(PORTAL_DOMAIN_UNCONFIGURED_MESSAGE);
  await openDesktopUrl(`${base}/#/p/portal?ic=`);
}

/** 《中国移动手机号快捷登录协议》固定公网地址（SIM 登录专用，不随环境派生）。 */
export const SIM_LOGIN_AGREEMENT_URL = "https://t.cmccsim.com/simauth/serviceagreement.html";

/** 打开 SIM 登录协议页(系统浏览器)。 */
export async function openSimLoginAgreementPage(): Promise<void> {
  await openDesktopUrl(SIM_LOGIN_AGREEMENT_URL);
}

export type WindowCloseBehavior = "minimize" | "quit";

/** 窗口关闭行为偏好(桌面):minimize=最小化到系统托盘 / quit=直接退出应用。 */
export async function getWindowClosePref(): Promise<WindowCloseBehavior> {
  const res = await invokeElectronHelper<{ closeBehavior?: string }>("getWindowClosePref");
  return res?.closeBehavior === "quit" ? "quit" : "minimize";
}

export async function setWindowClosePref(value: WindowCloseBehavior): Promise<void> {
  await invokeElectronHelper<{ closeBehavior?: string }>("setWindowClosePref", value);
}

/** Keep the main process aware of running sessions so it only asks for confirmation when needed. */
export async function setDesktopActiveSessionCount(count: number): Promise<void> {
  if (!window.__MOBILEWORK_ELECTRON__) return;
  await invokeElectronHelper("setActiveSessionCount", count).catch(() => undefined);
}

/** 步骤切换时先清后设会竞态；用代数忽略过期的 null。 */
let guideMinimumHeightEpoch = 0;

/** 新手指引步骤卡可见时抬高窗口内容区高度下限；传 null 恢复默认。 */
export async function setDesktopGuideMinimumContentHeight(height: number | null): Promise<void> {
  if (!window.__MOBILEWORK_ELECTRON__) return;
  const apply = async (next: number | null) => {
    const viaControl = window.__MOBILEWORK_ELECTRON__?.windowControl?.setGuideMinimumContentHeight;
    if (viaControl) {
      await viaControl(next).catch(() => undefined);
      return;
    }
    await invokeElectronHelper("setGuideMinimumContentHeight", next).catch(() => undefined);
  };
  if (height == null) {
    const epoch = guideMinimumHeightEpoch;
    queueMicrotask(() => {
      if (epoch !== guideMinimumHeightEpoch) return;
      void apply(null);
    });
    return;
  }
  guideMinimumHeightEpoch += 1;
  await apply(Math.ceil(height));
}

/** 新手指引进行中：内容区宽度下限叠加左栏宽度；结束后传 false 恢复。 */
export async function setDesktopGuideSidebarWidthMinimum(active: boolean): Promise<void> {
  if (!window.__MOBILEWORK_ELECTRON__) return;
  const viaControl = window.__MOBILEWORK_ELECTRON__?.windowControl?.setGuideSidebarWidthMinimum;
  if (viaControl) {
    await viaControl(active).catch(() => undefined);
    return;
  }
  await invokeElectronHelper("setGuideSidebarWidthMinimum", active).catch(() => undefined);
}

/**
 * 折叠左栏进入新手指引：先在当前宽度上加菜单栏宽，再抬宽度下限。
 * 顺序固定，避免下限 enforce 与加宽并发导致多扩一段。
 */
export async function prepareDesktopGuideFromCollapsedSidebar(): Promise<void> {
  if (!window.__MOBILEWORK_ELECTRON__) return;
  await invokeElectronHelper("__ensureGuideSidebarOpenContentWidth").catch(() => undefined);
  await setDesktopGuideSidebarWidthMinimum(true);
}

export function onDesktopWindowCloseRequested(callback: () => void): () => void {
  return window.__MOBILEWORK_ELECTRON__?.windowControl?.onCloseRequested?.(callback) ?? (() => undefined);
}

export function respondToDesktopWindowClose(confirmed: boolean): void {
  window.__MOBILEWORK_ELECTRON__?.windowControl?.respondToClose?.(confirmed);
}

// ---------------------------------------------------------------------------
// Widget pin windows（看板组件「钉到桌面」悬浮窗）
// ---------------------------------------------------------------------------

export type WidgetPinOpenResult = { ok: boolean; reused?: boolean; reason?: string };
export type WidgetPinState = { pinned: boolean; alwaysOnTop: boolean };
export type WidgetPinResizeResult = {
  ok: boolean;
  /** 主进程钳制（最小尺寸）后的实际尺寸。 */
  width?: number;
  height?: number;
  reason?: string;
};

/** 打开（或聚焦已有的）组件钉住悬浮窗；非桌面端/helper 不可用时抛错，由调用方降级。 */
export async function openWidgetPinWindow(input: {
  widgetId: string;
  canvasId: string;
  title: string;
}): Promise<WidgetPinOpenResult> {
  return invokeElectronHelper<WidgetPinOpenResult>("widgetPinOpen", input);
}

/** 关闭当前钉住窗（仅钉住窗内调用有效，主进程按 event.sender 反查）。 */
export async function closeWidgetPinWindow(): Promise<{ ok: boolean; reason?: string }> {
  return invokeElectronHelper<{ ok: boolean; reason?: string }>("widgetPinClose");
}

/** 切换当前钉住窗的置顶状态，返回切换后的实际值。 */
export async function setWidgetPinAlwaysOnTop(alwaysOnTop: boolean): Promise<{
  ok: boolean;
  alwaysOnTop?: boolean;
  reason?: string;
}> {
  return invokeElectronHelper("widgetPinSetAlwaysOnTop", { alwaysOnTop });
}

/** 读取当前窗口是否为钉住窗及其置顶状态（钉住窗标题栏初始化用）。 */
export async function getWidgetPinState(): Promise<WidgetPinState> {
  try {
    return await invokeElectronHelper<WidgetPinState>("widgetPinGetState");
  } catch {
    return { pinned: false, alwaysOnTop: false };
  }
}

/** 调整当前钉住窗尺寸（自绘缩放把手用；主进程按 event.sender 反查并钳制最小尺寸）。 */
export async function resizeWidgetPinWindow(size: {
  width: number;
  height: number;
}): Promise<WidgetPinResizeResult> {
  return invokeElectronHelper<WidgetPinResizeResult>("widgetPinResize", size);
}

// Pure utility — resolves the selected workspace ID from a workspace list
// payload, handling legacy fields.
export function resolveWorkspaceListSelectedId(
  list: Pick<WorkspaceList, "selectedId" | "activeId"> | null | undefined,
): string {
  return list?.selectedId?.trim() || list?.activeId?.trim() || "";
}

// ---------------------------------------------------------------------------
// Desktop bridge (Electron IPC proxy)
// ---------------------------------------------------------------------------

// All bridge methods are implemented via invokeDesktop IPC. The Proxy
// automatically maps property access to `invokeDesktop(propertyName, ...args)`.

type DesktopBridgeFn = (...args: unknown[]) => Promise<unknown>;

const electronBridge: Record<string, DesktopBridgeFn> = {};

export const desktopBridge = new Proxy(electronBridge, {
  get(target, prop) {
    if (typeof prop !== "string") return undefined;

    // resolveWorkspaceListSelectedId is a pure function, not an IPC call
    if (prop === "resolveWorkspaceListSelectedId") {
      return resolveWorkspaceListSelectedId;
    }

    const cached = target[prop];
    if (cached) return cached;

    const fn = (...args: unknown[]) => invokeElectronHelper(prop, ...args);
    target[prop] = fn;
    return fn;
  },
});

// ---------------------------------------------------------------------------
// desktopFetch — proxies non-loopback requests through Electron main process
// ---------------------------------------------------------------------------

function isLoopbackUrl(input: RequestInfo | URL): boolean {
  const raw = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
  try {
    const url = new URL(raw);
    return url.hostname === "127.0.0.1" || url.hostname === "localhost" || url.hostname === "[::1]";
  } catch {
    return false;
  }
}

export const desktopFetch: typeof globalThis.fetch = async (input, init) => {
  if (isLoopbackUrl(input)) {
    return globalThis.fetch(input, init);
  }

  // Extract method/headers/body from either a Request object or the (input, init)
  // pair. The OpenCode SDK calls fetch(request) (no init), so reading these only
  // from `init` would silently drop the Authorization header and the POST body
  // — the remote would then reject every request with "Invalid bearer token".
  let url: string;
  let method: string | undefined;
  let headers: Record<string, string> | undefined;
  let body: string | undefined;

  if (typeof Request !== "undefined" && input instanceof Request) {
    url = input.url;
    method = init?.method ?? input.method;
    const headersSource = init?.headers ? new Headers(init.headers) : input.headers;
    headers = Object.fromEntries(headersSource.entries());
    if (typeof init?.body === "string") {
      body = init.body;
    } else if (input.body) {
      // Request body is a stream — buffer to text so it survives the IPC hop
      // to the Electron main process.
      body = await input.clone().text();
    }
  } else {
    url = typeof input === "string" ? input : input.toString();
    method = init?.method;
    headers = init?.headers ? Object.fromEntries(new Headers(init.headers).entries()) : undefined;
    body = typeof init?.body === "string" ? init.body : undefined;
  }

  const result = await invokeElectronHelper<{
    status: number;
    statusText: string;
    headers: [string, string][];
    body: string;
  }>("__fetch", url, { method, headers, body });

  // Response constructor rejects bodies for null-body status codes, so we
  // must pass null instead of an empty string for those.
  const NULL_BODY_STATUSES = new Set([101, 204, 205, 304]);
  const responseBody = NULL_BODY_STATUSES.has(result.status) ? null : result.body;

  return new Response(responseBody, {
    status: result.status,
    statusText: result.statusText,
    headers: result.headers,
  });
};

export async function desktopFetchViaMain(input: RequestInfo | URL, init?: RequestInit, timeoutMs?: number): Promise<Response> {
  let url: string;
  let method: string | undefined;
  let headers: Record<string, string> | undefined;
  let body: string | undefined;

  if (typeof Request !== "undefined" && input instanceof Request) {
    url = input.url;
    method = init?.method ?? input.method;
    const headersSource = init?.headers ? new Headers(init.headers) : input.headers;
    headers = Object.fromEntries(headersSource.entries());
    if (typeof init?.body === "string") {
      body = init.body;
    } else if (input.body) {
      body = await input.clone().text();
    }
  } else {
    url = typeof input === "string" ? input : input.toString();
    method = init?.method;
    headers = init?.headers ? Object.fromEntries(new Headers(init.headers).entries()) : undefined;
    body = typeof init?.body === "string" ? init.body : undefined;
  }

  const result = await invokeElectronHelper<{
    status: number;
    statusText: string;
    headers: [string, string][];
    body: string;
  }>("__fetch", url, { method, headers, body, timeoutMs });

  const NULL_BODY_STATUSES = new Set([101, 204, 205, 304]);
  const responseBody = NULL_BODY_STATUSES.has(result.status) ? null : result.body;

  return new Response(responseBody, {
    status: result.status,
    statusText: result.statusText,
    headers: result.headers,
  });
}

// ---------------------------------------------------------------------------
// Convenience wrappers
// ---------------------------------------------------------------------------

export async function openDesktopUrl(url: string): Promise<void> {
  const openExternal = window.__MOBILEWORK_ELECTRON__?.shell?.openExternal;
  if (openExternal) {
    await openExternal(url);
    return;
  }
  if (typeof window !== "undefined") {
    window.open(url, "_blank", "noopener,noreferrer");
  }
}

export async function openDesktopPath(target: string): Promise<void> {
  const result = await invokeElectronHelper<string | null>("__openPath", target);
  if (typeof result === "string" && result.trim()) {
    throw new Error(result);
  }
}

export type OpenDesktopDirectoryResult =
  | { ok: true }
  | {
      ok: false;
      reason: "permission_denied" | "path_is_file" | "create_failed" | "open_failed";
    };

export async function openDesktopDirectory(target: string): Promise<OpenDesktopDirectoryResult> {
  return invokeElectronHelper<OpenDesktopDirectoryResult>("__openDirectory", target);
}

/** 本机路径是否存在（经桌面路径授权）。非桌面或拒绝时 false。 */
export async function desktopPathExists(target: string): Promise<boolean> {
  const trimmed = target.trim();
  if (!trimmed) return false;
  try {
    return (await invokeElectronHelper<boolean>("__pathExists", trimmed)) === true;
  } catch {
    return false;
  }
}

/**
 * 在资源管理器中显示路径。路径不存在时不再回落打开父目录（曾误开工作区根），返回 false。
 */
export async function revealDesktopItemInDir(target: string): Promise<boolean> {
  try {
    return (await invokeElectronHelper<boolean>("__revealItemInDir", target)) === true;
  } catch {
    return false;
  }
}

// reason 带主进程追加的诊断后缀（如 invalid_input:Object、write_failed:EACCES:…），
// 渲染层按前缀映射文案并把原始值透出到 toast 描述，失败时自报原因。
export type SaveFileBytesResult = { ok: true } | { ok: false; reason: string };

export type DesktopSaveDialogOptions = {
  title?: string;
  defaultPath?: string;
  filters?: { name: string; extensions: string[] }[];
};

/** 系统保存对话框（IPC `saveFile`）：返回用户选定路径；取消返回 null。 */
export async function showDesktopSaveFileDialog(
  options: DesktopSaveDialogOptions,
): Promise<string | null> {
  return invokeElectronHelper<string | null>("saveFile", options);
}

/** 「另存为」落盘：把字节写到用户经 saveFile 对话框选定的本机路径。 */
export async function saveDesktopFileBytes(
  targetPath: string,
  bytes: ArrayBuffer | Uint8Array,
): Promise<SaveFileBytesResult> {
  return invokeElectronHelper<SaveFileBytesResult>("saveFileBytes", targetPath, bytes);
}

// ---------------------------------------------------------------------------
// 剪贴板（输入框右键菜单）
// ---------------------------------------------------------------------------

/**
 * 右键「粘贴」可用态探测：剪贴板是否有任意可粘贴内容（Electron 渲染进程的
 * navigator.clipboard 读不到图片与文件，由主进程按格式判断）。非桌面环境抛
 * unavailable，调用方回退 Web Clipboard API。
 */
export async function probeDesktopClipboardHasContent(): Promise<boolean> {
  return invokeElectronHelper<boolean>("clipboardHasContent");
}

/**
 * 右键粘贴（桌面端）：主进程向调用方渲染进程派发原生粘贴（webContents.paste），
 * 文本 / 图片 / 文件 / 富文本全部等同 Ctrl+V 走渲染层既有 paste 管线。调用方
 * 需先把焦点还原到目标编辑元素（菜单项 button 会抢走焦点）。
 */
export async function invokeDesktopPaste(): Promise<void> {
  await invokeElectronHelper<void>("webContentsPaste");
}

export async function relaunchDesktopApp(): Promise<void> {
  await window.__MOBILEWORK_ELECTRON__?.shell?.relaunch?.();
}

export async function quitDesktopApp(): Promise<void> {
  await window.__MOBILEWORK_ELECTRON__?.shell?.quit?.();
}

export async function getDesktopHomeDir(): Promise<string> {
  return invokeElectronHelper<string>("__homeDir");
}

export type DesktopPathRoots = {
  homeDir: string;
  dataDirName: string;
  dataRootDir: string;
  defaultWorkspaceDir: string;
  defaultWorkspaceName: string;
};

/** Prod / UAT 数据根与默认工作区名（由主进程按打包身份解析）。 */
export async function getDesktopPathRoots(): Promise<DesktopPathRoots> {
  return invokeElectronHelper<DesktopPathRoots>("__pathRoots");
}

export async function joinDesktopPath(...parts: string[]): Promise<string> {
  return invokeElectronHelper<string>("__joinPath", ...parts);
}

export async function setDesktopZoomFactor(value: number): Promise<boolean> {
  return invokeElectronHelper<boolean>("__setZoomFactor", value);
}

export function runtimeStatus(): Promise<unknown> { return invokeElectronHelper("runtimeStatus"); }

export async function workspaceTakeNotices(): Promise<WorkspaceNotice[]> {
  const notices = await invokeElectronHelper<WorkspaceNotice[]>("workspaceTakeNotices");
  return Array.isArray(notices) ? notices : [];
}

// ---------------------------------------------------------------------------
// Re-export bridge methods as named functions (preserves existing import API)
// ---------------------------------------------------------------------------

const {
  engineStart,
  workspaceBootstrap,
  workspaceOpenworkRead,
  workspaceOpenworkWrite,
  opencodeCommandList,
  opencodeCommandWrite,
  opencodeCommandDelete,
  engineStop,
  engineRestart,
  appBuildInfo,
  engineOtelLog,
  sandboxDoctor,
  sandboxStop,
  sandboxCleanupOpenworkContainers,
  openworkServerInfo,
  openworkServerRestart,
  runtimeBootstrap,
  engineInfo,
  engineDoctor,
  pickDirectory,
  pickFile,
  importSkill,
  readLocalSkill,
  uninstallSkill,
  readOpencodeConfig,
  writeOpencodeConfig,
  resetOpenworkState,
  resetOpencodeCache,
  setWindowDecorations,
} = desktopBridge;

export {
  engineStart,
  workspaceBootstrap,
  workspaceOpenworkRead,
  workspaceOpenworkWrite,
  opencodeCommandList,
  opencodeCommandWrite,
  opencodeCommandDelete,
  engineStop,
  engineRestart,
  appBuildInfo,
  engineOtelLog,
  sandboxDoctor,
  sandboxStop,
  sandboxCleanupOpenworkContainers,
  openworkServerInfo,
  openworkServerRestart,
  runtimeBootstrap,
  engineInfo,
  engineDoctor,
  pickDirectory,
  pickFile,
  importSkill,
  readLocalSkill,
  uninstallSkill,
  readOpencodeConfig,
  writeOpencodeConfig,
  resetOpenworkState,
  resetOpencodeCache,
  setWindowDecorations,
};

/** readLocalSkill 的类型化出口：主进程返回 `{ path, content }`（技能不存在时 reject）。
 * 类型收敛在桥边界这一个点，调用方无需各自 `as` 收窄。 */
export async function readLocalSkillFile(
  projectDir: string,
  name: string,
): Promise<{ path: string; content: string }> {
  const result = (await readLocalSkill(projectDir, name)) as
    | { path: string; content: string }
    | null
    | undefined;
  if (!result || typeof result.path !== "string" || typeof result.content !== "string") {
    throw new Error("Skill not found");
  }
  return result;
}

type OpenSkillFolderResult = { ok: true; path: string } | { ok: false; error: string };

/** 打开已安装技能目录：路径由主进程按技能安装解析，不经过工作区外路径授权。 */
export async function openSkillFolder(name: string): Promise<string> {
  const result = await invokeDesktopCommand<OpenSkillFolderResult | null>("openSkillFolder", name);
  if (!result) throw new Error("未能打开技能文件夹");
  if (!result.ok) throw new Error(result.error || "未能打开技能文件夹");
  return result.path;
}

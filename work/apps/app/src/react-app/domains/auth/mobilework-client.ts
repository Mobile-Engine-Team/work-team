import { readWebSession, clearWebSession } from "../../../app/lib/web-session";
import { acceptRuntimeConnectionSnapshot, acceptIdentitySnapshot, assertExecutionIdentityCurrent, type ScopedRequestOptions } from "../../../app/lib/execution-identity";
/**
 * Renderer-side client for the MobileWork local backend.
 *
 * In the Electron desktop runtime it calls through `window.__MOBILEWORK__`
 * (preload bridge → main process → ~/.mobilework). In web/dev mode (no bridge)
 * it falls back to a localStorage-backed implementation so every screen is
 * usable without the desktop shell.
 */

import { DEFAULT_MAF_ENABLED, resolveMafEnabled } from "@openwork/maf-shield/model-policy";
import type { MobileWorkErrorAction, MobileWorkErrorRetryability } from "@openwork/types/errors";
import { getReactQueryClient } from "@/react-app/infra/query-client";
import type { PromptEnhancementRequest, PromptEnhancementResult } from "@openwork/types/prompt-enhancement";
import type { MobileWorkExtensionErrorId } from "@openwork/types/extension-errors";
import type { SecureStorageStatus } from "@openwork/types/secure-storage";

import { scheduleOccurrences } from "../automation/cron-utils";
import webExpertsManifestRaw from "../../../../../desktop/resources/presets/experts/manifest.json?raw";
import webTeamsManifestRaw from "../../../../../desktop/resources/presets/teams/manifest.json?raw";
// Type-only import (erased at compile) — no runtime cycle with builtin-presets.
import type { McpBaseSettings } from "../shared/builtin-presets";
import {
  formatMobileWorkError,
  isMobileWorkErrorId,
  MobileWorkPresentationError,
  resolveMobileWorkBoundaryError,
  resolveMobileWorkError,
  type MobileWorkError,
  type MobileWorkErrorId,
} from "../shared/errors/mobilework-error";
import {
  localizeMobileWorkIpcResult,
  toMobileWorkIpcError,
} from "../../../app/lib/ipc-error";
import { dispatchWorkspaceModelsInvalidated } from "../../../app/lib/provider-events";
import type {
  ExpertManagerChangeProposal,
  ExpertManagerStructuredProposal,
  ExpertManagerTransactionReceipt,
} from "../experts/expert-manager-session";

const webExpertsManifest: { experts: Array<PresetExpert & { classification?: RawPresetClassification }> } = JSON.parse(webExpertsManifestRaw);
const webTeamsManifest: { teams: Array<PresetTeam & { classification?: RawPresetClassification }> } = JSON.parse(webTeamsManifestRaw);

export type MobileWorkAccount = {
  id: string;
  username: string;
  displayName: string;
  role: string;
  email?: string;
  phoneNumber?: string;
  authType?: "oidc" | "password";
  /** From `/gm/user/mw/info` `digitalEmployeeDid`; IPC overlay, not persisted. */
  digitalEmployeeDid?: string;
};

export type OidcResult = {
  ok: boolean;
  identity?: import("@openwork/types/execution-identity").ExecutionIdentity;
  account?: MobileWorkAccount;
  errorId?: MobileWorkErrorId;
  error?: string;
  /** 登录方式通道（"oidc" | "sms" | "sim"），仅用于审计区分，不写入会话。 */
  channel?: string;
};

type OidcStartResult = {
  ok: boolean;
  authorizeUrl?: string;
  errorId?: MobileWorkErrorId;
  error?: string;
  /** 主进程未能自动打开系统浏览器（如默认浏览器关联损坏），用户可复制 authorizeUrl 手动完成登录。 */
  browserOpenFailed?: boolean;
};

export type OidcAccessTokenResult = {
  ok: boolean;
  /** 当前有效的 OIDC access token（仅桌面端，主进程每次调用都会强制在线校验）。 */
  accessToken?: string;
  /** token 过期时间戳（ms），主进程返回，渲染层不重复硬编码过期语义。 */
  expiresAt?: number | null;
  error?: string;
};

/**
 * 滑块通道（发码 / SIM 推送）失败分支，auth:sms:get-code 与 auth:sim:trigger
 * 共用。ipcError 由渲染层 localizeMobileWorkIpcResult 注入：主进程
 * normalizeMobileWorkIpcResult 会把服务端原文（后端 message）降级进
 * diagnosticMessage，error 只剩「registry 标题(错误码)」格式化串——用户可见
 * 文案应优先取 diagnosticMessage。
 */
/** localizeMobileWorkIpcResult 注入的 ipcError 中展示层消费的字段（后端原文）。 */
type IpcDiagnosticError = { diagnosticMessage?: string };

type SliderCodeFailure = {
  ok: false;
  errorId?: string;
  error: string;
  ipcError?: IpcDiagnosticError;
};

/** 短信登录发码（getAuthCode）响应形状：200 = 短信已下发 / 4006 = 需要滑块。 */
export type SmsGetAuthCodeResult =
  | { ok: true; code: 200; state: string }
  | { ok: true; code: 4006; slider: SmsSlideCaptchaData }
  | SliderCodeFailure;

/**
 * SIM 卡快捷认证推送（/www/auth/login/sim，B 方案）响应形状：
 *   302 = 推送成功（短信/授权已下发），data 为 state，进入结果轮询；
 *   4006 = 需要滑块，slider 喂给 TAC。
 *
 * 注意：本通道的成功码是 302，与短信验证码通道的 200 不同——共享滑块交互但
 * 含义已分叉（详见 SIM 通道的 B 方案契约说明）。
 */
export type SimGetPushResult =
  | { ok: true; code: 302; state: string }
  | { ok: true; code: 4006; slider: SmsSlideCaptchaData }
  | SliderCodeFailure;

/**
 * tianai 滑块下发数据（rbacmgr /www/auth/getAuthCode 在 code=4006 时返回的
 * `data` 字段），由 <SliderCaptcha> 喂给 TAC 实例并用于轨迹兜底。
 *
 * 字段集合与 WEB 端 mwc-platform-web plugins/login 的 M2CaptchaShape 同源；
 * 详细字段（bgImage 等）由 `unknown` 兜住未知字段，避免 TS 描述全字段时与
 * 后端漂移——TAC 库在运行时按需读取，类型层只锁 TS 显式消费的字段。
 */
export type SmsSlideCaptchaData = {
  id?: string;
  captcha?: {
    bgImageWidth?: number;
    bgImageHeight?: number;
    templateImageWidth?: number;
    templateImageHeight?: number;
    [key: string]: unknown;
  };
  [key: string]: unknown;
};

/**
 * 短信登录提交（login/authCode）响应：成功由 onOidcResult 回传，这里只承担启动失败同步返回。
 * 失败形状与 SliderCodeFailure 同口径：error 经 localizeMobileWorkIpcResult 改写为
 * 「registry 标题(错误码)」格式化串，后端原文在 ipcError.diagnosticMessage。
 */
export type SmsLoginResult = {
  ok: boolean;
  errorId?: string;
  error?: string;
  ipcError?: IpcDiagnosticError;
};

/** SIM 卡登录触发响应（需规 §4.1）：成功同样由 onOidcResult 回传。失败形状同 SmsLoginResult。 */
export type SimLoginResult = {
  ok: boolean;
  errorId?: string;
  error?: string;
  ipcError?: IpcDiagnosticError;
};

/**
 * 主进程自动登出广播（mobilework:auth:auto-logout）载荷。
 * errorId 是 mobilework-error registry 的错误 id（主进程 OIDC_ERROR_ID），
 * 跨 IPC 传输不可信：消费方须经 isMobileWorkErrorId 校验后使用，未知值回落
 * authOidcLogin；reason 为 null 表示静默登出（定时校验等），不展示提示。
 */
export type AutoLogoutEvent = {
  snapshotVersion?: number;
  reason: string | null;
  errorId: string | null;
};

type Bridge = {
  invoke: (action: string, payload?: unknown, context?: ScopedRequestOptions) => Promise<unknown>;
  onRuntimeState?: (callback: (value: unknown) => void) => () => void;
  onIdentityState?: (callback: (value: unknown) => void) => () => void;
  onOidcResult?: (callback: (result: OidcResult) => void) => () => void;
  onAutoLogout?: (callback: (event: AutoLogoutEvent) => void) => () => void;
  onAssetsDownloadProgress?: (
    callback: (progress: AssetsDownloadProgress) => void,
  ) => () => void;
  onDigitalEmployeeSummonProgress?: (
    callback: (progress: DigitalEmployeeSummonProgress) => void,
  ) => () => void;
};

function bridge(): Bridge | null {
  if (typeof window === "undefined") return null;
  const b = (window as unknown as { __MOBILEWORK__?: Bridge }).__MOBILEWORK__;
  return b && typeof b.invoke === "function" ? b : null;
}

async function invokeBridge(b: Bridge, action: string, payload?: unknown, context?: ScopedRequestOptions): Promise<unknown> {
  try {
    if (context) assertExecutionIdentityCurrent(context.expectedIdentity);
    const result = await b.invoke(action, payload, context);
    if (context) assertExecutionIdentityCurrent(context.expectedIdentity);
    return localizeMobileWorkIpcResult(result);
  } catch (error) {
    throw toMobileWorkIpcError(error, { causeCode: action });
  }
}

export function supportsPromptEnhancement(): boolean { return bridge() !== null; }

export async function enhancePrompt(request: PromptEnhancementRequest): Promise<PromptEnhancementResult> {
  const b = bridge();
  if (!b) throw toMobileWorkIpcError("Desktop bridge unavailable", { unavailable: true });
  // The trusted preload applies the common IPC error boundary; its successful
  // payload has the shared contract type, while the generic bridge is unknown.
  return await invokeBridge(b, "prompt:enhance", request) as PromptEnhancementResult;
}

export async function cancelPromptEnhancement(requestId: string): Promise<void> {
  const b = bridge();
  if (!b) return;
  await invokeBridge(b, "prompt:cancelEnhance", { requestId });
}

// ---------------------------------------------------------------------------
// Web/dev fallback (localStorage). Mirrors the main-process seed + scoping.
// ---------------------------------------------------------------------------

function authServerBase(): string {
  // VITE_AUTH_SERVER is injected at build time; default for local dev.
  return (import.meta as { env?: { VITE_AUTH_SERVER?: string } }).env?.VITE_AUTH_SERVER ?? "http://127.0.0.1:8000";
}

// Official models are supplied by the desktop remote catalog. The web fallback
// has no signing proxy and must not manufacture local official configurations.
// Historical IDs are retained only to remove old browser-persisted defaults.
const WEB_BUILTIN_IDS = new Set<string>([
  "moma-jiutian-lan-35b", "moma-jiutian-lan-236b", "moma-dsv4", "moma-glm52-w4a8",
  "juzhi-glm5", "juzhi-dsv4", "juzhi-glm52-w4a8",
]);
// Ids shipped as web defaults in older builds, now gone — dropped on migration.
const WEB_FORMER_DEFAULT_IDS = new Set(["deepseek", "glm", "hunyuan"]);
const WEB_MODELS_KEY = "mobilework.models";

type WebModelStore = { models: ModelConfig[]; defaultDisabled: string[]; officialMaf: boolean };

/** Read the user-model store from localStorage, migrating the legacy shape (a
 *  single merged array) into { user models, built-in disabled-set }. */
function webReadModelStore(): WebModelStore {
  try {
    const raw = localStorage.getItem(WEB_MODELS_KEY);
    if (!raw) return { models: [], defaultDisabled: [], officialMaf: DEFAULT_MAF_ENABLED };
    const parsed: unknown = JSON.parse(raw);
    if (Array.isArray(parsed)) {
      const models: ModelConfig[] = [];
      const defaultDisabled: string[] = [];
      for (const m of parsed as ModelConfig[]) {
        if (WEB_BUILTIN_IDS.has(m.id)) {
          if (m.enabled === false) defaultDisabled.push(m.id);
          continue;
        }
        if (WEB_FORMER_DEFAULT_IDS.has(m.id)) continue;
        models.push(m);
      }
      return { models, defaultDisabled, officialMaf: DEFAULT_MAF_ENABLED };
    }
    const obj = parsed as Partial<WebModelStore>;
    return {
      models: Array.isArray(obj.models) ? obj.models : [],
      defaultDisabled: Array.isArray(obj.defaultDisabled) ? obj.defaultDisabled : [],
      officialMaf: resolveMafEnabled(obj.officialMaf),
    };
  } catch {
    return { models: [], defaultDisabled: [], officialMaf: DEFAULT_MAF_ENABLED };
  }
}

/** Web fallback exposes only user configurations. */
function webBuildModelList(store: WebModelStore): ModelConfig[] {
  return store.models
    .filter((model) => !WEB_BUILTIN_IDS.has(model.id) && !WEB_FORMER_DEFAULT_IDS.has(model.id))
    .map<ModelConfig>((model) => ({ ...model, builtin: false }));
}

function webScopedKey(accountId: string, path: string): string {
  return `mobilework.data.${accountId}.${path}`;
}

async function webInvoke(action: string, payload: Record<string, unknown> = {}): Promise<unknown> {
  switch (action) {
    case "auth:current":
      return readWebSession();
    case "auth:logout":
      clearWebSession();
      return { ok: true };
    case "models:list": {
      const store = webReadModelStore();
      return { models: webBuildModelList(store), officialMaf: store.officialMaf };
    }
    case "models:refreshOfficial":
      return { ok: true, skipped: true };
    case "models:save": {
      // Split the displayed list: built-ins keep only their enabled toggle,
      // user-added models are persisted verbatim (minus the transient flag).
      const list = Array.isArray(payload.models) ? (payload.models as ModelConfig[]) : [];
      const defaultDisabled: string[] = [];
      const models: ModelConfig[] = [];
      for (const m of list) {
        if (WEB_BUILTIN_IDS.has(m.id)) {
          if (m.enabled === false) defaultDisabled.push(m.id);
          continue;
        }
        const { builtin: _builtin, ...rest } = m;
        models.push(rest);
      }
      // 官方 MAF 开关走独立入口，保存模型时必须原样带上，否则会被重置回默认「开」。
      const { officialMaf } = webReadModelStore();
      localStorage.setItem(WEB_MODELS_KEY, JSON.stringify({ v: 3, models, defaultDisabled, officialMaf }));
      return { ok: true };
    }
    case "models:setOfficialMaf": {
      const { models, defaultDisabled } = webReadModelStore();
      localStorage.setItem(
        WEB_MODELS_KEY,
        JSON.stringify({ v: 3, models, defaultDisabled, officialMaf: payload.enabled !== false }),
      );
      return { ok: true };
    }
    case "store:read": {
      const raw = localStorage.getItem(webScopedKey(String(payload.accountId), String(payload.path)));
      return { value: raw ? JSON.parse(raw) : (payload.fallback ?? null) };
    }
    case "store:write":
      localStorage.setItem(
        webScopedKey(String(payload.accountId), String(payload.path)),
        JSON.stringify(payload.value),
      );
      return { ok: true };
    case "metrics:record":
      return webRecordMetric(String(payload.accountId), payload.event as MetricEvent);
    case "metrics:overview":
      return webMetricsOverview(String(payload.accountId), payload.fromDay as string, payload.toDay as string);
    case "metrics:agents":
      return webMetricsAgents(String(payload.accountId));
    case "metrics:exportCsv":
      return { csv: await webMetricsCsv(String(payload.accountId), payload.fromDay as string, payload.toDay as string) };
    case "automation:list":
      return { jobs: webReadJobs(String(payload.accountId)) };
    case "automation:save":
      return { job: webSaveJob(String(payload.accountId), payload.job as AutomationJob) };
    case "automation:patch":
      return {
        job: webPatchJob(
          String(payload.accountId),
          String(payload.jobId),
          payload.patch as AutomationRuntimePatch,
        ),
      };
    case "automation:linkSession":
      return {
        job: webLinkJobSession(
          String(payload.accountId),
          String(payload.jobId),
          payload.link as AutomationSessionLink,
        ),
      };
    case "automation:unlinkSession":
      return {
        job: webUnlinkJobSession(String(payload.accountId), String(payload.jobId), String(payload.sessionId)),
      };
    case "automation:delete":
      webDeleteJob(String(payload.accountId), String(payload.jobId));
      return { ok: true };
    case "automation:setEnabled":
      webSetJobEnabled(String(payload.accountId), String(payload.jobId), Boolean(payload.enabled));
      return { ok: true };
    case "automation:runs":
      return { runs: webReadAutomationRuns(String(payload.accountId)) };
    case "automation:recordRun":
      webRecordAutomationRun(String(payload.accountId), payload.run as AutomationRun);
      return { ok: true };
    case "automation:updateRun":
      return webUpdateAutomationRun(
        String(payload.accountId),
        String(payload.jobId),
        Number(payload.runTs),
        payload.patch as Partial<AutomationRun>,
      );
    case "automation:deleteRun":
      webDeleteAutomationRun(String(payload.accountId), String(payload.jobId), Number(payload.runTs));
      return { ok: true };
    case "automation:deleteRunsForJob":
      webDeleteAutomationRunsForJob(String(payload.accountId), String(payload.jobId));
      return { ok: true };
    case "automation:calendar":
      return { events: webCalendarEvents(String(payload.accountId), Number(payload.fromTs), Number(payload.toTs)) };
    case "automation:next":
      return { ts: webNextOccurrence(String(payload.accountId), String(payload.jobId)) };
    case "assets:fetch":
      return { ok: false, error: "资产库请求需在桌面端发起（OIDC 凭证仅主进程可用）" };
    default:
      return { ok: false, error: `Unknown action: ${action}` };
  }
}

async function invoke(action: string, payload: Record<string, unknown> = {}, context?: ScopedRequestOptions): Promise<unknown> {
  const b = bridge();
  if (!b) return webInvoke(action, payload);
  return invokeBridge(b, action, payload, context);
}

// ---------------------------------------------------------------------------
// Public API
// ---------------------------------------------------------------------------

/** Launch desktop OIDC sign-in in the user's external browser. */
export async function loginWithOidc(): Promise<OidcStartResult> {
  const b = bridge();
  if (!b) {
    return {
      ok: false,
      errorId: "authOidcDesktopRequired",
      error: "统一身份认证仅桌面端可用",
    };
  }
  try {
    const res = (await invokeBridge(b, "auth:oidc:start")) as OidcStartResult | null | undefined;
    if (res?.ok) return { ok: true, authorizeUrl: res.authorizeUrl, browserOpenFailed: res.browserOpenFailed };
    return {
      ok: false,
      errorId: res?.errorId ?? "authOidcLogin",
      error: res?.error ?? "OIDC 登录失败",
    };
  } catch (error) {
    return {
      ok: false,
      errorId: "authOidcLogin",
      error: error instanceof Error ? error.message : "OIDC 登录失败",
    };
  }
}

/**
 * Cancel an in-flight OIDC loopback login.
 *
 * Closes the active loopback server, clears pending state, and frees port
 * 1456 so a new login can start immediately. The main process emits a
 * cancel result (`OIDC_LOGIN_CANCELLED`) which the renderer silences via
 * `resolveOidcError`. No-op (returns silently) in web mode or when no
 * login is active.
 */
export async function cancelOidcLogin(): Promise<void> {
  const b = bridge();
  if (!b) return;
  try {
    await invokeBridge(b, "auth:oidc:cancel");
  } catch {
    // Best-effort - the renderer manages oidcWaiting state independently.
  }
}

/**
 * 短信登录：请求短信验证码（含 tianai 滑块校验）。
 *
 * 桌面端调主进程 `auth:sms:get-code`；WEB 模式无主进程桥时返回 `{ ok: false }`，
 * 由调用方按 errorId 走 mobilework-error registry 渲染兜底文案。仅桌面端可用。
 *
 * @param params.phone 已校验格式的手机号；ant/dog 为滑块二次校验的可选入参。
 */
export async function getSmsAuthCode(params: {
  phone: string;
  ant?: string;
  dog?: unknown;
}): Promise<SmsGetAuthCodeResult> {
  const b = bridge();
  if (!b) return { ok: false, errorId: "authOidcDesktopRequired", error: "短信登录仅桌面端可用" };
  try {
    const res = (await invokeBridge(b, "auth:sms:get-code", params)) as SmsGetAuthCodeResult;
    return res;
  } catch (error) {
    return {
      ok: false,
      errorId: "authOidcLogin",
      error: error instanceof Error ? error.message : "短信发码失败",
    };
  }
}

/**
 * 短信登录：手机号 + 短信验证码提交。成功由 `onOidcResult` 统一通道回传
 * （与 OIDC 共用 emitLoginResult），本函数同步返回仅承载启动失败。
 * 仅桌面端可用；WEB 模式直接返回 `{ ok: false }`。
 */
export async function loginWithSmsCode(params: {
  phoneNumber: string;
  captcha: string;
  state: string;
}): Promise<SmsLoginResult> {
  const b = bridge();
  if (!b) return { ok: false, errorId: "authOidcDesktopRequired", error: "短信登录仅桌面端可用" };
  try {
    const res = (await invokeBridge(b, "auth:sms:login", params)) as SmsLoginResult;
    return res;
  } catch (error) {
    return {
      ok: false,
      errorId: "authOidcLogin",
      error: error instanceof Error ? error.message : "短信登录失败",
    };
  }
}

/**
 * SIM 卡登录推送（接口规范 §2）：滑块校验与登录授权推送在同一个接口上完成。
 *
 * 首次调用（不带 ant/dog）：302=已向手机推送（成功），data 的 state 由该
 * 接口签发；4006=需要滑块，slider 喂给 TAC。滑块完成后带 ant/dog 二次调用。
 * 注意：SIM 通道的成功码是 302，与短信验证码 /www/auth/getAuthCode 的 200
 * 不同。桌面端调主进程 `auth:sim:trigger`；WEB 模式无主进程桥时返回
 * `{ ok: false }`。仅桌面端可用。
 *
 * @param params.phone 已校验格式的手机号；ant/dog 为滑块二次校验的可选入参。
 */
export async function triggerSimPush(params: {
  phone: string;
  ant?: string;
  dog?: unknown;
}): Promise<SimGetPushResult> {
  const b = bridge();
  if (!b) return { ok: false, errorId: "authOidcDesktopRequired", error: "SIM登录仅桌面端可用" };
  try {
    const res = (await invokeBridge(b, "auth:sim:trigger", params)) as SimGetPushResult;
    return res;
  } catch (error) {
    return {
      ok: false,
      errorId: "authOidcLogin",
      error: error instanceof Error ? error.message : "SIM登录推送失败",
    };
  }
}

/**
 * SIM 卡登录结果轮询（接口规范 §2）：滑块通过、推送成功后调用，主进程轮询
 * /www/auth/login/sim/result 等待手机端确认（302 继续 / 200 成功）。成功由
 * `onOidcResult` 统一通道回传（channel: "sim"），本函数同步返回仅承载启动
 * 失败与等待超时（authSimTimeout）。仅桌面端可用。
 */
export async function loginWithSimCode(params: {
  phoneNumber: string;
  state: string;
}): Promise<SimLoginResult> {
  const b = bridge();
  if (!b) return { ok: false, errorId: "authOidcDesktopRequired", error: "SIM登录仅桌面端可用" };
  try {
    const res = (await invokeBridge(b, "auth:sim:login", params)) as SimLoginResult;
    return res;
  } catch (error) {
    return {
      ok: false,
      errorId: "authOidcLogin",
      error: error instanceof Error ? error.message : "SIM登录失败",
    };
  }
}

/**
 * 取消在途的 SIM 登录等待（切离 SIM 页签 / 登出）。被取消的轮询不产生登录
 * 结果；主进程返回 SIM_LOGIN_CANCELLED 信封，渲染层按取消静默处理。best-effort，
 * 失败不抛错。仅桌面端有效。
 */
export async function cancelSimLogin(): Promise<void> {
  const b = bridge();
  if (!b) return;
  try {
    await invokeBridge(b, "auth:sim:cancel");
  } catch {
    // Best-effort：主进程侧轮询自带 30s 超时兜底。
  }
}

export type AssetsProxyFetchResult = {
  ok: true;
  status: number;
  statusText: string;
  headers: Record<string, string>;
  /** 小响应：base64 文本。 */
  bodyBase64?: string;
  /** 大响应：二进制（避免 50MB+ zip 的 base64 IPC）。 */
  bodyBytes?: Uint8Array | number[] | ArrayBuffer;
};

export type AssetsDownloadProgress = {
  downloadId: string;
  loaded: number;
  /** content-length 字节数；chunked 响应拿不到时为 null。 */
  total: number | null;
};

/**
 * 资产平台请求（方案 B）：经主进程代理并附带 OIDC access_token。
 * Renderer 不接触 token。仅桌面端可用。
 * 带 `cache` 时主进程按 scope:key@version 做内存+磁盘两级缓存（重复下载免网络）。
 */
export async function assetsProxyFetch(input: {
  path: string;
  method?: string;
  headers?: Record<string, string>;
  bodyBase64?: string;
  /** 可选：带上下载 ID 后主进程会推送 assets:download-progress 字节级进度。 */
  downloadId?: string;
  cache?: {
    scope: string;
    key: string;
    version?: string;
    ttlMs?: number;
    json?: boolean;
  };
}): Promise<AssetsProxyFetchResult> {
  const b = bridge();
  if (!b) {
    throw new Error("资产库请求需在桌面端发起（OIDC 凭证仅主进程可用）");
  }
  const res = (await invokeBridge(b, "assets:fetch", input)) as
    | AssetsProxyFetchResult
    | { ok?: false; error?: string }
    | null
    | undefined;
  if (
    res
    && "ok" in res
    && res.ok === true
    && (typeof res.bodyBase64 === "string" || res.bodyBytes != null)
  ) {
    return res;
  }
  const message =
    res && typeof res === "object" && "error" in res && typeof res.error === "string" && res.error.trim()
      ? res.error.trim()
      : "资产请求失败";
  throw new Error(message);
}


/**
 * 登记一个绝对目录，换取本机预览 server 的 base URL
 * （`http://127.0.0.1:<每预览独立端口>/<handle>/`），HTML 预览据此 `src` 加载 iframe。
 *
 * 每个预览一个端口 = storage 互不可见的隔离边界，切换预览时 revoke 即关端口。
 * 非桌面端返回 null——调用方据此退化为 srcDoc 内联，相对资源不可用，但不报错。
 */
export async function registerPreviewDirectory(
  directory: string,
): Promise<{ handle: string; resourceBaseUrl: string } | null> {
  const b = bridge();
  if (!b) return null;
  const res = (await invokeBridge(b, "preview:registerDirectory", { directory })) as
    | { handle?: unknown; resourceBaseUrl?: unknown }
    | null
    | undefined;
  const handle = typeof res?.handle === "string" ? res.handle : "";
  const resourceBaseUrl = typeof res?.resourceBaseUrl === "string" ? res.resourceBaseUrl : "";
  return handle && resourceBaseUrl ? { handle, resourceBaseUrl } : null;
}

/** 作废预览目录 handle（切换预览文件 / 卸载时），避免目录读权限累积到进程退出。 */
export async function revokePreviewDirectory(handle: string): Promise<void> {
  const b = bridge();
  if (!b || !handle) return;
  // 作废是清理动作：失败不该冒泡打断 UI，最坏情况是 handle 活到进程退出。
  await invokeBridge(b, "preview:revokeDirectory", { handle }).catch(() => undefined);
}

export async function readExecutionIdentitySnapshot(): Promise<void> {
  const b = bridge();
  if (b) acceptIdentitySnapshot(await invokeBridge(b, "auth:identity"));
}
export function onRuntimeSnapshot(callback: (value: unknown) => void): () => void {
  return bridge()?.onRuntimeState?.((value) => { acceptRuntimeConnectionSnapshot(value); callback(value); }) ?? (() => undefined);
}
export function onExecutionIdentitySnapshot(): () => void {
  return bridge()?.onIdentityState?.(acceptIdentitySnapshot) ?? (() => undefined);
}
export async function retryExecutionIdentityChange(operationId: string): Promise<void> {
  const b = bridge();
  if (!b) throw new Error("账号处理仅在桌面端可用");
  acceptIdentitySnapshot(await invokeBridge(b, "auth:retryIdentity", { operationId }));
}

export function onOidcResult(callback: (result: OidcResult) => void): () => void {
  const b = bridge();
  if (!b?.onOidcResult) return () => undefined;
  return b.onOidcResult(callback);
}

export function onAutoLogout(callback: (event: AutoLogoutEvent) => void): () => void {
  const b = bridge();
  if (!b?.onAutoLogout) return () => undefined;
  return b.onAutoLogout(callback);
}

/**
 * 订阅资产下载字节级进度（主进程 assets:download-progress 事件）。
 * Web 运行（无桌面桥）时安全 no-op，返回空取消函数。
 */
export function subscribeAssetsDownloadProgress(
  callback: (progress: AssetsDownloadProgress) => void,
): () => void {
  const b = bridge();
  if (!b?.onAssetsDownloadProgress) return () => undefined;
  return b.onAssetsDownloadProgress(callback);
}

/**
 * OIDC 会话探活三态结论（auth:current 返回）：
 * - `valid` — IdP 已核实凭证有效；
 * - `invalid` — 凭证失效（HTTP 401/403 或失效信封），会话已被主进程清理；
 * - `unknown` — 网络/服务异常等无法得出明确结论；按 2026-08-26 决策暂不登出，
 *   会话照常放行，该结论仅随响应透出备用。
 */
export type OidcValidationState = "valid" | "invalid" | "unknown";

export type CurrentAccountResult = {
  account: MobileWorkAccount | null;
  secureStorage?: SecureStorageStatus | null;
  /** 仅桌面端 OIDC 会话携带；Web 回退与非 OIDC 会话无该字段。 */
  oidcValidation?: OidcValidationState;
};

export async function currentAccount(): Promise<CurrentAccountResult> {
  const res = (await invoke("auth:current", { authServer: authServerBase() })) as {
    account?: MobileWorkAccount | null;
    oidcValidation?: OidcValidationState;
    secureStorage?: SecureStorageStatus | null;
  };
  return {
    account: res.account ?? null,
    secureStorage: res.secureStorage,
    ...(res.oidcValidation ? { oidcValidation: res.oidcValidation } : {}),
  };
}

export async function retrySecureStorage(): Promise<{ secureStorage: SecureStorageStatus }> {
  return await invoke("auth:storage:retry") as { secureStorage: SecureStorageStatus };
}

export async function restartForSecureStorage(): Promise<void> {
  const result = await invoke("auth:storage:restart") as { ok: boolean; error?: unknown };
  if (!result.ok) throw toMobileWorkIpcError(result.error, { causeCode: "auth:storage:restart" });
}

/**
 * 获取当前 OIDC 会话的有效 access token（仅桌面端）。
 *
 * 安全约定：这是主进程向渲染层暴露 OIDC access token 的**受控通道**——每次调用
 * 都会经主进程 `resolveOidcAccessToken` 强制在线校验（过期/失效立即登出），且只返回
 * access token，不含 refresh/id token。token 仅限内存中使用，**禁止持久化**
 * （localStorage / IndexedDB）。需要带 OIDC 身份调外部接口时，优先考虑主进程代理
 * 通道（如 `assets:fetch`），本函数仅用于渲染层确实需要自行出网携带 Bearer 的场景。
 *
 * 性能提示：每次调用都含一次内网校验往返（主进程 `validateOidcAccessToken` 会请求
 * IdP，10s 超时），**勿在热路径 / 循环中调用**；需要重复使用时按返回的 `expiresAt`
 * 在内存缓存。
 */
export async function getOidcAccessToken(): Promise<OidcAccessTokenResult> {
  const b = bridge();
  if (!b) {
    return { ok: false, error: "仅桌面端可获取 OIDC token（Web 模式无主进程）" };
  }
  return (await invokeBridge(b, "auth:oidc:token")) as OidcAccessTokenResult;
}

export async function logout(): Promise<void> {
  await invoke("auth:logout");
}

/**
 * Open an account link (personal console / usage details) in the system
 * browser. The main process appends the OIDC access_token to the URL when
 * signed in via OIDC, so the token never passes through the renderer.
 */
export async function openAccountExternal(url: string): Promise<void> {
  const b = bridge();
  if (!b) {
    throw new Error("账户外链仅桌面端可用");
  }
  const res = (await invokeBridge(b, "account:openExternal", { url })) as {
    ok?: boolean;
    error?: string;
  } | null;
  if (res?.ok) return;
  throw new Error(res?.error?.trim() || "打开账户页面失败");
}

/**
 * 管理控制台：OIDC web login 流程，跳转 hash 由主进程常量 ADMIN_CONSOLE_WEB_HASH
 * 决定，渲染层无需传参。
 */
export async function openAdminExternal(): Promise<void> {
  const b = bridge();
  if (!b) {
    throw new Error("账户外链仅桌面端可用");
  }
  const res = (await invokeBridge(b, "account:openAdminExternal")) as {
    ok?: boolean;
    error?: string;
  } | null;
  if (res?.ok) return;
  throw new Error(res?.error?.trim() || "打开管理控制台失败");
}

/**
 * 我的用量：OIDC web login 流程，目标 hash 为云犀「我的用量」页。
 */
export async function openUsageExternal(): Promise<void> {
  const b = bridge();
  if (!b) {
    throw new Error("账户外链仅桌面端可用");
  }
  const res = (await invokeBridge(b, "account:openUsageExternal")) as {
    ok?: boolean;
    error?: string;
  } | null;
  if (res?.ok) return;
  throw new Error(res?.error?.trim() || "打开我的用量失败");
}

/**
 * Open the 意见反馈工单 page in the system browser. The main process fetches
 * `/gm/user/kf/info` with the OIDC access token (token never enters the
 * renderer) and appends the returned credential to the CMCC_BASE-derived URL.
 */
export async function openFeedbackExternal(): Promise<void> {
  const b = bridge();
  if (!b) {
    throw new Error("意见反馈仅桌面端可用");
  }
  const res = (await invokeBridge(b, "feedback:open")) as {
    ok?: boolean;
    error?: string;
  } | null;
  if (res?.ok) return;
  throw new Error(res?.error?.trim() || "打开反馈页面失败");
}

/**
 * 官方（内部）模型 provider id 集合的查询缓存键（react-query）。积分结算/展示与
 * 数据上报 modelSource 共用同一判定，集合来自 IPC `models:innerProviderIds`——
 * 与上报插件读的交接文件是同一份桌面派生（见 `store.innerProviderIdsForRenderer`）。
 */
export const INNER_PROVIDER_IDS_QUERY_KEY = ["model-source", "inner-provider-ids"] as const;

/**
 * Fetch the inner (official) provider id set for the points inner/outer judgment.
 * `null` 表示取不到（web 模式无 bridge / IPC 失败）——调用方对「判定不了」应保守
 * 按 inner 处理，不能把「读不到」读成「没有官方模型」。空数组是合法结果（目录
 * 派生确实为空，此时兜底集合兜底，见共享 `resolveInnerProviderIds`）。
 */
export async function fetchInnerProviderIds(): Promise<string[] | null> {
  const b = bridge();
  if (!b) return null;
  const res = (await invokeBridge(b, "models:innerProviderIds", {})) as {
    ok?: boolean;
    ids?: unknown;
  } | null;
  if (!res?.ok || !Array.isArray(res.ids)) return null;
  const ids: string[] = [];
  for (const id of res.ids) {
    if (typeof id !== "string") continue;
    const trimmed = id.trim();
    if (trimmed) ids.push(trimmed);
  }
  return ids;
}

/**
 * 目录刷新变更后失效 inner 集合缓存（`refresh-workspace-models` 调用）。
 * 下一次读取（hook 重挂 / 结算前 ensureQueryData）会重新拉取。
 */
export function invalidateInnerProviderIds(): void {
  void getReactQueryClient().invalidateQueries({ queryKey: INNER_PROVIDER_IDS_QUERY_KEY });
}

/**
 * Fetch the user's remaining monthly **point** quota (积分). The main process
 * POSTs to `/mw2yunxi/tokensmgr/api/tokensCheck/getRemainTokenPoint` with the
 * OIDC access token — the token never enters the renderer.
 *
 * `total` 是周期可用积分（剩余比例的分母），云端以 `data.totaltokenPoint` 下发（剩余值
 * 在 `data.remianTokenPoint`，原文拼写如此）。接口异常（缺字段、非数值等）时主进程把
 * 两个值一起置 null，界面数值与百分比都显示「—」。
 */
export type RemainTokenPointResult =
  | { ok: true; balance: number | null; total: number | null }
  | { ok: false; error: string; apiResponse?: unknown; httpStatus?: number | null };

export async function fetchRemainTokenPoint(options?: { sessionId?: string }, context?: ScopedRequestOptions): Promise<RemainTokenPointResult> {
  const b = bridge();
  if (!b) {
    return { ok: false, error: "用量余额查询仅桌面端可用" };
  }
  // 带 sessionId 时主进程会把这次出站 span 挂到该会话最近的引擎 run trace 下，
  // 让 checkTokens 的 traceparent 与会话链路保持一致；无会话 / 首次发送保持独立 root。
  const payload = options?.sessionId ? { sessionId: options.sessionId } : undefined;
  const res = (await invokeBridge(b, "account:fetchRemainTokenPoint", payload, context)) as {
    ok?: boolean;
    balance?: number | null;
    total?: number | null;
    error?: string;
    apiResponse?: unknown;
    httpStatus?: number | null;
  } | null;
  if (res?.ok) {
    const total = typeof res.total === "number" && Number.isFinite(res.total) ? res.total : null;
    if (typeof res.balance === "number" && Number.isFinite(res.balance)) {
      return { ok: true, balance: res.balance, total };
    }
    // 业务成功但 data 为 null/缺失：预检不拦截（只拦有限数字 <= 0）。
    if (res.balance === null || res.balance === undefined) {
      return { ok: true, balance: null, total };
    }
  }
  const errorText = typeof res?.error === "string" ? res.error.trim() : "";
  return {
    ok: false,
    error: errorText || "获取用量余额失败",
    apiResponse: res?.apiResponse,
    httpStatus: res?.httpStatus ?? null,
  };
}

/**
 * 查询单轮对话已消耗的积分（接口文档「查询单个会话的积分消耗量」）。主进程 POST
 * `/mw2yunxi/tokensmgr/api/tokensCheck/getPointUsed`，`x-msg-id` 传该轮用户消息 id
 * ——与网关轮次归属头同源（assistant 消息的 parentID），access token 不进入渲染进程。
 *
 * `points` 为 null（接口异常、data 缺失或非数值）时调用方显示「—」。
 */
export type PointUsedResult =
  | { ok: true; points: number | null }
  | { ok: false; error: string; apiResponse?: unknown; httpStatus?: number | null };

export async function fetchPointUsed(msgId: string): Promise<PointUsedResult> {
  const b = bridge();
  if (!b) {
    return { ok: false, error: "积分消耗查询仅桌面端可用" };
  }
  const res = (await invokeBridge(b, "account:fetchPointUsed", { msgId })) as {
    ok?: boolean;
    points?: number | null;
    error?: string;
    apiResponse?: unknown;
    httpStatus?: number | null;
  } | null;
  if (res?.ok) {
    if (typeof res.points === "number" && Number.isFinite(res.points)) {
      return { ok: true, points: res.points };
    }
    return { ok: true, points: null };
  }
  const errorText = typeof res?.error === "string" ? res.error.trim() : "";
  return {
    ok: false,
    error: errorText || "获取积分消耗失败",
    apiResponse: res?.apiResponse,
    httpStatus: res?.httpStatus ?? null,
  };
}

/** 接口 4 的 x-msg-status 取值：只认成功与失败两档。 */
export type TurnSessionStatus = "success" | "fail";

export type CheckMessageResult =
  | { ok: true; refundedPoints: number | null }
  | { ok: false; error: string; apiResponse?: unknown; httpStatus?: number | null };

/**
 * 轮次结束确认（接口 4「session会话状态确认（失败则返还积分）」）。主进程 POST
 * `/mw2yunxi/tokensmgr/api/tokensCheck/checkMessage`，请求头 `x-msg-id` = 该轮
 * 用户消息 id、`x-msg-status` = success/fail；失败轮由云端返还积分。
 */
export async function checkMessage(
  msgId: string,
  status: TurnSessionStatus,
): Promise<CheckMessageResult> {
  const b = bridge();
  if (!b) {
    return { ok: false, error: "会话状态确认仅桌面端可用" };
  }
  const res = (await invokeBridge(b, "account:checkMessage", { msgId, status })) as {
    ok?: boolean;
    refundedPoints?: number | null;
    error?: string;
    apiResponse?: unknown;
    httpStatus?: number | null;
  } | null;
  if (res?.ok) {
    return {
      ok: true,
      refundedPoints:
        typeof res.refundedPoints === "number" && Number.isFinite(res.refundedPoints)
          ? res.refundedPoints
          : null,
    };
  }
  const errorText = typeof res?.error === "string" ? res.error.trim() : "";
  return {
    ok: false,
    error: errorText || "确认会话状态失败",
    apiResponse: res?.apiResponse,
    httpStatus: res?.httpStatus ?? null,
  };
}

export async function readScoped<T>(accountId: string, path: string, fallback: T, options?: ScopedRequestOptions): Promise<T> {
  const res = (await invoke("store:read", { accountId, path, fallback }, options)) as { value?: T };
  return (res.value ?? fallback) as T;
}

export async function writeScoped(accountId: string, path: string, value: unknown, options?: ScopedRequestOptions): Promise<void> {
  await invoke("store:write", { accountId, path, value }, options);
}

// ---- metrics ----

export type MetricEvent = {
  type: "task" | "automation" | "expert" | "team";
  name?: string;
  instanceId?: string;
  status: "completed" | "failed" | "running" | "created";
  tokensInput?: number;
  tokensOutput?: number;
  durationMs?: number;
  ts?: number;
};

export type OverviewKpis = {
  tokensInput: number;
  tokensOutput: number;
  tokensTotal: number;
  tasksCreated: number;
  tasksCompleted: number;
  tasksFailed: number;
  tasksRunning: number;
  automationRuns: number;
  automationSuccess: number;
  automationSuccessRate: number;
  avgDurationMs: number;
};

export type TrendPoint = { day: string } & Record<string, number>;

export type AgentDetail = {
  instanceId: string;
  name: string;
  type: string;
  runs: number;
  success: number;
  failed: number;
  tokensTotal: number;
  lastActive: number;
  successRate: number;
};

export async function recordMetric(accountId: string, event: MetricEvent): Promise<void> {
  await invoke("metrics:record", { accountId, event });
}

export async function getOverview(
  accountId: string,
  fromDay?: string,
  toDay?: string,
): Promise<{ kpis: OverviewKpis; trend: TrendPoint[] }> {
  return (await invoke("metrics:overview", { accountId, fromDay, toDay })) as {
    kpis: OverviewKpis;
    trend: TrendPoint[];
  };
}

export async function getAgentDetails(accountId: string, fromTs?: number, toTs?: number): Promise<AgentDetail[]> {
  const res = (await invoke("metrics:agents", { accountId, fromTs, toTs })) as AgentDetail[];
  return Array.isArray(res) ? res : [];
}

export async function exportMetricsCsv(accountId: string, fromDay?: string, toDay?: string): Promise<string> {
  const res = (await invoke("metrics:exportCsv", { accountId, fromDay, toDay })) as { csv?: string };
  return res.csv ?? "";
}

// ---------------------------------------------------------------------------
// Web fallback metric storage helpers
// ---------------------------------------------------------------------------

type DayRollup = Record<string, number> & { day?: string };

function dayKey(ts: number): string {
  const d = new Date(ts);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

function webReadRuns(accountId: string): MetricEvent[] {
  try {
    const raw = localStorage.getItem(webScopedKey(accountId, "analytics/runs"));
    return raw ? (JSON.parse(raw) as MetricEvent[]) : [];
  } catch {
    return [];
  }
}

async function webRecordMetric(accountId: string, event: MetricEvent): Promise<{ ok: boolean }> {
  const runs = webReadRuns(accountId);
  runs.push({ ...event, ts: event.ts || Date.now() });
  localStorage.setItem(webScopedKey(accountId, "analytics/runs"), JSON.stringify(runs));
  return { ok: true };
}

function webAggregate(runs: MetricEvent[]): Map<string, DayRollup> {
  const days = new Map<string, DayRollup>();
  for (const r of runs) {
    const key = dayKey(r.ts || Date.now());
    const d: DayRollup =
      days.get(key) ||
      {
        tokensInput: 0,
        tokensOutput: 0,
        tokensTotal: 0,
        tasksCreated: 0,
        tasksCompleted: 0,
        tasksFailed: 0,
        tasksRunning: 0,
        automationRuns: 0,
        automationSuccess: 0,
        automationFailed: 0,
        durationMsTotal: 0,
        durationCount: 0,
      };
    const tin = Number(r.tokensInput) || 0;
    const tout = Number(r.tokensOutput) || 0;
    d.tokensInput += tin;
    d.tokensOutput += tout;
    d.tokensTotal += tin + tout;
    if (r.type === "automation") {
      if (r.status !== "created") d.automationRuns += 1;
      if (r.status === "completed") d.automationSuccess += 1;
      if (r.status === "failed") d.automationFailed += 1;
    } else {
      if (r.status === "created") d.tasksCreated += 1;
      if (r.status === "completed") d.tasksCompleted += 1;
      if (r.status === "failed") d.tasksFailed += 1;
    }
    if (Number(r.durationMs) > 0) {
      d.durationMsTotal += Number(r.durationMs);
      d.durationCount += 1;
    }
    days.set(key, d);
  }
  return days;
}

function webMetricsOverview(accountId: string, fromDay?: string, toDay?: string) {
  const days = webAggregate(webReadRuns(accountId));
  const keys = Array.from(days.keys())
    .filter((k) => (!fromDay || k >= fromDay) && (!toDay || k <= toDay))
    .sort();
  const totals: DayRollup = {
    tokensInput: 0,
    tokensOutput: 0,
    tokensTotal: 0,
    tasksCreated: 0,
    tasksCompleted: 0,
    tasksFailed: 0,
    tasksRunning: 0,
    automationRuns: 0,
    automationSuccess: 0,
    automationFailed: 0,
    durationMsTotal: 0,
    durationCount: 0,
  };
  const trend: TrendPoint[] = [];
  for (const k of keys) {
    const d = days.get(k)!;
    for (const f of Object.keys(totals)) totals[f] += d[f] || 0;
    trend.push({ day: k, ...d } as TrendPoint);
  }
  const avgDurationMs = totals.durationCount > 0 ? Math.round(totals.durationMsTotal / totals.durationCount) : 0;
  const automationSuccessRate = totals.automationRuns > 0 ? totals.automationSuccess / totals.automationRuns : 0;
  return {
    kpis: {
      tokensInput: totals.tokensInput,
      tokensOutput: totals.tokensOutput,
      tokensTotal: totals.tokensTotal,
      tasksCreated: totals.tasksCreated,
      tasksCompleted: totals.tasksCompleted,
      tasksFailed: totals.tasksFailed,
      tasksRunning: totals.tasksRunning,
      automationRuns: totals.automationRuns,
      automationSuccess: totals.automationSuccess,
      automationSuccessRate,
      avgDurationMs,
    },
    trend,
  };
}

function webMetricsAgents(accountId: string): AgentDetail[] {
  const runs = webReadRuns(accountId);
  const map = new Map<string, AgentDetail>();
  for (const r of runs) {
    const id = r.instanceId || r.name || r.type;
    const e: AgentDetail =
      map.get(id) ||
      { instanceId: id, name: r.name || id, type: r.type || "task", runs: 0, success: 0, failed: 0, tokensTotal: 0, lastActive: 0, successRate: 0 };
    if (r.status !== "created") e.runs += 1;
    if (r.status === "completed") e.success += 1;
    if (r.status === "failed") e.failed += 1;
    e.tokensTotal += (Number(r.tokensInput) || 0) + (Number(r.tokensOutput) || 0);
    e.lastActive = Math.max(e.lastActive, r.ts || 0);
    map.set(id, e);
  }
  return Array.from(map.values())
    .map((e) => ({ ...e, successRate: e.runs > 0 ? e.success / e.runs : 0 }))
    .sort((a, b) => b.lastActive - a.lastActive);
}

async function webMetricsCsv(accountId: string, fromDay?: string, toDay?: string): Promise<string> {
  const { trend } = webMetricsOverview(accountId, fromDay, toDay);
  const header = ["日期", "Token输入", "Token输出", "Token合计", "新增任务", "完成任务", "失败任务", "自动化执行", "自动化成功"];
  const rows = trend.map((d) =>
    [d.day, d.tokensInput, d.tokensOutput, d.tokensTotal, d.tasksCreated, d.tasksCompleted, d.tasksFailed, d.automationRuns, d.automationSuccess].join(","),
  );
  return [header.join(","), ...rows].join("\n");
}

// ---------------------------------------------------------------------------
// Automation (自动化 / Phase 6)
// ---------------------------------------------------------------------------

export type AutomationJob = {
  creationRequestId?: string;
  creationFingerprint?: string;
  id: string;
  name: string;
  workspace?: string;
  /** User's selection at save time, retained if that workspace later loses its default flag. */
  useDefaultWorkspace?: boolean;
  /** Pinned on first allocation, including ordinary workspaces; settings changes never rebind it. */
  executionWorkspaceId?: string;
  prompt: string;
  model?: string;
  /** Human-readable label for `model` (e.g. "腾讯混元 · hunyuan-turbo"), for display. */
  modelLabel?: string;
  skills?: string[];
  experts?: string[];
  /**
   * 结构化的召唤专家描述符（弹窗创建时捕获，执行器消费）。与专家工作区 useExpertAssets
   * 对齐后，执行器无法在无头环境重新拉取，故把召唤所需信息全存进 job。旧 job 无此字段时
   * 执行器回退到 `experts[0]` 老路径（本地 preset 人设注入）。
   */
  expertSummon?: {
    id: string;
    label?: string;
    /** local=本地内置 preset；asset=资产中心专家(install-package)；team=专家团。 */
    kind: "local" | "asset" | "team";
    /** 人设(defaultPrompt / agent body)——local/asset/team 用。 */
    prompt?: string;
    /** 资产包安装用——asset/team。 */
    assetId?: string;
    /** 资产包版本(latestVersion)——用于幂等 inspect：已装同版本则跳过重装。 */
    packageVersion?: string;
  };
  connectors?: string[];
  /**
   * 工具(连接器)的鉴权/定义所在作用域(per-account 注册表 key)。绑定工作区的任务=该工作区 id;
   * 自动分配=专用全局作用域 "__automation__"。runner 按此读取工具定义+密钥,注册进运行空间。缺省按
   * "__automation__" 解释。
   */
  connectorScopeId?: string;
  /** 是否给该任务免确认授权(完全访问权限)——headless 执行时透传给会话。 */
  fullAccess?: boolean;
  /**
   * 自动分配（新布局也包括默认空间）创建的专属空间，供执行复用与删除清理。
   * 用户自建的普通空间不写此字段。
   */
  autoWorkspaceId?: string;
  /**
   * 该任务历次运行产生的会话(去重、按发生顺序追加)。删除任务时据此清理对话。
   *
   * 不能只依赖运行记录(runs.json)——用户可以单独删除「已完成」里的运行记录,那样
   * job→session 的映射就断了,之后再删任务会留下孤儿会话。故在任务上再存一份。
   */
  sessionIds?: Array<{ sessionId: string; workspaceId: string }>;
  /**
   * 执行方式：isolated=每次新建会话（默认）；reuse=同一任务复用最近一次会话。
   * 复用不存固定会话 id，运行时按 sessionIds 里最近一次（当前工作区）的会话继续。
   */
  sessionMode?: "isolated" | "reuse";
  /** 复用会话模式下绑定的会话 id 与工作区：首次复用运行落盘，之后固定复用它。 */
  reuseSessionId?: string;
  reuseSessionWorkspaceId?: string;
  cron: string;
  mode: "ask" | "craft" | "plan";
  enabled: boolean;
  category?: string;
  /** Frequency family chosen in the editor (周期 / 按间隔 / 单次). Authoritative for
   * "interval": cycle/once schedule off `cron`, interval schedules off `intervalMs`. */
  scheduleKind?: "cycle" | "interval" | "once";
  /** 周期子类型。每双周和法定工作日无法只用五字段 cron 区分，编辑时要靠它还原。缺省时仍按 cron 还原为每天、每周或每月。 */
  cycleEvery?: "daily" | "weekly" | "biweekly" | "monthly" | "statutory";
  /** 按间隔 jobs: interval in ms. New jobs are hours only. When
   * `intervalStartMinute` / `intervalEndMinute` are set, each day in the effective
   * window fires at the start minute and every `intervalMs` until the end minute.
   * Jobs saved before the daily window keep the old lastRunAt cadence. */
  intervalMs?: number;
  /** Daily window start, minutes from local midnight (0–1439). */
  intervalStartMinute?: number;
  /** Daily window end, minutes from local midnight. 1440 is 24:00 and is not itself a fire time. */
  intervalEndMinute?: number;
  /** Last time this job actually fired (epoch ms). Anchors interval scheduling and
   * enables catch-up: on reopen, an interval job overdue past lastRunAt+intervalMs fires once. */
  lastRunAt?: number;
  /** One-shot run: the runner disables the job after it fires once. */
  runOnce?: boolean;
  /** Effective window (epoch ms). The runner only fires within [start, end];
   * empty means always effective. */
  startDate?: number;
  endDate?: number;
  createdAt?: number;
  updatedAt?: number;
};

export type AutomationRun = {
  jobId: string;
  jobName: string;
  status: "completed" | "failed" | "running" | "waiting" | "skipped" | "missed";
  ts: number;
  durationMs?: number;
  error?: string;
  /** Short excerpt of the run's final assistant output (for the 执行失败/结果 详情视图,
   * so a failed run without a replayable session still shows 摘要/运行明细). */
  summary?: string;
  artifacts?: string[];
  modelLabel?: string;
  sessionId?: string;
  workspaceId?: string;
};

export type AutomationSessionLink = NonNullable<AutomationJob["sessionIds"]>[number];
export type AutomationRuntimePatch = Partial<Pick<AutomationJob, "lastRunAt" | "autoWorkspaceId" | "executionWorkspaceId" | "reuseSessionId" | "reuseSessionWorkspaceId">>;

export type CalendarEvent = {
  type: "planned" | "run";
  jobId: string;
  jobName: string;
  ts: number;
  status: "planned" | AutomationRun["status"];
  durationMs?: number;
  error?: string;
};

export async function listAutomationJobs(accountId: string): Promise<AutomationJob[]> {
  const res = (await invoke("automation:list", { accountId })) as { jobs?: AutomationJob[] };
  return res.jobs ?? [];
}

export async function saveAutomationJob(accountId: string, job: AutomationJob): Promise<AutomationJob> {
  const res = (await invoke("automation:save", { accountId, job })) as { job?: AutomationJob };
  return res.job ?? job;
}

/** 对话创建批次在主进程原子保存；网页不提供该桌面能力。 */
export async function createAutomationBatch(accountId: string, input: {
  requestId: string;
  fingerprint: string;
  expectedJobs: AutomationJob[];
  drafts: AutomationJob[];
}): Promise<AutomationJob[]> {
  const result = await invoke("automation:createBatch", { accountId, input });
  if (!result || typeof result !== "object" || !Array.isArray(Reflect.get(result, "jobs"))) throw new Error("自动化任务保存失败。");
  return Reflect.get(result, "jobs");
}

export async function patchAutomationJob(
  accountId: string,
  jobId: string,
  patch: AutomationRuntimePatch,
  options?: ScopedRequestOptions,
): Promise<AutomationJob | null> {
  const res = (await invoke("automation:patch", { accountId, jobId, patch }, options)) as { job?: AutomationJob | null };
  return res.job ?? null;
}

export async function linkAutomationJobSession(
  accountId: string,
  jobId: string,
  link: AutomationSessionLink,
  options?: ScopedRequestOptions,
): Promise<AutomationJob | null> {
  const res = (await invoke("automation:linkSession", { accountId, jobId, link }, options)) as {
    job?: AutomationJob | null;
  };
  return res.job ?? null;
}

export async function unlinkAutomationJobSession(
  accountId: string,
  jobId: string,
  sessionId: string,
): Promise<AutomationJob | null> {
  const res = (await invoke("automation:unlinkSession", { accountId, jobId, sessionId })) as {
    job?: AutomationJob | null;
  };
  return res.job ?? null;
}

export async function deleteAutomationJob(accountId: string, jobId: string): Promise<void> {
  await invoke("automation:delete", { accountId, jobId });
}

export async function setAutomationEnabled(accountId: string, jobId: string, enabled: boolean, options?: ScopedRequestOptions): Promise<void> {
  await invoke("automation:setEnabled", { accountId, jobId, enabled }, options);
}

export async function listAutomationRuns(accountId: string): Promise<AutomationRun[]> {
  const res = (await invoke("automation:runs", { accountId })) as { runs?: AutomationRun[] };
  return res.runs ?? [];
}

export async function recordAutomationRun(accountId: string, run: AutomationRun, options?: ScopedRequestOptions): Promise<void> {
  await invoke("automation:recordRun", { accountId, run }, options);
}

/** 改同一次执行的那条记录（运行中、等待处理或终态）。找不到原记录时返回 false，调用方再补写。 */
export async function updateAutomationRun(
  accountId: string,
  jobId: string,
  runTs: number,
  patch: Partial<AutomationRun>,
  options?: ScopedRequestOptions,
): Promise<boolean> {
  const res = (await invoke("automation:updateRun", { accountId, jobId, runTs, patch }, options)) as { ok?: boolean };
  return res.ok === true;
}

export async function deleteAutomationRun(accountId: string, jobId: string, runTs: number): Promise<void> {
  await invoke("automation:deleteRun", { accountId, jobId, runTs });
}

/** 删除某任务的全部运行历史（删除任务时连带调用，避免残留指向已删会话的记录）。 */
export async function deleteAutomationRunsForJob(accountId: string, jobId: string): Promise<void> {
  await invoke("automation:deleteRunsForJob", { accountId, jobId });
}

export async function getCalendarEvents(accountId: string, fromTs: number, toTs: number): Promise<CalendarEvent[]> {
  const res = (await invoke("automation:calendar", { accountId, fromTs, toTs })) as { events?: CalendarEvent[] };
  return res.events ?? [];
}

// ---- web fallback storage for automation ----

function webReadJobs(accountId: string): AutomationJob[] {
  try {
    const raw = localStorage.getItem(webScopedKey(accountId, "automations/jobs"));
    return raw ? (JSON.parse(raw) as AutomationJob[]) : [];
  } catch {
    return [];
  }
}

function webWriteJobs(accountId: string, jobs: AutomationJob[]): void {
  localStorage.setItem(webScopedKey(accountId, "automations/jobs"), JSON.stringify(jobs));
}

function webSaveJob(accountId: string, job: AutomationJob): AutomationJob {
  const jobs = webReadJobs(accountId);
  const idx = jobs.findIndex((j) => j.id === job.id);
  const now = Date.now();
  const current = idx >= 0 ? jobs[idx] : undefined;
  const next: AutomationJob = {
    ...job,
    useDefaultWorkspace: current && current.workspace === job.workspace ? current.useDefaultWorkspace : job.useDefaultWorkspace,
    executionWorkspaceId: current?.workspace === job.workspace ? current?.executionWorkspaceId : undefined,
    ...(current?.lastRunAt !== undefined ? { lastRunAt: current.lastRunAt } : {}),
    ...(current?.autoWorkspaceId !== undefined ? { autoWorkspaceId: current.autoWorkspaceId } : {}),
    ...(current?.sessionIds !== undefined ? { sessionIds: current.sessionIds } : {}),
    updatedAt: now,
    createdAt: job.createdAt || current?.createdAt || now,
  };
  if (idx >= 0) jobs[idx] = next;
  else jobs.push(next);
  webWriteJobs(accountId, jobs);
  return next;
}

function webPatchJob(accountId: string, jobId: string, patch: AutomationRuntimePatch): AutomationJob | null {
  const jobs = webReadJobs(accountId);
  const idx = jobs.findIndex((job) => job.id === jobId);
  if (idx < 0) return null;
  const next = { ...jobs[idx], ...patch, id: jobId, updatedAt: Date.now() };
  jobs[idx] = next;
  webWriteJobs(accountId, jobs);
  return next;
}

function webLinkJobSession(
  accountId: string,
  jobId: string,
  link: AutomationSessionLink,
): AutomationJob | null {
  const jobs = webReadJobs(accountId);
  const idx = jobs.findIndex((job) => job.id === jobId);
  if (idx < 0) return null;
  const current = jobs[idx].sessionIds ?? [];
  const sessionIds = current.some(
    (entry) => entry.sessionId === link.sessionId && entry.workspaceId === link.workspaceId,
  )
    ? current
    : [...current, link];
  const next = { ...jobs[idx], sessionIds, updatedAt: Date.now() };
  jobs[idx] = next;
  webWriteJobs(accountId, jobs);
  return next;
}

function webUnlinkJobSession(accountId: string, jobId: string, sessionId: string): AutomationJob | null {
  const jobs = webReadJobs(accountId);
  const idx = jobs.findIndex((job) => job.id === jobId);
  if (idx < 0) return null;
  const next = {
    ...jobs[idx],
    sessionIds: (jobs[idx].sessionIds ?? []).filter((entry) => entry.sessionId !== sessionId),
    updatedAt: Date.now(),
  };
  jobs[idx] = next;
  webWriteJobs(accountId, jobs);
  return next;
}

function webDeleteJob(accountId: string, jobId: string): void {
  webWriteJobs(accountId, webReadJobs(accountId).filter((j) => j.id !== jobId));
}

function webSetJobEnabled(accountId: string, jobId: string, enabled: boolean): void {
  const jobs = webReadJobs(accountId);
  const idx = jobs.findIndex((j) => j.id === jobId);
  if (idx >= 0) {
    jobs[idx] = { ...jobs[idx], enabled };
    webWriteJobs(accountId, jobs);
  }
}

function webReadAutomationRuns(accountId: string): AutomationRun[] {
  try {
    const raw = localStorage.getItem(webScopedKey(accountId, "automations/runs"));
    if (!raw) return [];
    const data = JSON.parse(raw);
    if (Array.isArray(data?.runs)) return data.runs;
    if (Array.isArray(data)) {
      localStorage.setItem(webScopedKey(accountId, "automations/runs"), JSON.stringify({ runs: data }));
      return data;
    }
    return [];
  } catch {
    return [];
  }
}

function webRecordAutomationRun(accountId: string, run: AutomationRun): void {
  const runs = webReadAutomationRuns(accountId);
  runs.push({ ...run, ts: run.ts || Date.now() });
  localStorage.setItem(webScopedKey(accountId, "automations/runs"), JSON.stringify({ runs }));
}

function webUpdateAutomationRun(
  accountId: string,
  jobId: string,
  runTs: number,
  patch: Partial<AutomationRun>,
): { ok: boolean } {
  const runs = webReadAutomationRuns(accountId);
  const idx = runs.findIndex((run) => run.jobId === jobId && run.ts === runTs);
  if (idx < 0) return { ok: false };
  const next = { ...runs[idx] };
  if (patch.jobName !== undefined) next.jobName = patch.jobName;
  if (patch.status !== undefined) next.status = patch.status;
  if (patch.durationMs !== undefined) next.durationMs = patch.durationMs;
  if (patch.error !== undefined) next.error = patch.error;
  if (patch.summary !== undefined) next.summary = patch.summary;
  if (patch.artifacts !== undefined) next.artifacts = patch.artifacts;
  if (patch.modelLabel !== undefined) next.modelLabel = patch.modelLabel;
  if (patch.sessionId !== undefined) next.sessionId = patch.sessionId;
  if (patch.workspaceId !== undefined) next.workspaceId = patch.workspaceId;
  runs[idx] = next;
  localStorage.setItem(webScopedKey(accountId, "automations/runs"), JSON.stringify({ runs }));
  return { ok: true };
}

function webDeleteAutomationRun(accountId: string, jobId: string, runTs: number): void {
  const runs = webReadAutomationRuns(accountId);
  const filtered = runs.filter((r) => !(r.jobId === jobId && r.ts === runTs));
  localStorage.setItem(webScopedKey(accountId, "automations/runs"), JSON.stringify({ runs: filtered }));
}

function webDeleteAutomationRunsForJob(accountId: string, jobId: string): void {
  const filtered = webReadAutomationRuns(accountId).filter((r) => r.jobId !== jobId);
  localStorage.setItem(webScopedKey(accountId, "automations/runs"), JSON.stringify({ runs: filtered }));
}

function webCalendarEvents(accountId: string, fromTs: number, toTs: number): CalendarEvent[] {
  const jobs = webReadJobs(accountId);
  const runs = webReadAutomationRuns(accountId);
  const events: CalendarEvent[] = [];
  const now = Date.now();
  for (const job of jobs) {
    if (!job.cron || job.enabled === false) continue;
    for (const ts of scheduleOccurrences(job, Math.max(fromTs, now), toTs)) {
      events.push({ type: "planned", jobId: job.id, jobName: job.name, ts, status: "planned" });
    }
  }
  for (const run of runs) {
    if (run.ts < fromTs || run.ts > toTs) continue;
    events.push({ type: "run", jobId: run.jobId, jobName: run.jobName, ts: run.ts, status: run.status, durationMs: run.durationMs, error: run.error });
  }
  return events.sort((a, b) => a.ts - b.ts);
}

function webNextOccurrence(accountId: string, jobId: string): number | null {
  const job = webReadJobs(accountId).find((j) => j.id === jobId);
  if (!job?.cron) return null;
  const now = Date.now();
  return scheduleOccurrences(job, now, now + 1000 * 60 * 60 * 24 * 60, 1)[0] ?? null;
}

// ---------------------------------------------------------------------------
// Model config (Phase 7)
// ---------------------------------------------------------------------------

/**
 * Per-provider authentication. Different domestic model platforms sign requests
 * very differently, so a model carries a discriminated `auth`:
 *  - "bearer": a plain `Authorization: Bearer <apiKey>` (MoMA/jiutian + any
 *    OpenAI-compatible provider). This is the default when `auth` is absent.
 *  - "panzhi" (磐智): per-request custom MD5 signature headers computed from
 *    AppID/AppKey — done by the local signing proxy, not a static key.
 *  - "juzhi" (聚智): per-request HMAC-SHA256 signature (also via the proxy);
 *    `modelId` here is the auth UUID (distinct from the OpenAI model name in
 *    ModelConfig.modelId), `modelSource` defaults to "private".
 *  - "gateway" (中移模型网关 / APISIX): 磐智同源的 MD5 签名头 + 路由用的 `host`
 *    头，同样由本地签名代理生成；Bearer 用 OIDC 登录态的 access token（主进程
 *    逐请求解析，不落配置），`apiKey` 仅作无登录态时的静态兜底位（默认为空）。
 *    聚智与 MoMA 的内置模型现在统一走这一种。
 */
export type ModelAuthType = "bearer" | "panzhi" | "juzhi" | "gateway";
export type ModelAuth =
  | { type: "bearer" }
  | { type: "panzhi"; appId: string; appKey: string }
  | { type: "juzhi"; apiKey: string; apiSecret: string; modelId: string; modelSource: string }
  | { type: "gateway"; appId: string; appKey: string; capability: string; apiKey: string; host: string; autoTargetModelId?: string; autoTargetProviderId?: string };

export type ModelConfig = {
  id: string;
  name: string;
  baseUrl: string;
  apiKey: string;
  /** The provider's real model id sent to the API (e.g. "deepseek-chat"). */
  modelId: string;
  enabled: boolean;
  /** Auth scheme + credentials. Absent → treated as { type: "bearer" }. For
   *  panzhi/juzhi the real secrets live here and `apiKey` stays empty. */
  auth?: ModelAuth;
  /** True for code-owned built-in defaults. Set by the backend on list; the
   *  settings UI renders these read-only (endpoint/key fixed, only the enabled
   *  toggle is user-controllable) and never persists them to disk. Absent/false
   *  for user-added models. */
  builtin?: boolean;
  /** True for models supplied by the remote official catalog. These are
   * read-only in the renderer and are never persisted as user models. */
  officialRemote?: boolean;
  /** Official catalog display policy; underlying provider stays available. */
  hiddenFromPicker?: boolean;
  /** Current-account VIP candidates supplied by the desktop catalog. */
  preferredForAuto?: boolean;
  /** Remote catalog marks this model as the automatic model for its tier. */
  isFallback?: boolean;
  /** Remote catalog model tier. Used by the desktop Auto selection policy. */
  isVipModel?: boolean;
  /** Remote catalog marks this model as red-list-only（红名单模型，仅红名单用户可见）。 */
  redFlagModel?: boolean;
  /** Account tier used to resolve the current automatic model. */
  isVipAccount?: boolean;
  /** Remote catalog description shown when hovering the model picker row. */
  featureDesc?: string;
  /** 云端目录下发的模型倍率（参与积分消耗统计），仅官方模型携带、纯展示；
   *  缺失表示云端未配置。主进程 normalizeModel 保证非法值不落字段、不丢条目。 */
  modelRatio?: number;
  /** 该模型的流量是否过 MAF 合规检测。仅对用户自建模型有意义（内置模型不落盘，
   *  它们由 ModelsState.officialMaf 这个总开关统一控制）。缺省关闭，保留用户显式选择。 */
  mafEnabled?: boolean;
  /** Optional user overrides for the runtime token limits. Missing values keep
   *  the provider/model defaults selected by the desktop projection layer. */
  limit?: {
    input?: number;
    output?: number;
  };
  /** 模型输入模态（添加模型表单下拉选择）。缺省 "text"（纯文本模型）。
   *  "image" = 多模态 VL 模型：桌面投影层据此声明 modalities.input:["text","image"]，
   *  引擎合成 capabilities.input.image=true，聊天上传的图片走 base64 直传，
   *  而不是落盘后只给模型一个文件路径。 */
  inputModality?: "text" | "image";
};

/** models.json 与 providers.jsonc 的对账结果，随列表一起返回。 */
export type ModelsState = {
  models: ModelConfig[];
  /** 源列表指纹；保存时带回做乐观锁。 */
  revision: string;
  /** 本次自动收养回来的 provider id（此前只存在于 providers.jsonc）。 */
  adopted: string[];
  /** providers.jsonc 里存在但无法无损还原成模型的 provider id（如签名代理条目）。 */
  unrecoverable: string[];
  /** 受管但已在 MobileWork 外部被修改的 provider id。 */
  modified: string[];
  /** 官方（内置）模型的 MAF 合规检测总开关。缺省关闭。 */
  officialMaf: boolean;
  /** 主进程返回的自定义模型配置入口开关；开发态与安装态默认开放。
   *  false 时隐藏新增/编辑入口；已保存模型仍可查看、选择、启停和删除。 */
  customModelEntryEnabled: boolean;
};

/** 投影结果。ok=false ⇒「已保存但尚未生效」：源已落盘，providers.jsonc 未写成。 */
export type ModelProjectionResult = {
  ok: boolean;
  applied?: string[];
  removed?: string[];
  conflicts?: string[];
  externallyModified?: string[];
  deferred?: Array<{ id: string; error: string }>;
  errorId?: string;
  errorCode?: string;
  causeCode?: string;
  error?: string;
};

export type SaveModelsResult = {
  ok: boolean;
  /** 源被并发修改时为 "revision-conflict"，此时未写入任何内容。 */
  code?: string;
  error?: string | MobileWorkError;
  revision?: string;
  projection?: ModelProjectionResult;
};

export async function listModelsWithState(): Promise<ModelsState> {
  const res = (await invoke("models:list")) as Partial<ModelsState> & {
    ok?: boolean;
    error?: string;
    ipcError?: {
      id?: string;
      code?: string;
      causeCode?: string;
      diagnosticMessage?: string;
      traceId?: string;
    };
  };
  if (res.ok === false) {
    const presentation = resolveMobileWorkBoundaryError(
      res,
      "modelConfigReadbackFailed",
      "model",
    );
    if (presentation.diagnosticMessage) {
      console.warn("[models] config load failed", {
        code: presentation.code,
        causeCode: presentation.causeCode,
        diagnosticMessage: presentation.diagnosticMessage,
        traceId: presentation.traceId,
      });
    }
    throw new MobileWorkPresentationError(presentation);
  }
  return {
    models: res.models ?? [],
    revision: res.revision ?? "",
    adopted: res.adopted ?? [],
    unrecoverable: res.unrecoverable ?? [],
    modified: res.modified ?? [],
    officialMaf: resolveMafEnabled(res.officialMaf),
    // 缺省屏蔽：主进程/web 回退未带回该字段时一律视为不开放配置入口。
    customModelEntryEnabled: res.customModelEntryEnabled === true,
  };
}

/** 切换官方（内置）模型的 MAF 合规检测总开关。 */
export async function setOfficialMaf(
  enabled: boolean,
): Promise<{ ok: true } | { ok: false; error: MobileWorkError }> {
  try {
    const res = await invoke("models:setOfficialMaf", { enabled });
    // 广播出去，让在跑的会话门控立刻重取开关快照，而不是等下次重启才生效。
    if (res && typeof res === "object" && Reflect.get(res, "ok") === true) {
      dispatchWorkspaceModelsInvalidated({ reason: "model-config" });
      return { ok: true };
    }
    return {
      ok: false,
      error: resolveMobileWorkBoundaryError(res, "modelConfigWriteFailed", "model"),
    };
  } catch (error) {
    return {
      ok: false,
      error: resolveMobileWorkBoundaryError(error, "modelConfigWriteFailed", "model"),
    };
  }
}

export async function listModels(): Promise<ModelConfig[]> {
  return (await listModelsWithState()).models;
}

export type NativeModelCatalogOption = {
  providerID: string;
  modelID: string;
  title: string;
  providerName: string;
};

/** 原生模型仅供聊天目录展示，不进入设置页、凭据存储或模型投影。 */
export async function listNativeModelCatalog(): Promise<NativeModelCatalogOption[]> {
  if (!hasModelEngineBridge()) return [];
  const result = await invoke("models:listNativeCatalog") as { ok?: boolean; options: NativeModelCatalogOption[] };
  if (result.ok === false) {
    throw new MobileWorkPresentationError(resolveMobileWorkBoundaryError(result, "modelConfigReadbackFailed", "model"));
  }
  return result.options;
}

/** 主进程刷新官方模型并发布热更新；凭据不经过桥，渲染层只消费目录变化结果。 */
export async function refreshOfficialModels(): Promise<{
  ok: boolean;
  changed?: boolean;
  skipped?: boolean;
  error?: string;
}> {
  try {
    const res = (await invoke("models:refreshOfficial")) as {
      ok?: boolean;
      changed?: boolean;
      skipped?: boolean;
      error?: string;
    };
    return {
      ok: res.ok === true,
      changed: res.changed,
      skipped: res.skipped,
      error: res.error,
    };
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error) };
  }
}

export async function saveModels(
  models: ModelConfig[],
  options: { expectedRevision?: string } = {},
): Promise<SaveModelsResult> {
  let res: SaveModelsResult;
  try {
    res = (await invoke("models:save", {
      models,
      ...(options.expectedRevision ? { expectedRevision: options.expectedRevision } : {}),
    })) as SaveModelsResult;
  } catch (error) {
    return {
      ok: false,
      error: resolveMobileWorkBoundaryError(error, "modelConfigWriteFailed", "model"),
    };
  }
  if (res.projection?.ok === false && res.projection.errorId && isMobileWorkErrorId(res.projection.errorId)) {
    const diagnosticMessage = res.projection.error;
    const presentation = resolveMobileWorkError(res.projection.errorId);
    const code = res.projection.errorCode;
    res.projection = {
      ...res.projection,
      error: formatMobileWorkError(
        code && /^MW\d{9}$/.test(code) ? { ...presentation, code } : presentation,
      ),
    };
    if (diagnosticMessage) {
      console.warn("[models] projection failed", {
        errorId: res.projection.errorId,
        errorCode: res.projection.errorCode,
        causeCode: res.projection.causeCode,
        diagnosticMessage,
      });
    }
  }
  // 投影失败时不刷新工作空间模型：providers.jsonc 没变，重新拉取只会看到旧状态。
  if (res.ok && res.projection?.ok !== false) {
    dispatchWorkspaceModelsInvalidated({ reason: "model-config" });
  }
  return res;
}

export function hasModelEngineBridge(): boolean {
  return bridge() !== null;
}

// ---------------------------------------------------------------------------
// Engine integration — real SKILL.md / mcp.json / provider writes.
// In web/dev mode these are no-ops (no local filesystem); the registry overlay
// still records the user's intent so the UI stays consistent.
// ---------------------------------------------------------------------------

export type EngineSkillInput = { id?: string; name: string; description: string; allowedTools?: string[] };
export type EngineSkillWriteOptions = { overwrite?: boolean };
export type EngineMcpServer = {
  type: "local" | "remote";
  command?: string[];
  url?: string;
  /** Remote MCP transport protocol: HTTP+SSE or Streamable HTTP. */
  transport?: "sse" | "streamable-http";
  headers?: Record<string, string>;
  environment?: Record<string, string>;
  /** Per-server request timeout (ms). Long-running MCPs (e.g. TradingAgents'
   *  multi-minute analysis) need this set well above opencode's default. */
  timeout?: number;
  /** Pre-registered OAuth client credentials for remote MCPs whose dynamic client
   *  registration (DCR) is blocked (e.g. Figma returns 403). Written verbatim to
   *  the engine config's `mcp.<name>.oauth` (V1 camelCase). */
  oauth?: { clientId?: string; clientSecret?: string; scope?: string };
  enabled?: boolean;
  /**
   * Transient marker for remote MCPs whose custom request headers must be
   * re-signed per request (dynamic headers, e.g. 聚智). The desktop consumes
   * this in registerConnectorMcp: it registers the upstream (`url`) + creds into
   * the local MCP signing proxy and rewrites `url` to the loopback proxy before
   * writing opencode.jsonc. Never persisted to config. See mcp-proxy.mjs.
   */
  signing?: {
    protocol: string;
    config: Record<string, string>;
    staticHeaders?: Record<string, string>;
  };
};
export type EngineModelProvider = {
  id: string;
  name: string;
  baseUrl: string;
  apiKey: string;
  models?: string[];
  auth?: ModelAuth;
  limit?: ModelConfig["limit"];
  inputModality?: ModelConfig["inputModality"];
};

/**
 * 把 models.json 的规范模型转换为引擎注册参数。模型就绪与自动化都必须走这里，
 * 否则任一支线漏传 limit，都会在启动投影之后把 providers.jsonc 覆盖回代码默认值。
 * inputModality 同理：漏传会把已声明的图片输入（多模态 VL）覆盖回纯文本。
 */
export function modelConfigToEngineProvider(model: ModelConfig): EngineModelProvider {
  return {
    id: model.id,
    name: model.name,
    baseUrl: model.baseUrl,
    apiKey: model.apiKey,
    models: [model.modelId],
    auth: model.auth,
    limit: model.limit,
    inputModality: model.inputModality,
  };
}

export async function engineCreateSkill(
  projectDir: string,
  skill: EngineSkillInput,
  options?: EngineSkillWriteOptions,
): Promise<{ ok: boolean; id?: string; error?: string }> {
  const b = bridge();
  if (!b || !projectDir) return { ok: false, error: "no-workspace" };
  return (await invokeBridge(b, "engine:createSkill", {
    projectDir,
    skill,
    overwrite: options?.overwrite === true,
  })) as { ok: boolean; id?: string; error?: string };
}

export type EngineSkillMetadataUpdateResult = {
  ok: boolean;
  id?: string;
  /** "skill_not_found" = 磁盘上没有这份 SKILL.md，调用方可回退到模板安装。 */
  errorCode?: string;
  error?: string;
};

/**
 * 原地修补已安装技能的 SKILL.md frontmatter（description；allowed-tools 仅在该行
 * 已存在时替换）。正文与其余 frontmatter 键原样保留——编辑不得重生整份文件。
 */
export async function engineUpdateSkillMetadata(
  projectDir: string,
  skill: EngineSkillInput,
  options?: EngineSkillWriteOptions,
): Promise<EngineSkillMetadataUpdateResult> {
  const b = bridge();
  if (!b || !projectDir) return { ok: false, error: "no-workspace" };
  return (await invokeBridge(b, "engine:updateSkillMetadata", {
    projectDir,
    skill,
    overwrite: options?.overwrite === true,
  })) as EngineSkillMetadataUpdateResult;
}

export async function engineRemoveSkill(projectDir: string, id: string): Promise<void> {
  const b = bridge();
  if (b && projectDir) await invokeBridge(b, "engine:removeSkill", { projectDir, id });
}

type McpRegistryChangeListener = () => void;

const mcpRegistryChangeListeners = new Set<McpRegistryChangeListener>();

/**
 * Renderer 内所有连接器视图共享的全局注册表失效通知。
 *
 * `useConnectorRegistry` 可在同一页面挂载多次（例如 session-route 与 ToolPicker）。
 * 注册/断开由任一入口完成后，每个 hook 实例都必须重读主进程 SSOT，不能只刷新发起方。
 */
export function subscribeMcpRegistryChanges(listener: McpRegistryChangeListener): () => void {
  mcpRegistryChangeListeners.add(listener);
  return () => {
    mcpRegistryChangeListeners.delete(listener);
  };
}

function notifyMcpRegistryChanged(): void {
  for (const listener of mcpRegistryChangeListeners) listener();
}

export async function engineRegisterConnector(projectDir: string, serverName: string, server: EngineMcpServer): Promise<{ ok: boolean; error?: string }> {
  const b = bridge();
  if (!b || !projectDir) return { ok: false, error: "no-workspace" };
  const result = (await invokeBridge(b, "engine:registerConnector", { projectDir, serverName, server })) as { ok: boolean; error?: string };
  if (result.ok) notifyMcpRegistryChanged();
  return result;
}

type EngineRemoveConnectorResult = { ok: true; requiresReload: boolean } | { ok: false; error: string };

export async function engineRemoveConnector(
  projectDir: string,
  serverName: string,
): Promise<EngineRemoveConnectorResult> {
  const b = bridge();
  if (!b) return { ok: false, error: "no-bridge" };
  const result = (await invokeBridge(b, "engine:removeConnector", {
    projectDir,
    serverName,
  })) as EngineRemoveConnectorResult;
  if (result.ok) notifyMcpRegistryChanged();
  return result;
}

// ---------------------------------------------------------------------------
// MCP connector 全局注册表(机器级,主进程 mcp-servers.mjs 是唯一权威)。
// 注册/删除/连接断开仍走上面的 engineRegisterConnector / engineRemoveConnector;
// 这里只读列表与每工作区开关、密钥/定义写透。web 无桌面桥时返回 null/空——
// 权威数据只在主进程,web 回退不是第二业务源(与官方模型目录同款约定)。
// ---------------------------------------------------------------------------

/** 注册表条目(解密态):secrets 供连接时 {{key}} 插值,custom 供市场/自建定义回显。 */
export type McpRegistryServer = {
  server?: EngineMcpServer;
  secrets?: Record<string, string>;
  custom?: unknown;
  baseSettings?: unknown;
  updatedAt?: number;
};

export type McpRegistryState = {
  servers: Record<string, McpRegistryServer>;
  workspaceOverrides: Record<string, { disabled: string[] }>;
  revision: string;
};

export async function mcpList(): Promise<McpRegistryState | null> {
  const b = bridge();
  if (!b) return null;
  return (await invokeBridge(b, "mcp:list", {})) as McpRegistryState;
}

export async function mcpSetWorkspaceEnabled(serverName: string, workspaceId: string, enabled: boolean): Promise<void> {
  const b = bridge();
  if (!b) return;
  await invokeBridge(b, "mcp:setWorkspaceEnabled", { serverName, workspaceId, enabled });
  notifyMcpRegistryChanged();
}

export async function mcpSaveConnectorMeta(
  serverName: string,
  meta: { secrets?: Record<string, string>; custom?: unknown; baseSettings?: unknown },
): Promise<void> {
  const b = bridge();
  if (!b) return;
  await invokeBridge(b, "mcp:saveConnectorMeta", { serverName, ...meta });
  notifyMcpRegistryChanged();
}

export async function engineRegisterModelProvider(projectDir: string, provider: EngineModelProvider): Promise<{ ok: boolean; error?: string }> {
  const b = bridge();
  if (!b || !projectDir) return { ok: false, error: "no-workspace" };
  return (await invokeBridge(b, "engine:registerModelProvider", { projectDir, provider })) as { ok: boolean; error?: string };
}

/**
 * 全局注册模型 provider:写入全局单份 providers.jsonc(路径由主进程 runtime 统一解析),
 * 不再绑定某个 workspace。所有 workspace 共享同一份模型配置(见桌面端 registerGlobalModelProvider)。
 */
export async function engineRegisterGlobalModelProvider(provider: EngineModelProvider): Promise<{ ok: boolean; error?: string }> {
  const b = bridge();
  if (!b) return { ok: false, error: "no-bridge" };
  return (await invokeBridge(b, "engine:registerGlobalModelProvider", { provider })) as { ok: boolean; error?: string };
}

// ---------------------------------------------------------------------------
// Native file dialogs (desktop only). Reuse the existing openwork desktop
// bridge (`window.__MOBILEWORK_ELECTRON__`) which already exposes pickFile /
// pickDirectory / importSkill. In web/dev mode these return null / no-op.
// ---------------------------------------------------------------------------

type DesktopBridge = {
  invokeDesktop: (command: string, ...args: unknown[]) => Promise<unknown>;
  getPathForFile?: (file: File) => string | null;
};

function desktopBridge(): DesktopBridge | null {
  if (typeof window === "undefined") return null;
  const b = (window as unknown as { __MOBILEWORK_ELECTRON__?: DesktopBridge }).__MOBILEWORK_ELECTRON__;
  return b && typeof b.invokeDesktop === "function" ? b : null;
}

/** True when running inside the Electron desktop shell (native dialogs available). */
export function hasNativeDialogs(): boolean {
  return desktopBridge() !== null;
}

export type PickFileOptions = {
  title?: string;
  filters?: { name: string; extensions: string[] }[];
};

/** Open a native file picker. Returns all selected file paths, or null if cancelled. */
export async function pickFilePaths(options?: PickFileOptions): Promise<string[] | null> {
  const b = desktopBridge();
  if (!b) return null;
  const result = await b.invokeDesktop("pickFile", {
    title: options?.title,
    filters: options?.filters,
    multiple: true,
  });
  if (typeof result === "string") return [result];
  if (!Array.isArray(result)) return null;
  const paths = result.filter((item): item is string => typeof item === "string");
  return paths.length > 0 ? paths : null;
}

/** Open a native file picker. Returns the selected path, or null if cancelled. */
export async function pickFilePath(options?: PickFileOptions): Promise<string | null> {
  const b = desktopBridge();
  if (!b) return null;
  const result = await b.invokeDesktop("pickFile", {
    title: options?.title,
    filters: options?.filters,
    multiple: false,
  });
  if (typeof result === "string") return result;
  if (!Array.isArray(result)) return null;
  return result.find((item): item is string => typeof item === "string") ?? null;
}

/** Open a native folder picker. Returns the selected directory, or null. */
export async function pickDirectoryPath(options?: { title?: string }): Promise<string | null> {
  const b = desktopBridge();
  if (!b) return null;
  const res = await b.invokeDesktop("pickDirectory", { title: options?.title, multiple: false });
  return typeof res === "string" ? res : Array.isArray(res) ? (res[0] as string) ?? null : null;
}

export type LocalPathStat = {
  path: string;
  size: number;
  isDirectory: boolean;
};

/** 批量 stat 本地路径（桌面端桥；web 环境返回 null）。失败/越界项为 null。 */
export async function statLocalPaths(paths: string[]): Promise<(LocalPathStat | null)[] | null> {
  const b = desktopBridge();
  if (!b || paths.length === 0) return null;
  const result = await b.invokeDesktop("statPaths", { paths });
  if (!Array.isArray(result)) return null;
  return result.map((item) =>
    item && typeof item === "object"
      && typeof (item as { path?: unknown }).path === "string"
      && typeof (item as { size?: unknown }).size === "number"
      && typeof (item as { isDirectory?: unknown }).isDirectory === "boolean"
      ? (item as LocalPathStat)
      : null,
  );
}

export type KnowledgeDropPathInspection = {
  path: string;
  kind: "file" | "directory";
  /** 目录内文件数达到扫描上限（5000）时被截断。 */
  truncated: boolean;
  /** 目录项为其内部全部（受限）文件清单；文件项为自身。 */
  files: { name: string; size: number }[];
};

/** 源文件拖拽目录预检（桌面端桥；web 环境返回 null）：展开目录内文件清单，分类规则在渲染层。 */
export async function inspectKnowledgeDropPaths(paths: string[]): Promise<(KnowledgeDropPathInspection | null)[] | null> {
  const b = desktopBridge();
  if (!b || paths.length === 0) return null;
  const result = await b.invokeDesktop("inspectKnowledgeDropPaths", { paths });
  if (!Array.isArray(result)) return null;
  return result.map((item) =>
    item && typeof item === "object"
      && typeof (item as { path?: unknown }).path === "string"
      && ((item as { kind?: unknown }).kind === "file" || (item as { kind?: unknown }).kind === "directory")
      && typeof (item as { truncated?: unknown }).truncated === "boolean"
      && Array.isArray((item as { files?: unknown }).files)
      ? (item as KnowledgeDropPathInspection)
      : null,
  );
}

/**
 * Absolute path of a file/folder dropped onto the window. `File.path` was
 * removed in Electron 32, so the desktop bridge resolves it via webUtils.
 * Returns null on web (no bridge).
 */
export function droppedPath(file: File): string | null {
  const b = desktopBridge();
  if (!b || typeof b.getPathForFile !== "function") return null;
  return b.getPathForFile(file);
}

export type SkillInstallErrorCode =
  | "skill_already_exists"
  | "invalid_skill"
  | "invalid_zip"
  | "skill_locked"
  | "io_error";

export type SkillInstallFailure = {
  ok: false;
  errorCode: SkillInstallErrorCode;
  id?: string;
  error: string;
  errorId?: MobileWorkExtensionErrorId;
  code?: string;
  causeCode?: string;
  retryable?: MobileWorkErrorRetryability;
  action?: MobileWorkErrorAction;
};

export type SkillInstallResult =
  | { ok: true; id: string; action: "installed" | "unchanged" | "replaced" }
  | SkillInstallFailure;

export type SkillPackageInspectionResult =
  | {
    ok: true;
    id: string;
    installed: boolean;
    valid: boolean;
    aligned: boolean;
  }
  | SkillInstallFailure;

function unavailableSkillInstallResult(): SkillInstallFailure {
  return { ok: false, errorCode: "io_error", error: "no-workspace" };
}

/**
 * Import a skill folder (containing SKILL.md) into the workspace's skill root.
 * Returns ok + the installed skill id on success.
 */
export async function importSkillFolder(
  projectDir: string,
  sourceDir: string,
  options?: { overwrite?: boolean },
): Promise<SkillInstallResult> {
  const b = desktopBridge();
  if (!b || !projectDir) return unavailableSkillInstallResult();
  return (await b.invokeDesktop("importSkill", projectDir, sourceDir, {
    overwrite: options?.overwrite === true,
  })) as SkillInstallResult;
}

/**
 * Import a skill from a local .zip package. The archive is read and extracted
 * in the desktop main process (engine.installSkillZipPackage), so no bytes cross
 * the renderer boundary. Returns ok + the resolved skill id on success.
 */
export async function importSkillZip(
  projectDir: string,
  zipPath: string,
  options?: { overwrite?: boolean },
): Promise<SkillInstallResult> {
  const b = desktopBridge();
  if (!b || !projectDir) return unavailableSkillInstallResult();
  return (await b.invokeDesktop("importSkillZip", projectDir, zipPath, {
    overwrite: options?.overwrite === true,
  })) as SkillInstallResult;
}

// ---------------------------------------------------------------------------
// Bundled presets (installer-shipped skills / agents / mcp). Read-only in web
// mode (returns empty); engine writes are no-ops without the desktop bridge.
// ---------------------------------------------------------------------------

export type PresetSkill = {
  id: string;
  name: string;
  category?: string;
  description?: string;
  trustLevel?: "official" | "verified" | "third_party";
  allowedTools?: string[];
  /** Built-in skills default-installed/enabled in the workspace (内置技能). */
  defaultEnabled?: boolean;
  /** Multi-file preset: installed by folder copy (engineInstallSkillPackage). */
  packaged?: boolean;
  /** Folder name under resources/presets/skills (for packaged skills). */
  dir?: string;
  /** 内置包内容级版本（manifest 静态声明，PRD §3.1）：供动态更新比对。 */
  version?: string;
  /** Private runtime resource that must not appear in user-managed skill UI. */
  internal?: boolean;
  /** System-owned preset that MobileWork ensures before the desktop engine starts. */
  requiredAtStartup?: boolean;
  /** Resolved icon filename under apps/app/public/skill-icons (e.g. "12306.svg"). */
  icon?: string;
  /** Inlined SKILL.md text — only present for non-packaged (single-file) skills. */
  content?: string;
};
export type PresetAgent = {
  id: string;
  name: string;
  description?: string;
  color?: string;
  content: string;
};
/** A user-editable secret/placeholder a preset MCP needs (interpolated as {{key}}). */
export type PresetMcpSecret = { key: string; label: string; default?: string };
export type PresetMcp = {
  id: string;
  name: string;
  category?: string;
  /** Emoji 回退图标（iconFile 缺失或加载失败时使用）。 */
  icon?: string;
  /** 公众目录 connector-icons/ 下面的图标文件名（如 "tyc-mcp.png"）。 */
  iconFile?: string;
  description?: string;
  group?: string;
  displayOrder?: number;
  secrets?: PresetMcpSecret[];
  server?: EngineMcpServer;
  /** 预置的「基础设置」默认值（静态/动态请求头），在用户未自定义前作为回落。 */
  defaultBaseSettings?: McpBaseSettings;
};
export type PresetManifest = {
  version: number;
  skills: PresetSkill[];
  agents: PresetAgent[];
  mcp: PresetMcp[];
};

export async function listPresets(): Promise<PresetManifest> {
  const b = bridge();
  if (!b) return { version: 1, skills: [], agents: [], mcp: [] };
  const res = (await invokeBridge(b, "presets:list")) as PresetManifest;
  return {
    version: res?.version ?? 1,
    skills: Array.isArray(res?.skills) ? res.skills : [],
    agents: Array.isArray(res?.agents) ? res.agents : [],
    mcp: Array.isArray(res?.mcp) ? res.mcp : [],
  };
}

// ---- 内置 preset 动态更新（docs/prd/builtin-preset-dynamic-update.md §3.2/§3.3）----

/** 当前构建环境的「内置 preset id → assetId」映射（主进程 asset-mapping.<env>.json）。 */
export async function readPresetAssetMapping(): Promise<{
  environment: string | null;
  mapping: Record<string, string>;
}> {
  const b = bridge();
  if (!b) return { environment: null, mapping: {} };
  const res = (await invokeBridge(b, "presets:assetMapping", {})) as {
    environment?: unknown;
    mapping?: unknown;
  };
  const mapping: Record<string, string> = {};
  if (res?.mapping && typeof res.mapping === "object" && !Array.isArray(res.mapping)) {
    for (const [id, assetId] of Object.entries(res.mapping)) {
      const key = id.trim();
      const value = typeof assetId === "string" ? assetId.trim() : "";
      if (key && value) mapping[key] = value;
    }
  }
  return {
    environment: typeof res?.environment === "string" ? res.environment : null,
    mapping,
  };
}

/**
 * 按内置 preset id 解析当前环境的 assetId（PRD §3.2）。未登记（映射缺失/损坏/
 * 非 uat|prod 环境）返回 null——上层按「无云端资源」短路，不取详情不比对版本。
 */
export async function resolveEnvAssetId(presetId: string): Promise<string | null> {
  const id = presetId.trim();
  if (!id) return null;
  const { mapping } = await readPresetAssetMapping().catch(() => ({
    environment: null,
    mapping: {} as Record<string, string>,
  }));
  return mapping[id] ?? null;
}

/** 读全部内置 preset 版本记录；IPC 失败/无桌面桥时 fail-open 返回空记录。
 * 记录结构的 SSOT 定义见 domains/shared/preset-update-check.ts（PresetVersionRecord）。 */
export async function readPresetVersionRecords(): Promise<
  Record<string, { version: string; checkedAt: number; failCount: number }>
> {
  const b = bridge();
  if (!b) return {};
  const res = (await invokeBridge(b, "presets:readVersionRecords", {}).catch(() => null)) as {
    ok?: boolean;
    records?: Record<string, { version: string; checkedAt: number; failCount: number }>;
  } | null;
  return res?.records && typeof res.records === "object" ? res.records : {};
}

/** upsert 单条版本记录（best-effort：失败仅返回 ok:false，不抛）。 */
export async function writePresetVersionRecord(
  assetId: string,
  record: { version: string; checkedAt: number; failCount: number },
): Promise<{ ok: boolean; error?: string }> {
  const b = bridge();
  if (!b) return { ok: false, error: "desktop-required" };
  return (await invokeBridge(b, "presets:writeVersionRecord", { assetId, record })) as {
    ok: boolean;
    error?: string;
  };
}

/**
 * 标记某系统技能包「已预下载、待 engineStart 前应用」（系统技能云更新通道组 C）。
 * 渲染层把安装包下载进主进程缓存后调用；主进程在下次启动引导时幂等应用。
 * best-effort：失败仅返回 ok:false，不抛（下次轮询重新标记）。
 */
export async function markSkillPackagePendingApply(input: {
  skillId: string;
  assetId: string;
  version: string;
}): Promise<{ ok: boolean; error?: string }> {
  const b = bridge();
  if (!b) return { ok: false, error: "desktop-required" };
  return (await invokeBridge(b, "presets:markSkillPackagePendingApply", {
    skillId: input.skillId,
    assetId: input.assetId,
    version: input.version,
  })) as { ok: boolean; error?: string };
}

export async function engineListSkillFiles(projectDir: string): Promise<string[]> {
  const b = bridge();
  if (!b || !projectDir) return [];
  const res = (await invokeBridge(b, "engine:listSkills", { projectDir })) as { skills?: string[] };
  return Array.isArray(res?.skills) ? res.skills : [];
}

export async function engineWriteSkillFile(
  projectDir: string,
  id: string,
  content: string,
  options?: EngineSkillWriteOptions,
): Promise<{ ok: boolean; id?: string; error?: string }> {
  const b = bridge();
  if (!b || !projectDir) return { ok: false, error: "no-workspace" };
  return (await invokeBridge(b, "engine:writeSkillFile", {
    projectDir,
    id,
    content,
    overwrite: options?.overwrite === true,
  })) as { ok: boolean; id?: string; error?: string };
}

// ---- bundled / user expert teams (multi-agent OpenCode packages) ----
/** 召唤来源：内置 preset / 我的专家 my-experts / 数智员工 digital-employee。
 * 这是唯一权威定义，`expert-handoff.ts` 直接 re-export，不再重复声明。 */
export type ExpertPackageSource = "preset" | "my-experts" | "digital-employee";
export type PresetTeamSubagent = {
  id: string;
  title: string;
  name?: string;
  profession?: string;
  avatar?: string;
  avatarSrc?: string;
};
export type PresetClassification = {
  domain: string;
  subdomain: string;
  scene: string;
  source: "scene-list" | "other";
  needsReview?: boolean;
  reason?: string;
};
type RawPresetClassification = {
  domain?: string;
  subdomain?: string;
  scene?: string;
  source?: string;
  needsReview?: boolean;
  reason?: string;
};

function normalizePresetClassification(raw?: RawPresetClassification): PresetClassification | undefined {
  if (!raw?.domain || !raw.subdomain || !raw.scene) return undefined;
  return {
    domain: raw.domain,
    subdomain: raw.subdomain,
    scene: raw.scene,
    source: raw.source === "other" ? "other" : "scene-list",
    needsReview: raw.needsReview,
    reason: raw.reason,
  };
}
export type PresetTeam = {
  slug: string;
  name: string;
  summary?: string;
  defaultPrompt?: string;
  quickPrompts?: string[];
  language?: string;
  avatar?: string;
  avatarSrc?: string;
  tags?: string[];
  /** 内置包内容级版本（manifest 静态声明，PRD §3.1）：召唤时透传给 pending，
   * 供动态更新比对（record.version > manifest.version → 状态 C 复用云包）。 */
  version?: string;
  classification?: PresetClassification;
  primaryAgentId: string;
  primaryTitle?: string;
  primaryMember?: PresetTeamSubagent;
  subagents: PresetTeamSubagent[];
  memberCount: number;
  agentCount?: number;
  skillCount?: number;
  /** 包内 expert.json 声明的技能引用（common_skills + skills[].name），供已安装列表隐藏内置团自带技能。 */
  skills?: string[];
  source?: ExpertPackageSource;
  packageDir?: string;
  packageRevision?: string;
  /** Connector ids (mcp-presets.json) this team needs; auto-connected on summon. */
  requiredConnectors?: string[];
};

function withPackageSource<T extends { source?: ExpertPackageSource }>(
  items: T[],
  source: ExpertPackageSource,
): T[] {
  return items.map((item) => ({ ...item, source: item.source ?? source }));
}

export async function listPresetTeams(): Promise<PresetTeam[]> {
  const b = bridge();
  if (!b) {
    return webTeamsManifest.teams.map((team) => ({
      ...team,
      classification: normalizePresetClassification(team.classification),
      source: "preset",
    }));
  }
  const res = (await invokeBridge(b, "presets:listTeams")) as { teams?: PresetTeam[] };
  return withPackageSource(Array.isArray(res?.teams) ? res.teams : [], "preset");
}

/** Install a whole expert team (agents + skills + opencode.json agents) into the
 * workspace. Returns the primary (lead) agent id to switch execution to. */
export async function engineInstallTeam(
  projectDir: string,
  slug: string,
  source: ExpertPackageSource = "preset",
): Promise<{ ok: boolean; primaryAgentId?: string; error?: string }> {
  const b = bridge();
  if (!b || !projectDir) return { ok: false, error: "no-workspace" };
  return (await invokeBridge(b, "engine:installTeam", { projectDir, slug, source })) as {
    ok: boolean;
    primaryAgentId?: string;
    error?: string;
  };
}

/** Install a bundled multi-file skill package by id (folder copy on the main process). */
export async function engineInstallSkillPackage(
  projectDir: string,
  id: string,
  options?: EngineSkillWriteOptions,
): Promise<SkillInstallResult> {
  const b = bridge();
  if (!b || !projectDir) return unavailableSkillInstallResult();
  return (await invokeBridge(b, "engine:installSkillPackage", {
    projectDir,
    id,
    overwrite: options?.overwrite === true,
  })) as SkillInstallResult;
}

export async function engineInspectSkillPackage(
  projectDir: string,
  id: string,
): Promise<SkillPackageInspectionResult> {
  const b = bridge();
  if (!b || !projectDir) return unavailableSkillInstallResult();
  return (await invokeBridge(b, "engine:inspectSkillPackage", {
    projectDir,
    id,
  })) as SkillPackageInspectionResult;
}

export type MobileWorkSkillCreatorMigrationInspectionResult = {
  ok: boolean;
  state:
  | "none"
  | "canonical-only"
  | "legacy-aligned"
  | "legacy-modified"
  | "legacy-invalid"
  | "both"
  | "inspection-failed";
  canonical?: { installed: boolean; valid: boolean; aligned: boolean };
  legacy?: { installed: boolean; valid: boolean; aligned: boolean };
  legacyId?: "skill-manager" | "skill-creator";
  previousCanonical?: { installed: boolean; valid: boolean; aligned: boolean };
  originalLegacy?: { installed: boolean; valid: boolean; aligned: boolean };
  error?: string;
};

export async function engineInspectMobileWorkSkillCreatorMigration(): Promise<MobileWorkSkillCreatorMigrationInspectionResult> {
  const b = bridge();
  if (!b) {
    return {
      ok: false,
      state: "inspection-failed",
      error: "desktop-required",
    };
  }
  return (await invokeBridge(
    b,
    "engine:inspectMobileWorkSkillCreatorMigration",
  )) as MobileWorkSkillCreatorMigrationInspectionResult;
}

export async function engineMigrateLegacyMobileWorkSkillCreator(
  mode: "existing" | "bundled",
): Promise<SkillInstallResult> {
  const b = bridge();
  if (!b) return unavailableSkillInstallResult();
  return (await invokeBridge(b, "engine:migrateLegacyMobileWorkSkillCreator", { mode })) as SkillInstallResult;
}

/** Install a multi-file skill package from asset-platform zip bytes. */
export async function engineInstallSkillZipPackage(
  projectDir: string,
  zipBytes: Uint8Array,
  options?: EngineSkillWriteOptions & { id?: string; marketMarker?: string },
): Promise<SkillInstallResult> {
  const b = bridge();
  if (!b || !projectDir) return unavailableSkillInstallResult();
  return (await invokeBridge(b, "engine:installSkillZipPackage", {
    projectDir,
    id: options?.id,
    overwrite: options?.overwrite === true,
    marketMarker: options?.marketMarker,
    zipBase64: uint8ToBase64(zipBytes),
  })) as SkillInstallResult;
}

export type PresetAssetInstallationIdentity = {
  assetId: string;
  packageVersion: string;
  primaryAgentId: string;
};

export type PresetAssetInstallationStatus = {
  ok: boolean;
  installed: boolean;
  primaryAgentId?: string;
  reason?: string;
  errorId?: MobileWorkExtensionErrorId;
  code?: string;
  causeCode?: string;
  errorCode?: string;
  error?: string;
};

/** Install an expert/team package from asset-platform zip bytes into the unified expert store. */
export async function engineInstallPresetZipPackage(
  projectDir: string,
  zipBytes: Uint8Array,
  options?: {
    overwrite?: boolean;
    assetId?: string;
    packageVersion?: string;
    assetName?: string;
    presetSourceId?: string;
  },
): Promise<{
  ok: boolean;
  primaryAgentId?: string;
  error?: string;
}> {
  const b = bridge();
  if (!b || !projectDir) return { ok: false, error: "no-workspace" };
  return (await invokeBridge(b, "engine:installPresetZipPackage", {
    projectDir,
    overwrite: options?.overwrite === true,
    assetId: options?.assetId,
    packageVersion: options?.packageVersion,
    assetName: options?.assetName,
    presetSourceId: options?.presetSourceId,
    zipBase64: uint8ToBase64(zipBytes),
  })) as {
    ok: boolean;
    primaryAgentId?: string;
    error?: string;
  };
}

function uint8ToBase64(bytes: Uint8Array): string {
  let binary = "";
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

export type EnsureExpertManagerSkillResult = {
  ok: boolean;
  id?: string;
  path?: string;
  action?: "installed" | "unchanged" | "replaced";
  errorCode?: "desktop-required" | "package-missing" | "preflight-failed" | "copy-failed" | "swap-failed" | "recovery-failed";
  error?: string;
  detail?: string;
  recoveryPath?: string;
};

export type InspectExpertManagerSkillResult = EnsureExpertManagerSkillResult & {
  installed?: boolean;
  healthy?: boolean;
};

/** Install or repair the bundled expert-manager skill without requiring a workspace. */
export async function ensureExpertManagerSkill(): Promise<EnsureExpertManagerSkillResult> {
  const b = bridge();
  if (!b) return { ok: false, errorCode: "desktop-required", error: "请在 MobileWork 桌面端安装专家管理器。" };
  return (await invokeBridge(b, "engine:ensureExpertManagerSkill")) as EnsureExpertManagerSkillResult;
}

/** Inspect the bundled and installed expert-manager directories without mutating them. */
export async function inspectExpertManagerSkill(): Promise<InspectExpertManagerSkillResult> {
  const b = bridge();
  if (!b) return { ok: false, errorCode: "desktop-required", error: "请在 MobileWork 桌面端安装专家管理器。" };
  return (await invokeBridge(b, "engine:inspectExpertManagerSkill")) as InspectExpertManagerSkillResult;
}

/** Install a user-level multi-file skill package from ~/.agents/skills/<id>. */
export async function engineInstallUserSkillPackage(
  projectDir: string,
  id: string,
): Promise<{ ok: boolean; id?: string; path?: string; error?: string }> {
  const b = bridge();
  if (!b || !projectDir) return { ok: false, error: "no-workspace" };
  return (await invokeBridge(b, "engine:installUserSkillPackage", { projectDir, id })) as {
    ok: boolean;
    id?: string;
    path?: string;
    error?: string;
  };
}

// ---- bundled preset experts (single-agent OpenCode definitions) ----
export type PresetExpert = {
  id: string;
  name: string;
  subtitle?: string;
  description?: string;
  defaultPrompt?: string;
  quickPrompts?: string[];
  tags?: string[];
  color?: string;
  category: string;
  avatar?: string;
  avatarSrc?: string;
  /** 内置包内容级版本（manifest 静态声明，PRD §3.1）：召唤时透传给 pending，
   * 供动态更新比对（record.version > manifest.version → 状态 C 复用云包）。 */
  version?: string;
  classification?: PresetClassification;
  primaryAgentId?: string;
  agentCount?: number;
  skillCount?: number;
  /** 包内 expert.json 声明的技能引用（common_skills + agent.skills），供已安装列表隐藏内置专家自带技能。 */
  skills?: string[];
  source?: ExpertPackageSource;
  packageDir?: string;
  packageRevision?: string;
  /** Internal infra experts (e.g. collab orchestration) — hidden from galleries. */
  internal?: boolean;
  /** MobileWork: external video-generation mode (Seedance A2A). When set, the
   * expert is not an opencode agent; summoning it routes sends to the A2A flow. */
  videoMode?: "seedance";
  seedanceParams?: { ratio: string; duration: number; style: string; resolution: string };
};

function isVisiblePresetExpert(expert: PresetExpert & { slug?: unknown }): boolean {
  return !expert.internal && typeof expert.id === "string" && expert.id.trim().length > 0 && !("slug" in expert);
}

export async function listPresetExperts(): Promise<PresetExpert[]> {
  const b = bridge();
  if (!b) {
    return webExpertsManifest.experts
      .filter(isVisiblePresetExpert)
      .map((expert) => ({
        ...expert,
        classification: normalizePresetClassification(expert.classification),
        source: "preset",
      }));
  }
  const res = (await invokeBridge(b, "presets:listExperts")) as { experts?: Array<PresetExpert & { slug?: unknown }> };
  const experts = (Array.isArray(res?.experts) ? res.experts : []).filter(isVisiblePresetExpert);
  return withPackageSource(experts, "preset");
}

/**
 * 云端资产统一存储（`<expertsDir>/installed/<slug>/`）召唤落盘的专家/团队包
 * 携带的技能 id 集合；已安装技能列表据此隐藏随云端专家召唤带入的技能。
 * web 端（无 bridge、无统一存储）返回空集，过滤降级为不隐藏。
 */
export async function listStoreExpertSkillRefs(slug?: string): Promise<string[]> {
  const b = bridge();
  if (!b) return [];
  const res = (await invokeBridge(b, "experts:storeSkillRefs", slug?.trim() ? { slug: slug.trim() } : undefined)) as {
    skills?: unknown;
  };
  if (!Array.isArray(res?.skills)) return [];
  return res.skills.filter((id): id is string => typeof id === "string" && id.trim().length > 0);
}

export async function listMyExpertPackages(): Promise<{
  experts: PresetExpert[];
  teams: PresetTeam[];
}> {
  const b = bridge();
  if (!b) return { experts: [], teams: [] };
  const res = (await invokeBridge(b, "myExperts:list")) as { experts?: PresetExpert[]; teams?: PresetTeam[] };
  return {
    experts: withPackageSource(Array.isArray(res?.experts) ? res.experts : [], "my-experts"),
    teams: withPackageSource(Array.isArray(res?.teams) ? res.teams : [], "my-experts"),
  };
}

export type InspectMyExpertResult = {
  ok: boolean;
  slug?: string;
  kind?: "expert" | "team";
  name?: string;
  primaryAgentId?: string;
  packageDir?: string;
  revision?: string;
  errorCode?: string;
  error?: string;
};

export type DeleteMyExpertPackageResult = {
  ok: boolean;
  action?: "deleted" | "already-missing";
  slug?: string;
  kind?: "expert" | "team";
  previousRevision?: string;
  currentRevision?: string;
  errorCode?: string;
  error?: string;
  recoveryPath?: string;
};

export async function deleteMyExpertPackage(input: {
  slug: string;
  expectedKind: "expert" | "team";
  expectedRevision: string;
}): Promise<DeleteMyExpertPackageResult> {
  const b = bridge();
  if (!b) return { ok: false, errorCode: "desktop-required", error: "desktop-required" };
  return (await invokeBridge(b, "myExperts:delete", input)) as DeleteMyExpertPackageResult;
}

export type ExpertPackageImportRequest = {
  /** 本机 ZIP 文件的绝对路径。 */
  filePath: string;
};

export type ExpertPackageImportSuccess = {
  ok: true;
  slug: string;
  kind: "expert" | "team";
  primaryAgentId: string;
};

export type ExpertPackageImportFailure = {
  ok: false;
  errorCode: string;
  message: string;
  /** 主进程/IPC 失败归一化后可能只带 error 文案（无 message）。 */
  error?: string;
  recoveryPath?: string;
};

export type ExpertPackageImportResponse = ExpertPackageImportSuccess | ExpertPackageImportFailure;

/** 导入本机 ZIP 专家包（桌面端 `myExperts:import` IPC）。filePath 必须是绝对路径。 */
export async function importMyExpertPackage(
  request: ExpertPackageImportRequest,
): Promise<ExpertPackageImportResponse> {
  const b = bridge();
  if (!b) {
    return { ok: false, errorCode: "desktop-required", message: "请在 MobileWork 桌面端完成导入。" };
  }
  return (await invokeBridge(b, "myExperts:import", request)) as ExpertPackageImportResponse;
}

// ---- unified expert store (desktop `experts:*` IPC) ----

/** Renderer-facing view of one unified-store catalog entry. The main process
 * deliberately strips internal bookkeeping (`globalAgentFiles`, `packagePath`). */
export type ExpertCatalogEntryView = {
  /** catalog id: `<kind>:<slug>`, e.g. `installed:mermaid-diagram-expert` */
  id: string;
  kind: "installed" | "personal" | "preset";
  slug: string;
  packageType: "expert" | "team";
  name: string;
  primaryAgentId: string;
  agentIds: string[];
  subagentIds: string[];
  memberCount: number;
  skillIds: string[];
  assetId?: string;
  packageVersion?: string;
  /** 包内容级版本（主进程 catalog 实际返回字段；绑定会话时作为 revision 使用）。 */
  packageRevision?: string;
  installedAt: string;
  updatedAt: string;
};

export type ListExpertCatalogResult = {
  ok: boolean;
  entries: ExpertCatalogEntryView[];
  errorCode?: string;
  error?: string;
};

/** Full unified-store catalog (all three kinds, sorted by kind then name). */
export async function listExpertCatalog(): Promise<ListExpertCatalogResult> {
  const b = bridge();
  if (!b) return { ok: false, entries: [], errorCode: "desktop-required", error: "desktop-required" };
  return (await invokeBridge(b, "experts:catalogList")) as ListExpertCatalogResult;
}

/** Read back whether an asset package (assetId + exact packageVersion) is installed
 * in the unified store. Global user-level store — no workspace/projectDir involved. */
export async function expertsInspectAssetInstallation(input: {
  assetId: string;
  packageVersion: string;
}): Promise<PresetAssetInstallationStatus> {
  const b = bridge();
  if (!b) return { ok: false, installed: false, error: "desktop-required" };
  return (await invokeBridge(b, "experts:inspect", input)) as PresetAssetInstallationStatus;
}

/** 读取专家包头像（浮层按需）：kind 为 personal/installed/preset，返回 data URL 或空串。 */
export async function expertsReadAvatar(input: {
  kind: string;
  slug: string;
}): Promise<{ ok: boolean; avatarSrc: string }> {
  const b = bridge();
  if (!b) return { ok: false, avatarSrc: "" };
  return (await invokeBridge(b, "experts:avatar", input)) as { ok: boolean; avatarSrc: string };
}

/** Final consistency check after install: catalog entry vs install identity vs
 * runtime primary Agent must all agree. Global store — no projectDir involved. */
export async function expertsFinalizeAssetInstallation(input: {
  assetId: string;
  packageVersion: string;
  primaryAgentId: string;
  runtimePrimaryAgentId: string;
}): Promise<PresetAssetInstallationStatus> {
  const b = bridge();
  if (!b) return { ok: false, installed: false, error: "desktop-required" };
  return (await invokeBridge(b, "experts:finalize", input)) as PresetAssetInstallationStatus;
}

export type UninstallExpertPackageResult = {
  ok: boolean;
  /** Pool `.md` files actually removed. */
  removed?: string[];
  /** Pool files left in place (e.g. digest drifted — likely user-owned). */
  skipped?: Array<{ fileName: string; reason: string }>;
  errorCode?: string;
  error?: string;
};

/** Uninstall an `installed`/`preset` package by catalog id (`<kind>:<slug>`).
 * Personal packages are rejected with `errorCode: "use-my-experts-delete"` —
 * they must go through `deleteMyExpertPackage` (locked delete semantics). */
export async function uninstallExpertPackage(catalogId: string): Promise<UninstallExpertPackageResult> {
  const b = bridge();
  if (!b) return { ok: false, errorCode: "desktop-required", error: "desktop-required" };
  return (await invokeBridge(b, "experts:uninstall", { catalogId })) as UninstallExpertPackageResult;
}

export type ExpertSessionBindingInput = {
  sessionId: string;
  workspaceId: string;
  kind: "expert" | "team";
  slug: string;
  primaryAgentId: string;
  displayName: string;
  revision: string;
};

export type ExpertSessionBindingResult = {
  ok: boolean;
  errorCode?: string;
  error?: string;
};

/**
 * 登记「本会话正在使用、且可被修改的专家」到主进程。
 *
 * 语义由调用方保证：只有渲染层判定可改（`expertManagerInvocationError` 为 null、
 * 本地工作空间、身份核验通过）时才登记 —— 主进程不重复业务判断，收到登记即当作可改。
 * 引擎侧的专家管理工具按 sessionID 解析目标包，模型因此无从指定改哪个包。
 */
export async function bindExpertSession(
  input: ExpertSessionBindingInput,
  context?: ScopedRequestOptions,
): Promise<ExpertSessionBindingResult> {
  const b = bridge();
  if (!b) return { ok: false, errorCode: "desktop-required", error: "desktop-required" };
  return (await invokeBridge(b, "experts:bindSession", input, context)) as ExpertSessionBindingResult;
}

/** 解绑：会话换专家、清空 lead、专家被删除时调用。 */
export async function unbindExpertSession(sessionId: string): Promise<ExpertSessionBindingResult> {
  const b = bridge();
  if (!b) return { ok: false, errorCode: "desktop-required", error: "desktop-required" };
  return (await invokeBridge(b, "experts:unbindSession", { sessionId })) as ExpertSessionBindingResult;
}

/** 「云端模型策略」会话登记结果（主进程 `modelPolicy:prepareSession` 的返回契约）。 */
export type ModelPolicyPrepareResult = {
  ok: boolean;
  capabilityId?: string;
  policies?: Array<{ id: string; cached: boolean }>;
  errorCode?: string;
  error?: string;
};

/**
 * 登记「本会话使用的云端模型策略能力」到主进程，并由主进程按需补拉云端配置。
 *
 * 语义由调用方保证：只在发送前按会话主专家团识别出能力时登记。策略的预取、缓存、
 * 重试与身份生命周期都在主进程（`cloud-model-policies.mjs`），渲染层不保存、不解释
 * 策略内容；登记失败不影响发送（调用方静默处理）。无桌面桥（网页版）返回
 * desktop-required。
 */
export async function prepareModelPolicySession(input: {
  sessionId: string;
  capabilityId: string;
}): Promise<ModelPolicyPrepareResult> {
  const b = bridge();
  if (!b) return { ok: false, errorCode: "desktop-required", error: "desktop-required" };
  return (await invokeBridge(b, "modelPolicy:prepareSession", input)) as ModelPolicyPrepareResult;
}

/** 「云端模型策略」会话解绑结果（主进程 `modelPolicy:forgetSession` 的返回契约）。 */
export type ModelPolicyForgetResult = {
  ok: boolean;
  cleared?: boolean;
  errorCode?: string;
  error?: string;
};

/**
 * 撤销「本会话的云端模型策略能力」登记。会话内切换/退出专家后，下一次发送会调用；
 * 让该会话后续的「自动」调用回到内置候选清单，避免旧能力的云端清单继续生效。
 * 解绑失败静默（下次发送或重启自愈），不影响发送。
 */
export async function forgetModelPolicySession(sessionId: string): Promise<ModelPolicyForgetResult> {
  const b = bridge();
  if (!b) return { ok: false, errorCode: "desktop-required", error: "desktop-required" };
  return (await invokeBridge(b, "modelPolicy:forgetSession", { sessionId })) as ModelPolicyForgetResult;
}

export type SyncMyExpertPackageResult = InspectMyExpertResult & {
  action?: "installed" | "updated" | "unchanged";
  skillIds?: string[];
  errorCode?: string;
  currentRevision?: string;
  recoveryPaths?: string[];
};

/** Read trusted source-package identity and revision in the desktop main process. */
export async function inspectMyExpertPackage(slug: string, context?: ScopedRequestOptions): Promise<InspectMyExpertResult> {
  const b = bridge();
  if (!b) return { ok: false, error: "desktop-required" };
  return (await invokeBridge(b, "engine:inspectMyExpert", { slug }, context)) as InspectMyExpertResult;
}

export type PrepareExpertManagerContextResult = {
  ok: boolean;
  slug?: string;
  kind?: "expert" | "team";
  primaryAgentId?: string;
  revision?: string;
  manifest?: Record<string, unknown>;
  resources?: Array<{ path: string; content: string }>;
  errorCode?: string;
  error?: string;
};

/** Read a size-limited source snapshot without exposing package or temp paths. */
export async function prepareExpertManagerContext(
  slug: string,
  expectedRevision: string,
): Promise<PrepareExpertManagerContextResult> {
  const b = bridge();
  if (!b) return { ok: false, error: "desktop-required" };
  return (await invokeBridge(b, "expertManager:context", { slug, expectedRevision })) as PrepareExpertManagerContextResult;
}

/** Ask the main process to generate and validate a staging proposal. */
export async function createExpertManagerProposal(
  slug: string,
  expectedRevision: string,
  proposal: ExpertManagerStructuredProposal,
): Promise<({ ok: true } & ExpertManagerChangeProposal) | { ok: false; errorCode?: string; error?: string }> {
  const b = bridge();
  if (!b) return { ok: false, error: "desktop-required" };
  return (await invokeBridge(b, "expertManager:propose", { slug, expectedRevision, proposal })) as
    | ({ ok: true } & ExpertManagerChangeProposal)
    | { ok: false; errorCode?: string; error?: string };
}

export type DescribeExpertManagerProposalResult =
  | ({
    ok: true;
    kind: "expert" | "team";
    primaryAgentId: string;
    state: "pending" | "committing";
  } & ExpertManagerChangeProposal)
  | { ok: false; errorCode?: string; error?: string };

/**
 * 按 proposalId 读回一份待确认提案（含差异）。提案由引擎侧工具发起时，创建结果只回给
 * 模型，渲染层的确认卡只能从这里拿到差异。读不到即代表已确认、已取消或已过期。
 */
export async function describeExpertManagerProposal(
  proposalId: string,
  context?: ScopedRequestOptions,
): Promise<DescribeExpertManagerProposalResult> {
  const b = bridge();
  if (!b) return { ok: false, error: "desktop-required" };
  return (await invokeBridge(b, "expertManager:describe", { proposalId }, context)) as DescribeExpertManagerProposalResult;
}

/** Commit an already staged proposal. No slug, path, manifest, or runtime is accepted. */
export async function commitExpertManagerProposal(proposalId: string, context?: ScopedRequestOptions): Promise<ExpertManagerTransactionReceipt> {
  const b = bridge();
  if (!b) return { ok: false, error: "desktop-required" };
  return (await invokeBridge(b, "expertManager:commit", { proposalId }, context)) as ExpertManagerTransactionReceipt;
}

/** Delete unconfirmed staging. The source package is never touched. */
export async function cancelExpertManagerProposal(
  proposalId: string,
  context?: ScopedRequestOptions,
): Promise<{ ok: boolean; cancelled?: boolean; errorCode?: string; error?: string }> {
  const b = bridge();
  if (!b) return { ok: false, error: "desktop-required" };
  return (await invokeBridge(b, "expertManager:cancel", { proposalId }, context)) as {
    ok: boolean;
    cancelled?: boolean;
    errorCode?: string;
    error?: string;
  };
}

/** Atomically sync a validated source package into the selected local workspace. */
export async function syncMyExpertPackage(
  projectDir: string,
  slug: string,
  expectedRevision: string,
  context?: ScopedRequestOptions,
): Promise<SyncMyExpertPackageResult> {
  const b = bridge();
  if (!b || !projectDir) return { ok: false, error: "desktop-required" };
  return (await invokeBridge(b, "engine:syncMyExpertPackage", {
    projectDir,
    slug,
    expectedRevision,
  }, context)) as SyncMyExpertPackageResult;
}

/** Install a whole single-expert preset package (agent + skills + permissions)
 * into the workspace. Returns the primary agent id to switch execution to. */
export async function engineInstallExpert(
  projectDir: string,
  slug: string,
  source: ExpertPackageSource = "preset",
): Promise<{ ok: boolean; primaryAgentId?: string; error?: string }> {
  const b = bridge();
  if (!b || !projectDir) return { ok: false, error: "no-workspace" };
  return (await invokeBridge(b, "engine:installExpert", { projectDir, slug, source })) as {
    ok: boolean;
    primaryAgentId?: string;
    error?: string;
  };
}

/** Fetch a preset expert's agent definition (.md, normalized to mode: primary).
 * Used by the automation runner to extract the persona text for one-off
 * `promptAsync system` injection — not for writing agent files into workspaces. */
export async function getExpertAgentContent(id: string): Promise<string> {
  const b = bridge();
  if (!id) return "";
  if (!b) {
    const { loadWebExpertContent } = await import("./web-expert-content");
    const raw = await loadWebExpertContent(id);
    return normalizeExpertAgentContent(raw);
  }
  const res = (await invokeBridge(b, "presets:expertContent", { id })) as { content?: string };
  return typeof res?.content === "string" ? res.content : "";
}

function normalizeExpertAgentContent(raw: string): string {
  const fmEnd = raw.indexOf("\n---", 3);
  if (!raw.startsWith("---") || fmEnd === -1) return raw;

  let head = raw.slice(0, fmEnd);
  const rest = raw.slice(fmEnd);
  head = head.replace(/^mode:[ \t]*\S.*$/m, "mode: primary");
  head = head.replace(/^name:[ \t]*\S.*\r?\n/m, "");
  return head + rest;
}

/** 数智员工召唤进度事件（主进程 → 渲染进程）。 */
export type DigitalEmployeeSummonProgress = {
  requestId: string;
  progress: number;
};
interface DigitalEmployeeSummonStatus {
  ok: boolean;
  error?: string;
  ipcError?: {
    id: string
    code: string
    causeCode: string
    diagnosticMessage: string;
    retryable: MobileWorkErrorRetryability;
    action: MobileWorkErrorAction;
    traceId: string;
  }
}

export async function digitalEmployeeDoSummonDev(input: {
  agentId: string;
  requestId: string;
}): Promise<DigitalEmployeeSummonStatus> {
  const b = bridge();
  if (!b) return { ok: false, error: "desktop-required" };
  return (await invokeBridge(b, "digitalEmployee:doSummonDev", input)) as DigitalEmployeeSummonStatus;
}

export async function digitalEmployeeDoRemoveDev(input: {
  agentId: string;
}): Promise<DigitalEmployeeSummonStatus> {
  const b = bridge();
  if (!b) return { ok: false, error: "desktop-required" };
  return (await invokeBridge(b, "digitalEmployee:doRemoveDev", input)) as DigitalEmployeeSummonStatus;
}

/**
 * 订阅数智员工召唤进度（主进程 digitalEmployee:summon-progress 事件）。
 * Web 运行（无桌面桥）时安全 no-op，返回空取消函数。
 */
export function subscribeDigitalEmployeeSummonProgress(
  callback: (progress: DigitalEmployeeSummonProgress) => void,
): () => void {
  const b = bridge();
  if (!b?.onDigitalEmployeeSummonProgress) return () => undefined;
  return b.onDigitalEmployeeSummonProgress(callback);
}



export type ContextUsage = {
  used: number;
  capacity: number;
  source: "usage" | "compaction" | "preflight" | "engine-budget" | "threshold";
  messageId: string;
  breakdown: Array<{ source: "system" | "tools" | "mcp" | "skills" | "messages" | "other"; chars: number; percent: number }>;
};

/** 本地模型调用观察与会话快照的展示读数；不改变引擎预算。 */
export async function readSessionContextUsage(sessionId: string, messages: import("@/app/lib/openwork-server").OpenworkSessionMessage[]): Promise<ContextUsage | null> {
  const result = await invoke("session:contextUsage", { sessionId, messages }) as { usage: ContextUsage | null };
  return result.usage;
}

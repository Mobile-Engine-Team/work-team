/** @jsxImportSource react */
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from "react";

import {
  readExecutionIdentitySnapshot,
  onExecutionIdentitySnapshot,
  retryExecutionIdentityChange,
  cancelOidcLogin as backendCancelOidcLogin,
  currentAccount as fetchCurrentAccount,
  getSmsAuthCode as backendGetSmsAuthCode,
  loginWithOidc as backendLoginWithOidc,
  loginWithSmsCode as backendLoginWithSmsCode,
  loginWithSimCode as backendLoginWithSimCode,
  logout as backendLogout,
  onAutoLogout as subscribeAutoLogout,
  onOidcResult as subscribeOidcResult,
  triggerSimPush as backendTriggerSimPush,
  retrySecureStorage as backendRetrySecureStorage,
  restartForSecureStorage,
  type MobileWorkAccount,
  type SimGetPushResult,
  type SimLoginResult,
  type SmsGetAuthCodeResult,
  type SmsLoginResult,
} from "./mobilework-client";
import type { SecureStorageStatus } from "@openwork/types/secure-storage";
import { isDesktopRuntime } from "@/app/utils";
import { executionIdentitySignal, getIdentitySnapshot, subscribeIdentitySnapshot, type IdentitySnapshot } from "@/app/lib/execution-identity";
import { sameExecutionIdentity } from "@openwork/types/execution-identity";
import { resolveOidcError, sliderFailureMessage } from "./oidc-error";
import {
  appendLoginAudit,
  resolveDeviceLabel,
} from "@/react-app/domains/settings/mobilework/lib/account-storage";
import { setMetricsAccountId } from "../session/sync/metrics-recorder";
import { automationTick } from "../automation/automation-runner";
import { notifyMobileWorkAuthChanged } from "./auth-events";
import {
  resolveMobileWorkError,
  isMobileWorkErrorId,
  type MobileWorkError,
} from "../shared/errors/mobilework-error";
import {
  dismissPackageBlockedToast,
  showPackageBlockedToast,
} from "./auth-toast";

type AuthStatus = "checking" | "signed-out" | "signed-in";

type OidcAuthActionResult = { ok: boolean; error?: MobileWorkError };

type AuthContextValue = {
  identityState: IdentitySnapshot;
  retryIdentityChange: () => Promise<void>;
  status: AuthStatus;
  account: MobileWorkAccount | null;
  secureStorage: SecureStorageStatus | null;
  storageRetrying: boolean;
  storageRetryFailed: boolean;
  retryStorage: () => Promise<void>;
  loginWithOidc: () => Promise<OidcAuthActionResult>;
  /** 短信登录发码（含滑块校验）。滑块通过后由 [slider-captcha.tsx] 回调 onSuccess 拿 state。 */
  getSmsAuthCode: (params: { phone: string; ant?: string; dog?: unknown }) => Promise<SmsGetAuthCodeResult>;
  /** 短信登录提交；成功由 onOidcResult 统一通道回传，本函数同步返回仅承载启动失败。 */
  loginWithSms: (params: { phoneNumber: string; captcha: string; state: string }) => Promise<SmsLoginResult>;
  /** SIM 快捷认证推送（接口规范 §2）：滑块校验+推送同一接口，state 由其签发。
   *  B 方案下成功码为 302，与短信验证码通道的 200 不同——见 SimGetPushResult。 */
  triggerSimPush: (params: { phone: string; ant?: string; dog?: unknown }) => Promise<SimGetPushResult>;
  /** SIM 卡登录结果轮询（需规 §4.1）；成功由 onOidcResult 统一通道回传（channel: "sim"）。 */
  loginWithSim: (params: { phoneNumber: string; state: string }) => Promise<SimLoginResult>;
  oidcWaiting: boolean;
  oidcError: MobileWorkError | null;
  /** 清除当前登录错误（如切换登录方式 Tab 时清掉残留红条）。 */
  clearOidcError: () => void;
  oidcAuthorizeUrl: string | null;
  logout: () => Promise<void>;
  cancelOidc: () => Promise<void>;
};

const AuthContext = createContext<AuthContextValue | null>(null);

/** Stable account id for the active session, or "default" when signed out. */
export function useAccountId(): string {
  const ctx = useContext(AuthContext);
  return ctx?.account?.id ?? "default";
}

export function useAuth(): AuthContextValue {
  const ctx = useContext(AuthContext);
  if (!ctx) {
    throw new Error("useAuth must be used within <MobileWorkAuthProvider>");
  }
  return ctx;
}

export function MobileWorkAuthProvider({ children, prepareModels }: {
  children: ReactNode;
  prepareModels: () => Promise<void>;
}) {
  const identityState = useSyncExternalStore(subscribeIdentitySnapshot, getIdentitySnapshot);
  const [status, setStatus] = useState<AuthStatus>("checking");
  const [account, setAccount] = useState<MobileWorkAccount | null>(null);
  const [secureStorage, setSecureStorage] = useState<SecureStorageStatus | null>(null);
  const [storageRetrying, setStorageRetrying] = useState(false);
  const [storageRetryFailed, setStorageRetryFailed] = useState(false);
  const storageRetryInFlight = useRef(false);
  const [oidcWaiting, setOidcWaiting] = useState(false);
  const [oidcError, setOidcError] = useState<MobileWorkError | null>(null);
  const [oidcAuthorizeUrl, setOidcAuthorizeUrl] = useState<string | null>(null);

  // Generation counter for the in-flight OIDC attempt (0 = none). Bumped each
  // time a new login actually starts, so a late-arriving cancellation result
  // for an attempt that has since been superseded (e.g. the "cancel +
  // immediately restart" flow in `loginWithOidc`) can be told apart from one
  // that still applies to the current attempt.
  const oidcAttemptRef = useRef(0);
  // The attempt id a just-issued cancel is expected to terminate, captured
  // right before the cancel IPC call so the eventual OIDC_LOGIN_CANCELLED
  // result can be matched against `oidcAttemptRef`.
  const pendingCancelAttemptRef = useRef<number | null>(null);

  // Keep the side-effect-free metrics recorder pointed at the active account.
  useEffect(() => {
    setMetricsAccountId(account?.id ?? "default");
  }, [account?.id]);

  // MAF 输出门控等非 React 消费方需要在登录、切号和登出后刷新用户身份快照。
  // detail 携带账号 id：账号作用域存储（如偏好 localStorage 键）据此换键。
  useEffect(() => {
    if (status === "checking") return;
    notifyMobileWorkAuthChanged(account?.id ?? null);
  }, [account?.id, status, identityState.identity?.authSessionId]);

  // Local automation scheduler: while signed in, tick once a minute and fire
  // any due automation jobs for this account through the real engine.
  useEffect(() => {
    if (!account?.id) return;
    if (isDesktopRuntime() && (identityState.phase !== "idle" || identityState.identity?.accountId !== account.id)) return;
    const signal = executionIdentitySignal();
    const accountId = account.id;
    let cancelled = false;
    const tick = () => {
      if (cancelled || signal.aborted) return;
      void automationTick(accountId);
    };
    tick();
    const interval = window.setInterval(tick, 60_000);
    return () => {
      cancelled = true;
      window.clearInterval(interval);
    };
  }, [account?.id, identityState]);

  useEffect(() => {
    let active = true;
    let readVersion = 0;
    const refreshAccount = async () => {
      const attempt = ++readVersion;
      const before = getIdentitySnapshot();
      if (isDesktopRuntime() && before.phase !== "idle") {
        setAccount(null);
        setStatus("signed-out");
        return;
      }
      try {
        const result = await fetchCurrentAccount();
        if (!active || attempt !== readVersion || getIdentitySnapshot() !== before) return;
        setAccount(result.account);
        setSecureStorage(result.secureStorage ?? null);
        setStatus(result.account ? "signed-in" : "signed-out");
      } catch {
        if (!active || attempt !== readVersion || getIdentitySnapshot() !== before) return;
        setAccount(null);
        setStatus("signed-out");
      }
    };
    // 先订阅再补读；补读晚到时由快照版本拦截。
    const unsubscribe = subscribeIdentitySnapshot(() => { void refreshAccount(); });
    const unsubscribeBridge = onExecutionIdentitySnapshot();
    if (isDesktopRuntime()) {
      const initialVersion = readVersion;
      void readExecutionIdentitySnapshot().then(refreshAccount).catch(() => {
        if (active && readVersion === initialVersion) { setAccount(null); setStatus("signed-out"); }
      });
    } else void refreshAccount();
    return () => { active = false; readVersion += 1; unsubscribe(); unsubscribeBridge(); };
  }, []);

  const retryStorage = useCallback(async () => {
    if (storageRetryInFlight.current || secureStorage?.state !== "unavailable") return;
    const identityBeforeRetry = getIdentitySnapshot();
    storageRetryInFlight.current = true;
    setStorageRetrying(true);
    setStorageRetryFailed(false);
    try {
      if (secureStorage.recovery === "restart") {
        await restartForSecureStorage();
        return;
      }
      const result = await backendRetrySecureStorage();
      if (getIdentitySnapshot() !== identityBeforeRetry) return;
      if (result.secureStorage.state === "unavailable") {
        setSecureStorage(result.secureStorage);
        return;
      }
      // 恢复原有会话；已有登录数据不应要求用户重新获取验证码。
      const current = await fetchCurrentAccount();
      if (getIdentitySnapshot() !== identityBeforeRetry) return;
      setSecureStorage(current.secureStorage ?? result.secureStorage);
      setAccount(current.account);
      setStatus(current.account ? "signed-in" : "signed-out");
    } catch (error) {
      if (getIdentitySnapshot() !== identityBeforeRetry) return;
      console.warn("[auth] secure storage retry failed", error);
      setStorageRetryFailed(true);
    } finally {
      storageRetryInFlight.current = false;
      setStorageRetrying(false);
    }
  }, [secureStorage]);

  useEffect(() => {
    return subscribeOidcResult((result) => {
      const isCancelled =
        !result.ok && typeof result.error === "string" && result.error.includes("OIDC_LOGIN_CANCELLED");
      if (isCancelled) {
        const targetedAttempt = pendingCancelAttemptRef.current;
        pendingCancelAttemptRef.current = null;
        // A newer login attempt has already started since this cancellation
        // was issued - it's a stale result, don't clobber the newer attempt's
        // waiting state.
        if (targetedAttempt !== null && targetedAttempt !== oidcAttemptRef.current) {
          return;
        }
      }
      if (result.ok && result.account) {
        const identity = getIdentitySnapshot();
        if (isDesktopRuntime() && (identity.phase !== "idle" || !result.identity
          || !sameExecutionIdentity(identity.identity, result.identity))) return;
        const account = result.account;
        setOidcWaiting(false);
        setOidcError(null);
        setAccount(account);
        appendLoginAudit({
          device: resolveDeviceLabel(),
          // channel 区分登录方式（主进程信封透传；缺省按短信）。
          detail: result.channel === "sim"
            ? `用户 ${account.username} SIM卡登录成功`
            : `用户 ${account.username} 手机号码+验证码 登录成功`,
        });
        setStatus("signed-in");
        void prepareModels().catch((error: unknown) => {
          console.error("[auth] model preparation failed", error);
        });
        return;
      }
      if (isDesktopRuntime() && (getIdentitySnapshot().phase !== "idle" || getIdentitySnapshot().identity)) return;
      setOidcWaiting(false);
      if (result.error) console.warn("[auth] OIDC sign-in failed", result.error);
      setOidcError(resolveOidcError(result));
    });
  }, [prepareModels]);

  // Auto-logout: the main process cleared the session (startup probe verdict
  // not valid, or the assets gateway returned an expired envelope). Reset to
  // signed-out so the UI returns to the login page; when a reason is present,
  // surface it through the error registry using the broadcast errorId（unknown
  // 网络类登出带 authOidcNetwork），registry 校验失败回落通用「登录失败」；
  // 静默登出（定时校验等）reason/errorId 均为 null，不展示提示。
  useEffect(() => {
    return subscribeAutoLogout((event) => {
      const current = getIdentitySnapshot();
      if (isDesktopRuntime() && (current.identity || event.snapshotVersion !== current.snapshotVersion)) return;
      oidcAttemptRef.current += 1;
      setOidcWaiting(false);
      if (event.reason) console.warn("[auth] OIDC session ended", event.reason);
      const errorId =
        event.errorId && isMobileWorkErrorId(event.errorId) ? event.errorId : "authOidcLogin";
      setOidcError(event.reason ? resolveMobileWorkError(errorId) : null);
      setAccount(null);
      setStatus("signed-out");
    });
  }, []);

  /** 安装包版本被阻断（authPackageBlocked）：登录前全局弹一条顶部 toast
   *  样式与 `showNetworkGateToast` 一致；其余 `authOidc*` 错误保持卡片红条契约。
   *  仅在错误身份「首次」变为 authPackageBlocked 时弹，重复 setOidcError 不重复触发；
   *  错误身份清空（成功登录 / 切号 / 用户取消重置）时主动 dismiss，避免残留。 */
  const prevOidcErrorIdRef = useRef<MobileWorkError["id"] | null>(null);
  useEffect(() => {
    const currentId = oidcError?.id ?? null;
    if (currentId === "authPackageBlocked" && prevOidcErrorIdRef.current !== "authPackageBlocked" && oidcError) {
      showPackageBlockedToast(oidcError);
    }
    if (currentId !== "authPackageBlocked") {
      dismissPackageBlockedToast();
    }
    prevOidcErrorIdRef.current = currentId;
  }, [oidcError]);

  /** Provider 卸载时清理一次，避免应用关闭瞬间残留 toast。 */
  useEffect(() => {
    return () => {
      dismissPackageBlockedToast();
    };
  }, []);

  const loginWithOidc = useCallback(async () => {
    const previousAttempt = oidcAttemptRef.current;
    const attempt = ++oidcAttemptRef.current;
    setOidcError(null);
    if (oidcWaiting) {
      pendingCancelAttemptRef.current = previousAttempt;
      // 立即失效在途 prepare 的放行守卫,不等新一轮 backendLoginWithOidc
      // (含 config/PKCE/开服/开浏览器,存在真实异步窗口)resolve。
      await backendCancelOidcLogin();
      if (attempt !== oidcAttemptRef.current) return { ok: false };
    }
    const res = await backendLoginWithOidc();
    if (attempt !== oidcAttemptRef.current) return { ok: false };
    if (res.ok) {
      setOidcWaiting(true);
      setOidcAuthorizeUrl(res.authorizeUrl ?? null);
      return { ok: true };
    }
    if (res.error) console.warn("[auth] failed to start OIDC sign-in", res.error);
    const error = resolveOidcError(res);
    setOidcWaiting(false);
    setOidcError(error);
    return { ok: false, error: error ?? undefined };
  }, [oidcWaiting]);

  const cancelOidc = useCallback(async () => {
    pendingCancelAttemptRef.current = oidcAttemptRef.current;
    // 取消后立即让当前登录代际失效，避免已经开始的模型准备晚到并重新发布 signed-in。
    const attempt = ++oidcAttemptRef.current;
    await backendCancelOidcLogin();
    if (attempt !== oidcAttemptRef.current) return;
    setOidcWaiting(false);
    setOidcError(null);
  }, []);

  const logout = useCallback(async () => {
    const attempt = ++oidcAttemptRef.current;
    const before = getIdentitySnapshot();
    await backendLogout();
    if (attempt !== oidcAttemptRef.current || (isDesktopRuntime() && getIdentitySnapshot().identity && getIdentitySnapshot() !== before)) return;
    setOidcWaiting(false);
    setOidcError(null);
    if (!isDesktopRuntime()) { setAccount(null); setStatus("signed-out"); }
  }, []);

  // 短信发码：薄壳包一层，保留与其他 login* 一致的 useCallback 引用稳定语义，
  // 避免每次 useMemo 重算 value 引发 <SliderCaptcha> effect 重启。
  // 验证码成功下发即代表上一轮登录失败提示已过期（用户换的是新验证码），
  // 起手清掉 oidcError，避免「手机号、验证码错误或已过期」与新验证码同时存在。
  const getSmsAuthCode = useCallback(
    async (params: { phone: string; ant?: string; dog?: unknown }) => {
      const attempt = oidcAttemptRef.current;
      const res = await backendGetSmsAuthCode(params);
      if (res.ok && attempt === oidcAttemptRef.current) setOidcError(null);
      return res;
    },
    [],
  );
  // 短信登录提交：验证码错误等同步失败立即写入 oidcError 驱动卡片红条
  // （主进程同步失败不走 emitLoginResult，onOidcResult 不会触发；errorId 跨
  // IPC 传输不可信，经 registry 校验后使用，与 loginWithSim 同口径）。成功
  // 仍由 onOidcResult 统一通道回传，由 auth.status 驱动跳转。
  // 展示文案走 sliderFailureMessage 同一取值口径：error 已被 localize 改写成
  // 「registry 标题(错误码)」格式化串，后端原文（如「手机号、验证码错误或已
  // 过期，您还有N次机会」）在 ipcError.diagnosticMessage，须优先展示。
  const loginWithSms = useCallback(
    async (params: { phoneNumber: string; captcha: string; state: string }) => {
      const attempt = ++oidcAttemptRef.current;
      const res = await backendLoginWithSmsCode(params);
      if (!res.ok && attempt === oidcAttemptRef.current) {
        const errorId = res.errorId && isMobileWorkErrorId(res.errorId) ? res.errorId : undefined;
        setOidcError(
          resolveOidcError({
            errorId,
            error: sliderFailureMessage({ error: res.error ?? "", ipcError: res.ipcError }),
          }),
        );
      }
      return res;
    },
    [],
  );

  const triggerSimPush = useCallback(
    (params: { phone: string; ant?: string; dog?: unknown }) =>
      backendTriggerSimPush(params),
    [],
  );
  // SIM 登录结果轮询：启动失败/等待超时同步返回并写 oidcError（登录页按
  // authSimTimeout 展示切换引导红条）；成功由 onOidcResult 统一通道回传。
  // 展示文案与 loginWithSms 同口径：优先后端原文（ipcError.diagnosticMessage）。
  const loginWithSim = useCallback(
    async (params: { phoneNumber: string; state: string }) => {
      const attempt = ++oidcAttemptRef.current;
      // 新一轮 SIM 登录从干净错误态开始：上一轮的失败提示（如后端返回的
      // 「用户操作超时」）不得在「重新发送」后的等待倒计时期间继续残留在卡内。
      setOidcError(null);
      const res = await backendLoginWithSimCode(params);
      if (!res.ok && attempt === oidcAttemptRef.current) {
        // errorId 跨 IPC 传输不可信：经 registry 校验后使用，未知值回落
        // resolveOidcError 的关键词归类（与 auto-logout 同一口径）。
        const errorId = res.errorId && isMobileWorkErrorId(res.errorId) ? res.errorId : undefined;
        setOidcError(
          resolveOidcError({
            errorId,
            error: sliderFailureMessage({ error: res.error ?? "", ipcError: res.ipcError }),
          }),
        );
      }
      return res;
    },
    [],
  );

  const clearOidcError = useCallback(() => setOidcError(null), []);

  const value = useMemo<AuthContextValue>(
    () => ({
      identityState,
      retryIdentityChange: async () => {
        if (!identityState.operationId) return;
        await retryExecutionIdentityChange(identityState.operationId);
      },
      status,
      account,
      secureStorage,
      storageRetrying,
      storageRetryFailed,
      retryStorage,
      loginWithOidc,
      getSmsAuthCode,
      loginWithSms,
      triggerSimPush,
      loginWithSim,
      oidcWaiting,
      oidcError,
      clearOidcError,
      oidcAuthorizeUrl,
      logout,
      cancelOidc,
    }),
    [identityState, status, account, secureStorage, storageRetrying, storageRetryFailed, retryStorage, loginWithOidc, getSmsAuthCode, loginWithSms, triggerSimPush, loginWithSim, oidcWaiting, oidcError, clearOidcError, oidcAuthorizeUrl, logout, cancelOidc],
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

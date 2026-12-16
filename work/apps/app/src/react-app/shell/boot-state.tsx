/** @jsxImportSource react */
import {
  createContext,
  use,
  useCallback,
  useEffect,
  useMemo,
  useReducer,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from "react";

import {
  INITIAL_BOOT_STATE,
  reduceBootState,
  reportBootStepTransition,
  type BootModelState,
  type BootRecoveryActionId,
  type BootStepId,
} from "./boot-state-model";
import { executionIdentitySignal, getIdentitySnapshot, subscribeIdentitySnapshot, subscribeIdentityRevocation } from "@/app/lib/execution-identity";

export type BootErrorInput = {
  title: string;
  message: string;
  actions: BootRecoveryActionId[];
  blocking: boolean;
  /** 终态网关错误(如网络校验失败),置 true 后锁定 boot 状态不被覆盖。 */
  fatal?: boolean;
};

type BootStateContextValue = BootModelState & {
  /** 读取最新 boot status(不经过 React 闭包快照)。异步流程(如 refreshRouteState
   *  的长链路 await)在派发 set-step/error 前必须用它重新判断,而不是依赖创建
   *  闭包时捕获的 status —— 否则 boot 已 ready 后,迟到的旧调用仍可能把状态
   *  拉回 error/running。 */
  getBootStatus: () => BootModelState["status"];
  setStep: (stepId: BootStepId, detail?: string | null) => void;
  markBootStarted: () => void;
  setBootError: (error: BootErrorInput) => void;
  markRuntimeReady: () => void;
  markRouteReady: () => void;
  retryStep: () => void;
  dismissTaskIndexError: () => void;
  setTaskIndexRetry: (callback: (() => Promise<void>) | null) => void;
  retryTaskIndex: () => Promise<void>;
  setBootstrapping: (value: boolean, detail?: string | null) => void;
};

const BootStateContext = createContext<BootStateContextValue | null>(null);

export function BootStateProvider({ children }: { children: ReactNode }) {
  const [state, dispatch] = useReducer(reduceBootState, INITIAL_BOOT_STATE);
  const taskIndexRetryRef = useRef<(() => Promise<void>) | null>(null);
  const statusRef = useRef(state.status);
  const activeStepIdRef = useRef(state.activeStepId);
  const fatalRef = useRef(state.fatal);

  useEffect(() => {
    statusRef.current = state.status;
    activeStepIdRef.current = state.activeStepId;
    fatalRef.current = state.fatal;
  }, [state]);

  useEffect(() => subscribeIdentityRevocation(() => {
    taskIndexRetryRef.current = null;
    dispatch({ type: "boot-started" });
  }), []);

  const getBootStatus = useCallback(() => statusRef.current, []);
  const setStep = useCallback((stepId: BootStepId, detail?: string | null) => {
    // 步骤转移表(boot-state-model)外的迁移:warn-and-proceed,只暴露不拦截。
    // fatal 锁定期 reducer 会吞掉 set-step,迁移不会真实发生,不告警。
    if (!fatalRef.current) {
      reportBootStepTransition(activeStepIdRef.current, stepId, statusRef.current);
    }
    dispatch({ type: "set-step", stepId, detail });
  }, []);
  const setBootError = useCallback((error: BootErrorInput) => {
    dispatch({ type: "error", ...error });
  }, []);
  const markRuntimeReady = useCallback(() => dispatch({ type: "runtime-ready" }), []);
  const markBootStarted = useCallback(() => dispatch({ type: "boot-started" }), []);
  const markRouteReady = useCallback(() => dispatch({ type: "route-ready" }), []);
  const retryStep = useCallback(() => dispatch({ type: "retry-step" }), []);
  const dismissTaskIndexError = useCallback(
    () => dispatch({ type: "dismiss-nonblocking-error" }),
    [],
  );
  const setTaskIndexRetry = useCallback((callback: (() => Promise<void>) | null) => {
    taskIndexRetryRef.current = callback;
  }, []);
  const retryTaskIndex = useCallback(async () => {
    dispatch({ type: "retry-step" });
    await taskIndexRetryRef.current?.();
  }, []);
  const setBootstrapping = useCallback((value: boolean, detail?: string | null) => {
    dispatch({ type: "set-bootstrapping", value, detail });
  }, []);

  const value = useMemo<BootStateContextValue>(
    () => ({
      ...state,
      getBootStatus,
      setStep,
      markBootStarted,
      setBootError,
      markRuntimeReady,
      markRouteReady,
      retryStep,
      dismissTaskIndexError,
      setTaskIndexRetry,
      retryTaskIndex,
      setBootstrapping,
    }),
    [
      dismissTaskIndexError,
      getBootStatus,
      markBootStarted,
      markRouteReady,
      markRuntimeReady,
      retryStep,
      retryTaskIndex,
      setBootError,
      setBootstrapping,
      setStep,
      setTaskIndexRetry,
      state,
    ],
  );

  return <BootStateContext.Provider value={value}>{children}</BootStateContext.Provider>;
}

export function useBootState(): BootStateContextValue {
  const value = use(BootStateContext);
  if (!value) throw new Error("useBootState must be used inside <BootStateProvider>");
  return value;
}

export function useBootOverlayVisible(): boolean {
  const identityState = useSyncExternalStore(subscribeIdentitySnapshot, getIdentitySnapshot, getIdentitySnapshot);
  const { status, bootstrapping } = useBootState();
  // 可见性单判定:status !== "ready" || bootstrapping 即显示(status 轴收紧后,
  // 「boot 后窗口期」的遮罩只由 bootstrapping 驱动,不再靠 set-step 拉回 running)。
  const canHide = !bootstrapping && status === "ready";
  const scope = identityState.identity?.authSessionId ?? "web";
  const [hiddenFor, setHiddenFor] = useState<string | null>(null);

  useEffect(() => {
    if (canHide) {
      const signal = executionIdentitySignal();
      const handle = window.setTimeout(() => {
        if (!signal.aborted) setHiddenFor(scope);
      }, 160);
      return () => window.clearTimeout(handle);
    }
    setHiddenFor(null);
    return undefined;
  }, [bootstrapping, canHide, scope, status]);

  return !canHide || hiddenFor !== scope;
}

/** @jsxImportSource react */
import { afterAll, afterEach, beforeAll, describe, expect, test } from "bun:test";
import { Window } from "happy-dom";
import { act, StrictMode } from "react";
import type { Root } from "react-dom/client";

import { installWindowMock } from "../../../test/helpers/mock-window";

/**
 * 回归：SIM 首次授权失败（后端返回「用户操作超时」）后点「重新发送」，新一轮
 * 等待倒计时期间不得继续展示上一轮的错误条。修复点是 loginWithSim 在发起新
 * 一轮请求前先清掉 oidcError（与 loginWithOidc 的新一轮开局口径一致）。
 *
 * 装真实 MobileWorkAuthProvider，只桩 window.__MOBILEWORK__.invoke：
 * auth:current 回无会话；auth:sim:login 第一次回「用户操作超时」，第二次挂起，
 * 以便观察「新一轮已开始、结果尚未回来」时的错误态。
 */

type AuthContext = ReturnType<typeof import("./auth-provider").useAuth>;
type BridgeInvoke = (action: string, payload?: unknown) => Promise<unknown>;

let dom: Window;
let restoreWindow: () => void;
let savedDescriptors: Array<[string, PropertyDescriptor | undefined]> = [];
let createRoot: typeof import("react-dom/client").createRoot;
let MobileWorkAuthProvider: typeof import("./auth-provider").MobileWorkAuthProvider;
let useAuth: typeof import("./auth-provider").useAuth;
let SecureStorageToast: typeof import("./secure-storage-toast").SecureStorageToast;
let Toaster: typeof import("@/components/ui/sonner").Toaster;
let toast: typeof import("@/components/ui/sonner").toast;
let sonnerToast: typeof import("sonner").toast;
let root: Root | null = null;
let host: HTMLElement | null = null;
let latest: AuthContext | null = null;

function Probe() {
  latest = useAuth();
  return <SecureStorageToast />;
}

function installGlobals(window: Window): void {
  const values: Record<string, unknown> = {
    document: window.document,
    navigator: window.navigator,
    HTMLElement: window.HTMLElement,
    Element: window.Element,
    Node: window.Node,
    DocumentFragment: window.DocumentFragment,
    MutationObserver: window.MutationObserver,
    ResizeObserver: window.ResizeObserver,
    CustomEvent: window.CustomEvent,
    getComputedStyle: window.getComputedStyle.bind(window),
    requestAnimationFrame: window.requestAnimationFrame.bind(window),
    cancelAnimationFrame: window.cancelAnimationFrame.bind(window),
    IS_REACT_ACT_ENVIRONMENT: true,
  };
  for (const [key, value] of Object.entries(values)) {
    savedDescriptors.push([key, Object.getOwnPropertyDescriptor(globalThis, key)]);
    Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
  }
}

beforeAll(async () => {
  dom = new Window({ url: "http://localhost/" });
  restoreWindow = installWindowMock(dom as unknown as Record<string, unknown>).restore;
  installGlobals(dom);
  // react-dom/client 在模块加载时读取 window，须在 DOM 环境就绪后再动态导入。
  ({ createRoot } = await import("react-dom/client"));
  ({ MobileWorkAuthProvider, useAuth } = await import("./auth-provider"));
  ({ SecureStorageToast } = await import("./secure-storage-toast"));
  ({ Toaster, toast } = await import("@/components/ui/sonner"));
  ({ toast: sonnerToast } = await import("sonner"));
});

afterAll(() => {
  restoreWindow();
  for (const [key, descriptor] of savedDescriptors) {
    if (descriptor) Object.defineProperty(globalThis, key, descriptor);
    else Reflect.deleteProperty(globalThis, key);
  }
  savedDescriptors = [];
});

afterEach(async () => {
  await act(async () => root?.unmount());
  await flushToasts();
  host?.remove();
  latest = null;
  Reflect.deleteProperty(dom as unknown as Record<string, unknown>, "__MOBILEWORK__");
});

async function flushToasts() {
  // Sonner 的关闭事件经过两帧，再等待通知更新的任务队列。
  await act(async () => {
    await new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
  });
}

const ACTIVE_TOAST = '[data-sonner-toast]:not([data-removed="true"])';

async function mountProvider(invoke: BridgeInvoke): Promise<void> {
  Object.assign(dom, { __MOBILEWORK__: { invoke } });
  host = document.createElement("div");
  document.body.append(host);
  const mounted = createRoot(host);
  root = mounted;
  await act(async () => {
    mounted.render(
      <StrictMode>
        <Toaster />
        <MobileWorkAuthProvider prepareModels={async () => {}}>
          <div data-testid="login-content"><Probe /></div>
        </MobileWorkAuthProvider>
      </StrictMode>,
    );
  });
  await flushToasts();
}

describe("SIM 重新发送清除上一轮错误", () => {
  test("新一轮请求开始时清掉上一轮错误，新轮失败仍照常展示", async () => {
    let simCalls = 0;
    let releaseSecond: ((value: unknown) => void) | null = null;
    const invoke: BridgeInvoke = async (action) => {
      if (action === "auth:current") return { account: null };
      if (action === "auth:sim:login") {
        simCalls += 1;
        if (simCalls === 1) return { ok: false, errorId: "authOidcLogin", error: "用户操作超时" };
        return await new Promise((resolve) => {
          releaseSecond = resolve;
        });
      }
      return { ok: true };
    };

    await mountProvider(invoke);

    await act(async () => {
      await latest!.loginWithSim({ phoneNumber: "13800138000", state: "state-1" });
    });
    expect(latest!.oidcError?.diagnosticMessage).toBe("用户操作超时");

    // 用户点「重新发送」：新一轮请求一发起，上一轮错误条必须立即让位。
    let second: Promise<unknown> | null = null;
    await act(async () => {
      second = latest!.loginWithSim({ phoneNumber: "13800138000", state: "state-2" });
      await Promise.resolve();
    });
    expect(latest!.oidcError).toBeNull();

    // 新一轮自己的失败仍然照常展示。
    await act(async () => {
      releaseSecond!({ ok: false, errorId: "authOidcLogin", error: "用户操作超时" });
      await second;
    });
    expect(latest!.oidcError?.diagnosticMessage).toBe("用户操作超时");
  });

  test("短信验证码错误后重新取码成功，上一轮错误不再残留", async () => {
    const invoke: BridgeInvoke = async (action) => {
      if (action === "auth:current") return { account: null };
      if (action === "auth:sms:login") {
        return { ok: false, errorId: "authOidcLogin", error: "手机号、验证码错误或已过期，您还有4次机会" };
      }
      if (action === "auth:sms:get-code") return { ok: true, state: "sms-state-2" };
      return { ok: true };
    };

    await mountProvider(invoke);

    await act(async () => {
      await latest!.loginWithSms({
        phoneNumber: "13800138000",
        captcha: "123456",
        state: "sms-state-1",
      });
    });
    expect(latest!.oidcError?.diagnosticMessage).toBe("手机号、验证码错误或已过期，您还有4次机会");

    // 用户重新获取验证码：新码下发成功即代表上一轮失败提示已过期。
    await act(async () => {
      await latest!.getSmsAuthCode({ phone: "13800138000" });
    });
    expect(latest!.oidcError).toBeNull();
  });
});

describe("登录页安全存储提示与恢复", () => {
  test("启动失败持续提示；切换登录错误不清提示；重试成功恢复原账号", async () => {
    let recovered = false;
    let retryCalls = 0;
    let release: (() => void) | undefined;
    const blocked = { state: "unavailable", reason: "access-unavailable", recovery: "retry" };
    await mountProvider(async (action) => {
      if (action === "auth:current") return recovered
        ? { account: { id: "saved-account", username: "saved", displayName: "用户", role: "user" }, secureStorage: { state: "ready" } }
        : { account: null, secureStorage: blocked };
      if (action === "auth:storage:retry") {
        retryCalls += 1;
        await new Promise<void>((resolve) => { release = resolve; });
        recovered = true;
        return { secureStorage: { state: "ready" } };
      }
      return { ok: true };
    });
    expect(latest!.status).toBe("signed-out");
    expect(host!.textContent).toContain("暂时无法访问系统安全存储");
    expect(host!.textContent).toContain("重新检测");
    expect(host!.querySelector('[data-testid="login-content"]')!.textContent).toBe("");
    expect(host!.querySelector(ACTIVE_TOAST)?.getAttribute("data-y-position")).toBe("top");
    expect(host!.querySelector(ACTIVE_TOAST)?.getAttribute("data-x-position")).toBe("center");
    expect(host!.querySelector(ACTIVE_TOAST)?.getAttribute("data-dismissible")).toBe("false");
    const activeToast = sonnerToast.getToasts().at(-1);
    if (!activeToast || !("duration" in activeToast)) throw new Error("安全存储提示未显示");
    expect(activeToast.duration).toBe(Infinity);
    await act(async () => latest!.clearOidcError());
    expect(host!.querySelector(ACTIVE_TOAST)).not.toBeNull();
    let retry: Promise<void> | undefined;
    await act(async () => {
      retry = latest!.retryStorage();
      await latest!.retryStorage();
    });
    await flushToasts();
    expect(retryCalls).toBe(1);
    expect(host!.querySelector("button")?.disabled).toBe(true);
    expect(host!.textContent).toContain("正在重试");
    await act(async () => { release!(); await retry; });
    await flushToasts();
    expect(latest!.account?.id).toBe("saved-account");
    expect(latest!.status).toBe("signed-in");
    expect(host!.querySelector(ACTIVE_TOAST)).toBeNull();
  });

  test("重检仍失败时保留提示并改为明确的重启按钮", async () => {
    await mountProvider(async (action) => ({
      account: null,
      secureStorage: { state: "unavailable", reason: "access-unavailable", recovery: action === "auth:current" ? "retry" : "restart" },
    }));
    await act(async () => { host!.querySelector("button")!.click(); });
    await flushToasts();
    expect(host!.textContent).toContain("重启并重试");
    expect(latest!.status).toBe("signed-out");
  });

  test("重启是用户显式点击；连点只触发一次，不另开后台探测", async () => {
    let restarts = 0;
    let release: (() => void) | undefined;
    await mountProvider(async (action) => {
      if (action === "auth:storage:restart") {
        restarts += 1;
        await new Promise<void>((resolve) => { release = resolve; });
        return { ok: true };
      }
      if (action !== "auth:current") throw new Error(`不应发起 ${action}`);
      return { account: null, secureStorage: { state: "unavailable", reason: "access-unavailable", recovery: "restart" } };
    });
    expect(restarts).toBe(0);
    expect(host!.textContent).toContain("重启并重试");
    await act(async () => {
      host!.querySelector("button")!.click();
      host!.querySelector("button")!.click();
    });
    await flushToasts();
    expect(restarts).toBe(1);
    expect(host!.querySelectorAll(ACTIVE_TOAST)).toHaveLength(1);
    expect(host!.querySelector("button")?.disabled).toBe(true);
    await act(async () => release!());
  });

  test("IPC 重试异常可见且按钮恢复可用，原提示仍保留", async () => {
    await mountProvider(async (action) => {
      if (action === "auth:storage:retry") throw new Error("test transport failure");
      return { account: null, secureStorage: { state: "unavailable", reason: "access-unavailable", recovery: "retry" } };
    });
    await act(async () => { host!.querySelector("button")!.click(); });
    await flushToasts();
    expect(host!.textContent).toContain("重试未完成");
    expect(host!.querySelector("button")?.disabled).toBe(false);
    expect(latest!.secureStorage?.state).toBe("unavailable");
  });

  test("主进程拒绝重启时显示失败提示，不能把失败响应当成重启成功", async () => {
    await mountProvider(async (action) => action === "auth:storage:restart"
      ? { ok: false, error: "test restart failure" }
      : { account: null, secureStorage: { state: "unavailable", reason: "access-unavailable", recovery: "restart" } });
    await act(async () => { host!.querySelector("button")!.click(); });
    await flushToasts();
    expect(host!.textContent).toContain("重试未完成");
    expect(host!.textContent).not.toContain("test restart failure");
    expect(host!.querySelector("button")?.disabled).toBe(false);
  });

  test("Linux 无密钥环有具体指引", async () => {
    await mountProvider(async () => ({ account: null, secureStorage: { state: "unavailable", reason: "no-keychain", recovery: "restart" } }));
    expect(host!.textContent).toContain("当前系统没有可用的钥匙串");
    expect(host!.textContent).toContain("gnome-keyring");
  });

  test("离开登录页时清理全局提示，不残留到其他页面", async () => {
    await mountProvider(async () => ({ account: null, secureStorage: { state: "unavailable", reason: "access-unavailable", recovery: "restart" } }));
    expect(sonnerToast.getToasts()).toHaveLength(1);
    await act(async () => root!.unmount());
    root = null;
    await flushToasts();
    expect(sonnerToast.getToasts()).toHaveLength(0);
  });

  for (const secureStorage of [undefined, { state: "ready" }]) {
    test(`安全存储 ${secureStorage?.state ?? "Web 回退"} 不阻断登录`, async () => {
      await mountProvider(async () => ({ account: null, secureStorage }));
      expect(host!.querySelector(ACTIVE_TOAST)).toBeNull();
      expect(latest!.status).toBe("signed-out");
    });
  }
});

describe("统一 toast 操作按钮兼容性", () => {
  for (const mode of ["inline", "action", "cancel"]) {
    test(`${mode} 默认仍在点击后关闭`, async () => {
      await mountProvider(async () => ({ account: null }));
      let calls = 0;
      const action = { label: "继续", onClick: () => { calls += 1; } };
      const options = mode === "inline" ? { inlineAction: action }
        : mode === "action" ? { action } : { cancel: action };
      await act(async () => { toast.info("测试提示", { ...options, duration: Infinity }); });
      await flushToasts();
      const button = Array.from(host!.querySelectorAll("button")).find((item) => item.textContent === "继续");
      expect(button).toBeDefined();
      await act(async () => button!.click());
      await flushToasts();
      expect(calls).toBe(1);
      expect(sonnerToast.getToasts()).toHaveLength(0);
    });
  }

  test("不可关闭的操作卡支持禁用按钮与点击后保留，成功后由调用方关闭", async () => {
    await mountProvider(async () => ({ account: null }));
    let calls = 0;
    const show = (disabled: boolean) => toast.error("测试提示", {
      id: "toast-action-recovery-test",
      duration: Infinity,
      dismissible: false,
      action: { label: "重试", disabled, dismissOnClick: false, onClick: () => { calls += 1; } },
    });
    await act(async () => { show(true); });
    await flushToasts();
    expect(host!.querySelector('[aria-label="Close"]')).toBeNull();
    expect(host!.querySelector("button")?.disabled).toBe(true);
    await act(async () => host!.querySelector("button")!.click());
    expect(calls).toBe(0);
    await act(async () => { show(false); });
    await flushToasts();
    await act(async () => host!.querySelector("button")!.click());
    await flushToasts();
    expect(calls).toBe(1);
    expect(host!.querySelectorAll(ACTIVE_TOAST)).toHaveLength(1);
    await act(async () => { toast.dismiss("toast-action-recovery-test"); });
    await flushToasts();
    expect(sonnerToast.getToasts()).toHaveLength(0);
  });
});

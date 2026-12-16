/** @jsxImportSource react */
import { afterAll, afterEach, beforeAll, beforeEach, expect, test } from "bun:test";
import { Window } from "happy-dom";
import { act } from "react";
import type { Root } from "react-dom/client";
import { installWindowMock } from "@/test/helpers/mock-window";

const dom = new Window({ url: "http://localhost/" });
const descriptors = new Map<string, PropertyDescriptor | undefined>();
let restoreWindow: () => void;
let root: Root | undefined;
let createRoot: typeof import("react-dom/client").createRoot;
let SessionRecoveryBar: typeof import("./session-recovery-bar").SessionRecoveryBar;
let SessionInterruptedCard: typeof import("./session-recovery-bar").SessionInterruptedCard;
let useSessionRecoveryStore: typeof import("./session-recovery-store").useSessionRecoveryStore;
let sessionRecoveryKey: typeof import("./session-recovery-store").sessionRecoveryKey;

const workspaceId = "ws_recovery_card";
const sessionId = "ses_recovery_card";
const key = "ws_recovery_card:ses_recovery_card";

beforeAll(async () => {
  restoreWindow = installWindowMock(dom as unknown as Record<string, unknown>).restore;
  for (const [name, value] of Object.entries({
    document: dom.document,
    navigator: dom.navigator,
    HTMLElement: dom.HTMLElement,
    Element: dom.Element,
    Node: dom.Node,
    DocumentFragment: dom.DocumentFragment,
    MutationObserver: dom.MutationObserver,
    requestAnimationFrame: dom.requestAnimationFrame.bind(dom),
    cancelAnimationFrame: dom.cancelAnimationFrame.bind(dom),
    IS_REACT_ACT_ENVIRONMENT: true,
  })) {
    descriptors.set(name, Object.getOwnPropertyDescriptor(globalThis, name));
    Object.defineProperty(globalThis, name, { configurable: true, writable: true, value });
  }
  ({ createRoot } = await import("react-dom/client"));
  ({ SessionRecoveryBar, SessionInterruptedCard } = await import("./session-recovery-bar"));
  ({ useSessionRecoveryStore, sessionRecoveryKey } = await import("./session-recovery-store"));
  expect(sessionRecoveryKey(workspaceId, sessionId)).toBe(key);
});

afterEach(async () => {
  if (root) await act(async () => root?.unmount());
  root = undefined;
  dom.document.body.innerHTML = "";
});

afterAll(() => {
  restoreWindow();
  for (const [name, descriptor] of descriptors) {
    if (descriptor) Object.defineProperty(globalThis, name, descriptor);
    else Reflect.deleteProperty(globalThis, name);
  }
});

beforeEach(() => {
  useSessionRecoveryStore.setState({ records: {} });
});

function seed(overrides: Record<string, unknown>): void {
  useSessionRecoveryStore.setState({
    records: {
      [key]: {
        workspaceId,
        sessionId,
        messageId: "msg_1",
        source: "client-stream",
        phase: "waiting",
        failedAttempts: 0,
        nextAttempt: 1,
        nextRetryAt: Date.now() + 3_000,
        maxAttempts: 5,
        errorCategory: "offline",
        pauseReason: null,
        updatedAt: Date.now(),
        ...overrides,
      },
    },
  });
}

async function mount(node: React.ReactNode): Promise<HTMLElement> {
  const host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  await act(async () => root?.render(node));
  return host;
}

function recoveryBar() {
  return (
    <SessionRecoveryBar
      workspaceId={workspaceId}
      sessionId={sessionId}
      onRetry={() => undefined}
      onStop={() => Promise.resolve(true)}
      onEndRun={() => undefined}
      onTerminateTool={() => undefined}
    />
  );
}

test("执行已中断卡：与统一异常卡同一套几何", async () => {
  const host = await mount(<SessionInterruptedCard onContinue={() => undefined} continueDisabled={false} onEndRun={() => undefined} />);
  const markup = host.innerHTML;
  expect(markup).toContain("执行已中断");
  expect(markup).toContain("中断前的进度与产物已保留");
  expect(markup).toContain("继续执行");
  expect(markup).toContain("结束本次执行");
  expect(markup).toContain("rounded-[16px] bg-[var(--mw-surface)]");
  expect(markup).toContain("flex h-14 items-center gap-4 rounded-t-[15px] px-6");
  expect(markup).toContain("flex min-h-[54px] items-start gap-6 px-4 py-4");
  expect(markup).toContain("h-[26px] min-w-[76px]");
  expect(markup).toContain("ring-[color:var(--mw-failure-border)]");
  expect(markup).toContain("bg-[var(--mw-failure-header-bg)]");
  // 与统一异常卡同一枚高保 basic/error-circle（18px 描边圆 + 实心叹号）。
  expect(markup).toContain('width="18" height="18"');
  expect(markup).toContain("M8,1C11.865967,1,15,4.1340332");
  expect(markup).not.toContain("max-w-[630px]");
});

test("中断卡的继续执行只触发续发，运行中不可重复点击", async () => {
  const messages: string[] = [];
  let ended = 0;
  const onContinue = (text: string) => { messages.push(text); };
  const onEndRun = () => { ended += 1; };
  const host = await mount(<SessionInterruptedCard onContinue={onContinue} continueDisabled={false} onEndRun={onEndRun} />);
  const button = Array.from(host.querySelectorAll("button")).find((item) => item.textContent === "继续执行");
  expect(button).toBeDefined();
  await act(async () => button?.click());
  expect(messages).toEqual(["继续执行"]);
  expect(ended).toBe(0);
  await act(async () => root?.render(<SessionInterruptedCard onContinue={onContinue} continueDisabled={true} onEndRun={onEndRun} />));
  await act(async () => button?.click());
  expect(messages).toEqual(["继续执行"]);
});

test("等待重试：短标题 + 倒计时说明 + 统一按钮", async () => {
  seed({ phase: "waiting" });
  const host = await mount(recoveryBar());
  const text = host.textContent ?? "";
  expect(text).toContain("连接已中断");
  expect(text).toContain("秒后尝试第 1/5 次");
  expect(text).toContain("立即重试");
  expect(text).toContain("停止");
  expect(host.innerHTML).toContain("flex h-14 items-center gap-4 rounded-t-[15px] px-6");
  expect(host.innerHTML).toContain("h-[26px] min-w-[76px]");
  expect(host.innerHTML).toContain("bg-[var(--mw-failure-header-bg)]");
});

test("重试耗尽：失败标题 + 再次尝试/结束本次执行", async () => {
  seed({ phase: "fatal", errorCategory: "offline", failedAttempts: 5 });
  const host = await mount(recoveryBar());
  const text = host.textContent ?? "";
  expect(text).toContain("连接重试失败");
  expect(text).toContain("已尝试 5/5 次，仍未连接");
  expect(text).toContain("再次尝试");
  expect(text).toContain("结束本次执行");
});

test("权限暂停：暂停标题 + 结束本次执行出口", async () => {
  seed({ phase: "paused", pauseReason: "permission" });
  const host = await mount(recoveryBar());
  const text = host.textContent ?? "";
  expect(text).toContain("等待权限确认");
  expect(text).toContain("自动恢复已暂停");
  expect(text).toContain("结束本次执行");
  expect(text).not.toContain("立即重试");
});

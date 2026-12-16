/** @jsxImportSource react */
/**
 * 「首发失败浮层 + 全局一键上报弹窗」层级契约的真实渲染探针。
 *
 * 首发浮层是不透明的整屏 fixed 层（层级 `PROGRESS_OVERLAY_Z_INDEX`），首发失败后点
 * 「一键上报」打开的是全局宿主里的弹窗；弹窗必须 portal 到 body 且高于浮层，否则用户
 * 只会看到浮层、以为按钮没反应（20261102 缺陷）。
 *
 * 单独执行：cd apps/app && bun scripts/issue-feedback-layering.probe.tsx
 * 由 `scripts/issue-feedback-layering.test.ts` 拉起并断言输出。
 */
import { Window } from "happy-dom";

// happy-dom 的 DOM 类型与 DOM lib 不兼容（运行时节点是真实 DOM），边界处收窄一次。
const happyWindow = new Window();
Object.assign(globalThis, {
  window: happyWindow,
  document: happyWindow.document,
  navigator: happyWindow.navigator,
  HTMLElement: happyWindow.HTMLElement,
  Element: happyWindow.Element,
  Node: happyWindow.Node,
  MouseEvent: happyWindow.MouseEvent,
  requestAnimationFrame: happyWindow.requestAnimationFrame.bind(happyWindow),
  cancelAnimationFrame: happyWindow.cancelAnimationFrame.bind(happyWindow),
  IS_REACT_ACT_ENVIRONMENT: true,
});

// React 与被测组件都要在 DOM 全局就绪后再加载。
const { createRoot } = await import("react-dom/client");
const { act, createElement } = await import("react");
const { IssueFeedbackHost, openIssueFeedbackReport } = await import(
  "@/react-app/domains/settings/mobilework/components/issue-feedback-host"
);
const { ISSUE_FEEDBACK_Z_INDEX, PROGRESS_OVERLAY_Z_INDEX } = await import(
  "@/react-app/shell/overlay-layers"
);
const { t } = await import("@/i18n");

const doc = happyWindow.document as unknown as Document;
const host = doc.createElement("div");
doc.body.appendChild(host);
const container = host as unknown as HTMLElement;
const root = createRoot(container);

const progressOverlay = createElement("div", {
  "data-testid": "progress-overlay",
  style: { position: "fixed", inset: "0", zIndex: PROGRESS_OVERLAY_Z_INDEX },
});

await act(async () => {
  root.render(createElement("div", null, progressOverlay, createElement(IssueFeedbackHost)));
});
await act(async () => {
  openIssueFeedbackReport({ defaultContent: "验证用意见", session: null });
});

const dialog = doc.querySelector(
  `[role="dialog"][aria-label="${t("mw_settings.issue_feedback.title")}"]`,
);
const overlay = doc.querySelector('[data-testid="progress-overlay"]');
const backdrop = dialog?.parentElement ?? null;
if (!dialog || !overlay || !backdrop) {
  console.error(
    `渲染失败：弹窗=${dialog !== null}，浮层=${overlay !== null}，蒙层=${backdrop !== null}；` +
      `body=${doc.body.innerHTML.slice(0, 400)}`,
  );
  process.exit(1);
}

const dialogZIndex = Number((backdrop as HTMLElement).style.zIndex);
const overlayZIndex = Number((overlay as HTMLElement).style.zIndex);
const facts: Record<string, boolean> = {
  dialogOnBody: doc.body.contains(dialog),
  dialogOutsideRenderHost: !container.contains(dialog),
  dialogAboveProgressOverlay: dialogZIndex > overlayZIndex,
  dialogZIndexIsConstant: dialogZIndex === ISSUE_FEEDBACK_Z_INDEX,
};

await act(async () => {
  // happy-dom 的事件类型与 DOM lib 不兼容，边界处收窄一次。
  backdrop.dispatchEvent(new happyWindow.MouseEvent("click", { bubbles: true }) as unknown as Event);
});
facts.dialogGoneOnBackdropClick = doc.querySelector('[role="dialog"]') === null;

console.log(JSON.stringify(facts));

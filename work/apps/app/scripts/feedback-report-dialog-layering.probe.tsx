/** @jsxImportSource react */
/**
 * 「一键上报弹窗 + 设置弹窗」层级契约的真实渲染探针（高保真 15:20909：一键上报整体盖在
 * 设置之上，不嵌在设置弹窗里）。把渲染结果打成一行 JSON 交给
 * `scripts/feedback-report-dialog-layering.test.ts` 断言。
 *
 * 为什么单独一个进程：`bun test` 全量跑时同一进程内共享模块注册表，本套件前面已有文件
 * 先行加载 Base UI；之后再建 happy-dom 环境，Base UI 的弹窗在本进程里不再挂载
 * （React 自身 portal / effect 正常，只有 Base UI 不渲染，单独跑本文件则正常）。
 * 层级与 data-nested-dialog-open 标记只有在干净进程里才能真渲染验证，所以放子进程跑。
 *
 * 单独执行：cd apps/app && bun scripts/feedback-report-dialog-layering.probe.tsx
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
  requestAnimationFrame: happyWindow.requestAnimationFrame.bind(happyWindow),
  cancelAnimationFrame: happyWindow.cancelAnimationFrame.bind(happyWindow),
  IS_REACT_ACT_ENVIRONMENT: true,
});

// React / Base UI / 被测组件都要在 DOM 全局就绪后再加载。
const { createRoot } = await import("react-dom/client");
const { act, createElement } = await import("react");
const { Dialog: DialogPrimitive } = await import("@base-ui/react/dialog");
const { Dialog, DialogOverlay, DialogPortal } = await import("@/components/ui/dialog");
const { t } = await import("@/i18n");
const { FeedbackReportDialog } =
  await import("@/react-app/domains/settings/mobilework/components/feedback-report-dialog");

const reportTitle = t("mw_settings.help.report_title");
const host = happyWindow.document.createElement("div");
happyWindow.document.body.appendChild(host);
const container = host as unknown as HTMLElement;
const doc = happyWindow.document as unknown as Document;

/** 取 Tailwind 层级声明（z-[60] / z-50），happy-dom 无布局引擎只能比类名里的数字。 */
function zIndexOf(element: Element): number {
  const match = /(?:^|\s)z-\[?(\d+)\]?/.exec(element.className);
  return match ? Number(match[1]) : 0;
}

/** 设置弹窗（层级与 mw-settings-route 一致：蒙层 + 弹窗都是 z-50）里挂一键上报弹窗。 */
function Harness(props: { reportOpen: boolean }) {
  return createElement(
    Dialog,
    { open: true, onOpenChange: () => undefined },
    createElement(
      DialogPortal,
      null,
      createElement(DialogOverlay, { className: "z-50", "data-testid": "settings-overlay" }),
      createElement(
        DialogPrimitive.Popup,
        { "data-testid": "settings-popup", className: "z-50" },
        createElement("span", null, "设置内容"),
        createElement(FeedbackReportDialog, { open: props.reportOpen, onClose: () => undefined }),
      ),
    ),
  );
}

const root = createRoot(container);
await act(async () => {
  root.render(createElement(Harness, { reportOpen: true }));
});

const settingsPopup = doc.querySelector('[data-testid="settings-popup"]');
const reportPopup = doc.querySelector(`[aria-label="${reportTitle}"]`);
const reportOverlay = doc.querySelectorAll('[data-slot="dialog-overlay"]')[1];
if (!settingsPopup || !reportPopup || !reportOverlay) {
  console.error(
    `渲染失败：设置弹窗=${settingsPopup !== null}，一键上报弹窗=${reportPopup !== null}，` +
      `一键上报蒙层=${reportOverlay !== undefined}；body=${doc.body.innerHTML.slice(0, 400)}`,
  );
  process.exit(1);
}

const facts: Record<string, boolean> = {
  reportPopupOnBody: doc.body.contains(reportPopup),
  reportPopupInsideSettingsPopup: settingsPopup.contains(reportPopup),
  reportPopupInsideRenderHost: container.contains(reportPopup),
  reportPopupWidth620: reportPopup.className.includes("w-[620px]"),
  reportLayerAboveSettings: zIndexOf(reportOverlay) > zIndexOf(settingsPopup),
  reportOverlayIsFullWindow: /(^|\s)inset-0(\s|$)/.test(reportOverlay.className),
  reportOverlayDims30: reportOverlay.className.includes("bg-black/30"),
  settingsPopupHasNestedMarker: settingsPopup.hasAttribute("data-nested-dialog-open"),
};

await act(async () => {
  root.render(createElement(Harness, { reportOpen: false }));
});
facts.nestedMarkerClearedOnClose = !settingsPopup.hasAttribute("data-nested-dialog-open");
facts.reportPopupGoneOnClose = doc.querySelector(`[aria-label="${reportTitle}"]`) === null;

console.log(JSON.stringify(facts));

// 一键上报弹窗的层级契约（高保真 15:20909：一键上报整体盖在设置之上，不是嵌在设置弹窗里）。
//
// 真渲染放子进程做（scripts/feedback-report-dialog-layering.probe.tsx）：bun test 全量跑时
// 同一进程共享模块注册表，本套件前面已有文件先行加载 Base UI，之后再建 happy-dom 环境时
// Base UI 的弹窗在本进程里不再挂载（React 自身 portal / effect 正常，只有 Base UI 不渲染；
// 单独跑探针文件则正常）。层级、蒙层与 data-nested-dialog-open 标记只有在干净进程里才能
// 真渲染验证，所以本用例只负责拉起探针、断言它输出的事实。
import { describe, expect, test } from "bun:test";
import { resolve } from "node:path";

const probePath = resolve(import.meta.dir, "feedback-report-dialog-layering.probe.tsx");

describe("一键上报弹窗层级与设置内容区滚动锁", () => {
  test("弹窗与蒙层 portal 到 body、压住设置弹窗，且设置弹窗带上嵌套标记", async () => {
    const proc = Bun.spawn([process.execPath, probePath], { stdout: "pipe", stderr: "pipe" });
    const [stdout, stderr, exitCode] = await Promise.all([
      new Response(proc.stdout).text(),
      new Response(proc.stderr).text(),
      proc.exited,
    ]);
    expect(exitCode, `层级探针失败：${stderr.trim() || stdout.trim()}`).toBe(0);
    const facts = JSON.parse(stdout.trim().split("\n").at(-1) ?? "{}") as Record<string, boolean>;

    // ① 层级：弹窗落在 body 上，不在设置弹窗节点内、也不在渲染宿主内。内联渲染会被设置
    //    弹窗的 transform 收进设置盒子里，并随设置内容区一起滚——这正是本次修的两个问题。
    expect(facts.reportPopupOnBody).toBe(true);
    expect(facts.reportPopupInsideSettingsPopup).toBe(false);
    expect(facts.reportPopupInsideRenderHost).toBe(false);
    // 蒙层必须真的渲染出来并铺满窗口：Base UI 对嵌套弹窗默认省掉它自己的蒙层，
    // 少一个 forceRender 就会出现「一键上报打开后设置页与背后应用没有任何遮蔽」。
    expect(facts.reportOverlayIsFullWindow).toBe(true);
    expect(facts.reportOverlayDims30).toBe(true);
    // 蒙层与弹窗都要压在设置弹窗之上。
    expect(facts.reportLayerAboveSettings).toBe(true);

    // ② 嵌套登记：父弹窗带 data-nested-dialog-open —— 设置内容区滚动锁
    //    （index.css 的 .mw-settings-pane-scroll）读这个属性；关闭后必须清掉。
    expect(facts.settingsPopupHasNestedMarker).toBe(true);
    expect(facts.nestedMarkerClearedOnClose).toBe(true);
    expect(facts.reportPopupGoneOnClose).toBe(true);

    // 高保真 15:20933「对话框-一键上报」宽 620（此前 576）。
    expect(facts.reportPopupWidth620).toBe(true);
  });
});

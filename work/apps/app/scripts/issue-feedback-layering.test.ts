// 「首发失败浮层 + 全局一键上报弹窗」的层级契约（20261102：点了「一键上报」看不到弹窗）。
//
// 真渲染放子进程做（scripts/issue-feedback-layering.probe.tsx）：bun test 全量跑时同一进程
// 共享模块注册表，happy-dom 环境与 React 的加载顺序会互相影响；层级与 portal 归属只有在
// 干净进程里才能真渲染验证。本用例只负责拉起探针、断言它输出的事实。
import { describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { resolve } from "node:path";

const probePath = resolve(import.meta.dir, "issue-feedback-layering.probe.tsx");

describe("首发失败浮层上的上报弹窗层级", () => {
  test("弹窗 portal 到 body，且层级高于不透明首发浮层；点蒙层只关弹窗", () => {
    const result = spawnSync(process.execPath, [probePath], { encoding: "utf8" });
    expect(result.status, `层级探针失败：${result.stderr.trim() || result.stdout.trim()}`).toBe(0);
    const facts = JSON.parse(result.stdout.trim().split("\n").at(-1) ?? "{}") as Record<string, boolean>;

    expect(facts.dialogOnBody).toBe(true);
    expect(facts.dialogOutsideRenderHost).toBe(true);
    // 核心不变量：弹窗必须压在不透明的首发浮层之上，否则点了像没反应。
    expect(facts.dialogAboveProgressOverlay).toBe(true);
    expect(facts.dialogZIndexIsConstant).toBe(true);
    expect(facts.dialogGoneOnBackdropClick).toBe(true);
  });
});

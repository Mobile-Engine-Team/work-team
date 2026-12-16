import { describe, expect, test } from "bun:test";

import {
  COMPOSER_TOOLBAR_COLLAPSE_ORDER,
  COMPOSER_TOOLBAR_COMPACT_THRESHOLD_PX,
  COMPOSER_TOOLBAR_RESTORE_HYSTERESIS_PX,
  resolveComposerToolbarCollapsedKeys,
  resolveComposerToolbarCompactState,
  type ComposerToolbarItemWidth,
} from "./composer-toolbar-collapse";

const item = (
  key: ComposerToolbarItemWidth["key"],
  expandedWidth: number,
  collapsedWidth: number,
): ComposerToolbarItemWidth => ({ key, expandedWidth, collapsedWidth });

describe("COMPOSER_TOOLBAR_COLLAPSE_ORDER", () => {
  test("折叠顺序为 behavior → permission → knowledge → tool → expert → skill → mode", () => {
    expect(COMPOSER_TOOLBAR_COLLAPSE_ORDER).toEqual([
      "behavior",
      "permission",
      "knowledge",
      "tool",
      "expert",
      "skill",
      "mode",
    ]);
  });
});

describe("resolveComposerToolbarCollapsedKeys", () => {
  test("宽度充足时不折叠任何项", () => {
    expect(resolveComposerToolbarCollapsedKeys({
      availableWidth: 400,
      fixedWidth: 50,
      itemWidths: [item("behavior", 100, 40), item("permission", 100, 40), item("mode", 100, 40)],
    })).toEqual([]);
  });

  test("宽度不足时按折叠顺序逐项收起", () => {
    expect(resolveComposerToolbarCollapsedKeys({
      availableWidth: 250,
      fixedWidth: 50,
      itemWidths: [item("behavior", 100, 40), item("permission", 100, 40), item("mode", 100, 40)],
    })).toEqual(["behavior", "permission"]);
  });

  test("itemWidths 缺少的折叠键会被跳过", () => {
    // 仅 behavior / mode 参与计算：250 > 190 时只收起 behavior（190 ≤ 190 停止）。
    expect(resolveComposerToolbarCollapsedKeys({
      availableWidth: 190,
      fixedWidth: 50,
      itemWidths: [item("behavior", 100, 40), item("mode", 100, 40)],
    })).toEqual(["behavior"]);
  });

  test("基于当前折叠状态计算，宽度未恢复到阈值以上时保持折叠（迟滞）", () => {
    expect(resolveComposerToolbarCollapsedKeys({
      availableWidth: 295,
      fixedWidth: 50,
      itemWidths: [item("behavior", 100, 40), item("permission", 100, 40), item("mode", 100, 40)],
      currentCollapsedKeys: ["behavior"],
    })).toEqual(["behavior"]);
  });

  test("宽度足够恢复时按迟滞窗口展开", () => {
    expect(resolveComposerToolbarCollapsedKeys({
      availableWidth: 400,
      fixedWidth: 50,
      itemWidths: [item("behavior", 100, 40), item("permission", 100, 40), item("mode", 100, 40)],
      currentCollapsedKeys: ["behavior"],
    })).toEqual([]);
  });

  test("负的 restoreHysteresis 被钳制为 0", () => {
    // 恢复 behavior 后总宽为 50 + 100*3 = 350；迟滞钳制为 0 时 350px 即可恢复。
    expect(resolveComposerToolbarCollapsedKeys({
      availableWidth: 350,
      fixedWidth: 50,
      itemWidths: [item("behavior", 100, 40), item("permission", 100, 40), item("mode", 100, 40)],
      currentCollapsedKeys: ["behavior"],
      restoreHysteresis: -1,
    })).toEqual([]);
    // 默认迟滞为 COMPOSER_TOOLBAR_RESTORE_HYSTERESIS_PX，350px 不足以恢复。
    expect(COMPOSER_TOOLBAR_RESTORE_HYSTERESIS_PX).toBeGreaterThan(0);
    expect(resolveComposerToolbarCollapsedKeys({
      availableWidth: 350,
      fixedWidth: 50,
      itemWidths: [item("behavior", 100, 40), item("permission", 100, 40), item("mode", 100, 40)],
      currentCollapsedKeys: ["behavior"],
    })).toEqual(["behavior"]);
  });
});

describe("resolveComposerToolbarCompactState", () => {
  const itemWidths = [
    item("permission", 100, 32),
    item("knowledge", 100, 32),
    item("tool", 100, 32),
    item("expert", 140, 32),
    item("skill", 100, 32),
    item("mode", 100, 32),
  ];

  test("窄于紧凑阈值时全部收成图标，并保持折叠顺序", () => {
    expect(resolveComposerToolbarCompactState({
      availableWidth: COMPOSER_TOOLBAR_COMPACT_THRESHOLD_PX - 1,
      fixedWidth: 80,
      itemWidths,
    })).toEqual({
      compact: true,
      collapsedKeys: ["permission", "knowledge", "tool", "expert", "skill", "mode"],
    });
  });

  test("达到紧凑阈值后按逐项折叠，不再强制全图标", () => {
    expect(resolveComposerToolbarCompactState({
      availableWidth: 800,
      fixedWidth: 80,
      itemWidths,
    })).toEqual({
      compact: false,
      collapsedKeys: [],
    });
  });
});

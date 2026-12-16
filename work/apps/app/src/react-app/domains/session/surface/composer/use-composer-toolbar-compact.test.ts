import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve as resolvePath } from "node:path";

import {
  COMPOSER_TOOLBAR_COLLAPSE_ORDER,
  resolveComposerToolbarCollapsedKeys,
  type ComposerToolbarCollapseKey,
  type ComposerToolbarItemWidth,
} from "./composer-toolbar-collapse";
import { shouldApplyComposerToolbarMeasure } from "./use-composer-toolbar-compact";

const FIXED_WIDTH = 40;
const EXPANDED_WIDTH = 60;
const COLLAPSED_WIDTH = 28;
const ITEM_COUNT = COMPOSER_TOOLBAR_COLLAPSE_ORDER.length;

function widths(keys: readonly ComposerToolbarCollapseKey[] = COMPOSER_TOOLBAR_COLLAPSE_ORDER) {
  return keys.map<ComposerToolbarItemWidth>((key) => ({
    key,
    expandedWidth: EXPANDED_WIDTH,
    collapsedWidth: COLLAPSED_WIDTH,
  }));
}

function resolve(
  availableWidth: number,
  currentCollapsedKeys: readonly ComposerToolbarCollapseKey[] = [],
  itemWidths = widths(),
) {
  return resolveComposerToolbarCollapsedKeys({
    availableWidth,
    fixedWidth: FIXED_WIDTH,
    itemWidths,
    currentCollapsedKeys,
  });
}

describe("shouldApplyComposerToolbarMeasure", () => {
  test("ignores detached or zero-width toolbars (hideInput unmount frames)", () => {
    expect(shouldApplyComposerToolbarMeasure(0, true)).toBe(false);
    expect(shouldApplyComposerToolbarMeasure(720, false)).toBe(false);
    expect(shouldApplyComposerToolbarMeasure(720, true)).toBe(true);
  });
});

describe("composer wires toolbar compact to hideInput", () => {
  test("passes active: !props.hideInput so permission panels reset compact state", () => {
    const source = readFileSync(resolvePath(import.meta.dir, "./composer.tsx"), "utf8");
    expect(source).toContain("useComposerToolbarCompact({");
    expect(source).toContain("active: !props.hideInput");
  });
});

describe("resolveComposerToolbarCollapsedKeys", () => {
  test("keeps every label at wide widths", () => {
    expect(resolve(FIXED_WIDTH + EXPANDED_WIDTH * ITEM_COUNT)).toEqual([]);
  });

  test("collapses labels progressively in the required order", () => {
    const expandedTotal = FIXED_WIDTH + EXPANDED_WIDTH * ITEM_COUNT;
    const savedPerCollapse = EXPANDED_WIDTH - COLLAPSED_WIDTH;

    for (let count = 1; count <= COMPOSER_TOOLBAR_COLLAPSE_ORDER.length; count += 1) {
      expect(resolve(expandedTotal - savedPerCollapse * count)).toEqual(
        COMPOSER_TOOLBAR_COLLAPSE_ORDER.slice(0, count),
      );
    }
  });

  test("restores in reverse order only after the 4px margin fits", () => {
    const allCollapsed = [...COMPOSER_TOOLBAR_COLLAPSE_ORDER];
    const collapsedTotal = FIXED_WIDTH + COLLAPSED_WIDTH * ITEM_COUNT;
    const restoredItemWidth = EXPANDED_WIDTH - COLLAPSED_WIDTH;
    const firstRestoreWidth = collapsedTotal + restoredItemWidth + 4;

    expect(resolve(firstRestoreWidth - 1, allCollapsed)).toEqual(allCollapsed);
    for (let restoredCount = 1; restoredCount <= allCollapsed.length; restoredCount += 1) {
      expect(resolve(collapsedTotal + restoredItemWidth * restoredCount + 4, allCollapsed)).toEqual(
        COMPOSER_TOOLBAR_COLLAPSE_ORDER.slice(0, -restoredCount),
      );
    }
  });

  test("is stable throughout the 4px restore band", () => {
    const behaviorOnly = widths(["behavior"]);
    const expandedTotal = FIXED_WIDTH + EXPANDED_WIDTH;
    const collapsed = resolve(expandedTotal - 1, [], behaviorOnly);

    expect(collapsed).toEqual(["behavior"]);
    for (let availableWidth = expandedTotal; availableWidth < expandedTotal + 4; availableWidth += 1) {
      const next = resolve(availableWidth, collapsed, behaviorOnly);
      expect(next).toEqual(collapsed);
      expect(resolve(availableWidth, next, behaviorOnly)).toEqual(next);
    }

    const restored = resolve(expandedTotal + 4, collapsed, behaviorOnly);
    expect(restored).toEqual([]);
    expect(resolve(expandedTotal + 4, restored, behaviorOnly)).toEqual(restored);
  });
});

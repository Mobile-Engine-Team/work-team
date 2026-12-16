export const COMPOSER_TOOLBAR_RESTORE_HYSTERESIS_PX = 4;

/** 低于该宽度：工具栏进入紧凑态，左侧能力项与右侧模型一律只显示图标。 */
export const COMPOSER_TOOLBAR_COMPACT_THRESHOLD_PX = 720;

/** 收成图标 + 下拉箭头后的占位宽度（FEATURE：icon 16 + gap 4 + chevron 16 + px 8）。 */
export const COMPOSER_TOOLBAR_COLLAPSED_ITEM_WIDTH_PX = 44;

export const COMPOSER_TOOLBAR_COLLAPSE_ORDER = [
  "behavior",
  "permission",
  "knowledge",
  "tool",
  "expert",
  "skill",
  "mode",
] as const;

export type ComposerToolbarCollapseKey = (typeof COMPOSER_TOOLBAR_COLLAPSE_ORDER)[number];

export type ComposerToolbarItemWidth = {
  key: ComposerToolbarCollapseKey;
  expandedWidth: number;
  collapsedWidth: number;
};

export type ResolveComposerToolbarCollapsedKeysInput = {
  availableWidth: number;
  fixedWidth: number;
  itemWidths: readonly ComposerToolbarItemWidth[];
  currentCollapsedKeys?: readonly ComposerToolbarCollapseKey[];
  restoreHysteresis?: number;
};

export function resolveComposerToolbarCollapsedKeys({
  availableWidth,
  fixedWidth,
  itemWidths,
  currentCollapsedKeys = [],
  restoreHysteresis = COMPOSER_TOOLBAR_RESTORE_HYSTERESIS_PX,
}: ResolveComposerToolbarCollapsedKeysInput): ComposerToolbarCollapseKey[] {
  const widthsByKey = new Map(itemWidths.map((item) => [item.key, item]));
  const items = COMPOSER_TOOLBAR_COLLAPSE_ORDER.flatMap((key) => {
    const item = widthsByKey.get(key);
    return item ? [item] : [];
  });
  const current = new Set(currentCollapsedKeys);
  const lastCollapsedIndex = items.reduce(
    (lastIndex, item, index) => (current.has(item.key) ? index : lastIndex),
    -1,
  );
  let collapsedCount = lastCollapsedIndex + 1;
  let usedWidth = fixedWidth + items.reduce((total, item, index) => {
    const width = index < collapsedCount ? item.collapsedWidth : item.expandedWidth;
    return total + Math.max(0, width);
  }, 0);

  while (usedWidth > availableWidth && collapsedCount < items.length) {
    const item = items[collapsedCount];
    usedWidth -= Math.max(0, item.expandedWidth - item.collapsedWidth);
    collapsedCount += 1;
  }

  const hysteresis = Math.max(0, restoreHysteresis);
  while (collapsedCount > 0) {
    const item = items[collapsedCount - 1];
    const expandedDelta = Math.max(0, item.expandedWidth - item.collapsedWidth);
    if (usedWidth + expandedDelta + hysteresis > availableWidth) break;
    usedWidth += expandedDelta;
    collapsedCount -= 1;
  }

  return items.slice(0, collapsedCount).map((item) => item.key);
}

function presentCollapseKeys(
  itemWidths: readonly ComposerToolbarItemWidth[],
): ComposerToolbarCollapseKey[] {
  const present = new Set(itemWidths.map((item) => item.key));
  return COMPOSER_TOOLBAR_COLLAPSE_ORDER.filter((key) => present.has(key));
}

/**
 * 工具栏呈现：窄于紧凑阈值时全部收成图标；更宽时再按顺序逐项折叠文案。
 */
export function resolveComposerToolbarCompactState(
  input: ResolveComposerToolbarCollapsedKeysInput & {
    compactThreshold?: number;
  },
): { compact: boolean; collapsedKeys: ComposerToolbarCollapseKey[] } {
  const compact =
    input.availableWidth < (input.compactThreshold ?? COMPOSER_TOOLBAR_COMPACT_THRESHOLD_PX);
  if (compact) {
    return {
      compact: true,
      collapsedKeys: presentCollapseKeys(input.itemWidths),
    };
  }
  return {
    compact: false,
    collapsedKeys: resolveComposerToolbarCollapsedKeys(input),
  };
}

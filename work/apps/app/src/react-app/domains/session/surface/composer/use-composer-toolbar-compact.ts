import { useEffect, useMemo, useRef, useState } from "react";
import {
  COMPOSER_TOOLBAR_COLLAPSE_ORDER,
  COMPOSER_TOOLBAR_COLLAPSED_ITEM_WIDTH_PX,
  COMPOSER_TOOLBAR_COMPACT_THRESHOLD_PX,
  resolveComposerToolbarCompactState,
  type ComposerToolbarCollapseKey,
  type ComposerToolbarItemWidth,
} from "./composer-toolbar-collapse";

function isCollapseKey(value: string | null): value is ComposerToolbarCollapseKey {
  return COMPOSER_TOOLBAR_COLLAPSE_ORDER.includes(value as ComposerToolbarCollapseKey);
}

function readGap(element: Element | null) {
  if (!element) return 0;
  const styles = window.getComputedStyle(element);
  const gap = Number.parseFloat(styles.columnGap || styles.gap);
  return Number.isFinite(gap) ? gap : 0;
}

function sameKeys(
  left: readonly ComposerToolbarCollapseKey[],
  right: readonly ComposerToolbarCollapseKey[],
) {
  return left.length === right.length && left.every((key, index) => key === right[index]);
}

/**
 * 权限/提问面板会 `hideInput` 卸掉工具栏 DOM。卸载帧上 ResizeObserver 常报
 * clientWidth=0；若据此写入 compact，重新挂载后会卡住图标态并挤坏右侧文案。
 */
export function shouldApplyComposerToolbarMeasure(
  toolbarWidth: number,
  isConnected: boolean,
): boolean {
  return isConnected && toolbarWidth >= 1;
}

export type UseComposerToolbarCompactOptions = {
  threshold?: number;
  /** false 时不观测、并复位紧凑态（对应 composer hideInput）。 */
  active?: boolean;
};

/**
 * Observes the existing toolbar triggers. Picker components stay mounted once;
 * only their compact presentation prop changes as available width changes.
 */
export function useComposerToolbarCompact(
  thresholdOrOptions: number | UseComposerToolbarCompactOptions = COMPOSER_TOOLBAR_COMPACT_THRESHOLD_PX,
) {
  const options = typeof thresholdOrOptions === "number"
    ? { threshold: thresholdOrOptions, active: true }
    : thresholdOrOptions;
  const threshold = options.threshold ?? COMPOSER_TOOLBAR_COMPACT_THRESHOLD_PX;
  const active = options.active ?? true;

  const ref = useRef<HTMLDivElement>(null);
  const expandedWidthsRef = useRef(new Map<ComposerToolbarCollapseKey, number>());
  const collapsedKeysRef = useRef<ComposerToolbarCollapseKey[]>([]);
  const [compact, setCompact] = useState(false);
  const [collapsedKeyList, setCollapsedKeyList] = useState<ComposerToolbarCollapseKey[]>([]);

  useEffect(() => {
    if (!active) {
      expandedWidthsRef.current.clear();
      collapsedKeysRef.current = [];
      setCompact(false);
      setCollapsedKeyList([]);
      return;
    }

    const toolbar = ref.current;
    if (!toolbar) return;

    let frame = 0;
    let disposed = false;

    const update = () => {
      if (disposed) return;
      if (!shouldApplyComposerToolbarMeasure(toolbar.clientWidth, toolbar.isConnected)) return;

      const toolbarWidth = toolbar.clientWidth;

      const itemElements = new Map<ComposerToolbarCollapseKey, HTMLElement>();
      toolbar.querySelectorAll<HTMLElement>("[data-composer-toolbar-item]").forEach((element) => {
        const key = element.getAttribute("data-composer-toolbar-item");
        if (isCollapseKey(key)) itemElements.set(key, element);
      });

      const itemWidths: ComposerToolbarItemWidth[] = [];
      for (const key of COMPOSER_TOOLBAR_COLLAPSE_ORDER) {
        const element = itemElements.get(key);
        if (!element) {
          expandedWidthsRef.current.delete(key);
          continue;
        }

        const renderedWidth = Math.ceil(element.getBoundingClientRect().width);
        if (renderedWidth <= 0) continue;
        const renderedCollapsed = element.getAttribute("data-composer-toolbar-collapsed") === "true";
        if (!renderedCollapsed) expandedWidthsRef.current.set(key, renderedWidth);

        itemWidths.push({
          key,
          expandedWidth: expandedWidthsRef.current.get(key) ?? renderedWidth,
          collapsedWidth: COMPOSER_TOOLBAR_COLLAPSED_ITEM_WIDTH_PX,
        });
      }

      const itemsContainer = toolbar.querySelector<HTMLElement>("[data-composer-toolbar-items]");
      const actions = toolbar.querySelector<HTMLElement>("[data-composer-toolbar-actions]");
      const leading = toolbar.querySelector<HTMLElement>("[data-composer-toolbar-leading]");
      const leadingWidth = leading ? Math.ceil(leading.getBoundingClientRect().width) : 0;
      const slotCount = itemWidths.length + (leadingWidth > 0 ? 1 : 0);
      const itemGapWidth = readGap(itemsContainer) * Math.max(0, slotCount - 1);
      const actionsWidth = actions ? Math.ceil(actions.getBoundingClientRect().width) : 0;
      const outerGapWidth = slotCount && actionsWidth ? readGap(toolbar) : 0;
      const fixedWidth = itemGapWidth + actionsWidth + outerGapWidth + leadingWidth;
      const next = resolveComposerToolbarCompactState({
        availableWidth: toolbarWidth,
        fixedWidth,
        itemWidths,
        currentCollapsedKeys: collapsedKeysRef.current,
        compactThreshold: threshold,
      });

      setCompact((current) => (current === next.compact ? current : next.compact));
      if (!sameKeys(collapsedKeysRef.current, next.collapsedKeys)) {
        collapsedKeysRef.current = next.collapsedKeys;
        setCollapsedKeyList(next.collapsedKeys);
      }
    };

    const scheduleUpdate = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(update);
    };

    const resizeObserver = new ResizeObserver(scheduleUpdate);
    const observeCurrentElements = () => {
      resizeObserver.disconnect();
      resizeObserver.observe(toolbar);
      toolbar
        .querySelectorAll<HTMLElement>(
          "[data-composer-toolbar-item], [data-composer-toolbar-items], [data-composer-toolbar-actions], [data-composer-toolbar-leading]",
        )
        .forEach((element) => resizeObserver.observe(element));
    };
    observeCurrentElements();

    const mutationObserver = new MutationObserver(() => {
      observeCurrentElements();
      scheduleUpdate();
    });
    mutationObserver.observe(toolbar, { childList: true, subtree: true });

    const fonts = document.fonts;
    const handleFontsLoaded = () => scheduleUpdate();
    fonts?.addEventListener("loadingdone", handleFontsLoaded);
    void fonts?.ready.then(handleFontsLoaded);

    scheduleUpdate();
    return () => {
      disposed = true;
      cancelAnimationFrame(frame);
      resizeObserver.disconnect();
      mutationObserver.disconnect();
      fonts?.removeEventListener("loadingdone", handleFontsLoaded);
    };
  }, [threshold, active]);

  const collapsedKeys = useMemo(
    () => new Set<ComposerToolbarCollapseKey>(collapsedKeyList),
    [collapsedKeyList],
  );

  return { ref, compact, collapsedKeys };
}

export const DEFAULT_MAIN_WINDOW_SIZE = Object.freeze({
  width: 1180,
  height: 820,
});

export const INITIAL_WINDOW_MARGIN = 16;
const MINIMUM_STORED_WINDOW_SIZE = Object.freeze({ width: 400, height: 300 });
const MINIMUM_VISIBLE_EDGE = 64;

function finiteNumber(value) {
  return typeof value === "number" && Number.isFinite(value);
}

function normalizeRectangle(value, minimumSize = { width: 1, height: 1 }) {
  if (
    !value ||
    !finiteNumber(value.x) ||
    !finiteNumber(value.y) ||
    !finiteNumber(value.width) ||
    !finiteNumber(value.height) ||
    value.width < minimumSize.width ||
    value.height < minimumSize.height
  ) {
    return null;
  }

  return {
    x: Math.round(value.x),
    y: Math.round(value.y),
    width: Math.round(value.width),
    height: Math.round(value.height),
  };
}

export function normalizeMainWindowState(value) {
  const bounds = normalizeRectangle(value?.bounds, MINIMUM_STORED_WINDOW_SIZE);
  if (!bounds) return null;
  return { bounds, maximized: value?.maximized === true };
}

function intersectionSize(first, second) {
  return {
    width: Math.max(
      0,
      Math.min(first.x + first.width, second.x + second.width) - Math.max(first.x, second.x),
    ),
    height: Math.max(
      0,
      Math.min(first.y + first.height, second.y + second.height) - Math.max(first.y, second.y),
    ),
  };
}

function fitBoundsToWorkArea(bounds, workArea, { center, margin }) {
  const horizontalMargin = Math.min(
    Math.max(0, margin),
    Math.max(0, Math.floor((workArea.width - 1) / 2)),
  );
  const verticalMargin = Math.min(
    Math.max(0, margin),
    Math.max(0, Math.floor((workArea.height - 1) / 2)),
  );
  const availableWidth = Math.max(1, workArea.width - horizontalMargin * 2);
  const availableHeight = Math.max(1, workArea.height - verticalMargin * 2);
  const width = Math.min(bounds.width, availableWidth);
  const height = Math.min(bounds.height, availableHeight);
  const minimumX = workArea.x + horizontalMargin;
  const minimumY = workArea.y + verticalMargin;
  const maximumX = minimumX + availableWidth - width;
  const maximumY = minimumY + availableHeight - height;

  return {
    x: center
      ? minimumX + Math.floor((availableWidth - width) / 2)
      : Math.min(Math.max(bounds.x, minimumX), maximumX),
    y: center
      ? minimumY + Math.floor((availableHeight - height) / 2)
      : Math.min(Math.max(bounds.y, minimumY), maximumY),
    width,
    height,
  };
}

function normalizedWorkAreas(displays) {
  return (Array.isArray(displays) ? displays : [])
    .map((display) => normalizeRectangle(display?.workArea))
    .filter(Boolean);
}

function matchingVisibleWorkArea(bounds, workAreas) {
  let best = null;
  let bestArea = 0;
  for (const workArea of workAreas) {
    const intersection = intersectionSize(bounds, workArea);
    if (intersection.width < MINIMUM_VISIBLE_EDGE || intersection.height < MINIMUM_VISIBLE_EDGE) {
      continue;
    }
    const area = intersection.width * intersection.height;
    if (area > bestArea) {
      best = workArea;
      bestArea = area;
    }
  }
  return best;
}

export function resolveInitialMainWindowState({
  persistedState = null,
  displays = [],
  primaryDisplay = null,
  defaultSize = DEFAULT_MAIN_WINDOW_SIZE,
  margin = INITIAL_WINDOW_MARGIN,
}) {
  const workAreas = normalizedWorkAreas(displays);
  const primaryWorkArea = normalizeRectangle(primaryDisplay?.workArea) ?? workAreas[0] ?? null;
  const normalizedState = normalizeMainWindowState(persistedState);

  if (!primaryWorkArea) {
    return {
      bounds: {
        x: normalizedState?.bounds.x ?? 0,
        y: normalizedState?.bounds.y ?? 0,
        width: normalizedState?.bounds.width ?? defaultSize.width,
        height: normalizedState?.bounds.height ?? defaultSize.height,
      },
      maximized: normalizedState?.maximized ?? false,
    };
  }

  if (normalizedState) {
    const visibleWorkArea = matchingVisibleWorkArea(normalizedState.bounds, workAreas);
    return {
      bounds: fitBoundsToWorkArea(
        normalizedState.bounds,
        visibleWorkArea ?? primaryWorkArea,
        {
          center: !visibleWorkArea,
          margin: visibleWorkArea ? 0 : margin,
        },
      ),
      maximized: normalizedState.maximized,
    };
  }

  return {
    bounds: fitBoundsToWorkArea(
      { x: primaryWorkArea.x, y: primaryWorkArea.y, ...defaultSize },
      primaryWorkArea,
      { center: true, margin },
    ),
    maximized: false,
  };
}

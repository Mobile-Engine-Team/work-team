import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  DEFAULT_MAIN_WINDOW_SIZE,
  normalizeMainWindowState,
  resolveInitialMainWindowState,
} from "./window-state.mjs";

const primaryDisplay = { workArea: { x: 0, y: 0, width: 1920, height: 1040 } };

describe("normalizeMainWindowState", () => {
  it("normalizes valid bounds and the maximized flag", () => {
    assert.deepEqual(
      normalizeMainWindowState({
        bounds: { x: 10.4, y: 20.6, width: 900.2, height: 700.8 },
        maximized: true,
      }),
      {
        bounds: { x: 10, y: 21, width: 900, height: 701 },
        maximized: true,
      },
    );
  });

  it("rejects corrupt or unusably small stored bounds", () => {
    assert.equal(normalizeMainWindowState(null), null);
    assert.equal(normalizeMainWindowState({ bounds: { x: 0, y: 0, width: 399, height: 300 } }), null);
    assert.equal(normalizeMainWindowState({ bounds: { x: 0, y: 0, width: 800, height: NaN } }), null);
  });
});

describe("resolveInitialMainWindowState", () => {
  it("centers the default outer window inside the primary work area", () => {
    assert.deepEqual(
      resolveInitialMainWindowState({ displays: [primaryDisplay], primaryDisplay }),
      {
        bounds: { x: 370, y: 110, ...DEFAULT_MAIN_WINDOW_SIZE },
        maximized: false,
      },
    );
  });

  it("shrinks and centers the default window on a smaller work area", () => {
    const display = { workArea: { x: 0, y: 0, width: 1024, height: 700 } };
    assert.deepEqual(
      resolveInitialMainWindowState({ displays: [display], primaryDisplay: display }),
      {
        bounds: { x: 16, y: 16, width: 992, height: 668 },
        maximized: false,
      },
    );
  });

  it("restores visible normal bounds on a negative-coordinate display", () => {
    const secondaryDisplay = { workArea: { x: -1920, y: 0, width: 1920, height: 1040 } };
    const persistedState = {
      bounds: { x: -1500, y: 100, width: 900, height: 700 },
      maximized: true,
    };
    assert.deepEqual(
      resolveInitialMainWindowState({
        persistedState,
        displays: [primaryDisplay, secondaryDisplay],
        primaryDisplay,
      }),
      { bounds: persistedState.bounds, maximized: true },
    );
  });

  it("clamps partially off-screen bounds without changing their size", () => {
    assert.deepEqual(
      resolveInitialMainWindowState({
        persistedState: {
          bounds: { x: 1700, y: 900, width: 800, height: 600 },
          maximized: false,
        },
        displays: [primaryDisplay],
        primaryDisplay,
      }),
      {
        bounds: { x: 1120, y: 440, width: 800, height: 600 },
        maximized: false,
      },
    );
  });

  it("recenters fully off-screen saved bounds on the primary display", () => {
    assert.deepEqual(
      resolveInitialMainWindowState({
        persistedState: {
          bounds: { x: 4000, y: 3000, width: 800, height: 600 },
          maximized: false,
        },
        displays: [primaryDisplay],
        primaryDisplay,
      }),
      {
        bounds: { x: 560, y: 220, width: 800, height: 600 },
        maximized: false,
      },
    );
  });

  it("falls back to default bounds when persisted state is invalid", () => {
    assert.deepEqual(
      resolveInitialMainWindowState({
        persistedState: { bounds: { x: 0, y: 0, width: 0, height: 0 } },
        displays: [primaryDisplay],
        primaryDisplay,
      }),
      {
        bounds: { x: 370, y: 110, ...DEFAULT_MAIN_WINDOW_SIZE },
        maximized: false,
      },
    );
  });
});

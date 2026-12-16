import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  MINIMUM_RENDERER_CONTENT_SIZE,
  RIGHT_PANEL_OPEN_MINIMUM_CONTENT_WIDTH,
  SIDEBAR_DOCKED_RENDERER_CONTENT_WIDTH,
  SIDEBAR_WIDTH_PX,
  clampRendererContentSize,
  enforceMinimumRendererContentSize,
  ensureGuideSidebarOpenContentWidth,
  ensureRightPanelOpenContentWidth,
  ensureSidebarDockedContentWidth,
  minimumWindowSizeForContent,
  restoreRightPanelClosedContentWidth,
  setActiveMinimumContentWidth,
  setActiveMinimumContentHeight,
  setGuideAddsSidebarWidth,
  sidebarDockedRendererContentWidth,
} from "./window-content-size.mjs";

it("uses the MasterGo minimum content size after responsive sidebar collapse", () => {
  assert.deepEqual(MINIMUM_RENDERER_CONTENT_SIZE, {
    width: 860,
    height: 600,
  });
  assert.equal(SIDEBAR_DOCKED_RENDERER_CONTENT_WIDTH, 1118);
  assert.equal(SIDEBAR_WIDTH_PX, 258);
  assert.equal(RIGHT_PANEL_OPEN_MINIMUM_CONTENT_WIDTH, 930);
});

it("raises the content width floor to 930 while the right panel is open", () => {
  try {
    assert.equal(setActiveMinimumContentWidth(true), 930);
    assert.deepEqual(
      minimumWindowSizeForContent(
        { width: 1180, height: 820 },
        { width: 1164, height: 759 },
      ),
      [946, 661],
    );
    assert.deepEqual(clampRendererContentSize([860, 640]), [930, 640]);
  } finally {
    setActiveMinimumContentWidth(false);
  }
});

it("does not add left sidebar width to the floor so shrink-to-collapse can reach 1118", () => {
  try {
    // 左栏开着仍保持 860/930，窗口才能缩到 <1118 触发收起菜单。
    assert.equal(setActiveMinimumContentWidth({ rightPanelOpen: false, sidebarOpen: true }), 860);
    assert.equal(setActiveMinimumContentWidth({ rightPanelOpen: true, sidebarOpen: true }), 930);
    assert.deepEqual(clampRendererContentSize([860, 640]), [930, 640]);
  } finally {
    setActiveMinimumContentWidth(false);
  }
});

it("raises the content height floor while a guide step card needs more space", () => {
  try {
    assert.equal(setActiveMinimumContentHeight(780), 780);
    assert.deepEqual(
      minimumWindowSizeForContent(
        { width: 1180, height: 820 },
        { width: 1164, height: 759 },
      ),
      [876, 841],
    );
    assert.deepEqual(clampRendererContentSize([960, 600]), [960, 780]);
    assert.equal(setActiveMinimumContentHeight(null), 600);
    assert.deepEqual(clampRendererContentSize([960, 600]), [960, 600]);
  } finally {
    setActiveMinimumContentHeight(null);
  }
});

it("stacks sidebar width onto the content floor while the home guide is active", () => {
  try {
    assert.equal(setGuideAddsSidebarWidth(true), 1118);
    assert.deepEqual(clampRendererContentSize([860, 600]), [1118, 600]);
    assert.equal(setActiveMinimumContentWidth(true), 1188);
    assert.deepEqual(clampRendererContentSize([930, 600]), [1188, 600]);
    assert.equal(setGuideAddsSidebarWidth(false), 930);
    assert.equal(setActiveMinimumContentWidth(false), 860);
  } finally {
    setGuideAddsSidebarWidth(false);
    setActiveMinimumContentWidth(false);
  }
});

describe("minimumWindowSizeForContent", () => {
  it("adds the current frame and menu dimensions to the renderer minimum", () => {
    assert.deepEqual(
      minimumWindowSizeForContent(
        { width: 1180, height: 820 },
        { width: 1164, height: 759 },
      ),
      [876, 661],
    );
  });

  it("uses a new frame delta after menu or display metrics change", () => {
    assert.deepEqual(
      minimumWindowSizeForContent(
        { width: 1180, height: 840 },
        { width: 1164, height: 759 },
      ),
      [876, 681],
    );
  });

  it("does not let inconsistent native bounds reduce the content minimum", () => {
    assert.deepEqual(
      minimumWindowSizeForContent(
        { width: 790, height: 590 },
        { width: 800, height: 600 },
      ),
      [860, 600],
    );
  });
});

describe("clampRendererContentSize", () => {
  it("corrects each undersized axis without shrinking the other axis", () => {
    assert.deepEqual(clampRendererContentSize([799, 720]), [860, 720]);
    assert.deepEqual(clampRendererContentSize([960, 599]), [960, 600]);
    assert.deepEqual(clampRendererContentSize([799, 599]), [860, 600]);
    assert.deepEqual(clampRendererContentSize([960, 720]), [960, 720]);
    assert.deepEqual(clampRendererContentSize([1057, 648]), [1057, 648]);
  });
});

describe("enforceMinimumRendererContentSize", () => {
  it("updates the native minimum and corrects an existing smaller window", () => {
    const calls = [];
    const window = {
      isDestroyed: () => false,
      getBounds: () => ({ width: 790, height: 590 }),
      getContentBounds: () => ({ width: 774, height: 529 }),
      getContentSize: () => [774, 529],
      setMinimumSize: (...size) => calls.push(["minimum", ...size]),
      setContentSize: (...size) => calls.push(["content", ...size]),
    };

    assert.equal(enforceMinimumRendererContentSize(window), true);
    assert.deepEqual(calls, [
      ["minimum", 876, 661],
      ["content", 860, 600],
    ]);
  });

  it("does not resize content that already satisfies the minimum", () => {
    const calls = [];
    const window = {
      isDestroyed: () => false,
      getBounds: () => ({ width: 980, height: 760 }),
      getContentBounds: () => ({ width: 964, height: 699 }),
      getContentSize: () => [964, 699],
      setMinimumSize: (...size) => calls.push(["minimum", ...size]),
      setContentSize: (...size) => calls.push(["content", ...size]),
    };

    assert.equal(enforceMinimumRendererContentSize(window), false);
    assert.deepEqual(calls, [["minimum", 876, 661]]);
  });

  it("ignores a destroyed window", () => {
    const window = {
      isDestroyed: () => true,
      getBounds: () => assert.fail("destroyed window was inspected"),
    };

    assert.equal(enforceMinimumRendererContentSize(window), false);
  });

  it("does not inspect or resize minimized, maximized, or fullscreen windows", () => {
    for (const state of ["minimized", "maximized", "fullscreen"]) {
      const window = {
        isDestroyed: () => false,
        isMinimized: () => state === "minimized",
        isMaximized: () => state === "maximized",
        isFullScreen: () => state === "fullscreen",
        getBounds: () => assert.fail(`${state} window was inspected`),
      };
      assert.equal(enforceMinimumRendererContentSize(window), false);
    }
  });

  it("caps the native minimum and content correction to a smaller work area", () => {
    const calls = [];
    const window = {
      isDestroyed: () => false,
      getBounds: () => ({ width: 790, height: 590 }),
      getContentBounds: () => ({ width: 774, height: 529 }),
      getContentSize: () => [774, 529],
      setMinimumSize: (...size) => calls.push(["minimum", ...size]),
      setContentSize: (...size) => calls.push(["content", ...size]),
    };

    assert.equal(
      enforceMinimumRendererContentSize(window, { x: 0, y: 0, width: 800, height: 680 }),
      true,
    );
    assert.deepEqual(calls, [
      ["minimum", 800, 661],
      ["content", 784, 600],
    ]);
  });

  it("reserves the requested work-area margin when lowering the native minimum", () => {
    const calls = [];
    const window = {
      isDestroyed: () => false,
      getBounds: () => ({ width: 790, height: 590 }),
      getContentBounds: () => ({ width: 774, height: 529 }),
      getContentSize: () => [774, 529],
      setMinimumSize: (...size) => calls.push(["minimum", ...size]),
      setContentSize: (...size) => calls.push(["content", ...size]),
    };

    assert.equal(
      enforceMinimumRendererContentSize(
        window,
        { x: 0, y: 0, width: 800, height: 680 },
        16,
      ),
      true,
    );
    assert.deepEqual(calls, [
      ["minimum", 768, 648],
      ["content", 774, 587],
    ]);
  });
});

describe("sidebarDockedRendererContentWidth", () => {
  it("converts the CSS layout threshold to Electron DIP using page zoom", () => {
    assert.equal(sidebarDockedRendererContentWidth(1), 1118);
    assert.equal(sidebarDockedRendererContentWidth(1.125), 1258);
    assert.equal(sidebarDockedRendererContentWidth(0.9), 1007);
    assert.equal(sidebarDockedRendererContentWidth(Number.NaN), 1118);
  });
});

describe("ensureSidebarDockedContentWidth", () => {
  function createWindow({
    windowBounds = { x: 100, y: 80, width: 816, height: 709 },
    contentBounds = { x: 108, y: 113, width: 800, height: 648 },
    maximized = false,
    fullscreen = false,
    minimized = false,
    zoomFactor = 1,
  } = {}) {
    const calls = [];
    return {
      calls,
      window: {
        isDestroyed: () => false,
        isMinimized: () => minimized,
        isMaximized: () => maximized,
        isFullScreen: () => fullscreen,
        webContents: { getZoomFactor: () => zoomFactor },
        getBounds: () => windowBounds,
        getContentBounds: () => contentBounds,
        setContentBounds: (bounds) => calls.push(bounds),
      },
    };
  }

  it("expands an 800px content area past the docked-layout restore threshold", () => {
    const fixture = createWindow();
    assert.deepEqual(
      ensureSidebarDockedContentWidth(fixture.window, { x: 0, y: 0, width: 1920, height: 1080 }),
      { ok: true, changed: true, contentWidth: 1118 },
    );
    assert.deepEqual(fixture.calls, [{ x: 108, y: 113, width: 1118, height: 648 }]);
  });

  it("moves a right-aligned window left without changing its content height", () => {
    const fixture = createWindow({
      windowBounds: { x: 1104, y: 80, width: 816, height: 709 },
      contentBounds: { x: 1112, y: 113, width: 800, height: 648 },
    });
    ensureSidebarDockedContentWidth(fixture.window, { x: 0, y: 0, width: 1920, height: 1080 });
    assert.deepEqual(fixture.calls, [{ x: 794, y: 113, width: 1118, height: 648 }]);
  });

  it("supports displays with negative coordinates", () => {
    const fixture = createWindow({
      windowBounds: { x: -820, y: 80, width: 816, height: 709 },
      contentBounds: { x: -812, y: 113, width: 800, height: 648 },
    });
    ensureSidebarDockedContentWidth(fixture.window, { x: -1920, y: 0, width: 1920, height: 1080 });
    assert.deepEqual(fixture.calls, [{ x: -1126, y: 113, width: 1118, height: 648 }]);
  });

  it("grows by the sidebar width even when the dock threshold already fits", () => {
    const fixture = createWindow({
      windowBounds: { x: 100, y: 80, width: 1216, height: 709 },
      contentBounds: { x: 108, y: 113, width: 1200, height: 648 },
    });
    assert.deepEqual(
      ensureSidebarDockedContentWidth(fixture.window, { x: 0, y: 0, width: 1920, height: 1080 }),
      { ok: true, changed: true, contentWidth: 1458 },
    );
    assert.deepEqual(fixture.calls, [{ x: 108, y: 113, width: 1458, height: 648 }]);
  });

  it("guide open grows current width by sidebar only without docking floor", () => {
    const fixture = createWindow({
      windowBounds: { x: 100, y: 80, width: 1216, height: 709 },
      contentBounds: { x: 108, y: 113, width: 1200, height: 648 },
    });
    assert.deepEqual(
      ensureGuideSidebarOpenContentWidth(fixture.window, { x: 0, y: 0, width: 1920, height: 1080 }),
      { ok: true, changed: true, contentWidth: 1458 },
    );
    const narrow = createWindow();
    assert.deepEqual(
      ensureGuideSidebarOpenContentWidth(narrow.window, { x: 0, y: 0, width: 1920, height: 1080 }),
      { ok: true, changed: true, contentWidth: 1058 },
    );
  });

  it("expands far enough to satisfy the CSS threshold at non-default zoom", () => {
    const fixture = createWindow({
      windowBounds: { x: 100, y: 80, width: 1196, height: 709 },
      contentBounds: { x: 108, y: 113, width: 1180, height: 648 },
      zoomFactor: 1.125,
    });
    assert.deepEqual(
      ensureSidebarDockedContentWidth(fixture.window, { x: 0, y: 0, width: 1920, height: 1080 }),
      { ok: true, changed: true, contentWidth: 1471 },
    );
    assert.deepEqual(fixture.calls, [{ x: 108, y: 113, width: 1471, height: 648 }]);
  });

  it("keeps the window unchanged when the display cannot fit the docked width", () => {
    const fixture = createWindow();
    assert.deepEqual(
      ensureSidebarDockedContentWidth(fixture.window, { x: 0, y: 0, width: 1024, height: 768 }),
      { ok: false, changed: false, contentWidth: 800, reason: "insufficient-work-area" },
    );
    assert.deepEqual(fixture.calls, []);
  });

  it("does not change minimized, maximized, fullscreen, or destroyed windows", () => {
    const minimized = createWindow({ minimized: true });
    const maximized = createWindow({ maximized: true });
    const fullscreen = createWindow({ fullscreen: true });
    assert.equal(
      ensureSidebarDockedContentWidth(minimized.window, { x: 0, y: 0, width: 1920, height: 1080 }).reason,
      "minimized",
    );
    assert.equal(
      ensureSidebarDockedContentWidth(maximized.window, { x: 0, y: 0, width: 1920, height: 1080 }).reason,
      "maximized",
    );
    assert.equal(
      ensureSidebarDockedContentWidth(fullscreen.window, { x: 0, y: 0, width: 1920, height: 1080 }).reason,
      "fullscreen",
    );
    assert.deepEqual(
      ensureSidebarDockedContentWidth({ isDestroyed: () => true }, { x: 0, y: 0, width: 1920, height: 1080 }),
      { ok: false, changed: false, contentWidth: null, reason: "window-unavailable" },
    );
    assert.deepEqual(minimized.calls, []);
    assert.deepEqual(maximized.calls, []);
    assert.deepEqual(fullscreen.calls, []);
  });
});

describe("ensureRightPanelOpenContentWidth / restoreRightPanelClosedContentWidth", () => {
  const workArea = { x: 0, y: 0, width: 2560, height: 1440 };

  function createWindow({
    windowBounds = { x: 100, y: 80, width: 1216, height: 709 },
    contentBounds = { x: 108, y: 113, width: 1200, height: 648 },
    maximized = false,
  } = {}) {
    const calls = [];
    let maximizedNow = maximized;
    const content = { ...contentBounds };
    return {
      calls,
      content,
      setMaximized: (next) => {
        maximizedNow = next;
      },
      window: {
        isDestroyed: () => false,
        isMinimized: () => false,
        isMaximized: () => maximizedNow,
        isFullScreen: () => false,
        webContents: { getZoomFactor: () => 1 },
        getBounds: () => windowBounds,
        getContentBounds: () => ({ ...content }),
        setContentBounds: (bounds) => {
          calls.push(bounds);
          content.x = bounds.x;
          content.width = bounds.width;
          content.height = bounds.height;
        },
      },
    };
  }

  it("grows by the workbench panel width so the session column keeps its pixels", () => {
    const fixture = createWindow();
    assert.deepEqual(
      ensureRightPanelOpenContentWidth(fixture.window, workArea, 580),
      { ok: true, changed: true, contentWidth: 1780 },
    );
    assert.deepEqual(fixture.calls, [{ x: 108, y: 113, width: 1780, height: 648 }]);
  });

  it("skips growth when maximized", () => {
    const fixture = createWindow({ maximized: true });
    assert.equal(
      ensureRightPanelOpenContentWidth(fixture.window, workArea, 580).reason,
      "maximized",
    );
    assert.deepEqual(fixture.calls, []);
  });

  it("shrinks back to the width before opening when the right panel closes", () => {
    const fixture = createWindow();
    ensureRightPanelOpenContentWidth(fixture.window, workArea, 580);
    assert.deepEqual(
      restoreRightPanelClosedContentWidth(fixture.window),
      { ok: true, changed: true, contentWidth: 1200 },
    );
    assert.deepEqual(fixture.calls, [
      { x: 108, y: 113, width: 1780, height: 648 },
      { x: 108, y: 113, width: 1200, height: 648 },
    ]);
  });

  it("does not change the window when the panel closed without a recorded growth", () => {
    const fixture = createWindow();
    assert.deepEqual(
      restoreRightPanelClosedContentWidth(fixture.window),
      { ok: true, changed: false, contentWidth: 1200 },
    );
    assert.deepEqual(fixture.calls, []);
  });

  it("keeps the window width stable across repeated open/close cycles", () => {
    const fixture = createWindow();
    for (let cycle = 0; cycle < 4; cycle += 1) {
      ensureRightPanelOpenContentWidth(fixture.window, workArea, 580);
      restoreRightPanelClosedContentWidth(fixture.window);
    }
    assert.equal(fixture.calls.length, 8);
    assert.deepEqual(
      fixture.calls.map((bounds) => bounds.width),
      [1780, 1200, 1780, 1200, 1780, 1200, 1780, 1200],
    );
  });

  it("drops the recorded growth on maximized close so it is not replayed later", () => {
    const fixture = createWindow();
    ensureRightPanelOpenContentWidth(fixture.window, workArea, 580);
    fixture.setMaximized(true);
    assert.equal(restoreRightPanelClosedContentWidth(fixture.window).reason, "maximized");
    fixture.setMaximized(false);
    assert.deepEqual(
      restoreRightPanelClosedContentWidth(fixture.window),
      { ok: true, changed: false, contentWidth: 1780 },
    );
    assert.deepEqual(fixture.calls, [{ x: 108, y: 113, width: 1780, height: 648 }]);
  });

  it("does not shrink below the renderer minimum content width", () => {
    try {
      setActiveMinimumContentWidth(false);
      const fixture = createWindow();
      ensureRightPanelOpenContentWidth(fixture.window, workArea, 580);
      fixture.content.width = 1000;
      assert.deepEqual(
        restoreRightPanelClosedContentWidth(fixture.window),
        { ok: true, changed: true, contentWidth: MINIMUM_RENDERER_CONTENT_SIZE.width },
      );
      assert.equal(fixture.calls.at(-1).width, MINIMUM_RENDERER_CONTENT_SIZE.width);
    } finally {
      setActiveMinimumContentWidth(false);
    }
  });
});

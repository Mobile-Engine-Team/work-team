import { describe, expect, test } from "bun:test";

import {
  AVATAR_CROP_SIZE,
  AVATAR_SCALE_MAX,
  AVATAR_SCALE_MIN,
  clampOffset,
  clampScale,
  coverScale,
  displayedSize,
  frameCenter,
  initialCropView,
  planCropDraw,
  zoomCropView,
} from "./avatar-crop";

/** 横图 1200×600：铺满取景框的基准倍率取长边 240/600 = 0.4。 */
const LANDSCAPE = { width: 1200, height: 600 };
/** 竖图 600×1200：基准倍率同为 0.4，方向换到纵轴。 */
const PORTRAIT = { width: 600, height: 1200 };

/** 取景框里某点对应的源图坐标——「锚点下的画面不动」就是处处相等。 */
function sourcePointAt(view: { scale: number; offset: { x: number; y: number } }, source: typeof LANDSCAPE, at: { x: number; y: number }) {
  const unit = coverScale(source) * view.scale;
  return { x: (at.x - view.offset.x) / unit, y: (at.y - view.offset.y) / unit };
}

describe("取景框几何", () => {
  test("铺满倍率由短边决定，横竖图都铺满整框", () => {
    expect(coverScale(LANDSCAPE)).toBeCloseTo(0.4);
    expect(coverScale(PORTRAIT)).toBeCloseTo(0.4);
    expect(displayedSize(LANDSCAPE, coverScale(LANDSCAPE), 1)).toEqual({ width: 480, height: 240 });
    expect(displayedSize(PORTRAIT, coverScale(PORTRAIT), 1)).toEqual({ width: 240, height: 480 });
  });

  test("初始视图：铺满并居中", () => {
    expect(initialCropView(LANDSCAPE)).toEqual({ scale: 1, offset: { x: -120, y: 0 } });
    expect(initialCropView(PORTRAIT)).toEqual({ scale: 1, offset: { x: 0, y: -120 } });
  });

  test("保存时取的是取景框正中的方区", () => {
    const plan = planCropDraw(initialCropView(LANDSCAPE), LANDSCAPE);
    expect(plan.sx).toBeCloseTo(300);
    expect(plan.sy).toBeCloseTo(0);
    expect(plan.sWidth).toBeCloseTo(600);
    expect(plan.sHeight).toBeCloseTo(600);
  });

  test("倍率钳制在 0.2x–8x", () => {
    expect(clampScale(0.05)).toBe(AVATAR_SCALE_MIN);
    expect(clampScale(99)).toBe(AVATAR_SCALE_MAX);
    expect(clampScale(1)).toBe(1);
  });

  test("位移钳制：图比框大时不露白，图比框小时不出框", () => {
    expect(clampOffset({ x: -500, y: 50 }, { width: 480, height: 240 })).toEqual({ x: -240, y: 0 });
    expect(clampOffset({ x: -50, y: 300 }, { width: 120, height: 120 })).toEqual({ x: 0, y: 120 });
  });

  test("以锚点缩放：锚点下的画面内容保持不动", () => {
    const view = initialCropView(LANDSCAPE);
    const before = sourcePointAt(view, LANDSCAPE, frameCenter());
    for (const next of [1.25, 4, 8]) {
      const zoomed = zoomCropView(view, LANDSCAPE, next, frameCenter());
      const after = sourcePointAt(zoomed, LANDSCAPE, frameCenter());
      expect(after.x).toBeCloseTo(before.x);
      expect(after.y).toBeCloseTo(before.y);
    }
  });

  test("滚轮在指针处缩放：指针下的画面不跳", () => {
    const view = initialCropView(PORTRAIT);
    const pointer = { x: 60, y: 200 };
    const before = sourcePointAt(view, PORTRAIT, pointer);
    const zoomed = zoomCropView(view, PORTRAIT, view.scale * 1.25, pointer);
    const after = sourcePointAt(zoomed, PORTRAIT, pointer);
    expect(after.x).toBeCloseTo(before.x);
    expect(after.y).toBeCloseTo(before.y);
  });

  test("缩放撞到边界：倍率取边界值，位移仍被钳制在框内", () => {
    const view = initialCropView(LANDSCAPE);
    // 缩到 0.2x：图比框小，位移范围 [0, 框 - 显示边长]（图不出框）
    const zoomedOut = displayedSize(LANDSCAPE, coverScale(LANDSCAPE), AVATAR_SCALE_MIN);
    const tiny = zoomCropView(view, LANDSCAPE, 0.001, frameCenter());
    expect(tiny.scale).toBe(AVATAR_SCALE_MIN);
    expect(tiny.offset.x).toBeGreaterThanOrEqual(0);
    expect(tiny.offset.x).toBeLessThanOrEqual(AVATAR_CROP_SIZE - zoomedOut.width);
    expect(tiny.offset.y).toBeGreaterThanOrEqual(0);
    expect(tiny.offset.y).toBeLessThanOrEqual(AVATAR_CROP_SIZE - zoomedOut.height);
    // 放到 8x：图比框大，位移范围 [框 - 显示边长, 0]（不露白）
    const zoomedIn = displayedSize(LANDSCAPE, coverScale(LANDSCAPE), AVATAR_SCALE_MAX);
    const huge = zoomCropView(view, LANDSCAPE, 100, frameCenter());
    expect(huge.scale).toBe(AVATAR_SCALE_MAX);
    expect(huge.offset.x).toBeLessThanOrEqual(0);
    expect(huge.offset.x).toBeGreaterThanOrEqual(AVATAR_CROP_SIZE - zoomedIn.width);
    expect(huge.offset.y).toBeGreaterThanOrEqual(AVATAR_CROP_SIZE - zoomedIn.height);
  });

  test("缩到铺满以下时取样区域超出源图（SRS 允许，超出的部分按透明输出）", () => {
    const view = initialCropView(LANDSCAPE);
    const zoomedOut = zoomCropView(view, LANDSCAPE, AVATAR_SCALE_MIN, frameCenter());
    const plan = planCropDraw(zoomedOut, LANDSCAPE);
    expect(plan.sWidth).toBeGreaterThan(LANDSCAPE.width);
    expect(plan.sWidth).toBeCloseTo(AVATAR_CROP_SIZE / (coverScale(LANDSCAPE) * AVATAR_SCALE_MIN));
  });
});

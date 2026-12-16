/**
 * 「修改头像」取景框的几何算法（纯函数，便于单测）。
 *
 * 口径（2026-10-12 确认，按需求规格说明书）：取景框 240×240、圆形取景区即取景框内切圆、
 * 输出 240×240；缩放 0.2x–8x，其中 1x = 图片刚好铺满取景框，允许缩到 1x 以下（此时取景框
 * 四周露出底色，是 SRS 明文允许的）。位移一律钳制，保证图片不会整块滑出取景框。
 * 高保真画板 627:28947 画的是取景框 206 / 圆 156，与本口径不一致，以 SRS 为准。
 */

/** 取景框边长（px），与输出边长一致：预览即所得。 */
export const AVATAR_CROP_SIZE = 240;
/** 缩放范围下限与上限，1x = 铺满取景框。 */
export const AVATAR_SCALE_MIN = 0.2;
export const AVATAR_SCALE_MAX = 8;
/** 按钮与滚轮共用同一档倍率。 */
export const AVATAR_SCALE_STEP = 1.25;

/** 图片尺寸：裁剪只关心宽高。 */
export type CropSize = { width: number; height: number };
/** 可绘制的源图：解码（必要时降采样）后统一落在画布上。 */
export type CropSource = CropSize & { image: HTMLCanvasElement };
/** 位移单位与取景框一致，取值是图片左上角相对取景框左上角的偏移。 */
export type CropOffset = { x: number; y: number };
/** 视图状态：倍率 + 位移。 */
export type CropView = { scale: number; offset: CropOffset };

/** 铺满取景框的基准倍率，即用户在界面上看到的 1x。 */
export function coverScale(source: CropSize, frame: number = AVATAR_CROP_SIZE): number {
  return Math.max(frame / source.width, frame / source.height);
}

/** 源图在「基准倍率 × 当前倍率」下的显示尺寸。 */
export function displayedSize(source: CropSize, base: number, scale: number): CropSize {
  return { width: source.width * base * scale, height: source.height * base * scale };
}

/** 把倍率钳制到 0.2x–8x。 */
export function clampScale(scale: number): number {
  return Math.min(AVATAR_SCALE_MAX, Math.max(AVATAR_SCALE_MIN, scale));
}

/** 单轴位移钳制：图片比取景框大时取 [框 - 显示边长, 0]（不露白），比取景框小时取 [0, 框 - 显示边长]（图不出框）。 */
function clampAxis(value: number, displayedLength: number, frame: number): number {
  const limit = frame - displayedLength;
  return Math.min(Math.max(0, limit), Math.max(Math.min(0, limit), value));
}

export function clampOffset(
  offset: CropOffset,
  displayed: CropSize,
  frame: number = AVATAR_CROP_SIZE,
): CropOffset {
  return {
    x: clampAxis(offset.x, displayed.width, frame),
    y: clampAxis(offset.y, displayed.height, frame),
  };
}

/** 初始视图：铺满取景框并居中。 */
export function initialCropView(source: CropSize, frame: number = AVATAR_CROP_SIZE): CropView {
  const base = coverScale(source, frame);
  const displayed = displayedSize(source, base, 1);
  return {
    scale: 1,
    offset: clampOffset(
      { x: (frame - displayed.width) / 2, y: (frame - displayed.height) / 2 },
      displayed,
      frame,
    ),
  };
}

/** 取景框中心的锚点（按钮缩放用）。 */
export function frameCenter(frame: number = AVATAR_CROP_SIZE): CropOffset {
  return { x: frame / 2, y: frame / 2 };
}

/** 以取景框内某点为锚点缩放：锚点下的画面内容保持不动（按钮取中心，滚轮取鼠标位置）。 */
export function zoomCropView(
  view: CropView,
  source: CropSize,
  nextScale: number,
  anchor: CropOffset,
  frame: number = AVATAR_CROP_SIZE,
): CropView {
  const scale = clampScale(nextScale);
  const ratio = scale / view.scale;
  return {
    scale,
    offset: clampOffset(
      {
        x: anchor.x - (anchor.x - view.offset.x) * ratio,
        y: anchor.y - (anchor.y - view.offset.y) * ratio,
      },
      displayedSize(source, coverScale(source, frame), scale),
      frame,
    ),
  };
}

/** 取景框在源图坐标里的取样矩形，边长按源图像素给出。 */
export type CropDraw = { sx: number; sy: number; sWidth: number; sHeight: number };

/**
 * 把当前视图换算成取样矩形。缩到 1x 以下时取样矩形会超出源图，超出部分按透明处理
 * （画布规范如此），与取景框里露出的底色对应。
 */
export function planCropDraw(
  view: CropView,
  source: CropSize,
  frame: number = AVATAR_CROP_SIZE,
): CropDraw {
  const perFramePixel = coverScale(source, frame) * view.scale;
  return {
    sx: -view.offset.x / perFramePixel,
    sy: -view.offset.y / perFramePixel,
    sWidth: frame / perFramePixel,
    sHeight: frame / perFramePixel,
  };
}

/**
 * 头像图片链路的 DOM 部分：解码用户选的文件、必要时降采样、把取景框内容画出来。
 *
 * 一律落到画布上再交给裁剪：位图解码完立刻释放，源图类型收敛为一种；取景框只有 240，
 * 源图长边超过 2048 时顺手降一次采样——8 倍放大时取样边长仍在 256 上下，画质足够，
 * 同时避免超大图在拖动时每帧重采样。
 */
import { AVATAR_CROP_SIZE, planCropDraw, type CropSource, type CropView } from "./avatar-crop";

const CROP_SOURCE_MAX_EDGE = 2048;

function context2d(canvas: HTMLCanvasElement): CanvasRenderingContext2D {
  const context = canvas.getContext("2d");
  if (!context) throw new Error("canvas 2d 上下文不可用");
  return context;
}

function drawSource(
  context: CanvasRenderingContext2D,
  source: CropSource,
  view: CropView,
  destSize: number,
): void {
  context.imageSmoothingEnabled = true;
  context.imageSmoothingQuality = "high";
  const plan = planCropDraw(view, source);
  context.drawImage(source.image, plan.sx, plan.sy, plan.sWidth, plan.sHeight, 0, 0, destSize, destSize);
}

/** 解码用户选择的图片（GIF 取第一帧），统一画到画布后返回。 */
export async function prepareCropSource(file: File): Promise<CropSource> {
  const decoded = await createImageBitmap(file);
  try {
    const ratio = Math.min(1, CROP_SOURCE_MAX_EDGE / Math.max(decoded.width, decoded.height));
    const width = Math.max(1, Math.round(decoded.width * ratio));
    const height = Math.max(1, Math.round(decoded.height * ratio));
    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    const context = context2d(canvas);
    context.imageSmoothingEnabled = true;
    context.imageSmoothingQuality = "high";
    context.drawImage(decoded, 0, 0, width, height);
    return { image: canvas, width, height };
  } finally {
    decoded.close();
  }
}

/** 取景框预览：把源图按当前视图画进画布，destSize 是画布的设备像素边长。 */
export function drawCropPreview(
  canvas: HTMLCanvasElement,
  source: CropSource,
  view: CropView,
  destSize: number,
): void {
  if (canvas.width !== destSize || canvas.height !== destSize) {
    canvas.width = destSize;
    canvas.height = destSize;
  }
  const context = context2d(canvas);
  context.clearRect(0, 0, destSize, destSize);
  drawSource(context, source, view, destSize);
}

/** 保存：按当前视图输出 240×240 PNG 数据地址。 */
export function renderAvatarOutput(source: CropSource, view: CropView): string {
  const canvas = document.createElement("canvas");
  canvas.width = AVATAR_CROP_SIZE;
  canvas.height = AVATAR_CROP_SIZE;
  drawSource(context2d(canvas), source, view, AVATAR_CROP_SIZE);
  return canvas.toDataURL("image/png");
}

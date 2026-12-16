/**
 * 上报图片压缩：长边缩到 ≤1920、JPEG 质量 0.85（实现建议值，联调如需调整改本文件）。
 * 透明/非 JPEG 源统一铺白底再转 JPEG；输出 ArrayBuffer 供 IPC 投递（主进程写入
 * 暂存目录并打包进 ZIP feedback/image/）。
 */

export interface CompressedFeedbackImage {
  name: string;
  bytes: ArrayBuffer;
}

const MAX_EDGE = 1920;
const JPEG_QUALITY = 0.85;

/** 压缩一张用户选择的图片；名称统一为 image-<n>.jpg（n 从 1 起）。 */
export async function compressFeedbackImage(
  file: File,
  index: number,
): Promise<CompressedFeedbackImage> {
  const bitmap = await createImageBitmap(file);
  try {
    const scale = Math.min(1, MAX_EDGE / Math.max(bitmap.width, bitmap.height));
    const width = Math.max(1, Math.round(bitmap.width * scale));
    const height = Math.max(1, Math.round(bitmap.height * scale));
    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    const context = canvas.getContext("2d");
    if (!context) throw new Error("canvas 2d 上下文不可用");
    // JPEG 无透明通道：先铺白底，避免透明区域变黑
    context.fillStyle = "#FFFFFF";
    context.fillRect(0, 0, width, height);
    context.drawImage(bitmap, 0, 0, width, height);
    const blob = await new Promise<Blob | null>((resolve) => {
      canvas.toBlob(resolve, "image/jpeg", JPEG_QUALITY);
    });
    if (!blob) throw new Error("图片编码失败");
    return { name: `image-${index + 1}.jpg`, bytes: await blob.arrayBuffer() };
  } finally {
    bitmap.close();
  }
}

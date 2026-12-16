import type { ComposerAttachment } from "@/app/types";

/**
 * 把 composer 已接受的 File 列表转成 ComposerAttachment（id / mimeType 兜底 /
 * kind 分派 / 图片 previewUrl）。SessionSurface 与 NewTaskDraft 的
 * handleAttachFiles 共用的单源实现——此前是两份逐字相同的拷贝。
 * 尺寸过滤与图片压缩在上游 composer 的 addAttachments 里完成，到达这里的
 * 文件全部照收。
 */
export function buildComposerAttachments(files: File[]): ComposerAttachment[] {
  return files.map((file) => ({
    id: `${file.name}-${file.lastModified}-${Math.random().toString(36).slice(2)}`,
    name: file.name,
    mimeType: file.type || "application/octet-stream",
    size: file.size,
    kind: file.type.startsWith("image/") ? "image" as const : "file" as const,
    file,
    previewUrl: file.type.startsWith("image/") ? URL.createObjectURL(file) : undefined,
  }));
}

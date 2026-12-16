/**
 * 头像文件规则（SRS：仅支持 PNG / JPEG / GIF，大小不超过 10M）。
 *
 * 系统文件选择器只能按类型置灰（accept），没法按大小置灰，所以选完之后还要过一遍
 * validateAvatarFile，不通过就不载入并给出提示。
 */

/** 大小上限：10M（SRS 口径）。 */
export const AVATAR_FILE_MAX_BYTES = 10 * 1024 * 1024;

const AVATAR_FILE_EXTENSIONS = ["png", "jpg", "jpeg", "gif"];

/** 选择器 accept：白名单之外的类型在系统选择器里置灰不可选。 */
export const AVATAR_FILE_ACCEPT = ".png,.jpg,.jpeg,.gif,image/png,image/jpeg,image/gif";

export type AvatarFileRejection = "format" | "size";

/** 返回拒绝原因，null 表示可以载入。 */
export function validateAvatarFile(file: { name: string; size: number }): AvatarFileRejection | null {
  // 没有扩展名（或整名就是“.png”这类点开头）按格式不符处理，不给「光看名字像图片」放行。
  const dot = file.name.lastIndexOf(".");
  const extension = dot > 0 ? file.name.slice(dot + 1).toLowerCase() : "";
  if (!AVATAR_FILE_EXTENSIONS.includes(extension)) return "format";
  if (file.size > AVATAR_FILE_MAX_BYTES) return "size";
  return null;
}

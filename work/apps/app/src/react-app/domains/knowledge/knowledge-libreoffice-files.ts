// 「源文件」页的 LibreOffice 组件门控判定（纯函数，无副作用）。
//
// 需求 4.2：组件缺失或版本低于云端时，依赖该组件的文件与更新入口置灰；
// 依赖判定只看扩展名（doc/docx/docm/ppt/pptx/pptm），其余类型不受影响。
// 组件状态本身由 domains/desktop-component 维护，这里只做「该不该挡」的决策。

import type { ComponentGateState } from "@/react-app/domains/desktop-component/desktop-component-view";

/** 依赖 LibreOffice 渲染的源文件扩展名（小写、不带点）。 */
const LIBREOFFICE_SOURCE_EXTENSIONS: ReadonlySet<string> = new Set([
  "doc",
  "docx",
  "docm",
  "ppt",
  "pptx",
  "pptm",
]);

/** 该源文件是否依赖 LibreOffice 组件（忽略大小写；无扩展名或隐藏文件不算）。 */
export function isLibreofficeDependentSourceFile(name: string): boolean {
  const dotIndex = name.lastIndexOf(".");
  if (dotIndex <= 0) return false;
  return LIBREOFFICE_SOURCE_EXTENSIONS.has(name.slice(dotIndex + 1).toLowerCase());
}

/**
 * 「源文件」页顶部该显示什么（两种形态互斥）：
 * - alert：**仅本地缺失** —— 先问「是否下载？」（需求图 4；整包几十到上百 MB，需要用户确认）；
 * - progress：下载/更新/失败 —— 交给共用进度行（图 3/5/6）；
 * - null：组件已就绪、桌面桥不可用、状态未知，或**版本过低**（过低时组件已在本地，
 *   升级不需要用户决策，由面板直接自动更新，进度行接手，需求 4.2「直接下载该组件」）。
 */
export function resolveLibreofficeBannerMode(
  state: ComponentGateState,
): "alert" | "progress" | null {
  if (state === "missing") return "alert";
  if (state === "downloading" || state === "updating" || state === "failed") return "progress";
  return null;
}

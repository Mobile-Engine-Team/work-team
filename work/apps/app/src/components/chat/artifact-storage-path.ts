import { matchFileTargetByPath, type OpenTarget } from "@/react-app/domains/session/artifacts/open-target"

/** Tooltip 展示产物完整存储路径的最大字符数。 */
export const STORAGE_PATH_TOOLTIP_MAX_CHARS = 100

/**
 * 产物存储路径的 Tooltip 缩略（导出供测试，与 resultFileDisplayName 同模式）。
 * ≤ max 原样返回；超长时保留「根 + 文件名」，从文件的直接父目录开始逐级
 * 向上并入中部「…」，直到 ≤ max。兼容 Windows / POSIX / http(s) 路径。
 */
export function abbreviateStoragePath(
  rawPath: string,
  max = STORAGE_PATH_TOOLTIP_MAX_CHARS,
): string {
  const path = rawPath.trim()
  if (path.length <= max) return path

  const parts = path.split(/[\\/]/)
  // 无父目录可省略（纯文件名 / 根下直接放文件）：只能截断尾部
  if (parts.length < 3) return `${path.slice(0, max - 1)}…`

  const sep = path.includes("\\") && !path.includes("://") ? "\\" : "/"
  const root = parts[0]!
  const fileName = parts[parts.length - 1]!
  const mid = parts.slice(1, -1)

  // 从最内层父目录（mid 末尾）开始，逐级并入「…」
  for (let keep = mid.length - 1; keep >= 0; keep--) {
    const candidate = [root, ...mid.slice(0, keep), "…", fileName].join(sep)
    if (candidate.length <= max) return candidate
  }
  // 根 + … + 文件名仍超长：去根；最后兜底截断文件名
  const noRoot = `…${sep}${fileName}`
  if (noRoot.length <= max) return noRoot
  return `${fileName.slice(0, max - 1)}…`
}

/**
 * 产物行 Tooltip 的存储路径解析（导出供测试）：
 * 1. 上报路径带目录段（绝对路径 / URL / 相对路径）→ 原样返回；
 * 2. 只报文件名 → 优先取已解析产物目标里带目录段的匹配值（如 outbox 路径
 *    `.mobilework/outbox/<sid>/x.md`）；
 * 3. 再退会话真实目录拼接 —— 与服务端 source 模式「相对路径优先落会话子目录」
 *    的解析口径一致（`sourceArtifactPath`：sessionRoot 优先、workspaceRoot 兜底）；
 * 4. 都拿不到时原样返回。
 */
export function resolveStorageTooltipPath(input: {
  path: string
  /** 已解析产物目标里与该文件逻辑命中、且带目录段的路径候选。 */
  dirTargetValues: string[]
  sessionDirectory: string | null
}): string {
  const { path } = input
  if (!path || path.includes("/") || path.includes("\\")) return path
  const hit = input.dirTargetValues[0]
  if (hit) return hit
  const dir = input.sessionDirectory?.trim()
  if (dir) {
    const sep = dir.includes("\\") ? "\\" : "/"
    return `${dir.replace(/[\\/]+$/, "")}${sep}${path}`
  }
  return path
}

/**
 * 在全部已解析产物目标里挑出与 path 逻辑命中、且带目录段的路径候选
 * （作为 {@link resolveStorageTooltipPath} 的 dirTargetValues 入参）。
 * 已解析目标的排序是精确值优先，可能含裸文件名的刮取目标，故先按
 * 「带目录段」过滤 —— 否则 outbox 路径（.mobilework/outbox/…）永远排在
 * 裸名之后。
 */
export function collectDirTargetValues(
  openTargets: OpenTarget[],
  path: string,
): string[] {
  return openTargets
    .filter(
      (target) =>
        target.kind === "file"
        && (target.value.includes("/") || target.value.includes("\\")),
    )
    .filter((target) => matchFileTargetByPath(path, [target]) !== undefined)
    .map((target) => target.value)
}

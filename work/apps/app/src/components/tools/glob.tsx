"use client"

import { Tool } from "@/components/ui/tool"
import type { GlobToolPart } from "@/lib/build-in-tools"
import { parseFilename, toolDisplayTitle, truncateText } from "@/components/tools/path"

interface GlobToolProps {
  part: GlobToolPart
}

function getGlobToolTitle(part: GlobToolPart): string | null {
  const pattern = part.input?.pattern?.trim() ?? ""

  if (part.state === "output-error") {
    return pattern
      ? `尝试匹配 ${truncateText(pattern, 44)}`
      : "尝试匹配"
  }

  if (part.state !== "output-available") {
    return null
  }

  return pattern ? `已匹配 ${truncateText(pattern, 44)}` : "已匹配文件"
}

function getGlobToolDetail(part: GlobToolPart): string | undefined {
  const root = part.input?.path?.trim()
  if (!root) {
    return undefined
  }

  return `于 ${parseFilename(root)}`
}

export function GlobTool({ part }: GlobToolProps) {
  return (
    <Tool
      toolPart={part}
      title={toolDisplayTitle(
        getGlobToolTitle(part),
        "glob",
        getGlobToolDetail(part)
      )}
    />
  )
}

"use client"

import { Tool } from "@/components/ui/tool"
import type { SkillToolPart } from "@/lib/build-in-tools"
import { skillToolTitle } from "@/react-app/domains/shared/skill-display-names"

interface SkillToolProps {
  part: SkillToolPart
  skillDisplayNames?: Readonly<Record<string, string>>
}

export function SkillTool({ part, skillDisplayNames = {} }: SkillToolProps) {
  return (
    <Tool
      toolPart={part}
      title={skillToolTitle(part.input?.name?.trim() ?? "", part.state, skillDisplayNames)}
    />
  )
}

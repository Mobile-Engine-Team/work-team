import type { UIMessage } from "ai"
import {
  getAssistantRenderGroups,
  type UIMessageWithIndex,
} from "./utils"
import {
  isResultFileToolPart,
  isResultUrlToolPart,
  resultFileInputPaths,
  type ResultFileToolPart,
  type ResultUrlToolPart,
} from "@/lib/build-in-tools"
import { isSubagentToolName } from "@/react-app/domains/session/subagent/subagent-tool-name"

/**
 * 展平后的产物行（用于 deliverable 段统一渲染，不按 step 或 tool
 * 分组，直接行级展示，便于「默认 1 条 / 展开全部」的截断式折叠）。
 */
export interface DeliverableRow {
  /** 稳定 React key；文件使用 toolCallId-pathIndex，URL 使用 toolCallId。 */
  id: string
  kind: "file" | "url"
  displayName?: string
  path?: string
  url?: string
  /** 原始 dynamic-tool part（用于透传给 ResultFileRow/ResultUrlTool 时做兜底）。 */
  sourcePart: ResultFileToolPart | ResultUrlToolPart
  /** 来源 step 索引，用于稳定排序（不改变该轮产物流入顺序）。 */
  sourceStepIndex: number
}

export interface ClassifiedGroup {
  /** 原样引用原始 items，不做拷贝。 */
  items: UIMessageWithIndex[]
  /** process 段包含的 step 索引（最后一条有内容的 step 之前；含空 step 的情形时，
   *  process 可能为空——整个组只剩最后一条 result 步，或者该组只有一条 step。）。 */
  processStepIndices: number[]
  /** result 段的 step 索引；流式中为 null（最后一条可能还在继续流，不固定为 result）。 */
  resultStepIndex: number | null
  /** 展平并去重后的产物行，独立于 step 分组（跨 step 收集）。 */
  deliverableRows: DeliverableRow[]
  /** = deliverableRows.length，便于调用方不重复计数。 */
  deliverableCount: number
  /**
   * 纯对话判定：整条组内只有 text / step-start parts，无 tool / reasoning / file。
   * 此时三段结构对用户没意义（没有执行可言），渲染层走扁平早退路径，
   * 不显示段徽标 / 折叠控件 / 过程步数摘要，零回归。
   */
  isConversational: boolean
}

/** 跨平台的路径规范化——用于 deliverable 去重（同一逻辑文件只计一次）。 */
function normalizeDeliverableKey(value: string): string {
  // 统一 Windows 反斜杠 → 正斜杠；全小写，使 path/Path/PATH 去重命中。
  return value.trim().replace(/\\/g, "/").toLowerCase()
}

/**
 * step 级分段器。
 *
 * 核心思路（不做 part 级拆分，不拆坏一条 assistant message 的完整性）：
 *  1. 纵向 step 级切分 —— 最后一条有内容的 step = result，其余 step = process。
 *     流式中（runFinished=false）不切 result 段，全部 process，避免最后一条
 *     还在流新 part 时反复翻转为 result 导致 UI 闪烁。
 *  2. 横向 part 级独立收集 —— 所有 step 的 result_file / result_url
 *     独立抽到 deliverable 段，去重后按 sourceStepIndex 稳定排序。
 *  3. 纯对话早退 —— 没有 tool / reasoning / file 的组走 isConversational=true，
 *     渲染层跳过三段容器，直接扁平。
 */
export function classifyMessageSegments(
  items: UIMessageWithIndex[],
): ClassifiedGroup {
  // ── Step 1：找「最后一条有内容的 step」──────────────────────────────
  // 有内容口径与 MessageGroup 的 hasRenderableContent 保持一致：text / file /
  // 普通 tool（排除子智能体调用 subagent/task，双名判定 SSOT），保证时间戳 /
  // resultStepIndex / 折叠态三个入口用同一条锚点，不会各算各的出现漂移。
  const contentIndices: number[] = []
  items.forEach((item, i) => {
    const hasContent = item.message.parts.some(
      (p) =>
        p.type === "text" ||
        p.type === "file" ||
        (p.type === "dynamic-tool" && !isSubagentToolName(p.toolName)) ||
        p.type.startsWith("tool-"),
    )
    if (hasContent) contentIndices.push(i)
  })
  const lastContentIndex = contentIndices.at(-1) ?? -1

  // ── Step 2：step 级切分（始终拆分为 process + result）────────────────
  // 注意：流式中也做拆分，避免 runFinished 切换时最后一条 step 在
  // ProcessSection ↔ Result section 之间跨父节点迁移导致卸载重建 → 闪白。
  // 代价：流式中新 step 到来时，上一条 result step 会迁回 process，
  // 但该时刻被新内容到达掩盖，视觉上不明显。
  let processStepIndices: number[]
  let resultStepIndex: number | null

  if (lastContentIndex === -1) {
    processStepIndices = items.map((_, i) => i)
    resultStepIndex = null
  } else {
    processStepIndices = items.map((_, i) => i).filter((i) => i !== lastContentIndex)
    resultStepIndex = lastContentIndex
  }

  // ── Step 3：产物收集（正交维度，跨所有 step 扫 result_file/result_url）
  const seen = new Set<string>()
  const deliverableRows: DeliverableRow[] = []
  let isConversational = true

  items.forEach((item, stepIndex) => {
    // isConversational = 所有 parts 都不是 tool / reasoning / file。
    // 与 part 类型扫描合在同一个循环里，避免再遍历一次 parts 数组。
    const groups = getAssistantRenderGroups(item.message.parts, true)
    // 用原始 parts（而不是 groups，因为 groups 已经过滤掉 reasoning=false 的
    // 情形；我们要的是「真的没有这些 part」，不是被用户的 showThinking 开关过滤。
    for (const p of item.message.parts) {
      const nonConversationalPart =
        p.type === "reasoning" ||
        p.type === "file" ||
        (p.type === "dynamic-tool" && !isSubagentToolName(p.toolName)) ||
        p.type.startsWith("tool-")
      if (nonConversationalPart) {
        isConversational = false
        break
      }
    }

    for (let idx = 0; idx < groups.length; idx++) {
      const group = groups[idx]
      if (group.kind !== "tool") continue

      if (isResultFileToolPart(group.part)) {
        // ResultFileToolPart 已被守卫收窄：group.part.input 类型正确且 title 存在时一定非空。
        const part = group.part as ResultFileToolPart
        resultFileInputPaths(part.input).forEach((path, pathIndex) => {
          const key = `file:${normalizeDeliverableKey(path)}`
          if (seen.has(key)) return
          seen.add(key)
          deliverableRows.push({
            id: `${part.toolCallId}-${pathIndex}`,
            kind: "file",
            path,
            displayName: part.input.title ?? undefined,
            sourcePart: part,
            sourceStepIndex: stepIndex,
          })
        })
        continue
      }

      if (isResultUrlToolPart(group.part)) {
        // ResultUrlToolPart 守卫收窄后 output_url / title 为必填字段，TS 仍可能因
        // 联合类型分支过多推断失败，这里显式断言 + 空串兜底去重。
        const part = group.part as ResultUrlToolPart
        const url = (part.input as { output_url: string }).output_url ?? ""
        const key = `url:${normalizeDeliverableKey(url)}`
        if (seen.has(key) || !url) continue
        seen.add(key)
        deliverableRows.push({
          id: part.toolCallId,
          kind: "url",
          url,
          displayName: (part.input as { title?: string }).title,
          sourcePart: part,
          sourceStepIndex: stepIndex,
        })
      }
    }
  })

  return {
    items,
    processStepIndices,
    resultStepIndex,
    deliverableRows,
    deliverableCount: deliverableRows.length,
    isConversational,
  }
}

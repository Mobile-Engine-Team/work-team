import { subscribeIdentityRevocation } from "@/app/lib/execution-identity";
/**
 * 用户对 question tool 的回答本地缓存。
 *
 * 引擎侧 `QuestionToolPart.output` 字段类型为 string（非 QuestionMetadata），
 * 无法可靠读取 `output.answers`。客户端在 `respondQuestion` 时把答案同步写入
 * 本 store（key = `QuestionRequest.tool.callID`，即 `QuestionToolPart.toolCallId`），
 * `ToolCluster` 渲染折叠组命名时按 toolCallId 查找。
 *
 * 作用单一：仅供会话折叠组命名使用，不参与消息流。
 */
import { create } from "zustand"

interface QuestionAnswersState {
  /** toolCallId → answers（外层对应 questions[]，内层是该 question 的多选答案） */
  answers: Record<string, string[][]>
  set: (toolCallId: string, answers: string[][]) => void
  clear: (toolCallId: string) => void
}

export const useQuestionAnswersStore = create<QuestionAnswersState>((set) => ({
  answers: {},
  set: (toolCallId, answers) =>
    set((state) => ({
      answers: { ...state.answers, [toolCallId]: answers },
    })),
  clear: (toolCallId) =>
    set((state) => {
      const next = { ...state.answers }
      delete next[toolCallId]
      return { answers: next }
    }),
}))

/** 非组件场景读取（如 respondQuestion 回调里）。 */
export function setQuestionAnswers(toolCallId: string, answers: string[][]): void {
  useQuestionAnswersStore.getState().set(toolCallId, answers)
}

// 身份撤销只清本轮内存，保留订阅者。连接交接不会触发此清理。
subscribeIdentityRevocation(() => {
  useQuestionAnswersStore.setState({ answers: {} });
});

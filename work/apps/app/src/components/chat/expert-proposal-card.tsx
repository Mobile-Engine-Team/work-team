"use memo";

import * as React from "react"
import { Loader2 } from "lucide-react"

import {
  expertProposalReceiptFromToolPart,
  type ExpertProposeChangeToolPart,
} from "@/lib/build-in-tools"
import { t } from "@/i18n"
import { useMessageList, type ExpertProposalView } from "./message-list-provider"

/**
 * 专家修改提案卡片：挂在产生它的那次工具调用的位置。
 *
 * 状态全部派生，渲染层不留存：提案是否仍待确认，由主进程按 proposalId 读回决定
 * （读不到 = 已确认 / 已取消 / 已过期）。切会话、刷新都不需要额外同步，也就
 * 不存在「卡片状态与真实提案漂移」这类问题。
 *
 * 提案结束后不消失成空白，而是回落成一行历史记录 —— 用户滚回去还能看到那一轮到底
 * 提了什么修改。
 */
export function ExpertProposalCard({ part }: { part: ExpertProposeChangeToolPart }) {
  const { expertProposal } = useMessageList()
  const receipt = expertProposalReceiptFromToolPart(part)
  const proposalId = receipt?.proposalId ?? null
  const [view, setView] = React.useState<ExpertProposalView | null>(null)
  const [settled, setSettled] = React.useState(false)
  const [busy, setBusy] = React.useState<"confirm" | "cancel" | null>(null)

  const describe = expertProposal?.describe
  const refresh = React.useCallback(async () => {
    if (!proposalId || !describe) {
      setSettled(true)
      return
    }
    try {
      setView(await describe(proposalId))
    } finally {
      setSettled(true)
    }
  }, [describe, proposalId])

  React.useEffect(() => {
    void refresh()
  }, [refresh])

  // 提案失败的那次调用（没有回执）交回普通工具卡渲染。
  if (!receipt) return null

  const title = t("expert_proposal.title", { name: receipt.expertName })
  if (!settled || !view) {
    return (
      <div className="rounded-lg border border-dls-border bg-dls-surface px-3 py-2 text-xs text-dls-secondary">
        <span className="font-medium text-dls-primary">{title}</span>
        {receipt.summary ? <span className="ml-1.5 break-words">{receipt.summary}</span> : null}
      </div>
    )
  }

  const act = async (action: "confirm" | "cancel") => {
    if (!expertProposal || busy) return
    setBusy(action)
    try {
      await (action === "confirm"
        ? expertProposal.confirm(view.proposalId)
        : expertProposal.cancel(view.proposalId))
    } finally {
      setBusy(null)
      await refresh()
    }
  }

  return (
    <div
      className="rounded-lg border border-blue-7/40 bg-blue-2/15 px-3 py-2 text-xs text-dls-primary"
      role="group"
      aria-label={title}
    >
      <div className="font-medium">{title}</div>
      <div className="mt-0.5 break-words text-dls-secondary">{view.summary}</div>
      <div className="mt-0.5 text-dls-secondary opacity-80">
        {`revision ${view.previousRevision.slice(0, 8)} → ${view.proposedRevision.slice(0, 8)}`}
      </div>
      <details className="mt-2 rounded-md border border-current/15 px-2 py-1.5">
        <summary className="cursor-pointer select-none font-medium">
          {t("expert_proposal.show_diff")}
        </summary>
        <pre className="mt-2 max-h-72 overflow-auto whitespace-pre-wrap break-words rounded bg-black/5 p-2 text-[11px] leading-relaxed">
          {view.diff}
        </pre>
      </details>
      <div className="mt-2 flex items-center justify-end gap-2">
        {busy ? <Loader2 className="size-3.5 animate-spin text-dls-secondary" /> : null}
        <button
          type="button"
          className="rounded-md border border-current/30 px-2.5 py-1 font-medium transition-colors hover:bg-black/5 disabled:opacity-50"
          disabled={busy !== null}
          onClick={() => void act("cancel")}
        >
          {t("expert_proposal.cancel")}
        </button>
        <button
          type="button"
          className="rounded-md bg-blue-9 px-2.5 py-1 font-medium text-white transition-colors hover:bg-blue-10 disabled:opacity-50"
          disabled={busy !== null}
          onClick={() => void act("confirm")}
        >
          {t("expert_proposal.confirm")}
        </button>
      </div>
    </div>
  )
}

/** @jsxImportSource react */
import * as React from "react"
import { Clapperboard, Film, Loader2, Users, XCircle } from "lucide-react"

import { cn } from "@/lib/utils"
import { cancelSeedanceTask } from "@/react-app/domains/session/seedance/seedance-driver"
import type {
  SeedanceExpertCardToolPart,
  SeedanceLifecycleToolPart,
  SeedanceResultToolPart,
  SeedanceFailedToolPart,
  SeedanceStatusToolPart,
} from "@/lib/build-in-tools"

const CARD = "rounded-xl border border-dls-border bg-white p-3 dark:bg-dls-canvas"

/** 生成中状态卡：含取消按钮；终态时由 result/failed 卡替换、本卡被移除。 */
export function SeedanceStatusCard({ part }: { part: SeedanceStatusToolPart }) {
  const taskId = part.input.taskId ?? ""
  const queued = Boolean(part.input.queued)
  const [canceling, setCanceling] = React.useState(false)
  return (
    <div className={CARD}>
      <div className="flex items-center gap-2">
        <Loader2 className="size-4 animate-spin text-[var(--mw-brand)]" />
        <span className="text-[13px] font-medium text-dls-text">
          {queued ? "排队中…" : "短剧生成中…"}
        </span>
        {taskId ? (
          <button
            type="button"
            disabled={canceling}
            onClick={() => {
              setCanceling(true)
              void cancelSeedanceTask(taskId)
            }}
            className="ml-auto rounded-md border border-dls-border px-2 py-0.5 text-[11px] text-dls-text-secondary hover:text-dls-text disabled:opacity-50"
          >
            {canceling ? "取消中…" : "取消"}
          </button>
        ) : null}
      </div>
      <div className="mt-1 px-0.5 text-[11px] leading-5 text-dls-text-secondary">
        Seedance 正在创作短剧，通常需要数分钟到十余分钟，请耐心等待。
      </div>
    </div>
  )
}

/** 专家团卡片：展示 Seedance 的 5 位视频专家。 */
export function SeedanceExpertTeamCard({ part }: { part: SeedanceExpertCardToolPart }) {
  const { label, description, icon, experts } = part.input
  const list = Array.isArray(experts) ? experts : []
  return (
    <div className={CARD}>
      <div className="mb-2 flex items-center gap-2">
        <span className="text-lg leading-none">{icon || "🎥"}</span>
        <span className="text-sm font-semibold text-dls-text">{label || "Seedance AI 短剧专家团"}</span>
        <Users className="ml-auto size-4 text-dls-text-secondary" />
      </div>
      {description ? (
        <div className="mb-2 px-0.5 text-xs leading-5 text-dls-text-secondary">{description}</div>
      ) : null}
      <div className="grid grid-cols-1 gap-1.5 sm:grid-cols-2">
        {list.map((e) => (
          <div key={e.id} className="rounded-lg border border-dls-border/70 px-2.5 py-1.5">
            <div className="text-[13px] font-medium text-dls-text">{e.name}</div>
            {e.description ? (
              <div className="truncate text-[11px] text-dls-text-secondary" title={e.description}>
                {e.description}
              </div>
            ) : null}
          </div>
        ))}
      </div>
    </div>
  )
}

const TERMINAL_STATUSES = new Set(["completed", "failed", "agent_completed", "task_completed"])

/** 单个专家的实时生命周期卡片：状态 + 进度 + 媒体缩略。 */
export function SeedanceLifecycleCard({ part }: { part: SeedanceLifecycleToolPart }) {
  const { expertName, status, message, progress, progressText, thumbnails } = part.input
  const done = TERMINAL_STATUSES.has(String(status || ""))
  const failed = String(status || "").includes("failed")
  const thumbs = Array.isArray(thumbnails) ? thumbnails : []
  return (
    <div className={CARD}>
      <div className="flex items-center gap-2">
        {failed ? (
          <XCircle className="size-4 text-red-500" />
        ) : done ? (
          <Clapperboard className="size-4 text-dls-text-secondary" />
        ) : (
          <Loader2 className="size-4 animate-spin text-[var(--mw-brand)]" />
        )}
        <span className="text-[13px] font-medium text-dls-text">{expertName || "专家"}</span>
        {typeof progress === "number" ? (
          <span className="ml-auto text-[11px] tabular-nums text-dls-text-secondary">{progress}%</span>
        ) : null}
      </div>
      {(progressText || message) ? (
        <div className="mt-1 px-0.5 text-[11px] leading-5 text-dls-text-secondary">
          {progressText || message}
        </div>
      ) : null}
      {thumbs.length > 0 ? (
        <div className="mt-2 flex flex-wrap gap-2">
          {thumbs.map((t, i) =>
            t.type === "video" ? (
              <video
                key={`${t.url}-${i}`}
                src={t.url}
                controls
                className="h-20 rounded-md border border-dls-border"
              />
            ) : (
              <img
                key={`${t.url}-${i}`}
                src={t.url}
                alt={t.title || "素材"}
                className="h-20 rounded-md border border-dls-border object-cover"
              />
            ),
          )}
        </div>
      ) : null}
    </div>
  )
}

/** 成片结果卡片：可播放的最终视频。 */
export function SeedanceResultCard({ part }: { part: SeedanceResultToolPart }) {
  const url = part.input.videoUrl?.trim() ?? ""
  const title = part.input.title?.trim() || "短剧成片"
  return (
    <div className={CARD}>
      <div className="mb-2 flex items-center gap-2">
        <Film className="size-4 text-[var(--mw-brand)]" />
        <span className="text-sm font-semibold text-dls-text">{title}</span>
      </div>
      {url ? (
        <video
          src={url}
          controls
          poster={part.input.poster}
          className="w-full rounded-lg border border-dls-border"
        />
      ) : (
        <div className="text-xs text-dls-text-secondary">未获取到成片地址。</div>
      )}
      {url ? (
        <a
          href={url}
          target="_blank"
          rel="noreferrer"
          className={cn("mt-2 inline-block text-xs text-[var(--mw-brand)] hover:underline")}
        >
          在浏览器打开 / 下载
        </a>
      ) : null}
    </div>
  )
}

/** 失败卡片。 */
export function SeedanceFailedCard({ part }: { part: SeedanceFailedToolPart }) {
  const message = part.input.message?.trim() || "短剧视频生成失败。"
  const detail = part.input.detail?.trim()
  return (
    <div className={cn(CARD, "border-red-200")}>
      <div className="flex items-center gap-2">
        <XCircle className="size-4 text-red-500" />
        <span className="text-[13px] font-medium text-dls-text">短剧视频生成失败</span>
      </div>
      <div className="mt-1 px-0.5 text-[12px] leading-5 text-dls-text-secondary">{message}</div>
      {detail ? (
        <details className="mt-1.5 px-0.5">
          <summary className="cursor-pointer text-[11px] text-dls-text-secondary/80">技术详情</summary>
          <pre className="mt-1 whitespace-pre-wrap break-all text-[11px] text-dls-text-secondary/70">{detail}</pre>
        </details>
      ) : null}
    </div>
  )
}

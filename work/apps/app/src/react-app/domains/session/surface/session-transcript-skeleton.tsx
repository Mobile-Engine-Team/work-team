/**
 * 冷缓存会话切换的即时占位：snapshot 在飞（pendingSessionLoad）期间渲染，
 * 替代此前「空数组 → 命中会话内空态 → WelcomeHero 闪现」的错误呈现。
 * 视觉语言对齐 session-page 的 STARTUP_SKELETON_ROWS（dls token 脉冲行），
 * 容器适配转录列（mx-auto max-w-[862px]，由父级 contentRef 提供）。
 */

const ASSISTANT_SKELETON_ROWS = [
  { id: "a", titleWidth: "36%", bodyWidth: "72%" },
  { id: "b", titleWidth: "24%", bodyWidth: "52%" },
] as const;

export function SessionTranscriptSkeleton() {
  return (
    <div className="space-y-4 py-2" role="status" aria-live="polite" aria-label="Loading session">
      {/* user 气泡（右对齐） */}
      <div className="flex justify-end">
        <div className="h-9 w-36 animate-pulse rounded-2xl bg-dls-hover/70" />
      </div>
      {/* assistant 卡片（左对齐） */}
      {ASSISTANT_SKELETON_ROWS.map((row) => (
        <div key={row.id} className="rounded-2xl border border-dls-border bg-dls-hover/40 p-4">
          <div
            className="mb-3 h-3 animate-pulse rounded-full bg-dls-hover/80"
            style={{ width: row.titleWidth }}
          />
          <div className="space-y-2">
            <div className="h-2.5 animate-pulse rounded-full bg-dls-hover/70" />
            <div
              className="h-2.5 animate-pulse rounded-full bg-dls-hover/60"
              style={{ width: row.bodyWidth }}
            />
          </div>
        </div>
      ))}
    </div>
  );
}

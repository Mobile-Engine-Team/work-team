/** @jsxImportSource react */
import { getSessionRowPresentation } from "./sidebar-action-contract";

export function PinnedIndicator({ isPinned }: { isPinned: boolean }) {
  const { iconSrc } = getSessionRowPresentation(isPinned);
  if (!iconSrc) return null;
  return (
    <img
      src={iconSrc}
      alt=""
      className="size-3 shrink-0"
      aria-hidden
    />
  );
}

/** @jsxImportSource react */
import { useEffect } from "react";

/**
 * 弹窗 ESC 关闭（与 `environment-view` / `share-workspace-modal` 同款行为）。
 * 抽成一处：两张上报弹窗共用，避免只改一张时出现「一个能关一个不能」。
 */
export function useEscapeClose(open: boolean, onClose: () => void): void {
  useEffect(() => {
    if (!open) return undefined;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [open, onClose]);
}

import { useState } from "react";
import { Radar } from "lucide-react";

const storageKey = (scope: string) => `mw-active-mode:${scope}`;

/** Local-only active-mode flag. Persistence is static UI state until a backend lands. */
export function useActiveMode(scope: string) {
  const [active, setActive] = useState(() => {
    try {
      return localStorage.getItem(storageKey(scope)) === "1";
    } catch {
      return false;
    }
  });
  const toggle = () => {
    setActive((current) => {
      const next = !current;
      try {
        localStorage.setItem(storageKey(scope), next ? "1" : "0");
      } catch {
        /* ignore quota / private mode */
      }
      return next;
    });
  };
  return [active, toggle] as const;
}

export function activeModeHint(active: boolean) {
  return active
    ? "主动模式已开：智能体按消息内容自行判断是否回复，无需 @"
    : "主动模式已关：仅 @ 智能体，或回复该智能体消息时才会触发";
}

export function ActiveModeToggle({
  active,
  onToggle,
  compact = false,
  disabled = false,
}: {
  active: boolean;
  onToggle: () => void;
  compact?: boolean;
  disabled?: boolean;
}) {
  return (
    <button
      type="button"
      role="switch"
      className={"mw-active-mode" + (compact ? " is-compact" : "") + (active ? " is-on" : "")}
      aria-checked={active}
      aria-label={active ? "关闭主动模式" : "开启主动模式"}
      title={activeModeHint(active)}
      data-guide-target="active-mode"
      disabled={disabled}
      onClick={onToggle}
    >
      <span className="mw-active-mode-glyph" aria-hidden="true">
        <Radar size={compact ? 13 : 14} strokeWidth={2.2} />
        {active && <i className="mw-active-mode-pulse" />}
      </span>
      <span className="mw-active-mode-copy">
        <strong>主动模式</strong>
        {!compact && (
          <small>{active ? "智能体自主判断回复" : "需 @ 或回复才触发"}</small>
        )}
      </span>
      <span className="mw-active-mode-track" aria-hidden="true">
        <i />
      </span>
    </button>
  );
}

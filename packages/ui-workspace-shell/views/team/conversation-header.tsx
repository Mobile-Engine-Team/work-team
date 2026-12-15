import type { ReactNode } from "react";
import { MessageSquare, Search } from "lucide-react";

export function ConversationHeader({ title, badge, mode, actions, panel, onPanel, disabled }: {
  title: string;
  badge?: string;
  mode?: ReactNode;
  actions?: ReactNode;
  disabled?: boolean;
  panel: "" | "search" | "work";
  onPanel: (panel: "search" | "work") => void;
}) {
  return <header className="room-header" aria-label={badge ? `${title} · ${badge}` : title}>
    <div className="room-topic"><h1 title={title}>{title}</h1>{mode}</div>
    <div className="room-header-actions">
      <button type="button" disabled={disabled} aria-label="搜索会话消息" title="搜索会话消息" aria-expanded={panel === "search"} onClick={() => onPanel("search")}><Search size={17}/></button>
      <button type="button" disabled={disabled} aria-label="打开伴随助手" title="伴随助手" aria-expanded={panel === "work"} data-guide-target="room-companion" onClick={() => onPanel("work")}><MessageSquare size={17}/></button>
      {actions}
    </div>
  </header>;
}

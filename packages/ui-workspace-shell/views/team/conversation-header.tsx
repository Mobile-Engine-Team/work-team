import type { ReactNode } from "react";
import { MessageSquare, Search } from "lucide-react";

export function ConversationHeader({ title, leading, badge, detail, actions, panel, onPanel, disabled }: {
  title: string;
  leading?: ReactNode;
  badge?: string;
  detail?: ReactNode;
  actions?: ReactNode;
  disabled?: boolean;
  panel: "" | "search" | "work";
  onPanel: (panel: "search" | "work") => void;
}) {
  return <header className={`room-header${badge ? " room-header-with-identity" : ""}`}>
    <div className="room-topic">{leading}{badge ? <div className="room-identity">
      <div><h1 title={title}>{title}</h1><span className="room-kind">{badge}</span></div>
      {detail && <div className="room-identity-detail">{detail}</div>}
    </div> : <h1 title={title}>{title}</h1>}</div>
    <div className="room-header-actions">
      <button type="button" disabled={disabled} aria-label="搜索会话消息" title="搜索会话消息" aria-expanded={panel === "search"} onClick={() => onPanel("search")}><Search size={17}/></button>
      <button type="button" disabled={disabled} aria-label="打开临时 Work 聊天" title="Work 聊天" aria-expanded={panel === "work"} onClick={() => onPanel("work")}><MessageSquare size={17}/></button>
      {actions}
    </div>
  </header>;
}

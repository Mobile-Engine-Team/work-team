import { useEffect, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { ArrowUpRight, Check, History, Maximize2, Minimize2, PanelsTopLeft, Pin, RefreshCw, SquarePen } from "lucide-react";
import { SidebarResize, useSidebarWidth } from "./sidebar-resize";
import type { Message } from "./schemas";

export function ConversationViewCard({ message, versions, onOpen }: {message: Message; versions: Message[]; onOpen: () => void}) {
  const number = versions.indexOf(message) + 1;
  return <button type="button" className="wb-view-message-card" onClick={onOpen}>
    <span className="wb-view-message-icon"><PanelsTopLeft size={21}/></span>
    <span><strong>{message.result?.view.title || message.prompt}</strong>
      <small>v{number}{message.status === "running" ? " · 正在生成" : versions.at(-1)?.id === message.id ? " · 最新版本" : " · 历史版本"}</small></span>
    <span className="wb-view-message-open">查看视图<ArrowUpRight size={14}/></span>
  </button>;
}

export function ConversationViewPreview({ boards, versions, selected, children,
  onSelect, onEdit, error, generating, onPin, pinDisabled, onRefresh, refreshDisabled }: {
  boards: Message[];
  versions: Message[];
  selected: Message;
  children: ReactNode;
  onSelect: (id: string) => void;
  onEdit: () => void;
  error: string;
  generating: boolean;
  onPin: () => void;
  pinDisabled: boolean;
  onRefresh: () => void;
  refreshDisabled: boolean;
}) {
  const rail = useSidebarWidth("right");
  const [expanded, setExpanded] = useState(false);
  const body = useRef<HTMLDivElement>(null);
  const latest = versions.at(-1) ?? selected;
  const isLatest = latest.id === selected.id;
  const boardId = selected.viewId ?? selected.id;
  const number = versions.indexOf(selected) + 1;
  const time = selected.result?.generatedAt ?? selected.createdAt;
  useEffect(() => { body.current?.scrollTo({top: 0}); }, [selected.id]);
  return <aside id="wb-view-preview" aria-label="视图预览侧栏"
    className={`wb-view-preview${expanded ? " wb-view-preview-expanded" : ""}`}
    style={rail.width ? {"--wb-preview-width": `${rail.width}px`} as CSSProperties : undefined}>
    {!expanded && <SidebarResize side="right" controls="wb-view-preview" setWidth={rail.setWidth} save={rail.save}/>}
    <header><span><PanelsTopLeft size={17}/><strong>视图预览</strong><small>{boards.length}</small></span>
      <span><button type="button" aria-label={expanded ? "还原视图预览" : "展开视图预览"} onClick={() => setExpanded(!expanded)}>{expanded ? <Minimize2 size={15}/> : <Maximize2 size={15}/>}</button></span>
    </header>
    <div className="wb-view-preview-selection">
      <select aria-label="选择会话视图" value={boardId} onChange={event => {
        const board = boards.find(item => (item.viewId ?? item.id) === event.target.value);
        if (board) onSelect(board.id);
      }}>
        {boards.map(board => <option key={board.id} value={board.viewId ?? board.id}>{board.result?.view.title || board.prompt}</option>)}
      </select>
      <select aria-label="选择视图版本" value={selected.id} onChange={event => onSelect(event.target.value)}>
        {versions.map((version, index) => <option key={version.id} value={version.id}>{`v${index + 1}${version.id === latest.id ? " · 最新版本" : ""}`}</option>).reverse()}
      </select>
    </div>
    <div className="wb-view-preview-revision">
      <span>{isLatest ? <Check size={13}/> : <History size={13}/>}<strong>v{number}</strong>{isLatest ? (generating ? "正在生成" : "最新版本") : "历史版本"}<time dateTime={time}>{new Date(time).toLocaleString("zh-CN")}</time></span>
      {!isLatest && <button type="button" onClick={() => onSelect(latest.id)}>回到最新版<ArrowUpRight size={12}/></button>}
    </div>
    <div className="wb-view-preview-body" ref={body}>{children}</div>
    {error && <p className="wb-view-error" role="alert">{error}</p>}
    <footer><span><button type="button" onClick={onPin} disabled={pinDisabled}><Pin size={13}/>固定视图</button>
      <button type="button" onClick={onRefresh} disabled={refreshDisabled} aria-label="重新查询并生成新版本"><RefreshCw size={13}/>重新查询</button></span>
      <button type="button" disabled={generating} onClick={onEdit}><SquarePen size={14}/>在会话中修改</button></footer>
  </aside>;
}

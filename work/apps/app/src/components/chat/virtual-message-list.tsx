import * as React from "react";
import { defaultRangeExtractor, useVirtualizer, type Range } from "@tanstack/react-virtual";
import { isMessageGroup, messageListItemKey, type MessageListItem } from "./utils";
import { createMessageViewState, MessageViewStateContext } from "./message-view-state";

/** 短对话保持普通布局；长对话只挂载视窗、预读区及当前交互所需行。 */
export const MESSAGE_VIRTUALIZATION_THRESHOLD = 80;

function createKeyIndex() {
  let current: { keys: string[]; getItemKey: (index: number) => string } = { keys: [], getItemKey: () => "" };
  return (items: MessageListItem[]) => {
    if (current.keys.length === items.length && items.every((item, index) => messageListItemKey(item) === current.keys[index])) return current;
    const keys = items.map(messageListItemKey);
    current = { keys, getItemKey: index => keys[index] };
    return current;
  };
}

export function messageWindowRange(range: Range, pinned: readonly number[], selection: readonly number[] = []) {
  const indices = new Set(defaultRangeExtractor(range));
  for (const index of pinned) if (index >= 0 && index < range.count) indices.add(index);
  if (selection.length) {
    const start = Math.min(range.startIndex, ...selection);
    const end = Math.max(range.endIndex, ...selection);
    for (let index = start; index <= end; index++) indices.add(index);
  }
  return [...indices].sort((a, b) => a - b);
}

export function VirtualMessageList({ items, searchActive, pinnedIndices = [], children }: {
  items: MessageListItem[];
  searchActive: boolean;
  /** 视窗外也必须保持挂载的行（如当前轮异常卡的 portal 挂载点），越界索引忽略。 */
  pinnedIndices?: readonly number[];
  children: (item: MessageListItem, index: number) => React.ReactNode;
}) {
  const rootRef = React.useRef<HTMLDivElement>(null);
  const [scroller, setScroller] = React.useState<HTMLElement | null>(null);
  const [scrollMargin, setScrollMargin] = React.useState(0);
  const [selection, setSelection] = React.useState<string[]>([]);
  const [focusedKey, setFocusedKey] = React.useState<string | null>(null);
  const anchor = React.useRef<{ key: string; top: number } | null>(null);
  const [restoreTarget, setRestoreTarget] = React.useState<{ key: string; top: number } | null>(null);
  const firstKey = items[0] ? messageListItemKey(items[0]) : null;
  const previousFirstKey = React.useRef(firstKey);
  const viewStates = React.useMemo(() => new Map<string, ReturnType<typeof createMessageViewState>>(), []);
  const keyIndex = React.useMemo(createKeyIndex, []);
  const { keys, getItemKey } = keyIndex(items);
  const enabled = items.length > MESSAGE_VIRTUALIZATION_THRESHOLD && !searchActive;
  const prepended = previousFirstKey.current !== firstKey;
  // 当前用户消息必须在视窗外也可被发送后的置顶动作找到；最新回复承担活动与审批。
  const latestUser = items.findLastIndex(item => !isMessageGroup(item) && "message" in item && item.message.role === "user");
  const pinned = [items.length - 1, latestUser, ...pinnedIndices, focusedKey ? keys.indexOf(focusedKey) : -1,
    prepended && anchor.current ? keys.indexOf(anchor.current.key) : -1,
    restoreTarget ? keys.indexOf(restoreTarget.key) : -1];
  const selectedIndices = selection.map(key => keys.indexOf(key)).filter(index => index >= 0);
  const virtualizer = useVirtualizer({
    count: items.length,
    getScrollElement: () => scroller,
    initialRect: { width: 0, height: 800 },
    getItemKey,
    estimateSize: () => 180,
    scrollMargin,
    scrollPaddingStart: restoreTarget?.top ?? 0,
    overscan: 5,
    // 搜索沿用全量 DOM 高亮契约，但保持同一组测高与行身份，退出搜索不重建布局。
    rangeExtractor: range => enabled ? messageWindowRange(range, pinned, selectedIndices) : keys.map((_, index) => index),
  });

  React.useLayoutEffect(() => {
    const root = rootRef.current;
    if (!root) return;
    const container = root.closest<HTMLElement>("[data-session-messages]");
    setScroller(container);
    if (container) setScrollMargin(root.getBoundingClientRect().top - container.getBoundingClientRect().top + container.scrollTop);
  }, []);

  React.useEffect(() => {
    const root = rootRef.current;
    if (!root || !scroller) return;
    const readAnchor = () => {
      const top = scroller.getBoundingClientRect().top;
      const rows = root.querySelectorAll<HTMLElement>("[data-transcript-row]");
      for (const row of rows) {
        const rect = row.getBoundingClientRect();
        if (rect.bottom > top) {
          anchor.current = { key: row.dataset.transcriptRow!, top: rect.top - top };
          break;
        }
      }
    };
    const readSelection = () => {
      const selected = document.getSelection();
      const rowKey = (node: Node | null) => {
        const element = node instanceof Element ? node : node?.parentElement;
        const row = element?.closest<HTMLElement>("[data-transcript-row]");
        return row && root.contains(row) ? row.dataset.transcriptRow : undefined;
      };
      const indices = selected && !selected.isCollapsed
        ? [rowKey(selected.anchorNode), rowKey(selected.focusNode)].filter(key => key !== undefined) : [];
      setSelection(previous => previous.join() === indices.join() ? previous : indices);
    };
    scroller.addEventListener("scroll", readAnchor, { passive: true });
    document.addEventListener("selectionchange", readSelection);
    return () => {
      scroller.removeEventListener("scroll", readAnchor);
      document.removeEventListener("selectionchange", readSelection);
    };
  }, [scroller]);

  React.useLayoutEffect(() => {
    if (prepended) setRestoreTarget(anchor.current);
    previousFirstKey.current = firstKey;
  }, [firstKey, prepended, scroller]);

  React.useLayoutEffect(() => {
    if (!restoreTarget) return;
    const index = keys.indexOf(restoreTarget.key);
    // 交给同一虚拟列表处理测高后的校正，避免浏览器锚定与手写 scrollTop 争抢。
    if (index >= 0) virtualizer.scrollToIndex(index, { align: "start", behavior: "auto" });
  }, [restoreTarget, virtualizer]);

  React.useEffect(() => {
    const alive = new Set(keys);
    for (const key of viewStates.keys()) if (!alive.has(key)) viewStates.delete(key);
  }, [keys, viewStates]);

  const renderRow = (index: number) => {
    const key = keys[index];
    let state = viewStates.get(key);
    if (!state) viewStates.set(key, state = createMessageViewState());
    return <MessageViewStateContext.Provider value={state}>{children(items[index], index)}</MessageViewStateContext.Provider>;
  };

  const rows = virtualizer.getVirtualItems();
  let end = scrollMargin;
  return <div ref={rootRef} data-virtual-message-list={enabled ? "true" : "false"}
    style={{ overflowAnchor: "none" }}
    onFocusCapture={event => setFocusedKey(event.target.closest<HTMLElement>("[data-transcript-row]")?.dataset.transcriptRow ?? null)}>
    {rows.map(row => {
      const gap = Math.max(0, row.start - end);
      end = row.end;
      return <React.Fragment key={row.key}>
        {gap > 0 && <div aria-hidden style={{ height: gap }} />}
        <div data-index={row.index} data-transcript-row={keys[row.index]} ref={virtualizer.measureElement} className="pb-2">
          {renderRow(row.index)}
        </div>
      </React.Fragment>;
    })}
    <div aria-hidden style={{ height: Math.max(0, virtualizer.getTotalSize() + scrollMargin - end) }} />
  </div>;
}

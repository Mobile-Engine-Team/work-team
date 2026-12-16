import { useCallback, useRef, useState, type SetStateAction } from "react";

/** 高亮位置和定位意图一起更新，鼠标悬停不请求滚动。 */
export function useComposerMenuSelection() {
  const [selection, setSelection] = useState({ index: 0, reveal: true });
  const menuItemRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const setMenuIndex = useCallback((next: SetStateAction<number>, reveal = true) => {
    setSelection((current) => {
      const index = typeof next === "function" ? next(current.index) : next;
      return current.index === index && current.reveal === reveal ? current : { index, reveal };
    });
  }, []);
  const revealSelectedMenuItem = useCallback(() => {
    if (selection.reveal) menuItemRefs.current[selection.index]?.scrollIntoView({ block: "nearest" });
  }, [selection]);
  return { menuIndex: selection.index, setMenuIndex, menuItemRefs, revealSelectedMenuItem };
}

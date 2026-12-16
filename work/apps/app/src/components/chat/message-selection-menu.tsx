"use client"

import * as React from "react"
import { createPortal } from "react-dom"

export type SelectionMenuItem = {
  key: string
  label: React.ReactNode
  icon?: React.ReactNode
  /** 置灰不可点（沿用右键菜单「禁用置灰而非隐藏」约定）。 */
  disabled?: boolean
  onSelect: () => void
}

/**
 * 对话消息区「选中文本 → 右键」菜单。菜单状态与关闭逻辑收敛到独立 hook，
 * 避免堆进 message-list；后续新增操作（引用、翻译等）只需追加 menuItems。
 */
export function useMessageSelectionMenu() {
  const [menu, setMenu] = React.useState<{ x: number; y: number } | null>(null)

  // 仅当存在非空选区时拦截右键，弹出跟随鼠标位置的菜单。
  const onContextMenu = React.useCallback((e: React.MouseEvent) => {
    const selection = window.getSelection()
    if (selection && selection.toString().trim()) {
      e.preventDefault()
      setMenu({ x: e.clientX, y: e.clientY })
    }
  }, [])

  const close = React.useCallback(() => setMenu(null), [])

  return {
    contextMenuProps: { onContextMenu },
    renderMenu: ({ items }: { items: SelectionMenuItem[] }) =>
      menu ? (
        <SelectionMenu x={menu.x} y={menu.y} items={items} onClose={close} />
      ) : null,
  }
}

/**
 * 「选中文本 → 右键」菜单弹层。消息列表与输入框右键菜单（composer-context-menu）
 * 共用同一份弹层样式；输入框贴窗口底部，弹层有越界翻转兜底。
 */
export function SelectionMenu({
  x,
  y,
  items,
  onClose,
}: {
  x: number
  y: number
  items: SelectionMenuItem[]
  onClose: () => void
}) {
  const rootRef = React.useRef<HTMLDivElement | null>(null)
  const [position, setPosition] = React.useState({ x, y })

  // 弹层按鼠标点渲染后测量尺寸做视口兜底：贴右缘左移、贴底缘上翻
  // （输入框在窗口底部，右键菜单向下展开会溢出视口被裁剪）。
  // useLayoutEffect 在绘制前调整，不产生位置闪烁。
  React.useLayoutEffect(() => {
    const element = rootRef.current
    if (!element) return
    const rect = element.getBoundingClientRect()
    const clampedX = Math.max(8, Math.min(x, window.innerWidth - rect.width - 8))
    const clampedY = y + rect.height > window.innerHeight - 8 ? Math.max(8, y - rect.height) : y
    setPosition({ x: clampedX, y: clampedY })
  }, [x, y])

  // 点击菜单外部 / ESC / 滚动时关闭；点击菜单内部不关闭，保证 item 的 click 生效。
  React.useEffect(() => {
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target as Node | null
      if (rootRef.current && target && !rootRef.current.contains(target)) {
        onClose()
      }
    }
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose()
    }
    const onScroll = () => onClose()
    window.addEventListener("pointerdown", onPointerDown, true)
    window.addEventListener("keydown", onKeyDown)
    window.addEventListener("scroll", onScroll, true)
    return () => {
      window.removeEventListener("pointerdown", onPointerDown, true)
      window.removeEventListener("keydown", onKeyDown)
      window.removeEventListener("scroll", onScroll, true)
    }
  }, [onClose])

  // Portal 到 document.body：MessageList 根节点带 `@container/message-list`
  // （container-type → 隐含 contain: layout），会成为固定定位后代的包含块——
  // 内联渲染时菜单相对容器定位并被外层 overflow 裁剪而不可见。脱离后 fixed
  // 恢复相对视口，保证跟随鼠标且不被任何祖先滚动容器裁剪。
  return createPortal(
    <div
      ref={rootRef}
      className="fixed z-50 flex min-w-[90px] flex-col rounded-md border border-dls-border bg-[var(--mw-dropdown-surface)] py-1 shadow-[var(--dls-shell-shadow)]"
      style={{ left: position.x, top: position.y }}
      onContextMenu={(e) => e.preventDefault()}
    >
      {items.map((item) => (
        <button
          key={item.key}
          type="button"
          disabled={item.disabled}
          onClick={() => {
            item.onSelect()
            onClose()
          }}
          className="flex w-full items-center gap-2 px-3 py-2 justify-center text-[13px] text-dls-text transition-colors hover:bg-dls-hover disabled:pointer-events-none disabled:opacity-50"
        >
          {item.icon}
          {item.label}
        </button>
      ))}
    </div>,
    document.body,
  )
}

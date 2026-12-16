import * as React from "react";
import { ClipboardPaste, Copy } from "lucide-react";

import { invokeDesktopPaste, probeDesktopClipboardHasContent } from "@/app/lib/desktop";
import { toast } from "@/components/ui/sonner";
import { t } from "@/i18n";
import {
  SelectionMenu,
  type SelectionMenuItem,
} from "@/components/chat/message-selection-menu";

const IMAGE_TYPE_EXTENSIONS: Record<string, string> = {
  "image/png": "png",
  "image/jpeg": "jpg",
  "image/webp": "webp",
  "image/gif": "gif",
};

function clipboardImageFileName(imageType: string) {
  const extension = IMAGE_TYPE_EXTENSIONS[imageType] ?? (imageType.slice("image/".length) || "png");
  return `clipboard.${extension}`;
}

/**
 * 探测剪贴板是否有可能粘贴的内容。桌面端走主进程按格式判断（Electron 渲染进程
 * 的 navigator.clipboard 读不到图片与文件）；web 端回退 Web Clipboard API。
 * 读不到时按不可粘贴处理，不打断用户。导出仅供回归测试。
 */
export async function probeClipboardHasContent(): Promise<boolean> {
  try {
    return await probeDesktopClipboardHasContent();
  } catch {
    try {
      const text = await navigator.clipboard.readText();
      if (text.trim()) return true;
      if (typeof navigator.clipboard.read === "function") {
        const items = await navigator.clipboard.read();
        return items.some((item) => item.types.some((type) => type.startsWith("image/")));
      }
      return false;
    } catch {
      return false;
    }
  }
}

type ComposerEditContextMenuProps = {
  /** 触发区内容：Lexical 编辑器（编辑区原 DOM 结构不变，仅由触发器 div 承载）。 */
  children: React.ReactNode;
  readOnly?: boolean;
  /** 与 Ctrl+V 粘图同源的附件入口（composer 内 addAttachments，web 回退路径使用）。 */
  onAddAttachments: (files: File[]) => void | Promise<void>;
};

/**
 * 输入框编辑区右键菜单（复制 / 粘贴）。
 *
 * Electron 渲染进程没有原生右键菜单，编辑区右键原本完全无响应；弹层复用消息区
 * 「选中文本 → 右键」菜单（message-selection-menu 的 SelectionMenu），样式与其
 * 保持一致。桌面端粘贴由主进程派发原生粘贴（webContents.paste，焦点竞态见
 * invokeDesktopPaste），文本 / 图片 / 文件 / 富文本全部等同 Ctrl+V，走 composer
 * onPaste 策略 + Lexical 插入 + 长文本 chip 收敛，不另开插入通道；web 端回退
 * Web Clipboard API（合成 ClipboardEvent 贴文本、ClipboardItem 贴图片）。
 */
export function ComposerEditContextMenu({ children, onAddAttachments, readOnly = false }: ComposerEditContextMenuProps) {
  const zoneRef = React.useRef<HTMLDivElement>(null);
  const selectionTextRef = React.useRef("");
  const probeSeqRef = React.useRef(0);
  const [menuPosition, setMenuPosition] = React.useState<{ x: number; y: number } | null>(null);
  const [canPaste, setCanPaste] = React.useState(false);

  const handleContextMenu = React.useCallback((event: React.MouseEvent) => {
    event.preventDefault();
    const selectionText = window.getSelection()?.toString() ?? "";
    selectionTextRef.current = selectionText;
    setCanPaste(false);
    setMenuPosition({ x: event.clientX, y: event.clientY });
    // 异步探测剪贴板内容，派生「粘贴」可用态；序号守卫防止慢返回的旧探测
    // 覆盖最新一次探测结果。
    const probeSeq = ++probeSeqRef.current;
    void (async () => {
      const hasContent = await probeClipboardHasContent();
      if (probeSeqRef.current === probeSeq) setCanPaste(hasContent);
    })();
  }, []);

  const closeMenu = React.useCallback(() => setMenuPosition(null), []);

  const handleCopy = React.useCallback(() => {
    const text = selectionTextRef.current;
    if (!text) return;
    void navigator.clipboard.writeText(text);
    toast.success(t("config.copied"));
  }, []);

  const handlePaste = React.useCallback(() => {
    void (async () => {
      try {
        const editable = zoneRef.current?.querySelector<HTMLElement>('[contenteditable="true"]');
        if (!editable) return;
        // 桌面端：菜单项 button 在 mousedown 时抢走了编辑器焦点，原生粘贴只会
        // 落在当前聚焦元素上，先把焦点还原到编辑器再交给主进程派发原生粘贴。
        try {
          editable.focus();
          await invokeDesktopPaste();
          return;
        } catch {
          // 非桌面（web）回退 Web Clipboard API 路径。
        }
        const text = await navigator.clipboard.readText();
        if (text) {
          editable.focus();
          const transfer = new DataTransfer();
          transfer.setData("text/plain", text);
          editable.dispatchEvent(
            new ClipboardEvent("paste", { bubbles: true, cancelable: true, clipboardData: transfer }),
          );
          return;
        }
        if (typeof navigator.clipboard.read !== "function") return;
        const items = await navigator.clipboard.read();
        for (const item of items) {
          const imageType = item.types.find((type) => type.startsWith("image/"));
          if (!imageType) continue;
          const blob = await item.getType(imageType);
          await onAddAttachments([new File([blob], clipboardImageFileName(imageType), { type: imageType })]);
          return; // 只取第一张图片。
        }
      } catch {
        // 剪贴板读取失败时静默降级。
      }
    })();
  }, [onAddAttachments]);

  // 与消息区右键菜单同口径：无选中内容时「复制」不显示（只留「粘贴」）。
  const menuItems: SelectionMenuItem[] = [];
  if (selectionTextRef.current.length > 0) {
    menuItems.push({
      key: "copy",
      label: t("config.copy"),
      icon: <Copy size={14} />,
      onSelect: handleCopy,
    });
  }
  menuItems.push({
    key: "paste",
    label: t("composer.context_paste"),
    icon: <ClipboardPaste size={14} />,
    disabled: readOnly || !canPaste,
    onSelect: handlePaste,
  });

  return (
    <div ref={zoneRef} className="px-6 pb-3 pt-[23px]" onContextMenu={handleContextMenu}>
      {children}
      {menuPosition ? (
        <SelectionMenu x={menuPosition.x} y={menuPosition.y} items={menuItems} onClose={closeMenu} />
      ) : null}
    </div>
  );
}

/** @jsxImportSource react */
import { useCallback, useEffect, useRef, useState } from "react";
import { Image as ImageIcon } from "lucide-react";

import { toast } from "@/components/ui/sonner";
import { t } from "@/i18n";
import { cn } from "@/lib/utils";

import { compressFeedbackImage, type CompressedFeedbackImage } from "../lib/compress-image";

/** 图片张数上限（需求文档 4.1.2/4.2.2：最多 6 张）。权威校验在主进程
 * （electron/mobilework/feedback-report.mjs 的 FEEDBACK_IMAGE_LIMIT），这里只管交互。 */
export const FEEDBACK_IMAGE_LIMIT = 6;

export interface FeedbackImagesPicker {
  images: CompressedFeedbackImage[];
  imageUrls: string[];
  addFiles: (files: File[]) => Promise<void>;
  removeImage: (index: number) => void;
  handlePaste: (event: React.ClipboardEvent<HTMLTextAreaElement>) => void;
  reset: () => void;
}

/**
 * 图片选择/粘贴/压缩与缩略图状态。设置页「一键上报」与任务级「意见反馈」
 * 两个弹窗共享同一交互（高保真 3:10494 / 36:03065 同构）。
 */
export function useFeedbackImages(): FeedbackImagesPicker {
  const [images, setImages] = useState<CompressedFeedbackImage[]>([]);
  const [imageUrls, setImageUrls] = useState<string[]>([]);

  // 缩略图对象 URL：随图片列表重建并回收（bytes 是压缩后的 JPEG）。
  useEffect(() => {
    const urls = images.map((image) =>
      URL.createObjectURL(new Blob([image.bytes], { type: "image/jpeg" })),
    );
    setImageUrls(urls);
    return () => {
      for (const url of urls) URL.revokeObjectURL(url);
    };
  }, [images]);

  const addFiles = useCallback(
    async (files: File[]) => {
      const accepted = files.filter((file) => file.type.startsWith("image/"));
      if (accepted.length === 0) return;
      const remaining = FEEDBACK_IMAGE_LIMIT - images.length;
      if (remaining <= 0) {
        toast.info(t("mw_settings.issue_feedback.image_limit", { count: FEEDBACK_IMAGE_LIMIT }));
        return;
      }
      if (accepted.length > remaining) {
        toast.info(t("mw_settings.issue_feedback.image_limit", { count: FEEDBACK_IMAGE_LIMIT }));
      }
      const compressed: CompressedFeedbackImage[] = [];
      for (const file of accepted.slice(0, remaining)) {
        try {
          compressed.push(await compressFeedbackImage(file, images.length + compressed.length));
        } catch {
          toast.error(t("mw_settings.issue_feedback.image_failed"));
        }
      }
      if (compressed.length === 0) return;
      setImages((previous) =>
        [...previous, ...compressed].map((image, index) => ({
          ...image,
          name: `image-${index + 1}.jpg`,
        })),
      );
    },
    [images.length],
  );

  const removeImage = useCallback((index: number) => {
    setImages((previous) =>
      previous
        .filter((_, i) => i !== index)
        .map((image, i) => ({ ...image, name: `image-${i + 1}.jpg` })),
    );
  }, []);

  const handlePaste = useCallback(
    (event: React.ClipboardEvent<HTMLTextAreaElement>) => {
      const files = Array.from(event.clipboardData?.files ?? []).filter((file) =>
        file.type.startsWith("image/"),
      );
      if (files.length > 0) {
        event.preventDefault();
        void addFiles(files);
      }
    },
    [addFiles],
  );

  const reset = useCallback(() => setImages([]), []);

  return { images, imageUrls, addFiles, removeImage, handlePaste, reset };
}

export interface FeedbackContentFieldProps {
  value: string;
  onChange: (value: string) => void;
  maxLength: number;
  picker: FeedbackImagesPicker;
  /** textarea 高度类（任务级弹窗 93、设置页弹窗 136，按各自高保真）。 */
  textareaHeightClass: string;
}

/**
 * 意见反馈输入框（高保真 3:10494 / 36:03065 同构）：文本、缩略图（40×40、
 * 间距 10、右上角圆形删除钮）、「上传图片 (n/6)」按钮与字数行在同一描边框内，
 * 缩略图行位于按钮行上方；支持粘贴剪贴板图片与点击选择本地图片。
 */
export function FeedbackContentField(props: FeedbackContentFieldProps) {
  const { value, onChange, maxLength, picker, textareaHeightClass } = props;
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  return (
    <div className="flex flex-col gap-4 rounded-[4px] border border-[var(--mw-gray-6)] p-4 dark:border-[var(--mw-settings-nav-active)]">
      <textarea
        value={value}
        maxLength={maxLength}
        onChange={(event) => onChange(event.target.value.slice(0, maxLength))}
        onPaste={picker.handlePaste}
        placeholder={t("mw_settings.help.report_content_placeholder")}
        className={cn(
          "w-full resize-none bg-transparent text-[14px] leading-[22px] text-[var(--mw-gray-1)] outline-none placeholder:text-[var(--mw-gray-4)]",
          textareaHeightClass,
        )}
      />
      {picker.images.length > 0 ? (
        <div className="flex flex-wrap gap-[10px]">
          {picker.images.map((image, index) => (
            <div key={image.name} className="relative">
              <img
                src={picker.imageUrls[index]}
                alt=""
                className="size-10 rounded-[2px] object-cover"
              />
              <button
                type="button"
                aria-label={t("mw_settings.issue_feedback.remove_image")}
                onClick={() => picker.removeImage(index)}
                className="absolute -right-1 -top-1 flex size-4 items-center justify-center"
              >
                <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true">
                  <circle cx="8" cy="8" r="7.5" fill="#CAD0D6" />
                  <path
                    d="M5.6 5.6l4.8 4.8M10.4 5.6l-4.8 4.8"
                    stroke="#FFFFFF"
                    strokeWidth="1.4"
                    strokeLinecap="round"
                  />
                </svg>
              </button>
            </div>
          ))}
        </div>
      ) : null}
      <div className="flex items-center justify-between">
        <button
          type="button"
          onClick={() => fileInputRef.current?.click()}
          className="flex items-center gap-[4px] rounded-full border border-[var(--mw-gray-6)] bg-[var(--mw-surface)] px-2 py-[3px] text-[12px] leading-5 text-[var(--mw-gray-2)] hover:bg-[var(--mw-gray-9)] dark:border-[var(--mw-settings-nav-active)] dark:bg-[var(--mw-settings-nav-surface)] dark:text-[var(--mw-welcome-subtitle)] dark:hover:bg-[var(--mw-settings-nav-active)]"
        >
          <ImageIcon size={14} className="shrink-0" />
          {t("mw_settings.issue_feedback.upload_image", {
            count: picker.images.length,
            max: FEEDBACK_IMAGE_LIMIT,
          })}
        </button>
        <span className="text-[12px] leading-5 text-[var(--mw-gray-4)]">
          {value.length}/{maxLength}
        </span>
      </div>
      <input
        ref={fileInputRef}
        type="file"
        accept="image/*"
        multiple
        className="hidden"
        onChange={(event) => {
          void picker.addFiles(Array.from(event.target.files ?? []));
          event.target.value = "";
        }}
      />
    </div>
  );
}

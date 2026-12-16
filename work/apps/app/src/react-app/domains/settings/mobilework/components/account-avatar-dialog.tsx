/** @jsxImportSource react */
import { useEffect, useRef, useState, type RefObject } from "react";
import { Dialog as DialogPrimitive } from "@base-ui/react/dialog";
import { Upload, X, ZoomIn, ZoomOut } from "lucide-react";

import { Dialog, DialogOverlay, DialogPortal } from "@/components/ui/dialog";
import { toast } from "@/components/ui/sonner";
import { cn } from "@/lib/utils";
import { AccountAvatar } from "@/react-app/design-system/account-avatar";
import { t } from "@/i18n";

import {
  AVATAR_CROP_SIZE,
  AVATAR_SCALE_MAX,
  AVATAR_SCALE_MIN,
  AVATAR_SCALE_STEP,
  frameCenter,
  initialCropView,
  zoomCropView,
  type CropSource,
  type CropView,
} from "../lib/avatar-crop";
import { AVATAR_FILE_ACCEPT, validateAvatarFile, type AvatarFileRejection } from "../lib/avatar-file";
import { prepareCropSource, renderAvatarOutput } from "../lib/avatar-image";
import { MW_DARK_BRAND_BUTTON, MwButton } from "../kit";
import { AvatarCropViewport } from "./avatar-crop-viewport";

/** 拒绝原因到文案键；Record 保证穷尽，将来多一种原因会在编译期报错。 */
const FILE_REJECTION_KEYS: Record<AvatarFileRejection, string> = {
  format: "mw_settings.account.avatar_format_invalid",
  size: "mw_settings.account.avatar_too_large",
};

/** 还没选图时的占位视图（1:1 源，等价于铺满），取景框此时只回显当前头像。 */
const EMPTY_VIEW: CropView = initialCropView({ width: AVATAR_CROP_SIZE, height: AVATAR_CROP_SIZE });

/** 返回是否保存成功；失败时弹窗不关，让用户重试。 */
type SaveAvatar = (dataUrl: string) => boolean;

/**
 * 「修改头像」弹窗（SRS「头像修改」）：选本机图片、圆形取景区内缩放拖动、按 1:1 保存。
 * 取景框口径与缩放范围见 `../lib/avatar-crop`；头像怎么落地由调用方的 `onSave` 决定。
 */
export function AccountAvatarDialog(props: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  glyph: string;
  /** 还没选图时取景框里回显的当前头像。 */
  currentAvatarSrc: string | null;
  onSave: SaveAvatar;
}) {
  const [source, setSource] = useState<CropSource | null>(null);
  const [view, setView] = useState<CropView | null>(null);
  // 隐藏输入框归本组件所有：「本地上传」按钮与「打开即唤起」共用同一个 ref。
  const inputRef = useRef<HTMLInputElement | null>(null);

  // 关窗即丢弃本次编辑（取消、关闭按钮、点遮罩都走这里）。
  useEffect(() => {
    if (props.open) return;
    setSource(null);
    setView(null);
  }, [props.open]);

  const loadFile = async (file: File) => {
    const rejection = validateAvatarFile(file);
    if (rejection) {
      toast.error(t(FILE_REJECTION_KEYS[rejection]));
      return;
    }
    try {
      const next = await prepareCropSource(file);
      setSource(next);
      setView(initialCropView(next));
    } catch (error) {
      console.error("[avatar] failed to read the picked image", error);
      toast.error(t("mw_settings.account.avatar_load_failed"));
    }
  };

  const zoom = (factor: number) => {
    if (!source || !view) return;
    setView(zoomCropView(view, source, view.scale * factor, frameCenter()));
  };

  const handleSave = () => {
    if (!source || !view) return;
    let dataUrl: string;
    try {
      dataUrl = renderAvatarOutput(source, view);
    } catch (error) {
      console.error("[avatar] failed to render the cropped avatar", error);
      toast.error(t("mw_settings.account.avatar_save_failed"));
      return;
    }
    if (!props.onSave(dataUrl)) {
      toast.error(t("mw_settings.account.avatar_save_failed"));
      return;
    }
    props.onOpenChange(false);
  };

  return (
    <Dialog open={props.open} onOpenChange={props.onOpenChange}>
      <DialogPortal>
        {/* 嵌在设置弹窗（z-50）里：遮罩 z-55 罩住设置页、本弹窗 z-60；点遮罩按 SRS 放弃编辑并关窗。 */}
        <DialogOverlay forceRender className="z-[55] bg-[var(--mw-settings-overlay)] backdrop-blur-sm" />
        <DialogPrimitive.Popup
          aria-label={t("mw_settings.account.avatar_change")}
          className="fixed start-1/2 top-1/2 z-[60] flex w-[min(576px,calc(100%-2rem))] -translate-x-1/2 -translate-y-1/2 flex-col gap-6 rounded-[8px] border border-[var(--mw-gray-6)] bg-[var(--mw-dialog-surface)] p-6 shadow-[var(--mw-account-dialog-shadow)] outline-none"
        >
          <header className="flex h-7 items-center justify-between gap-3">
            <h2 className="min-w-0 truncate text-[20px] font-semibold leading-7 text-[var(--mw-gray-1)]">
              {t("mw_settings.account.avatar_change")}
            </h2>
            <DialogPrimitive.Close
              aria-label={t("mw_settings.common.close")}
              className="flex size-6 shrink-0 items-center justify-center rounded-[4px] text-[var(--mw-gray-3)] hover:bg-[var(--mw-hover)] hover:text-[var(--mw-gray-1)]"
            >
              <X className="size-3.5" />
            </DialogPrimitive.Close>
          </header>

          <div className="flex justify-center">
            <AvatarCropViewport
              source={source}
              view={view ?? EMPTY_VIEW}
              onViewChange={setView}
              label={t("mw_settings.account.avatar_crop_label")}
              fallback={
                <AccountAvatar
                  src={props.currentAvatarSrc}
                  size={AVATAR_CROP_SIZE}
                  glyph={props.glyph}
                  tone="gradient"
                />
              }
            />
          </div>

          <AvatarZoomControls
            enabled={source !== null && view !== null}
            scale={view?.scale ?? AVATAR_SCALE_MIN}
            onZoom={zoom}
          />

          <div aria-hidden className="h-px bg-[var(--mw-gray-7)]" />

          <footer className="flex items-center justify-center gap-6">
            <MwButton
              variant="secondary"
              className={cn(
                "h-[34px] w-[132px] gap-2 rounded-[4px] border-[var(--mw-brand)] px-0 text-[16px] text-[var(--mw-brand)] hover:bg-[var(--mw-brand-bg)]",
                MW_DARK_BRAND_BUTTON,
              )}
              onClick={() => inputRef.current?.click()}
            >
              <Upload className="size-[18px]" />
              {t("mw_settings.account.avatar_upload_local")}
            </MwButton>
            <MwButton
              variant="secondary"
              className="h-[34px] w-[132px] px-0 text-[16px]"
              onClick={() => props.onOpenChange(false)}
            >
              {t("mw_settings.common.cancel")}
            </MwButton>
            <MwButton
              className="h-[34px] w-[132px] px-0 text-[16px]"
              disabled={!source}
              onClick={handleSave}
            >
              {t("mw_settings.common.save")}
            </MwButton>
          </footer>

          <AvatarFilePicker
            key={String(props.open)}
            open={props.open}
            inputRef={inputRef}
            onPick={(file) => void loadFile(file)}
          />
        </DialogPrimitive.Popup>
      </DialogPortal>
    </Dialog>
  );
}

/** 底部缩放条：−/+ 两枚放大镜，到 0.2x / 8x 置灰（SRS：达到上限按钮置灰）。 */
function AvatarZoomControls(props: {
  enabled: boolean;
  scale: number;
  onZoom: (factor: number) => void;
}) {
  const { enabled, scale, onZoom } = props;
  const buttonClass =
    "flex h-11 flex-1 items-center justify-center rounded-full text-[var(--mw-gray-2)] transition-colors hover:text-[var(--mw-brand)] disabled:cursor-not-allowed disabled:text-[var(--mw-gray-4)] disabled:hover:text-[var(--mw-gray-4)]";
  return (
    <div className="flex flex-col items-center gap-2">
      <div className="flex w-[223px] items-center rounded-full border border-[var(--mw-gray-7)] bg-[var(--mw-gray-10)]">
        <button
          type="button"
          aria-label={t("mw_settings.account.avatar_zoom_out")}
          className={buttonClass}
          disabled={!enabled || scale <= AVATAR_SCALE_MIN}
          onClick={() => onZoom(1 / AVATAR_SCALE_STEP)}
        >
          <ZoomOut className="size-5" strokeWidth={1.75} />
        </button>
        <span aria-hidden className="h-6 w-px shrink-0 bg-[var(--mw-gray-7)]" />
        <button
          type="button"
          aria-label={t("mw_settings.account.avatar_zoom_in")}
          className={buttonClass}
          disabled={!enabled || scale >= AVATAR_SCALE_MAX}
          onClick={() => onZoom(AVATAR_SCALE_STEP)}
        >
          <ZoomIn className="size-5" strokeWidth={1.75} />
        </button>
      </div>
      <p className="text-[12px] leading-5 text-[var(--mw-gray-3)]">
        {t("mw_settings.account.avatar_zoom_hint")}
      </p>
    </div>
  );
}

/**
 * 隐藏的文件选择器：输入框只在弹窗打开时挂载，所以「挂载」就等于「弹窗刚打开」，
 * 挂载后立刻唤起一次系统选择器（SRS：弹窗打开自动唤起本地文件选择）。
 * key 由调用方按 open 变化，保证每次打开都是一次新挂载；用户取消选择时不会触发 onChange，
 * 弹窗留在原地回显当前头像，用户仍可点「本地上传」重来。
 */
function AvatarFilePicker(props: {
  open: boolean;
  inputRef: RefObject<HTMLInputElement | null>;
  onPick: (file: File) => void;
}) {
  const { open, inputRef, onPick } = props;
  const requestedRef = useRef(false);

  useEffect(() => {
    if (!open || requestedRef.current) return;
    requestedRef.current = true;
    inputRef.current?.click();
  }, [open, inputRef, onPick]);

  return (
    <input
      ref={inputRef}
      type="file"
      accept={AVATAR_FILE_ACCEPT}
      className="hidden"
      onChange={(event) => {
        const input = event.currentTarget;
        const file = input.files?.[0] ?? null;
        input.value = ""; // 允许重新选同一个文件
        if (file) onPick(file);
      }}
    />
  );
}

/**
 * 更新日志弹窗（MasterGo「更新日志」440×370 高保真）。弹窗主体（装饰图、左上标题、
 * 正文滚动区）由 UpdateLogDialogShell / UpdateLogBodySection 提供，强更弹窗复用
 * 同一主体（见 shell/update-prompt-layer.tsx 的 ForceUpdateDialog），两者仅在底部
 * 按钮与右上关闭钮上不同。
 * 两个数据源：
 *   - 缺省渲染 PRODUCT_CHANGELOG 静态品牌日志（帮助与反馈页待接入，
 *     TODO(2026-08-04): 待更新日志功能完善后接入 help.tsx）；
 *   - 传入 entry 时改渲染客户端自动升级链路的单条日志（OTA 的版本号/
 *     更新日期/updateDesc 更新说明），由 shell/update-prompt-layer.tsx
 *     「升级就绪」卡的「更新日志」动作唤起。
 */
/** @jsxImportSource react */
import { Dialog as DialogPrimitive } from "@base-ui/react/dialog";
import { X } from "lucide-react";
import type { ReactNode } from "react";

import { Dialog, DialogOverlay, DialogPortal } from "@/components/ui/dialog";
import { PRODUCT_CHANGELOG } from "@/react-app/shell/brand";
import { t } from "@/i18n";
import changelogDecoration from "@/assets/settings/changelog-decoration.svg";
import changelogDocument from "@/assets/settings/changelog-document.png";
import changelogHeader from "@/assets/settings/changelog-header.png";
import changelogStar from "@/assets/settings/changelog-star.png";

/** 外部数据源的单条日志（客户端自动升级：OTA 返回的版本/日期/更新说明）。 */
export type ChangelogEntryOverride = {
  version: string | null;
  date: string | null;
  notes: string | null;
};

/**
 * 更新日志同款弹窗外壳（440×370：四张装饰图 + 左上标题 + 右上关闭槽，正文/底部
 * 由调用方放）。强更弹窗复用本组件：不接 onOpenChange、不渲染关闭钮 → 不可关闭
 * （Esc/点遮罩均无效），仅底部按钮与「更新日志」不同。
 */
export function UpdateLogDialogShell(props: {
  open: boolean;
  onOpenChange?: (open: boolean) => void;
  title: string;
  /** 标题颜色类（缺省同更新日志的灰字；强更失败模式传错误红）。 */
  titleClassName?: string;
  /** 标题右侧渲染关闭钮（缺省不渲染）。 */
  closable?: boolean;
  children: ReactNode;
}) {
  return (
    <Dialog open={props.open} onOpenChange={(next) => props.onOpenChange?.(next)}>
      <DialogPortal>
        <DialogOverlay className="bg-[var(--mw-settings-overlay)] backdrop-blur-sm" />
        <DialogPrimitive.Popup
          aria-label={props.title}
          className="fixed start-1/2 top-1/2 z-[60] h-[min(370px,calc(100%-2rem))] w-[min(440px,calc(100%-2rem))] -translate-x-1/2 -translate-y-1/2 overflow-hidden rounded-[8px] bg-[var(--mw-surface)] shadow-[var(--mw-component-shadow-2)] outline-none"
        >
          <img
            src={changelogHeader}
            alt=""
            aria-hidden="true"
            className="pointer-events-none absolute inset-x-0 top-0 h-[137px] w-full select-none object-fill opacity-90"
            draggable={false}
          />
          <img
            src={changelogDecoration}
            alt=""
            aria-hidden="true"
            className="pointer-events-none absolute -left-[59px] -top-20 h-[201px] w-[506px] max-w-none select-none"
            draggable={false}
          />
          <img
            src={changelogDocument}
            alt=""
            aria-hidden="true"
            className="pointer-events-none absolute left-[299px] -top-px size-[101px] rotate-[6.94deg] select-none object-contain"
            draggable={false}
          />
          <img
            src={changelogStar}
            alt=""
            aria-hidden="true"
            className="pointer-events-none absolute left-[300px] top-[18px] size-[15px] select-none object-contain"
            draggable={false}
          />
          <img
            src={changelogStar}
            alt=""
            aria-hidden="true"
            className="pointer-events-none absolute left-[359px] top-[69px] size-[29px] select-none object-contain"
            draggable={false}
          />

          <header className="absolute left-6 top-6 z-10 h-7 w-[370px]">
            <h2
              className={`text-[20px] font-semibold leading-7 ${props.titleClassName ?? "text-[var(--mw-gray-1)]"}`}
            >
              {props.title}
            </h2>
            {props.closable ? (
              <DialogPrimitive.Close
                aria-label={t("mw_settings.common.close")}
                className="absolute -right-8 -top-2.5 flex size-6 items-center justify-center rounded-[4px] text-[var(--mw-gray-3)] hover:bg-[var(--mw-hover)]"
              >
                <X size={12} strokeWidth={1.5} />
              </DialogPrimitive.Close>
            ) : null}
          </header>

          {props.children}
        </DialogPrimitive.Popup>
      </DialogPortal>
    </Dialog>
  );
}

/** 弹窗正文滚动区槽位（标题下 213px 高、343px 宽，细滚动条）。 */
export function UpdateLogBodySection(props: { children: ReactNode }) {
  return (
    <section className="absolute left-6 top-[87px] z-10 h-[213px] w-[343px] overflow-y-auto pr-2 [scrollbar-width:thin] [scrollbar-color:var(--mw-gray-7)_transparent] [&::-webkit-scrollbar]:w-1.5 [&::-webkit-scrollbar-track]:bg-transparent [&::-webkit-scrollbar-thumb]:rounded-[4px] [&::-webkit-scrollbar-thumb]:bg-[var(--mw-gray-7)] hover:[&::-webkit-scrollbar-thumb]:bg-[var(--mw-gray-6)]">
      {props.children}
    </section>
  );
}

/** 单条日志正文（版本号品牌色 + 更新说明 + 更新日期），强更弹窗 available 态共用。 */
export function ChangelogEntryBody(props: { entry: ChangelogEntryOverride }) {
  return (
    <>
      {props.entry.version ? (
        <p className="h-6 text-[14px] font-semibold leading-6 text-[var(--mw-gray-1)]">
          {t("mw_settings.help.changelog_version_prefix")}
          <span className="text-[var(--mw-brand)]">{props.entry.version}</span>
        </p>
      ) : null}
      {props.entry.notes ? (
        <p className="whitespace-pre-wrap text-[12px] leading-6 text-[var(--mw-gray-3)]">
          {props.entry.notes}
        </p>
      ) : null}
      {props.entry.date ? (
        <p className="mt-1 text-[12px] leading-[14px] text-[var(--mw-gray-3)]">
          {t("mw_settings.help.changelog_date_prefix")}
          {props.entry.date}
        </p>
      ) : null}
    </>
  );
}

export function ChangelogDialog(props: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** 提供时优先渲染该条目（自动升级链路），否则渲染静态 PRODUCT_CHANGELOG。 */
  entry?: ChangelogEntryOverride | null;
}) {
  return (
    <UpdateLogDialogShell
      open={props.open}
      onOpenChange={props.onOpenChange}
      title={t("mw_settings.help.changelog")}
      closable
    >
      {props.entry ? (
        <UpdateLogBodySection>
          <ChangelogEntryBody entry={props.entry} />
        </UpdateLogBodySection>
      ) : PRODUCT_CHANGELOG.length > 0 ? (
        <UpdateLogBodySection>
          {PRODUCT_CHANGELOG.map((entry) => {
            const entryVersion = entry.version.toUpperCase();
            const entryDate = entry.date.replaceAll("-", "/");
            return (
              <div
                key={entry.version}
                className="mt-4 border-t border-[var(--mw-card-line)] pt-4 first:mt-0 first:border-t-0 first:pt-0"
              >
                <p className="h-6 text-[14px] font-semibold leading-6 text-[var(--mw-gray-1)]">
                  {t("mw_settings.help.changelog_version_prefix")}
                  <span className="text-[var(--mw-brand)]">{entryVersion}</span>
                </p>
                <ol className="mt-2 text-[12px] leading-6 text-[var(--mw-gray-3)]">
                  {entry.highlights.map((line, index) => (
                    <li key={line} className="flex">
                      <span className="shrink-0">{index + 1}、</span>
                      <span>{t(line)}</span>
                    </li>
                  ))}
                </ol>
                <p className="mt-1 text-[12px] leading-[14px] text-[var(--mw-gray-3)]">
                  {t("mw_settings.help.changelog_date_prefix")}{entryDate}
                </p>
              </div>
            );
          })}
        </UpdateLogBodySection>
      ) : null}

      <footer className="absolute bottom-5 left-[125px] h-10 w-[189px]">
        <DialogPrimitive.Close className="h-10 w-[189px] rounded-[4px] border border-[var(--mw-gray-6)] bg-[var(--mw-surface)] text-[14px] leading-6 text-[var(--mw-gray-2)] hover:bg-[var(--mw-hover)]">
          {t("mw_settings.help.changelog_acknowledge")}
        </DialogPrimitive.Close>
      </footer>
    </UpdateLogDialogShell>
  );
}

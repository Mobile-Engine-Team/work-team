/** @jsxImportSource react */
import { useEffect, useState } from "react";

import { cn } from "@/lib/utils";
import { isDesktopRuntime, isElectronRuntime } from "@/app/utils";
import { toast } from "@/components/ui/sonner";
import { getInitialThemeMode, setThemeMode as applyThemeMode, type ThemeMode } from "@/app/theme";
import {
  FONT_SIZE_DEFAULT_TIER,
  FONT_SIZE_TIERS,
  FONT_SIZE_TIER_PX,
  readStoredFontSizeTier,
  type FontSizeTier,
} from "@/app/lib/font-size";
import { LANGUAGE_OPTIONS, currentLocale, setLocale, t, type Language } from "@/i18n";
import { applyFontSizePreference } from "@/react-app/shell/font-size";
import {
  getDesktopPathRoots,
  getWindowClosePref,
  openDesktopDirectory,
  setWindowClosePref,
  type OpenDesktopDirectoryResult,
  type WindowCloseBehavior,
} from "@/app/lib/desktop";
import { pickDirectoryPath } from "@/react-app/domains/auth/mobilework-client";
import { useLocal } from "@/react-app/kernel/local-provider";
import { MwButton, MwPageTitle, MwSelect, MW_DARK_BRAND_BUTTON } from "../kit";
import { useChangeDefaultWorkspacePath } from "../components/use-change-workspace-path";

/**
 * 系统设置 — 语言 / 字体大小 / 主题 / 默认存储位置 / 窗口关闭行为偏好。
 *   - 语言 → i18n setLocale（仅中文简体）
 *   - 字体大小 → 只缩放字号（--mw-font-scale），档位对齐 12 / 14 / 18px，不改页面缩放与布局
 *   - 主题 → @/app/theme setThemeMode
 *   - 默认存储位置 → 打开(openDesktopPath) + 更改(pickDirectoryPath)
 */

/** 系统设置支持的语言。 */
const ALLOWED_LANGUAGES = new Set<Language>(["zh"]);

function openDirectoryErrorMessage(result: Exclude<OpenDesktopDirectoryResult, { ok: true }>): string {
  switch (result.reason) {
    case "permission_denied":
      return t("mw_settings.system.open_folder_permission_denied");
    case "path_is_file":
      return t("mw_settings.system.open_folder_path_is_file");
    case "create_failed":
      return t("mw_settings.system.open_folder_create_failed");
    case "open_failed":
      return t("mw_settings.system.open_folder_system_failed");
  }
}

function SystemRow(props: {
  title: string;
  description: string;
  control?: React.ReactNode;
  controlClassName?: string;
  last?: boolean;
}) {
  return (
    <div
      className={cn(
        "flex min-h-[72px] items-start justify-between gap-6 pb-4",
        !props.last && "border-b border-[var(--mw-gray-7)]",
      )}
    >
      <div className="flex min-w-0 flex-col gap-2">
        <span className="text-[16px] font-medium leading-6 text-[var(--mw-gray-1)]">
          {props.title}
        </span>
        <span className="text-[14px] font-normal leading-[22px] text-[var(--mw-gray-3)]">
          {props.description}
        </span>
      </div>
      {props.control ? <div className={cn("shrink-0", props.controlClassName)}>{props.control}</div> : null}
    </div>
  );
}

function ThemeSegmented(props: {
  value: ThemeMode;
  onChange: (next: ThemeMode) => void;
}) {
  const options: Array<{ value: ThemeMode; label: string }> = [
    { value: "light", label: t("mw_settings.system.theme_light") },
    { value: "dark", label: t("mw_settings.system.theme_dark") },
    { value: "system", label: t("mw_settings.system.theme_system") },
  ];

  return (
    <div className="inline-flex h-[38px] w-[196px] items-center gap-1 rounded-[3px] bg-[var(--mw-gray-8)] p-1 dark:rounded-[4px] dark:bg-[var(--mw-settings-nav-surface)]">
      {options.map((option) => {
        const active = option.value === props.value;
        return (
          <button
            key={option.value}
            type="button"
            onClick={() => props.onChange(option.value)}
            className={cn(
              "h-[30px] w-[60px] rounded-[4px] text-[14px] font-normal leading-[22px] transition-colors",
              active
                ? "bg-[var(--mw-surface)] text-[var(--mw-gray-1)] dark:bg-[var(--mw-settings-nav-active)] dark:text-[var(--mw-workspace-tab-active-fg)]"
                : "text-[var(--mw-gray-2)] hover:text-[var(--mw-gray-1)] dark:text-[var(--mw-welcome-subtitle)]",
            )}
          >
            {option.label}
          </button>
        );
      })}
    </div>
  );
}

function FontSizeControl(props: {
  value: FontSizeTier;
  onChange: (next: FontSizeTier) => void;
}) {
  return (
    <div className="relative h-[126px] border-b border-[var(--mw-gray-7)]">
      <div className="flex flex-col gap-2">
        <span className="text-[16px] font-medium leading-6 text-[var(--mw-gray-1)]">
          {t("mw_settings.system.font_size")}
        </span>
        <span className="text-[14px] font-normal leading-[22px] text-[var(--mw-gray-3)]">
          {t("mw_settings.system.font_size_description")}
        </span>
      </div>
      <input
        aria-label={t("mw_settings.system.font_size")}
        type="range"
        min={0}
        max={2}
        step={1}
        value={FONT_SIZE_TIERS.indexOf(props.value)}
        onChange={(event) => props.onChange(FONT_SIZE_TIERS[event.currentTarget.valueAsNumber] ?? "default")}
        className={cn(
          "mw-font-size-slider absolute left-0 top-[59px] w-full",
          props.value === "small" && "[--mw-slider-progress:0%]",
          props.value === "default" && "[--mw-slider-progress:50%]",
          props.value === "large" && "[--mw-slider-progress:100%]",
        )}
      />
      <button type="button" onClick={() => props.onChange("small")} className="absolute left-0 top-[86px] text-[14px] font-normal leading-[22px] text-[var(--mw-gray-3)]">
        {t("mw_settings.system.font_small")}{FONT_SIZE_TIER_PX.small}
      </button>
      <button type="button" onClick={() => props.onChange("default")} className="absolute left-1/2 top-[86px] -translate-x-1/2 text-[14px] font-normal leading-[22px] text-[var(--mw-gray-3)]">
        {t("mw_settings.system.font_default")}{FONT_SIZE_TIER_PX.default}
      </button>
      <button type="button" onClick={() => props.onChange("large")} className="absolute right-0 top-[86px] text-[14px] font-normal leading-[22px] text-[var(--mw-gray-3)]">
        {t("mw_settings.system.font_large")}{FONT_SIZE_TIER_PX.large}
      </button>
    </div>
  );
}

export function SystemPage() {
  const local = useLocal();
  const desktop = isDesktopRuntime();
  const electron = isElectronRuntime();

  const [language, setLanguage] = useState<Language>(() => currentLocale());
  const [theme, setTheme] = useState<ThemeMode>(() => getInitialThemeMode());

  // 窗口关闭行为偏好(桌面):从主进程读取当前值。
  const [closeBehavior, setCloseBehavior] = useState<WindowCloseBehavior>("minimize");
  useEffect(() => {
    if (!electron) return;
    let alive = true;
    void getWindowClosePref()
      .then((value) => {
        if (alive) setCloseBehavior(value);
      })
      .catch(() => undefined);
    return () => {
      alive = false;
    };
  }, [electron]);

  // 字体大小 — 档位直接持久化（与启动读回共用 app/lib/font-size.ts）。
  const [fontSize, setFontSize] = useState<FontSizeTier>(() =>
    typeof window !== "undefined"
      ? (readStoredFontSizeTier(window.localStorage) ?? FONT_SIZE_DEFAULT_TIER)
      : FONT_SIZE_DEFAULT_TIER,
  );
  const onFontSizeChange = (tier: FontSizeTier) => {
    setFontSize(tier);
    applyFontSizePreference(tier);
  };

  const storagePath = local.prefs.scratchFolderPath;
  const [defaultStoragePath, setDefaultStoragePath] = useState("");
  useEffect(() => {
    if (!desktop) return;
    let alive = true;
    void getDesktopPathRoots()
      .then((roots) => {
        if (alive) setDefaultStoragePath(roots.defaultWorkspaceDir);
      })
      .catch(() => undefined);
    return () => {
      alive = false;
    };
  }, [desktop]);
  const resolvedStoragePath = storagePath?.trim() || defaultStoragePath;
  const { change: changeStoragePath, dialog: changeStoragePathDialog } = useChangeDefaultWorkspacePath();

  const languageOptions = LANGUAGE_OPTIONS.filter((option) =>
    ALLOWED_LANGUAGES.has(option.value as Language),
  ).map((option) => ({ value: option.value, label: option.nativeName }));

  return (
    <div className="flex flex-col gap-6 [font-family:var(--mw-font-family-cn)]">
      {/* 稿 1007:79162：标题 20/40 Semibold Gray1；行标题 16/24 Medium；说明 14/22 Gray3。 */}
      <MwPageTitle className="leading-10 font-semibold">{t("mw_settings.system.title")}</MwPageTitle>

      <div className="flex flex-col gap-4">
        <SystemRow
          title={t("mw_settings.system.language")}
          description={t("mw_settings.system.language_description")}
          controlClassName="-mr-1"
          control={
            <MwSelect
              aria-label={t("mw_settings.system.language")}
              value={language}
              onChange={(value) => {
                const next = value as Language;
                setLanguage(next);
                setLocale(next);
              }}
              options={languageOptions}
              className="w-[116px]"
            />
          }
        />
        <FontSizeControl value={fontSize} onChange={onFontSizeChange} />
        <SystemRow
          title={t("mw_settings.system.theme")}
          description={t("mw_settings.system.theme_description")}
          controlClassName="mr-1 mt-[9px]"
          control={
            <ThemeSegmented
              value={theme}
              onChange={(next) => {
                setTheme(next);
                applyThemeMode(next);
              }}
            />
          }
        />
        <SystemRow
          last={!electron}
          title={t("mw_settings.system.storage_path")}
          description={t("mw_settings.system.storage_path_description", {
            path: storagePath ?? t("mw_settings.system.storage_path_default"),
          })}
          controlClassName="mt-2.5"
          control={
            desktop ? (
              <div className="flex items-center gap-2">
                <MwButton
                  variant="secondary"
                  className="h-9 border-[var(--mw-gray-7)] px-4 text-[14px] leading-6 text-[var(--mw-gray-2)]"
                  disabled={!resolvedStoragePath}
                  onClick={() => {
                    if (!resolvedStoragePath) return;
                    void openDesktopDirectory(resolvedStoragePath)
                      .then((result) => {
                        if (result.ok) return;
                        toast.error(openDirectoryErrorMessage(result), { description: resolvedStoragePath });
                      })
                      .catch(() => {
                        toast.error(t("mw_settings.system.open_folder_failed"), {
                          description: resolvedStoragePath,
                        });
                      });
                  }}
                >
                  {t("mw_settings.system.open_folder")}
                </MwButton>
                <MwButton
                  variant="secondary"
                  className={cn("h-9 border-[var(--mw-brand)] px-4 text-[14px] leading-6 text-[var(--mw-brand)]", MW_DARK_BRAND_BUTTON)}
                  onClick={changeStoragePath}
                >
                  {t("mw_settings.system.change")}
                </MwButton>
              </div>
            ) : undefined
          }
        />
        {electron ? (
          <SystemRow
            last
            title={t("mw_settings.system.close_behavior")}
            description={t("mw_settings.system.close_behavior_description")}
            controlClassName="mt-[9px]"
            control={
              <MwSelect
                aria-label={t("mw_settings.system.close_behavior")}
                value={closeBehavior}
                onChange={(value) => {
                  const next = value === "quit" ? "quit" : "minimize";
                  setCloseBehavior(next);
                  void setWindowClosePref(next);
                }}
                options={[
                  { value: "minimize", label: t("mw_settings.system.close_minimize") },
                  { value: "quit", label: t("mw_settings.system.close_quit") },
                ]}
                className="w-[168px] min-w-[168px] shrink-0 gap-1"
              />
            }
          />
        ) : null}
      </div>
      {changeStoragePathDialog}
    </div>
  );
}

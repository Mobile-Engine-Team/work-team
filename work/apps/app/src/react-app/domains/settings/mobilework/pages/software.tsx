/** @jsxImportSource react */
import { Check, Copy } from "lucide-react";
import { useCallback, useEffect, useState } from "react";

import { appBuildInfo, desktopBridge } from "@/app/lib/desktop";
import type { AppBuildInfo } from "@/app/lib/desktop-types";
import { isDesktopRuntime, isElectronRuntime } from "@/app/utils";
import { t } from "@/i18n";
import { cn } from "@/lib/utils";
import { clientProductVersion } from "@/react-app/shell/client-product-version";
import { MwCardRow, MwPageTitle, MwSwitch, MwButton, MW_DARK_BRAND_BUTTON } from "../kit";
import { DiagnosticsDialog } from "../components/diagnostics-dialog";
import { ShortcutsDialog } from "../components/shortcuts-dialog";
import { DebugLogDialog } from "../components/debug-log-dialog";
import { debugLogEnabled } from "../debug-log/debug-log-store";
import { loadMafConfig, type MafConfig } from "../../../session/maf/maf-runtime";

// 本页不展示「内容合规检查」「运行时诊断」框（开关恒关）。「检查更新」入口在
// 「我的」下拉框（session/sidebar#AccountFooterItem），下载中/失败卡片与完成提示由
// 全局层 shell/update-prompt-layer 渲染。
const SHOW_COMPLIANCE_STATUS = false;
const SHOW_DIAGNOSTICS = false;
// 版本信息：对外仅展示固定的客户端版本号，隐藏构建版本 / 构建时间。
const SHOW_BUILD_DETAILS = false;

function readLoginItemResult(result: unknown): { openAtLogin: boolean; available: boolean } {
  if (typeof result !== "object" || result === null) {
    return { openAtLogin: false, available: true };
  }
  const openAtLogin = "openAtLogin" in result && result.openAtLogin === true;
  const available = !("available" in result) || result.available !== false;
  return { openAtLogin, available };
}

function formatBuildTime(buildEpoch: string | null | undefined): string | null {
  if (!buildEpoch) return null;
  const ms = Number(buildEpoch);
  if (!Number.isFinite(ms) || ms <= 0) return null;
  const d = new Date(ms);
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
}

/**
 * 版本信息卡片：仅展示客户端版本与复制版本。检查更新入口在「我的」下拉框；
 * 更新进度/失败/完成的反馈全部由全局提示层承担，此处不再内联展示。
 */
function VersionInfoCard() {
  const desktop = isDesktopRuntime();
  const [build, setBuild] = useState<AppBuildInfo | null>(null);
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    if (!desktop) return;
    void (async () => {
      try {
        setBuild((await appBuildInfo()) as AppBuildInfo | null);
      } catch {
        setBuild(null);
      }
    })();
  }, [desktop]);

  const buildTime = formatBuildTime(build?.buildEpoch);
  const clientVersion = clientProductVersion(build);
  const buildId = build?.buildId ?? (build ? `${clientVersion}` : null);

  const copyText = [
    `MobileWork ${clientVersion}`,
    SHOW_BUILD_DETAILS && buildId ? buildId : null,
    SHOW_BUILD_DETAILS && buildTime ? t("mw_settings.software.build_time_value", { time: buildTime }) : null,
    SHOW_BUILD_DETAILS && build?.os && build?.arch ? `${build.os}/${build.arch}` : null,
  ]
    .filter(Boolean)
    .join(" · ");

  const onCopy = useCallback(async () => {
    try {
      await navigator.clipboard.writeText(copyText);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {
      /* clipboard 不可用时静默失败 */
    }
  }, [copyText]);

  return (
    <div className="flex flex-col gap-3 rounded-[10px] bg-[var(--mw-settings-card-surface)] px-4 py-3.5">
      <div className="flex items-center justify-between gap-4">
        <span className="text-[16px] font-normal leading-[22px] text-[var(--mw-gray-1)]">
          {t("mw_settings.software.version_info")}
        </span>
        {/* 复制版本弱化为 ghost 文本按钮；稿面「检查更新」入口在「我的」下拉。 */}
        <MwButton
          variant="ghost"
          size="sm"
          className="text-[14px] leading-6 text-[var(--mw-brand)]"
          disabled={!desktop}
          onClick={() => void onCopy()}
        >
          {copied ? <Check className="size-3.5" /> : <Copy className="size-3.5" />}
          {copied ? t("mw_settings.common.copied") : t("mw_settings.software.copy_version")}
        </MwButton>
      </div>

      {desktop ? (
        <div className="flex flex-col gap-0.5">
          <VersionLine label={t("mw_settings.software.client_version")} value={clientVersion} />
          {SHOW_BUILD_DETAILS ? (
            <>
              <VersionLine label={t("mw_settings.software.build_version")} value={buildId ?? "—"} />
              {buildTime ? <VersionLine label={t("mw_settings.software.build_time")} value={buildTime} /> : null}
            </>
          ) : null}
        </div>
      ) : (
        <span className="text-[14px] font-normal leading-[22px] text-[var(--mw-gray-3)]">
          {t("mw_settings.software.version_desktop_only")}
        </span>
      )}
    </div>
  );
}

function VersionLine(props: { label: string; value: string }) {
  return (
    <div className="flex items-baseline justify-between gap-4">
      <span className="shrink-0 text-[14px] font-normal leading-[22px] text-[var(--mw-gray-3)]">
        {props.label}
      </span>
      <span className="min-w-0 break-all text-end text-[14px] font-normal leading-[22px] text-[var(--mw-gray-1)]">
        {props.value}
      </span>
    </div>
  );
}

/**
 * 内容合规检测(MAF)只读状态。配置以环境变量为准(主进程持钥),此处仅呈现生效状态,
 * 便于测试人员确认网关是否启用/连接/降级策略。
 */
function ComplianceStatusRow() {
  const [config, setConfig] = useState<MafConfig | null>(null);
  useEffect(() => {
    void loadMafConfig()
      .then(setConfig)
      .catch(() => undefined);
  }, []);

  const describe = (c: MafConfig): string => {
    if (!c.enabled) return t("mw_settings.software.compliance_disabled");
    const mode = c.failMode === "close"
      ? t("mw_settings.software.compliance_fail_close")
      : t("mw_settings.software.compliance_fail_open");
    if (c.mock) return t("mw_settings.software.compliance_mock", { mode });
    if (!c.configured) return t("mw_settings.software.compliance_unconfigured", { mode });
    return t("mw_settings.software.compliance_connected", { mode });
  };

  return (
    <MwCardRow
      title={t("mw_settings.software.compliance")}
      description={config ? describe(config) : t("mw_settings.common.loading")}
    />
  );
}

/**
 * 软件配置 — 改版后仅保留「版本信息」「开机启动」「运行时诊断」(PRD §3.6);
 * 快捷键做实(编辑弹窗)在 P2 阶段补入。
 */
export function SoftwarePage() {
  const desktop = isElectronRuntime();
  const [diagnosticsOpen, setDiagnosticsOpen] = useState(false);
  const [shortcutsOpen, setShortcutsOpen] = useState(false);
  const [autoLaunch, setAutoLaunch] = useState(false);
  const [loginItemBusy, setLoginItemBusy] = useState(false);
  const [loginItemAvailable, setLoginItemAvailable] = useState(true);
  // 调试日志入口:是否显示完全由环境变量 VITE_MW_DEBUG_LOG 决定(从系统设置迁移至此)。
  const showDebugLog = debugLogEnabled();
  const [debugLogOpen, setDebugLogOpen] = useState(false);

  useEffect(() => {
    if (!desktop) return;
    void desktopBridge
      .getLoginItemSettings()
      .then((result) => {
        const parsed = readLoginItemResult(result);
        setAutoLaunch(parsed.openAtLogin);
        setLoginItemAvailable(parsed.available);
      })
      .catch(() => undefined);
  }, [desktop]);

  const onAutoLaunchChange = async (next: boolean) => {
    if (!desktop) return;
    setLoginItemBusy(true);
    try {
      const result = await desktopBridge.setLoginItemSettings(next);
      const parsed = readLoginItemResult(result);
      setAutoLaunch(parsed.openAtLogin);
      setLoginItemAvailable(parsed.available);
    } catch {
      /* 保持当前开关；失败不伪装成功 */
    } finally {
      setLoginItemBusy(false);
    }
  };

  return (
    <div className="flex flex-col gap-6 [font-family:var(--mw-font-family-cn)]">
      <MwPageTitle className="leading-7 font-medium">{t("mw_settings.software.title")}</MwPageTitle>

      {/* 稿：各配置项独立 Gray9 卡，间距 16px；标题 16/Regular Gray1，说明 14/22 Gray3。 */}
      <div className="flex flex-col gap-4">
        <VersionInfoCard />
        {SHOW_COMPLIANCE_STATUS ? <ComplianceStatusRow /> : null}
        <MwCardRow
          title={t("mw_settings.software.auto_launch")}
          description={
            loginItemAvailable
              ? t("mw_settings.software.auto_launch_description")
              : t("mw_settings.software.auto_launch_unpackaged")
          }
          control={
            <MwSwitch
              aria-label={t("mw_settings.software.auto_launch")}
              checked={autoLaunch}
              disabled={!desktop || loginItemBusy || !loginItemAvailable}
              onCheckedChange={(next) => void onAutoLaunchChange(next)}
            />
          }
        />
        <MwCardRow
          title={t("mw_settings.software.shortcuts")}
          description={t("mw_settings.software.shortcuts_description")}
          control={
            <MwButton
              variant="secondary"
              size="sm"
              className={cn("border-[var(--mw-brand)] px-3 text-[14px] leading-6 text-[var(--mw-brand)] hover:bg-[var(--mw-brand-bg)]", MW_DARK_BRAND_BUTTON)}
              onClick={() => setShortcutsOpen(true)}
            >
              {t("mw_settings.common.edit")}
            </MwButton>
          }
        />
        {showDebugLog ? (
          <MwCardRow
            title={t("mw_settings.debug_log.row_title")}
            description={t("mw_settings.debug_log.row_description")}
            control={
              <MwButton
                variant="secondary"
                size="sm"
                className={cn("border-[var(--mw-brand)] px-3 text-[14px] leading-6 text-[var(--mw-brand)] hover:bg-[var(--mw-brand-bg)]", MW_DARK_BRAND_BUTTON)}
                onClick={() => setDebugLogOpen(true)}
              >
                {t("mw_settings.common.open")}
              </MwButton>
            }
          />
        ) : null}
        {SHOW_DIAGNOSTICS ? (
          <MwCardRow
            title={t("mw_settings.diagnostics.title")}
            description={t("mw_settings.diagnostics.row_description")}
            control={
              <MwButton
                variant="secondary"
                size="sm"
                className={cn("border-[var(--mw-brand)] px-3 text-[14px] leading-6 text-[var(--mw-brand)] hover:bg-[var(--mw-brand-bg)]", MW_DARK_BRAND_BUTTON)}
                onClick={() => setDiagnosticsOpen(true)}
              >
                {t("mw_settings.common.open")}
              </MwButton>
            }
          />
        ) : null}
      </div>

      {SHOW_DIAGNOSTICS ? (
        <DiagnosticsDialog open={diagnosticsOpen} onOpenChange={setDiagnosticsOpen} />
      ) : null}
      <ShortcutsDialog open={shortcutsOpen} onOpenChange={setShortcutsOpen} />
      {showDebugLog ? <DebugLogDialog open={debugLogOpen} onOpenChange={setDebugLogOpen} /> : null}
    </div>
  );
}

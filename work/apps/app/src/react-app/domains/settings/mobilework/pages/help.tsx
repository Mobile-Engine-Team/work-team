/** @jsxImportSource react */
import { useState } from "react";
import { toast } from "@/components/ui/sonner";
import { t } from "@/i18n";
import { isHelpFeedbackEntryEnabled } from "@/react-app/kernel/mock-flags";
import { openDesktopUrl } from "@/app/lib/desktop";
import { PRODUCT_NAME } from "@/react-app/shell/brand";
import { FeedbackReportDialog } from "../components/feedback-report-dialog";
import { MwButton, MwCardRow, MwPageTitle, MW_DARK_BRAND_BUTTON } from "../kit";
import { isFeedbackReportAvailable } from "../lib/feedback-report-client";
import { openHelpFeedback, resolveHelpDocsUrl, resolveOfficialSiteUrl } from "../lib/portal-links";
import { openAccountExternal } from "@/react-app/domains/auth/mobilework-client";

/**
 * 帮助与反馈：「帮助文档」打开云端 portal；「一键上报」打开反馈上报弹窗
 * （收集/打包/上传在主进程，见 electron/mobilework/feedback-report.mjs）。
 * 「意见反馈」由主进程取 kf token 后在系统浏览器打开门户工单页（origin 随
 * CMCC_BASE 的 uat/prod 分流），入口由 `isHelpFeedbackEntryEnabled` 统一控制。
 * 「更新日志」暂时隐藏,后续完善相关功能后再接入(见 components/changelog-dialog.tsx)。
 */

// 意见反馈（门户客服工单）本期云端不上线：设置页与会话异常卡的入口共用
// `isHelpFeedbackEntryEnabled`（开关 SSOT 见 kernel/mock-flags.ts）。

const CARD_ACTION_BUTTON_CLASS =
  `border-[var(--mw-brand)] px-3 text-[16px] leading-6 text-[var(--mw-brand)] hover:bg-[var(--mw-brand-bg)] ${MW_DARK_BRAND_BUTTON}`;

function openExternalUrl(url: string | Promise<string>): void {
  void (async () => {
    try {
      await openDesktopUrl(await url);
    } catch {
      toast.error(t("mw_settings.common.open_link_failed"));
    }
  })();
}

export function HelpPage() {
  const [feedbackOpening, setFeedbackOpening] = useState(false);
  const [reportOpen, setReportOpen] = useState(false);
  const openHelpDocs = () => openExternalUrl(resolveHelpDocsUrl());
  // 前往官网：经主进程 account:openExternal 打开，主进程自动追加 OIDC access_token
  // 到 URL（?access_token=xxx），portal 启动时捕获写入 localStorage 完成免登录；
  // token 不经过渲染层（见 portal-links.ts 约定）。
  const openOfficialSite = () => {
    void (async () => {
      try {
        const url = await resolveOfficialSiteUrl();
        await openAccountExternal(url);
      } catch {
        toast.error(t("mw_settings.common.open_link_failed"));
      }
    })();
  };
  const openFeedback = () => {
    if (feedbackOpening) return;
    setFeedbackOpening(true);
    void openHelpFeedback(() => {
      toast.error(t("mw_settings.common.open_link_failed"));
    }).finally(() => {
      setFeedbackOpening(false);
    });
  };

  return (
    <div className="flex flex-col gap-6 [font-family:var(--mw-font-family-cn)]">
      <MwPageTitle className="leading-7 font-medium">{t("mw_settings.help.title")}</MwPageTitle>

      {/* 与安全审计一致：PingFang SC、独立 Gray9 卡 gap-16、标题 16/Gray1、说明 14/22 Gray3、操作按钮 16 brand。 */}
      <div className="flex flex-col gap-4">
        <MwCardRow
          title={t("mw_settings.help.docs")}
          description={t("mw_settings.help.docs_description")}
          control={
            <MwButton
              variant="secondary"
              size="sm"
              className={CARD_ACTION_BUTTON_CLASS}
              onClick={openHelpDocs}
            >
              {t("mw_settings.common.open")}
            </MwButton>
          }
        />
        {isHelpFeedbackEntryEnabled() ? (
          <MwCardRow
            title={t("mw_settings.help.feedback")}
            description={t("mw_settings.help.feedback_description", { product: PRODUCT_NAME })}
            control={
              <MwButton
                variant="secondary"
                size="sm"
                className={CARD_ACTION_BUTTON_CLASS}
                type="button"
                disabled={feedbackOpening}
                onClick={openFeedback}
              >
                {t("mw_settings.help.feedback_submit")}
              </MwButton>
            }
          />
        ) : null}
        <MwCardRow
          title={t("mw_settings.help.report")}
          description={t("mw_settings.help.report_description")}
          control={
            <MwButton
              variant="secondary"
              size="sm"
              className={CARD_ACTION_BUTTON_CLASS}
              type="button"
              onClick={() => {
                if (!isFeedbackReportAvailable()) {
                  toast.error(t("mw_settings.help.report_desktop_only"));
                  return;
                }
                setReportOpen(true);
              }}
            >
              {t("mw_settings.help.report_action")}
            </MwButton>
          }
        />
        <MwCardRow
          title={t("mw_settings.help.about", { product: PRODUCT_NAME })}
          description={t("mw_settings.help.about_description", { product: PRODUCT_NAME })}
          control={
            <MwButton
              variant="secondary"
              size="sm"
              className={CARD_ACTION_BUTTON_CLASS}
              onClick={openOfficialSite}
            >
              {t("mw_settings.help.about_visit_site")}
            </MwButton>
          }
        />
      </div>
      <FeedbackReportDialog open={reportOpen} onClose={() => setReportOpen(false)} />
    </div>
  );
}

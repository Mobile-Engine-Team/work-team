/** @jsxImportSource react */
import { useState } from "react";

import { useLocal } from "@/react-app/kernel/local-provider";
import type { AgentTone } from "@/react-app/kernel/local-provider";
import { toast } from "@/components/ui/sonner";
import { t } from "@/i18n";
import { MwButton, MwCardRow, MwPageTitle, MwSelect, MwSwitch } from "../kit";

/**
 * 个性化：语调与自定义指令。
 * 语调选择器右置;自定义指令改草稿态，点保存才生效并 toast。
 */
export function PersonalizationPage() {
  const local = useLocal();

  // 自定义指令草稿：输入框编辑不即时落盘，点「保存」才写入 prefs。
  const [instructionDraft, setInstructionDraft] = useState(local.prefs.customInstruction);
  const dirty = instructionDraft !== local.prefs.customInstruction;

  const saveInstruction = () => {
    local.setPrefs((previous) => ({ ...previous, customInstruction: instructionDraft }));
    toast.success(t("mw_settings.personalization.saved"));
  };

  return (
    <div className="flex flex-col gap-6 [font-family:var(--mw-font-family-cn)]">
      <MwPageTitle className="leading-7 font-medium">{t("mw_settings.personalization.title")}</MwPageTitle>

      {/* 与安全审计一致：PingFang SC、Gray9 卡、标题 16/Gray1 Regular、说明 14/22 Gray3。 */}
      <div className="flex flex-col gap-4">
        <MwCardRow
          title={t("mw_settings.personalization.tone")}
          description={t("mw_settings.personalization.tone_description")}
          control={
            <MwSelect
              aria-label={t("mw_settings.personalization.tone")}
              value={local.prefs.agentTone}
              onChange={(value) =>
                local.setPrefs((previous) => ({
                  ...previous,
                  agentTone: value as AgentTone,
                }))
              }
              className="w-[160px] shrink-0"
              options={[
                { value: "concise", label: t("mw_settings.personalization.tone_concise") },
                { value: "rigorous", label: t("mw_settings.personalization.tone_rigorous") },
                { value: "friendly", label: t("mw_settings.personalization.tone_friendly") },
              ]}
            />
          }
        />

        <MwCardRow
          title={t("mw_settings.personalization.loading_tips")}
          description={t("mw_settings.personalization.loading_tips_description")}
          control={
            <MwSwitch
              aria-label={t("mw_settings.personalization.loading_tips")}
              checked={local.prefs.showLoadingTips}
              onCheckedChange={(next) =>
                local.setPrefs((previous) => ({ ...previous, showLoadingTips: next }))
              }
            />
          }
        />

        <section className="flex flex-col gap-3">
          <div className="flex flex-col gap-0.5">
            <h2 className="text-[16px] font-normal leading-6 text-[var(--mw-gray-1)]">
              {t("mw_settings.personalization.instructions")}
            </h2>
            <p className="text-[14px] font-normal leading-[22px] text-[var(--mw-gray-3)]">
              {t("mw_settings.personalization.instructions_description")}
            </p>
          </div>
          <div className="relative">
            <textarea
              aria-label={t("mw_settings.personalization.instructions")}
              value={instructionDraft}
              maxLength={150}
              onChange={(event) => setInstructionDraft(event.target.value)}
              placeholder={t("mw_settings.personalization.instructions_placeholder")}
              rows={3}
              className="w-full resize-y rounded-[3px] border border-[var(--mw-gray-6)] bg-[var(--mw-surface)] px-2 py-1.5 text-[14px] font-normal leading-[22px] text-[var(--mw-gray-1)] outline-none placeholder:text-[var(--mw-gray-4)] focus:border-[var(--mw-brand)] dark:bg-[var(--mw-settings-card-surface)]"
            />
            <span className="pointer-events-none absolute bottom-2 right-3 text-[12px] font-normal leading-5 text-[var(--mw-gray-4)]">
              <span className="text-[var(--mw-gray-1)]">{instructionDraft.length}</span>
              /150
            </span>
          </div>
          <div className="flex justify-end">
            <MwButton className="h-9 w-[88px] text-[16px] leading-6" disabled={!dirty} onClick={saveInstruction}>
              {t("mw_settings.common.confirm")}
            </MwButton>
          </div>
        </section>
      </div>
    </div>
  );
}

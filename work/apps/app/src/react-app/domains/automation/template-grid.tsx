/** @jsxImportSource react */
import {
  FileText,
  Film,
  History as HistoryIcon,
  ListChecks,
  Newspaper,
  ScrollText,
  UsersRound,
  type LucideIcon,
} from "lucide-react";

import { t } from "@/i18n";

import { AUTOMATION_TEMPLATES, type AutomationTemplate } from "../shared/builtin-presets";
import { CardGrid } from "../shared/card-grid";
import { ModalShell } from "../shared/modal-shell";
import weeklyReportDark from "../../../assets/automation/templates/weekly-report.svg";
import dailyAiNewsDark from "../../../assets/automation/templates/daily-ai-news.svg";
import todayInHistoryDark from "../../../assets/automation/templates/today-in-history.svg";
import dailyTodoDark from "../../../assets/automation/templates/daily-todo.svg";
import weeklyMeetingRecapDark from "../../../assets/automation/templates/weekly-meeting-recap.svg";
import policyBriefDark from "../../../assets/automation/templates/policy-brief.svg";

const TEMPLATE_ICONS: Record<AutomationTemplate["icon"], LucideIcon> = {
  news: Newspaper,
  film: Film,
  report: FileText,
  history: HistoryIcon,
  meeting: UsersRound,
  todo: ListChecks,
  policy: ScrollText,
};

/** 暗色专用图标（设计稿给的是自带深色底座的双色稿，整块 40×40）。
 *  浅色仍用上面的 lucide 线性图标 + 浅色底座，所以只登记暗色替换，不覆盖共用图标。 */
const TEMPLATE_DARK_ICONS: Partial<Record<AutomationTemplate["icon"], string>> = {
  report: weeklyReportDark,
  news: dailyAiNewsDark,
  history: todayInHistoryDark,
  todo: dailyTodoDark,
  meeting: weeklyMeetingRecapDark,
  policy: policyBriefDark,
};

/** 模板卡片（MasterGo）：354×92、圆角 8、padding 20/16、图标 40×40 圆角 6。 */
function TemplateCard({
  template,
  onUse,
}: {
  template: AutomationTemplate;
  onUse: (template: AutomationTemplate) => void;
}) {
  const Icon = TEMPLATE_ICONS[template.icon];
  const darkIcon = TEMPLATE_DARK_ICONS[template.icon];
  return (
    <button
      type="button"
      onClick={() => onUse(template)}
      className="flex h-[92px] items-center gap-3 rounded-lg border border-[var(--mw-gray-7)] bg-white px-4 py-5 text-left transition-colors hover:border-[var(--mw-brand)] dark:border-transparent dark:bg-[var(--mw-settings-card-surface)]"
    >
      {/* 浅色：浅色底座 + lucide 线性图标；有暗色稿时在暗色下整块换掉。 */}
      <span
        className={`grid size-10 shrink-0 place-items-center rounded-md${darkIcon ? " dark:hidden" : ""}`}
        style={{ backgroundColor: template.iconBg }}
      >
        <Icon className="size-5" style={{ color: template.iconColor }} />
      </span>
      {/* 暗色：设计稿自带深色底座的 40×40 双色图标，铺满整块底座。 */}
      {darkIcon ? (
        <span className="hidden size-10 shrink-0 place-items-center dark:grid">
          <img src={darkIcon} alt="" width={40} height={40} className="size-10 select-none" />
        </span>
      ) : null}
      <div className="min-w-0 flex-1">
        <div className="truncate text-base leading-6 font-medium text-[var(--mw-gray-1)]">
          {template.name}
        </div>
        <p className="mt-1 truncate text-xs leading-5 text-[var(--mw-gray-3)]">{template.description}</p>
      </div>
    </button>
  );
}

/** 内置模板网格：空态下方与「从模板新建」弹窗共用同一份卡片与数据。 */
export function TemplateGrid({ onUse }: { onUse: (template: AutomationTemplate) => void }) {
  return (
    /* 与专家/技能页共用 `.mw-card-grid`：列数随容器宽度自适应（1134 → 3 列，1611 → 4 列，
       再宽继续涨列），不再像原来那样死在三列。行间距保留设计稿的 16。 */
    <CardGrid className="[row-gap:16px]">
      {AUTOMATION_TEMPLATES.map((template) => (
        <TemplateCard key={template.id} template={template} onUse={onUse} />
      ))}
    </CardGrid>
  );
}

/** 「从模板新建」弹窗：选中模板后进入新建表单并预填。 */
export function TemplatePickerDialog({
  onClose,
  onUse,
}: {
  onClose: () => void;
  onUse: (template: AutomationTemplate) => void;
}) {
  return (
    <ModalShell
      title={t("automation.chat.from_template")}
      onClose={onClose}
      width={700}
      shellClassName="rounded-lg"
      headerClassName="border-none px-6 pt-6 pb-0"
      titleClassName="text-[20px] leading-7 font-semibold"
      bodyClassName="px-6 pt-6 pb-0"
      footerClassName="border-none px-6 pb-6 pt-4"
      footer={
        <div className="flex w-full items-center justify-end">
          <button
            type="button"
            onClick={onClose}
            className="h-8 rounded-[4px] border px-4 text-[14px] leading-[22px] transition-colors hover:border-[var(--mw-brand)] hover:text-[var(--mw-brand)]"
            style={{ borderColor: "var(--mw-gray-6)", color: "var(--mw-gray-2)" }}
          >
            {t("automation.modal.cancel")}
          </button>
        </div>
      }
    >
      <TemplateGrid onUse={onUse} />
    </ModalShell>
  );
}

/** @jsxImportSource react */

import { useMemo, useState } from "react";
import { Check, ChevronDown, Search } from "lucide-react";

import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { PendingConfigBadge } from "@/react-app/domains/shared/pending-config-badge";
import {
  isPendingSelectionBlocked,
  PENDING_ITEM_BLOCKED_CLASS,
} from "@/react-app/domains/shared/pending-config-selectable";
import { isPendingSkill } from "@/react-app/domains/shared/skill-application-query";
import { t } from "@/i18n";
import { cn } from "@/lib/utils";
import {
  COMPOSER_ICON_SIZE,
  COMPOSER_TOOLBAR_ICON_BTN,
  COMPOSER_TOOLBAR_ICON_SIZE,
  COMPOSER_TOOLBAR_PILL,
  COMPOSER_TOOLBAR_PILL_ACTIVE,
  ComposerIconMask,
} from "@/react-app/design-system/composer-icons";
import {
  getSkillPickerDisplayName,
  getSkillPickerHoverTip,
  getSkillPickerIconToneClassName,
  skillPickerDescriptionClassName,
  skillPickerDialogContentClassName,
  skillPickerRowClassName,
  skillPickerRowSelectedClassName,
} from "./skill-picker-dialog.presentation";
import { SkillPickerIcon } from "./skill-picker-icon";

export function ManageSkillIcon() {
  return (
    <svg viewBox="0 0 16 16" width="16" height="16" aria-hidden className="size-4 shrink-0" fill="currentColor">
      <path d="M15.17647790625,8.59788279375L12.11865990625,14.03647909375C11.90187790625,14.42443709375,11.48705090625,14.66596209375,11.03601190625,14.66683009375L4.96366210625,14.66683009375C4.51262330625,14.66596209375,4.09779620625,14.42443709375,3.88101360625,14.03647909375L0.82319603625,8.59788279375C0.61427319825,8.225749493750001,0.61427319825,7.77457809375,0.82319603625,7.40244479375L3.88101360625,1.96384704375C4.09779520625,1.57588890375,4.51262330625,1.33436343551,4.96366210625,1.33349609375L11.03601190625,1.33349609375C11.48705090625,1.33436343551,11.90187790625,1.57588890375,12.11865990625,1.96384704375L15.17647790625,7.40244479375C15.38540190625,7.77457809375,15.38540190625,8.225749493750001,15.17647790625,8.59788279375ZM14.23763290625,8.085602793749999C14.26741990625,8.032452593750001,14.26741990625,7.96805139375,14.23763290625,7.91489979375L11.18518490625,2.47630329375C11.15436790625,2.42086449375,11.09520190625,2.38629989375,11.03082690625,2.38612769375L4.96884870625,2.38612769375C4.90447330625,2.3863002937499997,4.84530830625,2.42086449375,4.81449130625,2.47630329375L1.76204010625,7.91489979375C1.73225590625,7.96805139375,1.73225590625,8.032452593750001,1.76204010625,8.085602793749999L4.81449130625,13.52419809375C4.84535500625,13.57957109375,4.90451100625,13.61406209375,4.96884870625,13.61420009375L11.03082490625,13.61420009375C11.09516290625,13.61406209375,11.15431790625,13.57957109375,11.18518090625,13.52419809375L14.23763290625,8.085602793749999ZM7.95369150625,10.73946189375C6.37309070625,10.73946189375,5.09190650625,9.48279569375,5.09190650625,7.93244459375C5.09190650625,6.38209339375,6.37309070625,5.1254272937500005,7.95369150625,5.1254272937500005C9.53411200625,5.1254272937500005,10.81547590625,6.38209339375,10.81547590625,7.93244459375C10.81547590625,9.48279569375,9.53411010625,10.73946189375,7.95369150625,10.73946189375ZM7.95369150625,9.68683049375C8.94154360625,9.68683049375,9.74230670625,8.901391493750001,9.74230670625,7.93244459375C9.74230670625,6.96349669375,8.94154360625,6.17805769375,7.95369150625,6.17805769375C6.96583750625,6.17805769375,6.16507530625,6.96349669375,6.16507530625,7.93244459375C6.16507530625,8.901391493750001,6.96583750625,9.68683049375,7.95369150625,9.68683049375Z" />
    </svg>
  );
}
import { PickerHoverTip } from "./picker-hover-tip";

export type SkillPickerItem = {
  id: string;
  name: string;
  displayName?: string;
  displayIcon?: string;
  iconDownloadUrl?: string;
  description?: string;
};

export type SkillPickerDialogProps = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  disabled?: boolean;
  compact?: boolean;
  /**
   * 嵌入会话框工具栏浮层时只渲染面板内容（无独立触发按钮 / Popover）。
   * `open=false` 时不渲染 UI。
   */
  panelOnly?: boolean;
  /** 合并去重后的技能列表（toolSkillItems + skills）。 */
  skills: SkillPickerItem[];
  /** 技能列表加载中（首帧无数据时展示加载态）。 */
  loading: boolean;
  /** 已选中的技能名（输入框里已有 `[skill name]` 的项）。 */
  selectedNames?: string[];
  /** 已保存但尚未生效的技能名（判据：shared/skill-application-query.ts）。 */
  pendingSkillNames?: ReadonlySet<string>;
  /** 「未生效」徽标里的「立即生效」：等价一次 force 重载，忙时由调用方走三选一弹窗。 */
  onApplyPendingSkill?: () => void | Promise<void>;
  /** 点击某个技能：在输入框里增删对应的 `[skill name]`（可多选）。 */
  onSelect: (name: string) => void;
  onAddSkill?: () => void;
};

/**
 * 任务界面技能选择面板 — 锚定在技能按钮上方的紧凑弹层。
 * 支持多选：点击行切换选中态，弹层保持打开直到用户关闭。
 */
export function SkillPickerDialog({
  open,
  onOpenChange,
  disabled,
  compact,
  panelOnly = false,
  skills,
  loading,
  selectedNames,
  pendingSkillNames,
  onApplyPendingSkill,
  onSelect,
  onAddSkill,
}: SkillPickerDialogProps) {
  const selected = useMemo(() => new Set(selectedNames ?? []), [selectedNames]);
  const triggerClass = compact ? COMPOSER_TOOLBAR_ICON_BTN : COMPOSER_TOOLBAR_PILL;
  const iconSizeClass = compact ? COMPOSER_ICON_SIZE : COMPOSER_TOOLBAR_ICON_SIZE;
  const [query, setQuery] = useState("");
  const filteredSkills = useMemo(() => {
    const normalized = query.trim().toLocaleLowerCase();
    if (!normalized) return skills;
    // 需求：仅按名称查询（技能名与显示名），不匹配描述。
    return skills.filter((skill) =>
      [skill.name, skill.displayName]
        .filter(Boolean)
        .some((value) => value?.toLocaleLowerCase().includes(normalized)),
    );
  }, [query, skills]);

  const handleOpenChange = (next: boolean) => {
    if (!next) setQuery("");
    onOpenChange(next);
  };

  // MasterGo 940:42137：列表区 px-3 + 行 px-2 → 内容距边 20px；footer border-t 通栏。
  const panelBody = (
    <>
      <div className="flex min-h-0 flex-1 flex-col px-3 pt-[15px]">
        <div className="relative h-[30px] shrink-0">
          <Search
            size={16}
            strokeWidth={1.6}
            className="pointer-events-none absolute left-2 top-1/2 -translate-y-1/2 text-[var(--mw-gray-4)]"
          />
          <input
            autoFocus
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder={t("composer.search_skills")}
            className="h-[30px] w-full rounded-[4px] border border-[color:var(--mw-divider)] bg-transparent pl-8 pr-2 text-[12px] leading-5 text-[var(--mw-gray-1)] outline-none placeholder:text-[var(--mw-gray-4)] focus:border-[color:var(--mw-divider)] dark:border-[color:var(--mw-dropdown-field-border)] dark:focus:border-[color:var(--mw-dropdown-field-border)]"
          />
        </div>

        <div className="mt-3 min-h-0 flex-1 overflow-y-auto">
          {filteredSkills.length > 0 ? (
            <div className="flex flex-col gap-3">
              {filteredSkills.map((skill, index) => {
                const hoverTip = getSkillPickerHoverTip(skill);
                const pendingSkill = isPendingSkill(skill, pendingSkillNames ?? new Set());
                const alreadySelected = selected.has(skill.name);
                // 未生效 = 不可选择（已选中的仍可取消）：见 shared/pending-config-selectable.ts。
                const blocked = isPendingSelectionBlocked(pendingSkill, alreadySelected);
                return (
                  <PickerHoverTip key={skill.id} title={hoverTip.title} description={hoverTip.description}>
                    <button
                      type="button"
                      role="checkbox"
                      aria-checked={alreadySelected}
                      aria-disabled={blocked || undefined}
                      className={cn(
                        skillPickerRowClassName,
                        alreadySelected && skillPickerRowSelectedClassName,
                        blocked && PENDING_ITEM_BLOCKED_CLASS,
                      )}
                      onClick={() => {
                        if (blocked) return;
                        onSelect(skill.name);
                      }}
                    >
                      <SkillPickerIcon
                        name={skill.name}
                        displayName={skill.displayName}
                        displayIcon={skill.displayIcon}
                        iconDownloadUrl={skill.iconDownloadUrl}
                        toneClassName={getSkillPickerIconToneClassName(index)}
                      />
                      <span className="flex min-w-0 flex-1 flex-col">
                        <span className="flex min-w-0 items-center gap-1.5">
                          <span className="truncate text-[14px] font-normal leading-6 text-[var(--mw-gray-1)]">
                            {getSkillPickerDisplayName(skill.name, skill.displayName)}
                          </span>
                          {pendingSkill ? (
                            <PendingConfigBadge kind="skill" onApplyNow={onApplyPendingSkill} />
                          ) : null}
                        </span>
                        <span className={skillPickerDescriptionClassName}>
                          {skill.description}
                        </span>
                      </span>
                      {alreadySelected ? (
                        <Check size={16} strokeWidth={1.8} className="mr-1 shrink-0 text-[var(--mw-success-normal)]" />
                      ) : null}
                    </button>
                  </PickerHoverTip>
                );
              })}
            </div>
          ) : (
            <div className="px-2 py-6 text-center text-[12px] leading-5 text-[var(--mw-gray-3)]">
              {loading ? t("composer.loading_commands") : t("context_panel.no_skills")}
            </div>
          )}
        </div>
      </div>

      <div className="shrink-0 px-4 pb-4">
        <div className="h-px bg-[var(--mw-gray-8)] dark:bg-[color:var(--mw-dropdown-separator)]" />
        <button
          type="button"
          className="mt-3 flex h-5 w-full items-center gap-2 text-left text-[14px] leading-5 text-[var(--mw-brand)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--mw-brand)]"
          onClick={() => {
            handleOpenChange(false);
            onAddSkill?.();
          }}
        >
          <span className="min-w-0 flex-1 truncate">{t("composer.manage_skill")}</span>
          <ManageSkillIcon />
        </button>
      </div>
    </>
  );

  if (panelOnly) {
    if (!open) return null;
    return <div className={cn(skillPickerDialogContentClassName, "border-0 shadow-none")}>{panelBody}</div>;
  }

  return (
    <Popover open={open} onOpenChange={handleOpenChange}>
      <PopoverTrigger
        disabled={disabled}
        aria-label="技能"
        title={compact ? undefined : "技能"}
        className={cn(
          triggerClass,
          (open || selected.size > 0) && COMPOSER_TOOLBAR_PILL_ACTIVE,
        )}
      >
        <span className="relative flex shrink-0 items-center">
          <ComposerIconMask name="skill" className={iconSizeClass} />
          {compact && selected.size > 0 ? (
            <span className="absolute -right-1.5 -top-1.5 grid min-w-[14px] place-items-center rounded-full bg-[color:var(--mw-brand)] px-1 text-[10px] font-medium leading-[14px] text-white">
              {selected.size}
            </span>
          ) : null}
        </span>
        {compact ? null : (
          <>
            <span>技能</span>
            {selected.size > 0 ? (
              <span className="grid min-w-[16px] place-items-center rounded-full bg-[color:var(--mw-brand)] px-1 text-[11px] font-medium leading-4 text-white">
                {selected.size}
              </span>
            ) : null}
            <ChevronDown className="size-3 shrink-0 opacity-60" />
          </>
        )}
      </PopoverTrigger>

      <PopoverContent
        align="center"
        side="top"
        sideOffset={4}
        className={skillPickerDialogContentClassName}
      >
        {panelBody}
      </PopoverContent>
    </Popover>
  );
}


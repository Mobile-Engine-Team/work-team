import { useState } from "react";
import { Check, ChevronDown, Loader2 } from "lucide-react";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Button } from "@/components/ui/button";
import { t } from "@/i18n";
import { cn } from "@/lib/utils";
import type { PublishDomainNode } from "../../shared/asset-publish-api";

/** 领域选中值：一级 → businessTypeId；二级 → businessTypeId + businessFuncId。 */
export type DomainSelection = {
  typeId: string;
  funcId?: string;
  /** 领域一级名称（register 载荷 businessTypeName）。 */
  typeName: string;
  /** 领域二级名称（register 载荷 businessFuncName），仅选中二级时存在。 */
  funcName?: string;
  label: string;
};

function buildSelection(
  parent: PublishDomainNode,
  child?: PublishDomainNode,
): DomainSelection {
  return child
    ? {
      typeId: parent.id,
      funcId: child.id,
      typeName: parent.domainName,
      funcName: child.domainName,
      label: `${parent.domainName} / ${child.domainName}`,
    }
    : { typeId: parent.id, typeName: parent.domainName, label: parent.domainName };
}

/**
 * 领域选择（两级级联，web/domain/info 数据）：
 * 点选一级即选中（businessTypeId），右侧展示其二级供进一步细化（businessFuncId）；
 * 选中二级回填「一级 / 二级」。choice 是用户关注标记，不参与本选择器。
 */
export function DomainSelect({
  domains,
  loading,
  loadError,
  value,
  onChange,
  onRetry,
  invalid,
  placeholder = t("skills.publish_select_domain"),
}: {
  domains: PublishDomainNode[];
  loading: boolean;
  loadError: boolean;
  value: DomainSelection | null;
  onChange: (selection: DomainSelection) => void;
  onRetry: () => void;
  invalid?: boolean;
  placeholder?: string;
}) {
  const [open, setOpen] = useState(false);
  const [activeTypeId, setActiveTypeId] = useState<string | null>(null);
  const activeParent = domains.find((node) => node.id === (activeTypeId ?? value?.typeId)) ?? null;

  const handleParentClick = (parent: PublishDomainNode) => {
    setActiveTypeId(parent.id);
    onChange(buildSelection(parent));
  };

  return (
    <Popover
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        if (next) setActiveTypeId(value?.typeId ?? null);
      }}
    >
      <PopoverTrigger
        render={
          <Button
            variant="outline"
            className={cn(
              "h-[34px] w-full justify-between rounded-[3px] border-[var(--mw-gray-6)] bg-white px-2 text-sm font-normal hover:bg-white dark:border-dls-border dark:bg-dls-surface dark:hover:bg-dls-surface dark:text-dls-text",
              invalid && "border-[var(--mw-error)]",
            )}
          >
            <span className={cn("truncate", !value && "text-[var(--mw-gray-4)]")}>
              {value?.label || placeholder}
            </span>
            <ChevronDown className="size-4 shrink-0 text-[var(--mw-gray-4)]" />
          </Button>
        }
      />
      <PopoverContent align="start" className="w-[420px] gap-0 p-0">
        {loading ? (
          <div className="flex items-center justify-center gap-2 px-4 py-8 text-sm text-[var(--mw-gray-3)]">
            <Loader2 className="size-4 animate-spin" />
            {t("skills.loading")}
          </div>
        ) : loadError ? (
          <div className="flex flex-col items-center gap-2 px-4 py-8 text-sm text-[var(--mw-gray-3)]">
            <span>{t("skills.publish_domain_load_failed")}</span>
            <Button variant="outline" size="sm" className="h-7" onClick={onRetry}>
              {t("assets.retry_label")}
            </Button>
          </div>
        ) : domains.length === 0 ? (
          <div className="px-4 py-8 text-center text-sm text-[var(--mw-gray-3)]">{t("skills.publish_empty")}</div>
        ) : (
          <div className="grid grid-cols-[1fr_1.4fr] divide-x divide-[var(--mw-gray-8)]">
            <div className="max-h-64 overflow-y-auto py-1">
              {domains.map((parent) => {
                const selectedHere = value?.typeId === parent.id;
                const active = activeParent?.id === parent.id;
                return (
                  <button
                    key={parent.id}
                    type="button"
                    onClick={() => handleParentClick(parent)}
                    className={cn(
                      "flex w-full items-center justify-between gap-2 px-3 py-2 text-start text-sm transition-colors",
                      active ? "bg-[var(--mw-brand-surface)]" : "hover:bg-[var(--mw-gray-9)]",
                    )}
                  >
                    <span className="truncate text-[var(--mw-gray-1)]">{parent.domainName}</span>
                    {selectedHere && !value?.funcId ? (
                      <Check className="size-3.5 shrink-0 text-[var(--mw-brand)]" />
                    ) : null}
                  </button>
                );
              })}
            </div>
            <div className="max-h-64 overflow-y-auto py-1">
              {activeParent
                ? [
                    ...(!activeParent.children?.length
                      ? [null]
                      : activeParent.children),
                  ].map((child, index) =>
                    child ? (
                      <button
                        key={child.id}
                        type="button"
                        onClick={() => {
                          onChange(buildSelection(activeParent, child));
                          setOpen(false);
                        }}
                        className="flex w-full items-center justify-between gap-2 px-3 py-2 text-start text-sm transition-colors hover:bg-[var(--mw-gray-9)]"
                      >
                        <span className="truncate text-[var(--mw-gray-1)]">{child.domainName}</span>
                        {value?.typeId === activeParent.id && value?.funcId === child.id ? (
                          <Check className="size-3.5 shrink-0 text-[var(--mw-brand)]" />
                        ) : null}
                      </button>
                    ) : (
                      <div key={`empty-${index}`} className="px-3 py-2 text-sm text-[var(--mw-gray-4)]">
                        {t("skills.publish_domain_no_children")}
                      </div>
                    ),
                  )
                : (
                  <div className="px-3 py-2 text-sm text-[var(--mw-gray-4)]">{t("skills.publish_domain_pending_parent")}</div>
                )}
            </div>
          </div>
        )}
      </PopoverContent>
    </Popover>
  );
}

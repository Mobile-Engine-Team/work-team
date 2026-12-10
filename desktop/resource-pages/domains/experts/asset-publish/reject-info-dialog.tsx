/** @jsxImportSource react */
import { useCallback, useEffect, useState } from "react";
import { Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { t } from "@/i18n";
import type { SkillEntry } from "../tabs-skills";
import { queryRegisteredAssets, type RegisteredAssetRejectType } from "../../shared/asset-publish-api";
import { useRegistry } from "../../shared/use-registry";
import type { SkillOverrides } from "../tabs-skills";

/** 驳回原因分类 key → 展示文案 i18n key。服务端 label 为展示首选（UAT 实测 [{key,label}]）；
 * label 缺失时按 key 兜底本表；未知 key 且无 label 不展示，同 assetStatus 惯例。 */
const REJECT_TYPE_LABEL_KEY: Record<string, string> = {
  verification_failed: "skills.reject_type_verification_failed",
  report_noncompliant: "skills.reject_type_report_noncompliant",
  description_noncompliant: "skills.reject_type_description_noncompliant",
  other: "skills.reject_type_other",
};

/** LocalDateTime（如 "2026-09-16T18:45:01"）→ 展示 "2026-09-16 18:45:01"；非该形态原样透传。 */
function formatAuditTime(value: string): string {
  return /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}/.test(value) ? value.replace("T", " ") : value;
}

/** 查看驳回信息弹窗（rejected 状态技能入口）：查看时实时查 queryRegisteredAssets
 * （按 registeredAssetId 精确过滤取单行），不在 registry 落快照——审批信息以服务端
 * 为准且 rejected 不在批量刷新候选内，快照方案会永久陈旧。失败错误条 + 重试。 */
export function AssetRejectInfoDialog({
  skill,
  onClose,
}: {
  skill: SkillEntry;
  onClose: () => void;
}) {
  // 查询键与批量刷新同源：发布时落库的 registeredAssetId（= 发布时 assetName）。
  const { data: overrides } = useRegistry<SkillOverrides>("skills/registry.json", {});
  const assetId = overrides[skill.id]?.custom?.registeredAssetId?.trim() ?? "";

  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [info, setInfo] = useState<{
    rejectTypes: RegisteredAssetRejectType[];
    remark: string;
    auditUserName: string;
    finishTime: string;
  } | null>(null);

  const load = useCallback(() => {
    if (!assetId) {
      setError(t("skills.reject_info_missing_asset"));
      setLoading(false);
      return;
    }
    setLoading(true);
    setError(null);
    void queryRegisteredAssets({
      pageNum: 1,
      pageSize: 50,
      assetIds: [assetId],
      assetType: "skill",
    })
      .then((rows) => {
        const row = rows.find((item) => item.assetId === assetId);
        if (!row) {
          setError(t("skills.reject_info_not_found"));
          return;
        }
        setInfo({
          rejectTypes: row.rejectTypes ?? [],
          remark: row.remark ?? "",
          auditUserName: row.auditUserName ?? "",
          finishTime: row.finishTime ?? "",
        });
      })
      .catch(() => setError(t("skills.reject_info_load_failed")))
      .finally(() => setLoading(false));
  }, [assetId]);

  useEffect(() => load(), [load]);

  const rejectTypeItems = (info?.rejectTypes ?? [])
    .map((item) => ({
      key: item.key,
      label: item.label || (REJECT_TYPE_LABEL_KEY[item.key] ? t(REJECT_TYPE_LABEL_KEY[item.key]) : ""),
    }))
    .filter((item) => item.label !== "");

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <DialogContent className="max-w-[520px] gap-0 rounded-lg p-6 sm:max-w-[520px]">
        <DialogHeader>
          <DialogTitle className="text-xl font-medium leading-7 text-[var(--mw-gray-1)]">
            {t("skills.reject_info_title")}
          </DialogTitle>
        </DialogHeader>

        {loading ? (
          <div className="mt-6 flex h-[120px] items-center justify-center gap-2 text-sm text-[var(--mw-gray-3)]">
            <Loader2 className="size-4 animate-spin" />
            {t("skills.loading")}
          </div>
        ) : error ? (
          <div className="mt-6 flex h-[120px] flex-col items-center justify-center gap-3">
            <span className="text-sm text-[var(--mw-error)]">{error}</span>
            <Button variant="outline" size="sm" className="h-7" onClick={load}>
              {t("assets.retry_label")}
            </Button>
          </div>
        ) : info ? (
          <div className="mt-4 flex min-w-0 flex-col gap-4">
            <div className="flex items-center gap-3 text-sm leading-[22px]">
              <span className="shrink-0 text-xs text-[var(--mw-gray-3)]">{t("skills.reject_info_auditor_label")}</span>
              <span className="min-w-0 truncate text-[var(--mw-gray-1)]">{info.auditUserName || "—"}</span>
            </div>
            <div className="flex items-center gap-3 text-sm leading-[22px]">
              <span className="shrink-0 text-xs text-[var(--mw-gray-3)]">{t("skills.reject_info_time_label")}</span>
              <span className="min-w-0 truncate text-[var(--mw-gray-1)]">
                {info.finishTime ? formatAuditTime(info.finishTime) : "—"}
              </span>
            </div>
            <div className="flex min-w-0 flex-col gap-1.5">
              <span className="text-xs leading-5 text-[var(--mw-gray-3)]">{t("skills.reject_info_type_label")}</span>
              {rejectTypeItems.length > 0 ? (
                <div className="flex flex-wrap items-center gap-2">
                  {rejectTypeItems.map((item) => (
                    <span
                      key={item.key || item.label}
                      className="rounded-[3px] bg-[var(--mw-brand-bg)] px-1.5 text-xs leading-5 text-[var(--mw-brand)]"
                    >
                      {item.label}
                    </span>
                  ))}
                </div>
              ) : (
                <span className="text-sm leading-[22px] text-[var(--mw-gray-2)]">—</span>
              )}
            </div>
            <div className="flex min-w-0 flex-col gap-1.5">
              <span className="text-xs leading-5 text-[var(--mw-gray-3)]">{t("skills.reject_info_remark_label")}</span>
              <span className="whitespace-pre-wrap break-words text-sm leading-[22px] text-[var(--mw-gray-1)]">
                {info.remark || "—"}
              </span>
            </div>
          </div>
        ) : null}
      </DialogContent>
    </Dialog>
  );
}

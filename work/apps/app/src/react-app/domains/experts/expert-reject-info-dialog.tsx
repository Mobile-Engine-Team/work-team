/** @jsxImportSource react */
import { useCallback, useEffect, useState } from "react";
import { Loader2 } from "lucide-react";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { t } from "@/i18n";
import { queryRegisteredAssets, type RegisteredAssetRejectType } from "../shared/asset-publish-api";
import { useRegistry } from "../shared/use-registry";
import { EXPERT_PUBLISH_REGISTRY_PATH, type ExpertPublishOverrides } from "./asset-publish/expert-publish-record";

/** 驳回原因分类 key → 展示文案 i18n key。服务端 label 为展示首选（UAT 实测 [{key,label}]）；
 * label 缺失时按 key 兜底本表；未知 key 且无 label 不展示，同 assetStatus 惯例。 */
const REJECT_TYPE_LABEL_KEY: Record<string, string> = {
  verification_failed: "skills.reject_type_verification_failed",
  report_noncompliant: "skills.reject_type_report_noncompliant",
  description_noncompliant: "skills.reject_type_description_noncompliant",
  other: "skills.reject_type_other",
};

/** 驳回原因分类 key → 徽标配色（设计稿 2392:91602：5px 圆点+文字同色+浅色底，26px 高，圆角 4px）。
 * 未知 key 兜底「其他」的灰蓝配色。 */
const REJECT_TYPE_CLASS: Record<string, string> = {
  verification_failed: "bg-[#FAEDEE] text-[#E5616E]",
  report_noncompliant: "bg-[rgba(246,144,61,0.1)] text-[#F6903D]",
  description_noncompliant: "bg-[#FFFAF2] text-[#F8B02D]",
  other: "bg-[rgba(135,160,207,0.1)] text-[#87A0CF]",
};

/** 专家驳回信息弹窗（我的专家 rejected 状态入口，设计稿 2392:91602）：标题靠左 +
 * 驳回类型彩色圆点徽标 + 审批意见正文 + 居中「我知道了」主色按钮，不展示审批人/时间。
 * 数据与技能弹窗同源：实时查 queryRegisteredAssets（按 registeredAssetId 精确取单行），
 * 不在 registry 落快照；失败错误条 + 重试。技能侧保持 AssetRejectInfoDialog 原样。 */
export function ExpertRejectInfoDialog({
  item,
  assetType,
  onClose,
}: {
  /** 驳回目标：id 为 experts/registry.json 发布记录的 key。 */
  item: { id: string };
  /** 查询过滤的资产类型（专家 expert / 专家团 group）。 */
  assetType: "expert" | "group";
  onClose: () => void;
}) {
  // 查询键与批量刷新同源：上架时落库的 registeredAssetId。
  const { data: overrides } = useRegistry<ExpertPublishOverrides>(EXPERT_PUBLISH_REGISTRY_PATH, {});
  const assetId = overrides[item.id]?.custom?.registeredAssetId?.trim() ?? "";

  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [info, setInfo] = useState<{ rejectTypes: RegisteredAssetRejectType[]; remark: string } | null>(null);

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
      assetType,
    })
      .then((rows) => {
        const row = rows.find((row) => row.assetId === assetId);
        if (!row) {
          setError(t("skills.reject_info_not_found"));
          return;
        }
        setInfo({ rejectTypes: row.rejectTypes ?? [], remark: row.remark ?? "" });
      })
      .catch(() => setError(t("skills.reject_info_load_failed")))
      .finally(() => setLoading(false));
  }, [assetId, assetType]);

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
      <DialogContent className="max-w-[338px] gap-0 rounded-lg p-6 sm:max-w-[338px]">
        <DialogHeader>
          <DialogTitle className="text-left text-xl font-medium leading-7 text-[var(--mw-gray-1)]">
            查看驳回原因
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
          <div className="mt-6 flex min-w-0 flex-col gap-3">
            {rejectTypeItems.length > 0 ? (
              <div className="flex flex-wrap gap-2">
                {rejectTypeItems.map((item) => (
                  <span
                    key={item.key || item.label}
                    className={cn(
                      "inline-flex h-[26px] items-center gap-2 rounded-[4px] px-2 text-xs leading-5",
                      REJECT_TYPE_CLASS[item.key] ?? REJECT_TYPE_CLASS.other,
                    )}
                  >
                    <span className="size-[5px] shrink-0 rounded-full bg-current" />
                    {item.label}
                  </span>
                ))}
              </div>
            ) : null}
            <p className="whitespace-pre-wrap break-words text-sm leading-[22px] text-[var(--mw-gray-2)]">
              {info.remark || "—"}
            </p>
          </div>
        ) : null}

        <div className="mt-6 flex justify-center">
          <Button
            className="h-10 w-[104px] rounded bg-[var(--mw-brand)] text-sm text-white shadow-none before:shadow-none hover:bg-[var(--mw-brand-dark)]"
            onClick={onClose}
          >
            {t("automation.confirm_got_it")}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}

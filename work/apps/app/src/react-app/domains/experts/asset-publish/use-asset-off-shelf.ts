/** @jsxImportSource react */
import { useCallback, useState } from "react";
import { t } from "@/i18n";
import { offShelfAsset } from "../../shared/asset-publish-api";
import { useRegistry } from "../../shared/use-registry";

export type AssetOffShelfStage = "idle" | "submitting" | "done";

/** 下架弹窗读写 registry 的最小结构约束（专家发布记录 overlay 满足）。 */
type PublishRecordOverlay = Record<
  string,
  { custom?: { registeredAssetId?: string; registeredAssetType?: "expert" | "group"; assetStatus?: string } }
>;

/**
 * 资产下架管线（专家下架弹窗用）：读 registry custom.registeredAssetId（发布时以
 * assetName 传递的注册 ID，与批量刷新查询键同源）→ POST offshelf（assetType 按
 * registeredAssetType 传递，服务端不传默认按 skill 下架）→ 回写
 * custom.assetStatus="off_shelf"。registeredAssetId 缺失时不发请求（无有效发布
 * 记录）；registry 回填失败仅 warn，不阻断下架成功提示（状态由下次批量刷新兜
 * 底，off_shelf 态不在刷新候选内）。custom 其余字段 spread 运行时保留（类型上
 * 只约束本 hook 依赖的最小结构）。技能下架走 use-skill-off-shelf（skills/registry.json）。
 */
export function useAssetOffShelf(options: { itemId: string; registryPath: string }) {
  const { itemId, registryPath } = options;
  const [stage, setStage] = useState<AssetOffShelfStage>("idle");
  const [submitError, setSubmitError] = useState<string | null>(null);
  const { data, updateKey } = useRegistry<PublishRecordOverlay>(registryPath, {});

  const submit = useCallback(
    async (remark: string): Promise<boolean> => {
      setStage("submitting");
      setSubmitError(null);
      try {
        const record = data[itemId]?.custom;
        const assetId = record?.registeredAssetId?.trim() ?? "";
        if (!assetId) throw new Error(t("skills.off_shelf_missing_asset"));
        // 接口契约：offshelf 不传 assetType 默认按 skill 下架，专家下架必须显式传
        // 注册时落库的类型（与批量刷新/驳回查询同口径，缺失兜底 expert）。
        await offShelfAsset({
          assetId,
          assetType: record?.registeredAssetType ?? "expert",
          ...(remark.trim() ? { remark: remark.trim() } : {}),
        });
        // 下架成功：回写 assetStatus=off_shelf（胶囊「已下架」、动作「上架」），
        // isRegister 等发布记录其余字段保留——off_shelf 态继续展示状态与「上架」动作。
        await updateKey(itemId, (current) => {
          const custom = current?.custom;
          if (!custom) return current ?? {};
          return { ...current, custom: { ...custom, assetStatus: "off_shelf" } };
        }).catch((registryError) => {
          console.warn("[asset-off-shelf] failed to record off_shelf status", registryError);
        });
        setStage("done");
        return true;
      } catch (error) {
        setSubmitError(
          error instanceof Error && error.message.trim() ? error.message.trim() : t("skills.off_shelf_failed"),
        );
        setStage("idle");
        return false;
      }
    },
    [data, itemId, updateKey],
  );

  return { stage, submitError, submit };
}

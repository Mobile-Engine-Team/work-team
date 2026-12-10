import { useCallback, useState } from "react";
import { t } from "@/i18n";
import { offShelfAsset } from "../../shared/asset-publish-api";
import { useRegistry } from "../../shared/use-registry";
import type { SkillOverrides } from "../tabs-skills";

export type SkillOffShelfStage = "idle" | "submitting" | "done";

/**
 * 下架管线：读 registry custom.registeredAssetId（发布时以 assetName 传递的注册 ID，
 * 与批量刷新查询键同源）→ POST offshelf → 回写 custom.assetStatus="off_shelf"。
 * registeredAssetId 缺失时不发请求（无有效发布记录）；registry 回填失败仅 warn，
 * 不阻断下架成功提示（状态由下次批量刷新兜底，off_shelf 态不在刷新候选内）。
 */
export function useSkillOffShelf(options: { skillId: string }) {
  const { skillId } = options;
  const [stage, setStage] = useState<SkillOffShelfStage>("idle");
  const [submitError, setSubmitError] = useState<string | null>(null);
  const { data, updateKey } = useRegistry<SkillOverrides>("skills/registry.json", {});

  const submit = useCallback(
    async (remark: string): Promise<boolean> => {
      setStage("submitting");
      setSubmitError(null);
      try {
        const assetId = data[skillId]?.custom?.registeredAssetId?.trim() ?? "";
        if (!assetId) throw new Error(t("skills.off_shelf_missing_asset"));
        await offShelfAsset({ assetId, ...(remark.trim() ? { remark: remark.trim() } : {}) });
        // 下架成功：回写 assetStatus=off_shelf（胶囊「已下架」、动作「上架」），发布记录
        // 其余字段（isRegister/registeredAssetId/assetInfoId/workOrderId/contentMd5）保留——
        // isRegister 保留才能在 off_shelf 态继续展示状态与「上架」动作。无 custom 时不改写
        // （下架入口仅对 isRegister 技能开放，理论上不会发生）。
        await updateKey(skillId, (current) => {
          const custom = current?.custom;
          if (!custom) return current ?? {};
          return { ...current, custom: { ...custom, assetStatus: "off_shelf" } };
        }).catch((registryError) => {
          console.warn("[skill-off-shelf] failed to record off_shelf status", registryError);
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
    [data, skillId, updateKey],
  );

  return { stage, submitError, submit };
}

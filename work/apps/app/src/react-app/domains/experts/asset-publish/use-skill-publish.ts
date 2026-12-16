import { useCallback, useRef, useState } from "react";
import { t } from "@/i18n";
import {
  createPublishAssetId,
  normalizeVersionNum,
  queryRegisteredAssets,
  registerAsset,
  uploadAssetPackageFile,
  type PublishScopeOrg,
  type PublishScopeUser,
} from "../../shared/asset-publish-api";
import { useRegistry } from "../../shared/use-registry";
import type { SkillOverrides } from "../tabs-skills";
import { exportSkillPackageZip, getSkillContentMd5 } from "./export-skill-package";

/** 表单提交所需的归集形态（弹窗内组装）。 */
export type SkillPublishForm = {
  assetName: string;
  /** SKILL.md frontmatter name（注册 assetId 来源，稳定 slug；缺失时回退 assetName）。 */
  frontmatterName: string;
  summary: string;
  /** SKILL.md frontmatter version 原值（可能为空）；register 时经 normalizeVersionNum 兜底。 */
  versionNum: string;
  securityReportPath: string;
  constructionType: string;
  domainTypeId: string;
  /** 领域一级名称（register 载荷 businessTypeName）。 */
  businessTypeName?: string;
  domainFuncId?: string;
  /** 领域二级名称（register 载荷 businessFuncName）。 */
  businessFuncName?: string;
  pubScope: "1" | "2";
  /** 指定范围选中项（pubScope=2 时随选中态透传；同组织互斥由选择器保证）。 */
  scopeOrgs: PublishScopeOrg[];
  scopeUsers: PublishScopeUser[];
};

export type SkillPublishStage = "idle" | "submitting" | "done";

/**
 * 注册管线：导出技能包 zip → /files 上传（filePath）→ createAssetId（assetId）
 * → register。重试语义：filePath/assetId 取得后缓存于 ref，register 失败重试
 * 仅重发 register，不重复上传文件 / 重新生成资产 ID。
 */
export function useSkillPublish(options: { workspaceRoot: string; skillId: string }) {
  const { workspaceRoot, skillId } = options;
  const [stage, setStage] = useState<SkillPublishStage>("idle");
  const [submitError, setSubmitError] = useState<string | null>(null);
  const progressRef = useRef<{ filePath?: string; assetId?: string }>({});
  const { updateKey } = useRegistry<SkillOverrides>("skills/registry.json", {});

  const submit = useCallback(
    async (form: SkillPublishForm): Promise<boolean> => {
      setStage("submitting");
      setSubmitError(null);
      try {
        let { filePath, assetId } = progressRef.current;
        if (!filePath) {
          const zip = await exportSkillPackageZip(workspaceRoot, skillId);
          filePath = await uploadAssetPackageFile(zip.zipBytes, "skill", zip.filename);
          progressRef.current.filePath = filePath;
        }
        if (!assetId) {
          assetId = await createPublishAssetId("skill");
          progressRef.current.assetId = assetId;
        }
        // 注册键 SSOT：assetId 取 SKILL.md frontmatter name（稳定 slug，不随改名漂移），
        // 缺失时回退 assetName；发布后回查与落库必须与注册提交的 assetId 同值。
        const registeredAssetId = form.frontmatterName.trim() || form.assetName.trim();
        await registerAsset({
          assetId: registeredAssetId,
          assetType: "skill",
          assetName: form.assetName.trim(),
          summary: form.summary.trim(),
          supportTerminalTypes: "MobileWork",
          pubScope: form.pubScope,
          // 指定范围：组织/人员选中项映射为 register 契约字段（orgPath=接口A返回的
          // 组织路径，userName 同名透传接口B值）；选择器保证同组织互斥，另一侧自然为空。
          ...(form.pubScope === "2"
            ? {
              assignOrgParamList: form.scopeOrgs.map((org) => ({
                orgPath: org.orgPath ?? "",
                orgName: org.orgName,
              })),
              assignUserParamList: form.scopeUsers.map((user) => ({ userId: user.userId, userName: user.userName })),
            }
            : {}),
          filePath,
          securityReportPath: form.securityReportPath,
          versionNum: normalizeVersionNum(form.versionNum),
          ...(form.constructionType ? { constructionType: form.constructionType } : {}),
          ...(form.domainTypeId ? { businessTypeId: form.domainTypeId } : {}),
          ...(form.businessTypeName ? { businessTypeName: form.businessTypeName } : {}),
          ...(form.domainFuncId ? { businessFuncId: form.domainFuncId } : {}),
          ...(form.businessFuncName ? { businessFuncName: form.businessFuncName } : {}),
        });
        // 注册成功：查注册资产列表取当前资产 assetStatus，与目录指纹一起落 registry
        // （isRegister: true 标记已提交发布）。查询/记录失败只 warn，不阻断发布成功提示。
        try {
          const [contentMd5, registeredRows] = await Promise.all([
            getSkillContentMd5(workspaceRoot, skillId),
            queryRegisteredAssets({
              pageNum: 1,
              pageSize: 200,
              assetIds: [registeredAssetId],
              assetType: "skill",
            }).catch((queryError) => {
              console.warn("[skill-publish] failed to query registered assets", queryError);
              return [];
            }),
          ]);
          const matchedRow = registeredRows.find((row) => row.assetId === registeredAssetId);
          const assetStatus = matchedRow?.assetStatus ?? "";
          const assetInfoId = matchedRow?.assetInfoId ?? "";
          const workOrderId = matchedRow?.workOrderId ?? "";
          // 发布记录写入 custom 快照（isRegister/registeredAssetId/assetStatus/assetInfoId/workOrderId/contentMd5）。
          // registeredAssetId 为注册入参 assetId（= SKILL.md frontmatter name，缺失回退发布时
          // assetName），供已安装列表批量刷新审核状态时按 assetIds 查询（编辑名称可变，不能作查询键）。
          // assetInfoId/workOrderId 为注册资产列表返回的资产信息 ID/工单 ID，查询失败/字段缺失时缺省不落。
          // 无 custom 时不改写（发布入口仅对 custom 技能开放，理论上不会发生）。
          await updateKey(skillId, (current) => {
            const custom = current?.custom;
            if (!custom) return current ?? {};
            return {
              ...current,
              custom: {
                ...custom,
                isRegister: true,
                registeredAssetId,
                contentMd5,
                ...(assetStatus ? { assetStatus } : {}),
                ...(assetInfoId ? { assetInfoId } : {}),
                ...(workOrderId ? { workOrderId } : {}),
              },
            };
          });
        } catch (registerError) {
          console.warn("[skill-publish] failed to record register info", registerError);
        }
        setStage("done");
        return true;
      } catch (error) {
        setSubmitError(
          error instanceof Error && error.message.trim() ? error.message.trim() : t("skills.publish_failed"),
        );
        setStage("idle");
        return false;
      }
    },
    [skillId, updateKey, workspaceRoot],
  );

  return { stage, submitError, submit };
}

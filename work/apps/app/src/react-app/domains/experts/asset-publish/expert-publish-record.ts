/** @jsxImportSource react */
import { useRegistry } from "../../shared/use-registry";

/**
 * 专家域发布记录 overlay（与技能域 skills/registry.json 同构）：key 为专家 id
 * （个人专家 expert.id / 专家团 team.slug），custom 只存发布记录——专家列表数据
 * 来自 IPC + 资产接口，overlay 不需要承载完整条目（技能域 custom 含 SkillEntry）。
 */
export type ExpertPublishRecord = {
  /** 已提交发布资产中心（注册成功后记录）。 */
  isRegister?: boolean;
  /** 注册入参 assetId，批量刷新审核状态按它查询。 */
  registeredAssetId?: string;
  /** 注册时的资产类型（expert/group）；批量刷新按它分组查询，供专家团打通 group 后自然生效。 */
  registeredAssetType?: "expert" | "group";
  /** 注册时提交的业务类型名（上架表单 businessTypeName），列表卡片非草稿态展示用。 */
  businessTypeName?: string;
  /** 注册资产列表返回的资产状态（reviewing/on_shelf/off_shelf/review_rejected/user_cancel）。 */
  assetStatus?: string;
  /** 注册资产列表返回的资产信息 ID（查询失败/字段缺失时缺省不落）。 */
  assetInfoId?: string;
  /** 注册资产列表返回的工单 ID（撤回上架申请用）。 */
  workOrderId?: string;
  /** 发布时刻专家目录内容指纹（整目录 md5，口径与发布 zip 一致），供"本地已更新"比对。 */
  contentMd5?: string;
};

export type ExpertPublishOverrides = Record<string, { custom?: ExpertPublishRecord }>;

/** 专家发布记录 registry 路径（per-account overlay）。 */
export const EXPERT_PUBLISH_REGISTRY_PATH = "experts/registry.json";

/** 专家发布记录读写 hook（弹窗回写与列表批量刷新共用同一 store 实例，写后互相可见）。 */
export function useExpertPublishRecord() {
  return useRegistry<ExpertPublishOverrides>(EXPERT_PUBLISH_REGISTRY_PATH, {});
}

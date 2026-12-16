/**
 * 4.0 数智员工编辑详情接口数据模型。
 * 版本边界由文件名承载，类型名回归领域名，避免与 3.0 案例域类型混淆。
 */

/**
 * 技能条目（agentSkills 元素）。
 * 接口文档中 agentSkills 为 DB json 列（字符串），解析后元素含 skillId + skillName + versionNo。
 */
export interface AgentSkill {
  /** 技能 id。 */
  skillId: string;
  /** 技能名称。 */
  skillName: string;
  /** 技能版本（如 "1.2.3"，UI 展示为 "V1.2.3"）。 */
  versionNo: string;
}

/** 数智员工下技能详情项（接口文档 `/employee/created/skills/detail` 返回的 SkillsDetail）。 */
export interface EmployeeSkillDetail {
  /** 技能资产 id。 */
  assetId: string;
  /** 技能名称。 */
  assetName: string;
  /** 技能描述。 */
  description: string;
  /** 技能类型。 */
  assetType: string;
  /** 技能版本 id。 */
  versionId: number;
  /** 技能版本号。 */
  versionNo: string;
  /** 所属组织名称。 */
  orgName: string;
  /** 创建人名称。 */
  createUserName: string;
  /** 资产中心能否查到：1-存在，2-不存在（已下架）。 */
  isExist: number;
  /** 状态中文名（如“已下架”），isExist=2 时展示为状态标签。 */
  status: string;
  /** 错误信息；isExist=2 时作为下架原因文案。 */
  errorMsg: string;
}

/** 数智员工详情联系人（接口文档 `/employee/draft/detail` 的 AgentVO 暂未返回，待补齐）。 */
export interface AgentContact {
  /** 产品负责人 */
  owner: string;
  /** 出品方 */
  publisher: string;
  /** 邮箱 */
  email: string;
  /** 联系电话 */
  phone: string;
}

/**
 * 数智员工详情（接口文档 `/employee/draft/detail` 返回的 AgentVO）。
 * 保留 AgentVO 的全部正式属性；与文档不一致的字段在注释中标明，
 * 真实接口返回后再收敛为正式字段。
 */
export interface AgentDetail {
  /** Agent 唯一业务主键。 */
  agentId: string;
  /** Agent 英文标识，对应生成的客户端文件名 <agent-key>.md。 */
  agentSlug: string;
  /** Agent 类型：1-数字员工，2-专家。 */
  agentType: number;
  /** 所属组织名称。 */
  orgName: string;
  /** 所属组织 id。 */
  orgId: number;
  /** 组织路径权限。 */
  orgPath: string;
  /** 状态：1-草稿，2-发布。 */
  status: number;
  /** 当前正在编辑的版本 id。 */
  nowEditVersionId: number;
  /** 当前正式发布的版本 id。 */
  nowPubVersionId: number;
  /** 创建时间。 */
  createTime: string;
  /** 更新时间。 */
  updateTime: string;
  /** 实际命中的版本 id。 */
  currentVersionId: number;
  /** 领域 id。 */
  businessTypeId: number;
  /** 领域名称。 */
  businessTypeName: string;
  /** 一级岗位 id。 */
  firstPostId: number;
  /** 二级岗位 id。 */
  secondPostId: number;
  /**
   * 技能列表（对象数组）。
   * 文档中为 DB json 列（字符串），元素含 skillId + versionNo；
   * 此处按解析后的对象数组建模，见 {@link AgentSkill}。
   */
  agentSkills: AgentSkill[];
  /** 数智员工介绍。 */
  agentDescription: string;
  /** 使用示例，字符串数组。 */
  useExample: string[];
  /** 知识库配置，DB json 列。 */
  agentReference: string;
  /** 正式发布时间。 */
  publishTime: string;
  /** 版本标识，判断是否有更新过。 */
  contentHash: string;
  /** 显示名称。 */
  agentName: string;
  /** 智能体版本(1.0.0)。 */
  version: string;
  /** 中文显示名称（非文档字段，待收敛）。 */
  agentChName: string;
  /** 面向岗位（一级名称/二级名称）。 */
  position: string;
  /** 联系人信息（真实接口 AgentVO 暂未返回，待补齐）。 */
  contact: AgentContact;
}

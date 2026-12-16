/** 案例场景项（接口文档 agentCaseScenariosVoList 元素；部分字段后端可能返回 null）。 */
export interface AgentCaseScenario {
  id: number | null;
  name: string | null;
  introduction: string | null;
  businessPain: string | null;
  solution: string | null;
  userGuide: string | null;
}

/** 用户手册文件项。 */
export interface AgentCaseManualFile {
  type: string;
  url: string;
  name: string;
  originalName: string;
}

/** 案例详情（AgentCaseVo，接口文档 `/agentcase/querycasedetail`）。 */
export interface AgentCaseDetail {
  agentId: number;
  agentCaseId: number | null;
  createTime: string;
  isOrder: boolean;
  orderCount: number;
  canOrder: boolean;
  isCreateUser: boolean;
  caseName: string;
  businessTypeName: string;
  businessTypeId: number;
  firstPostId: number;
  secondPostId: number;
  /** 面向岗位 */
  positionList: string;
  /** 简介 */
  featureIntroduction: string;
  /** 推广性 */
  applicability: string | null;
  /** 解决方案图片 */
  solutionPicWebUrl: string | null;
  /** 演示视频 */
  videoWebUrl: string | null;
  /** 部署方式 */
  deployProcess: string | null;
  /** 开通流程 */
  onboardingProcess: string | null;
  /** 覆盖场景 */
  scenariosList: string;
  agentCaseScenariosVoList: AgentCaseScenario[];
  userCount: number;
  /** 累计减负 */
  sumSaving: number;
  taskCount: number;
  satisfaction: number;
  dialogCount: number;
  contactOrg: string | null;
  contactUserId: number;
  collectionCount: number;
  isCollection: boolean;
  agentVersionId: number;
  /** 1-爆款案例 */
  agentFlag: number;
  maturity: string;
  levelLabel: string;
  manualFiles: AgentCaseManualFile[];
  /** 0-未申请 1-省专爆款 2-领域爆款 3-集团爆款 */
  agentCaseType: number | null;
  isDomain: boolean | null;
}

/** 案例联系人（UserInfoVo，接口文档 `/agentcase/querycontact`）。 */
export interface CaseContact {
  userId: number;
  name: string;
  orgName: string;
  phone: string;
  email: string;
}

/** 技能下挂插件/工具/SOP（PluginVo，接口 `/agentcase/queryskilldetail`）。 */
export interface SkillPlugin {
  id: number | null;
  pluginName: string | null;
  pluginDesc: string | null;
  /** 使用示例（GUI Agent 下挂 SOP 工作流时返回，多条以分号拼接；其他类型为 null）。 */
  example: string | null;
  /** 工具简介（GUI Agent 下挂 SOP 工作流时返回；其他类型为 null）。 */
  brief: string | null;
}

/** 技能详情项（AgentDetailSkillVo，接口 `/agentcase/queryskilldetail`）。 */
export interface AgentDetailSkillVo {
  /** 技能 ID；知识库类型为 null。 */
  skillId: number | null;
  skillName: string | null;
  skillDesc: string | null;
  /** 技能分类展示文本（SkillTypeEnum 转换）。 */
  skillType: string | null;
  /** 排序序号（升序）。 */
  sort: number | null;
  pluginVos: SkillPlugin[] | null;
}
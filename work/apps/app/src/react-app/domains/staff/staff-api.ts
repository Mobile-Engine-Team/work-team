
import { staffGet, staffPost, type StaffQueryParams } from "./staff-http";

/** 数智员工列表查询*/
export function robotApi(params?: any): Promise<any> {
  return staffGet("/chat/agents/pc", { params });
}

/** 数智员工列表查询 */
// export function findRobotApi(data?: any): Promise<any> {
//   return staffPost("/chat/agents/pc", data);
// }

/** 移除数智员工 */
export function deleteRobotApi(id: string | number): Promise<unknown> {
  return staffPost(`/chat/agent/remove/${id}`);
}

/** 获取数智员工列表 */
export async function getDigitalEmployCard<T>(params: any): Promise<any> {
  return staffPost('/chat/coecenter/agentClient/employee/select/card', params);
}

/** 启用/停用数智员工 */
export async function runEmployee<T>(params: any): Promise<any> {
  return staffGet('/chat/coecenter/agentClient/employee/run', { params });
}

/** 离职数智员工 */
export async function suspendEmployee<T>(params: any): Promise<any> {
  return staffGet('/chat/coecenter/agentClient/employee/suspend', { params });
}

/** 查询数智员工详情信息*/
export async function queryStaffDetail<T>(params: any): Promise<any> {
  return staffGet('/chat/coecenter/agentClient/employee/params', {params})
}
/** 根据创建人id及组织权限信息查询可用共享变量信息*/
export async function selectEnabledShareParams<T>(params: any): Promise<any> {
  return staffPost('/chat/coecenter/agentClient/employee/selectEnabledShareParams', params)
}

/** 手动触发数智员工 */
export async function manualTriggerStaff<T>(params: any): Promise<any> {
  return staffPost('/chat/coecenter/agentClient/employee/start', params)
}

/** 文件上传超时；Vue 版 views/chat/ts/api.ts 里 upload / getDownloadUrl 都是 5min */
const FILE_TIMEOUT_MS = 300000;

// ==================== 智能体商店（全量数智员工市场） ====================

/** 智能体商店-分页查询智能体(登录)。后续通过agentType返回对应类型的地址 */
export function queryAgentList(_agentType: number | undefined, params: StaffQueryParams): Promise<any> {
  return staffGet("/agentmgr/client/inner/agent/query", { params });
}

/** 智能体商店-查询领域下智能体数量。后续通过agentType返回对应类型的地址 */
export function queryBusinessTypeCount(_agentType: number | undefined, params: StaffQueryParams): Promise<any> {
  return staffGet("/agentmgr/client/agent/business/count", { params });
}

/** 智能体商店-查询组织树及统计信息。后续通过agentType返回对应类型的地址 */
export function queryOrgTreeCount(_agentType: number | undefined, params: StaffQueryParams): Promise<any> {
  return staffGet("/agentmgr/client/org/tree/count", { params });
}

/** 组织树-无权限获取第一级组织（传 0 返回第一级） */
export function getOrgSuperiorTree(): Promise<any> {
  return staffGet("/rbacmgr/api/web/org/superior/0");
}

/** 智能体商店-数智员工应用意图识别查询 */
export function queryAgentIntention(data: Record<string, unknown>): Promise<any> {
  return staffPost("/agentmgr/external/inner/web/agent/intention/query", data);
}

/** 智能体商店-订购/取消订购 3.0 智能体 (type: 1-订购, 2-取消订购) */
export function orderAgent(data: Record<string, unknown>): Promise<any> {
  return staffPost("/agentmgr/external/inner/web/agent/order", data);
}

/** 智能体商店-4.0 数智员工订购 */
export function subscribeSuperAgent(data: Record<string, unknown>): Promise<any> {
  return staffPost("/agentmgr/clawAgent/client/subscribe", data);
}

/** 智能体商店-4.0 数智员工取消订购 */
export function unsubscribeSuperAgent(data: Record<string, unknown>): Promise<any> {
  return staffPost("/agentmgr/clawAgent/client/unsubscribe", data);
}

/** 智能体商店-查询案例详情（按智能体 id）。 */
export function queryCaseDetail(id: number | string): Promise<any> {
  return staffGet("/agentmgr/external/inner/web/agentcase/querycasedetail", { params: { id } });
}

/** 智能体商店-查询案例联系人（按智能体 id）。 */
export function queryCaseContact(id: number | string): Promise<any> {
  return staffGet("/agentmgr/external/inner/web/agentcase/querycontact", { params: { id } });
}

/** 智能体商店-单个智能体应用技能详细（querySkillDetail，分页）。 */
export function querySkillDetail(params: StaffQueryParams): Promise<any> {
  return staffGet("/agentmgr/external/inner/web/agentcase/queryskilldetail", { params });
}

/** 上传参数文件（multipart，字段名 multipartFile），返回 data.fileUrl 作为 filePath */
export async function upload(formData: FormData): Promise<any> {
  return staffPost('/chat/file/upload', formData, { timeout: FILE_TIMEOUT_MS })
}

/** 获取文件下载路径；data 是 JSON 字符串，取 .path 后拼基址 */
export async function getDownloadUrl(params: any): Promise<any> {
  return staffPost('/chat/task/output', params, { timeout: FILE_TIMEOUT_MS })
}
/** 数智员工抽屉-岗位列表 */
export function queryPosition(): Promise<any> {
  return staffGet("/agentmgr/external/web/queryPosition");
}
/** 数智员工抽屉-领域列表 */
export function getAreaListApi(): Promise<any> {
  return staffGet("/rbacmgr/api/web/domain/info");
}
/** 工作技能弹窗-列表 */
export function querySkill(params: StaffQueryParams): Promise<any> {
  return staffGet("/asset/api/v1/client/assets",{ params });
}
/** 保存（创建）数智员工 */
export function saveEmployee(data: any): Promise<unknown> {
  return staffPost("/agent-devspace/employee/save", data);
}
/** 数智员工编辑详情 */
export function queryEmployee(data: any): Promise<unknown> {
  return staffPost("/agent-devspace/employee/draft/detail", data);
}

/** 查询数智员工下技能详情(列表)；默认返回当前编辑版本数据 */
export async function queryEmployeeSkill(params: any): Promise<any> {
  return staffGet('/agent-devspace/employee/created/skills/detail', {params});
}
/** 查询我创建的数智员工4.0领域数量 */
export async function queryDomainList(params: any): Promise<any> {
  return staffGet('/agent-devspace/employee/created/count', {params});
}

/** 查询我创建的数智员工4.0 */
export async function queryEmployee4(params: any): Promise<any> {
  return staffPost('/agent-devspace/employee/created/list', params);
}

/** 删除我创建的数智员工4.0 */
export async function deleteEmployee4(params: any): Promise<any> {
  return staffPost('/agent-devspace/employee/delete', params);
}
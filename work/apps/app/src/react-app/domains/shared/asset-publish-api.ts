/**
 * 资产发布（客户端发布到资产中心）接口封装。
 *
 * 网关契约（云溪）：
 * - /asset/api/v1/out/manager/*：统一信封 `{ code, msg, data }`，code=0/200 成功
 * - /mw2yunxi/rbacmgr/api/web/domain/info：领域树，信封字段为 `message`（兼容 msg）
 * 全部经 assetsFetch 走桌面主进程代理（OIDC token 不出 Renderer）。
 */

import {
  AssetApiError,
  assetsFetch,
  isAssetApiSuccess,
} from "./assets-api";

/** 发布接口支持的资产类型（本期仅 skill 有入口，expert/group 契约同族）。 */
export type PublishableAssetType = "expert" | "group" | "skill";

/** 上传接口（/out/manager/files、/out/manager/resources）单文件大小上限：30MB。 */
export const MAX_UPLOAD_BYTES = 30 * 1024 * 1024;

/** 客户端发布渠道标记：createAssetId 入参与 register 载荷同值（后端 register 校验必填）。 */
const CLIENT_PUBLISH_SOURCE_CHANNEL = "client_publish";

/** register 入参「发布范围」：1-全部可见（全网发布）2-指定范围。 */
export type PublishScope = "1" | "2";

/** 指定范围·组织授权项。orgPath 来自组织节点返回值，register 提交用。 */
export type PublishScopeOrg = { orgId: string; orgName: string; orgPath?: string };

/** 指定范围·人员授权项。userName 为提交载荷字段；realName 仅 UI 展示（缺失时回退 userName）；
 * orgName 仅纯人员搜索列表展示用。后两者不进入提交载荷语义。 */
export type PublishScopeUser = {
  userId: string;
  userName: string;
  realName?: string;
  orgId?: string;
  orgName?: string;
};

/** register 载荷·组织授权项：orgPath 取接口A（/web/org/vo）返回的 orgPath，orgName 同名透传。 */
export type RegisterScopeOrg = { orgPath: string; orgName: string };

/** register 载荷·人员授权项：userName 同名透传接口B返回的 userName。 */
export type RegisterScopeUser = { userId: string; userName: string };

/** 指定范围·组织节点（/web/org/vo 返回；懒加载按需展开，不消费嵌套 children）。 */
export type PublishScopeOrgNode = { id: string; orgName: string; orgPath?: string };

/** 指定范围·人员分页解析结果；total=null 表示响应未提供总数（翻页按整页启发式判定）。 */
export type ScopeUserPage = { users: PublishScopeUser[]; total: number | null };

/** 建设主体选项（/out/manager/constructionTypes 返回）。 */
export type PublishConstructionType = { key: string; label: string };

/** 领域树节点（web/domain/info；choice 为用户关注标记，与本功能无关）。 */
export type PublishDomainNode = {
  id: string;
  parentId: string;
  domainName: string;
  children?: PublishDomainNode[];
};

/** register 完整入参。 */
export type RegisterAssetPayload = {
  assetId: string;
  assetType: PublishableAssetType;
  assetName: string;
  summary: string;
  supportTerminalTypes: string;
  pubScope: PublishScope;
  assignOrgParamList?: RegisterScopeOrg[];
  assignUserParamList?: RegisterScopeUser[];
  /** 接口1（/out/manager/files 上传资产 zip）返回的 fileUrl。 */
  filePath: string;
  /** 接口1（/out/manager/resources 上传安全扫描报告 doc）返回的 fileUrl。 */
  securityReportPath: string;
  /** 版本号（必填，三段数字如 1.0.0；来源 SKILL.md frontmatter version）。 */
  versionNum: string;
  /** 建设主体 key（总部统建/省专公司/外部生态），非必填。 */
  constructionType?: string;
  /** 领域一级 ID，非必填。 */
  businessTypeId?: string;
  /** 领域一级名称，非必填。 */
  businessTypeName?: string;
  /** 领域二级 ID，非必填（需与 businessTypeId 配套）。 */
  businessFuncId?: string;
  /** 领域二级名称，非必填。 */
  businessFuncName?: string;
};

/**
 * 解析发布类接口的 `{ code, msg | message, data }` 信封；失败抛 AssetApiError。
 * 领域接口返回 `message` 而非 `msg`，这里统一容错，避免调用方分叉解析路径。
 */
async function readPublishEnvelope<T>(response: Response, label: string): Promise<T> {
  let payload: { code?: unknown; msg?: unknown; message?: unknown; data?: unknown };
  try {
    payload = (await response.json()) as typeof payload;
  } catch {
    throw new AssetApiError(`${label}（HTTP ${response.status}）`, response.status);
  }
  const msg = typeof payload.msg === "string" && payload.msg.trim()
    ? payload.msg.trim()
    : typeof payload.message === "string"
      ? payload.message.trim()
      : "";
  if (!response.ok) {
    throw new AssetApiError(msg || `${label}（HTTP ${response.status}）`, response.status);
  }
  if (!isAssetApiSuccess(payload.code)) {
    const code = typeof payload.code === "number" ? payload.code : undefined;
    throw new AssetApiError(msg || label, code);
  }
  return payload.data as T;
}

/**
 * assetsFetch 传输层包装：桥缺失/网络/IPC 失败补环节标签后再抛（对齐 assets-api.ts
 * listAssets 等同族惯例）；信封业务错误由 readPublishEnvelope 抛 AssetApiError，不经此路径。
 */
async function publishFetch(path: string, init: RequestInit | undefined, label: string): Promise<Response> {
  try {
    return await assetsFetch(path, init);
  } catch (error) {
    const message = error instanceof Error && error.message.trim() ? error.message.trim() : "网络请求失败";
    throw new Error(`${label}：${message}`);
  }
}

/** 接口1：上传安全扫描报告（doc），返回 data.fileUrl。 */
export async function uploadSecurityReport(file: File): Promise<string> {
  if (file.size > MAX_UPLOAD_BYTES) throw new AssetApiError("安全扫描报告不能超过 30M");
  const form = new FormData();
  form.append("file", file, file.name);
  const response = await publishFetch(
    "/asset/api/v1/out/manager/resources",
    { method: "POST", body: form },
    "安全扫描报告上传失败",
  );
  const data = await readPublishEnvelope<{ fileUrl?: unknown }>(response, "安全扫描报告上传失败");
  const fileUrl = typeof data?.fileUrl === "string" ? data.fileUrl.trim() : "";
  if (!fileUrl) throw new AssetApiError("安全扫描报告上传失败：接口未返回 fileUrl");
  return fileUrl;
}

/** 接口2：上传资产文件（zip + assetType），返回 data.fileUrl。 */
export async function uploadAssetPackageFile(
  zipBytes: Uint8Array<ArrayBuffer>,
  assetType: PublishableAssetType,
  filename: string,
): Promise<string> {
  if (zipBytes.byteLength > MAX_UPLOAD_BYTES) throw new AssetApiError("技能包文件不能超过 30M");
  const form = new FormData();
  form.append("file", new Blob([zipBytes]), filename);
  form.append("assetType", assetType);
  const response = await publishFetch(
    "/asset/api/v1/out/manager/files",
    { method: "POST", body: form },
    "资产文件上传失败",
  );
  const data = await readPublishEnvelope<{ fileUrl?: unknown }>(response, "资产文件上传失败");
  const fileUrl = typeof data?.fileUrl === "string" ? data.fileUrl.trim() : "";
  if (!fileUrl) throw new AssetApiError("资产文件上传失败：接口未返回 fileUrl");
  return fileUrl;
}

/** 接口4：由服务端生成资产 ID（sourceChannel=client_publish）。 */
export async function createPublishAssetId(assetType: PublishableAssetType): Promise<string> {
  const params = new URLSearchParams();
  params.set("assetType", assetType);
  params.set("sourceChannel", CLIENT_PUBLISH_SOURCE_CHANNEL);
  const response = await publishFetch(
    `/asset/api/v1/out/manager/createAssetId?${params.toString()}`,
    undefined,
    "资产 ID 生成失败",
  );
  const data = await readPublishEnvelope<unknown>(response, "资产 ID 生成失败");
  // data 兼容两种形态：字符串本身，或 { assetId } 对象。
  const assetId = typeof data === "string" && data.trim()
    ? data.trim()
    : typeof data === "object" && data !== null && typeof Reflect.get(data, "assetId") === "string"
      ? String(Reflect.get(data, "assetId")).trim()
      : "";
  if (!assetId) throw new AssetApiError("资产 ID 生成失败：接口未返回 assetId");
  return assetId;
}

/**
 * versionNum 契约：三段数字（如 1.0.0）。SKILL.md 缺失/格式不合法时兜底 1.0.0，
 * 保证 register 必填字段永远有合法值（唯一裁决点，调用方勿自行兜底）。
 */
export function normalizeVersionNum(value: string): string {
  const trimmed = value.trim();
  return /^\d+\.\d+\.\d+$/.test(trimmed) ? trimmed : "1.0.0";
}

/** 接口5：资产注册（管线最后一步）。sourceChannel 为后端必填校验项，统一在此注入。 */
export async function registerAsset(payload: RegisterAssetPayload): Promise<void> {
  const body = { ...payload, sourceChannel: CLIENT_PUBLISH_SOURCE_CHANNEL };
  // TODO(2026-10-20): 联调排查看 register 完整入参，完成后删除。
  console.info("[publish-scope] register payload:", JSON.stringify(body));
  const response = await publishFetch(
    "/asset/api/v1/out/manager/register",
    { method: "POST", body: JSON.stringify(body) },
    "资产发布失败",
  );
  await readPublishEnvelope<unknown>(response, "资产发布失败");
}

/** offshelf 入参：assetId 必填（registry custom.registeredAssetId，发布时以 assetName 传递的注册 ID）；
 * assetType 非必填（接口契约：不传默认按 skill 下架，专家/专家团必须显式传注册类型）；
 * remark 非必填（下架原因，≤500 字，trim 后为空不下发）。 */
export type OffShelfAssetPayload = { assetId: string; assetType?: PublishableAssetType; remark?: string };

/** 资产下架（POST /out/manager/offshelf，与发布接口同族信封）。 */
export async function offShelfAsset(payload: OffShelfAssetPayload): Promise<void> {
  const assetId = payload.assetId.trim();
  if (!assetId) throw new AssetApiError("缺少发布记录，无法下架");
  const body: OffShelfAssetPayload = {
    assetId,
    ...(payload.assetType ? { assetType: payload.assetType } : {}),
    ...(payload.remark && payload.remark.trim() ? { remark: payload.remark.trim() } : {}),
  };
  const response = await publishFetch(
    "/asset/api/v1/out/manager/offshelf",
    { method: "POST", body: JSON.stringify(body) },
    "资产下架失败",
  );
  await readPublishEnvelope<unknown>(response, "资产下架失败");
}

/** 驳回原因分类项：服务端形态为 [{key,label}]（UAT 实测）；label 为服务端展示文案。 */
export type RegisteredAssetRejectType = {
  key: string;
  label: string;
};

/** 注册资产列表行：发布记录落 registry 只需要这三个字段。 */
export type RegisteredAssetRow = {
  assetId: string;
  assetStatus: string;
  assetInfoId: string;
  workOrderId: string;
  /** 驳回具体原因（审批 remark，仅 rejected 行有值）。 */
  remark?: string;
  /** 审批完成时间（LocalDateTime，如 "2026-09-16T18:45:01"；仅 rejected 行有值）。 */
  finishTime?: string;
  /** 审批人（仅 rejected 行有值）。 */
  auditUserName?: string;
  /** 驳回原因分类（可多选，仅 rejected 行有值；label 缺失时展示映射见 reject-info-dialog）。 */
  rejectTypes?: RegisteredAssetRejectType[];
};

/**
 * 接口7：撤回上架申请（审批中状态可用）。返回 data 文案（如「已取消上架审核」）
 * 供 toast 展示；data 非字符串形态容错为空串，由调用方兜底文案。
 */
export async function cancelAssetRegister(params: { workOrderId: string }): Promise<string> {
  const response = await publishFetch(
    "/asset/api/v1/out/manager/cancelRegister",
    {
      method: "POST",
      body: JSON.stringify({ workOrderId: params.workOrderId }),
    },
    "撤回上架申请失败",
  );
  const data = await readPublishEnvelope<unknown>(response, "撤回上架申请失败");
  return typeof data === "string" ? data.trim() : "";
}

/**
 * 接口6：注册资产列表（GET /out/manager/queryRegisteredAssets）。
 * 注册成功后按 assetIds 查询，data 中取当前资产的 assetStatus。
 * 返回形态：RegisteredAssetRow[]（解析行，供按行迭代的既有调用方），并在数组上挂载
 * `data` 属性指向 parseRegisteredAssetRows 之前的原始完整信封 data（原样保留，供需要
 * 完整原始数据的调用方读取）。parseRegisteredAssetRows 逻辑不因本改动而改变。
 */
export type RegisteredAssetQueryResult = RegisteredAssetRow[] & {
  /** parseRegisteredAssetRows 之前的原始完整信封 data。 */
  data?: unknown;
};

export async function queryRegisteredAssets(params: {
  pageNum: number;
  pageSize: number;
  /** 资产 ID 列表，多个以英文逗号分割传递。 */
  assetIds?: string[];
  assetType?: PublishableAssetType;
}): Promise<RegisteredAssetQueryResult> {
  const query = new URLSearchParams();
  query.set("pageNum", String(params.pageNum));
  query.set("pageSize", String(params.pageSize));
  if (params.assetIds?.length) query.set("assetIds", params.assetIds.join(","));
  if (params.assetType) query.set("assetType", params.assetType);
  const response = await publishFetch(
    `/asset/api/v1/out/manager/queryRegisteredAssets?${query.toString()}`,
    undefined,
    "注册资产列表查询失败",
  );
  const data = await readPublishEnvelope<unknown>(response, "注册资产列表查询失败");
  // console.log('queryRegisteredAssets??????????',data)
  return Object.assign(parseRegisteredAssetRows(data), { data });
}

/** 分页信封行提取（唯一实现）：兼容顶层数组或分页对象（list/records/rows）；均未命中返回空数组。 */
export function extractEnvelopeRows(data: unknown): readonly unknown[] {
  if (Array.isArray(data)) return data;
  if (typeof data === "object" && data !== null) {
    for (const key of ["list", "records", "rows"] as const) {
      const value = Reflect.get(data, key);
      if (Array.isArray(value)) return value;
    }
  }
  return [];
}

/** 逐行收敛出 assetId/assetStatus/assetInfoId/workOrderId（行提取走 extractEnvelopeRows）。 */
function parseRegisteredAssetRows(data: unknown): RegisteredAssetRow[] {
  const rows = extractEnvelopeRows(data);
  const parsed: RegisteredAssetRow[] = [];
  for (const row of rows) {
    if (typeof row !== "object" || row === null) continue;
    const assetId = Reflect.get(row, "assetId");
    if (typeof assetId !== "string" || !assetId) continue;
    const status = Reflect.get(row, "assetStatus");
    const rawInfoId = Reflect.get(row, "assetInfoId");
    const rawWorkOrderId = Reflect.get(row, "workOrderId");
    const normalizeId = (raw: unknown): string =>
      typeof raw === "string"
        ? raw.trim()
        : typeof raw === "number" && Number.isFinite(raw)
          ? String(raw)
          : "";
    // 驳回审批字段（仅 rejected 行返回）：缺失/类型漂移不落键，调用方按「—」展示。
    const rawRemark = Reflect.get(row, "remark");
    const rawFinishTime = Reflect.get(row, "finishTime");
    const rawAuditUserName = Reflect.get(row, "auditUserName");
    const rawRejectTypes = Reflect.get(row, "rejectTypes");
    // rejectTypes 兼容三种形态：[{key,label}]（UAT 实测）、字符串数组、逗号分割字符串
    // （后端早期契约未最终确认时的形态，兜底保留）。
    const rejectTypes: RegisteredAssetRejectType[] = Array.isArray(rawRejectTypes)
      ? rawRejectTypes
          .map((item: unknown): RegisteredAssetRejectType | null => {
            if (typeof item === "string") {
              const key = item.trim();
              return key ? { key, label: "" } : null;
            }
            if (item && typeof item === "object") {
              const rawKey = Reflect.get(item, "key");
              const rawLabel = Reflect.get(item, "label");
              const key = typeof rawKey === "string" ? rawKey.trim() : "";
              const label = typeof rawLabel === "string" ? rawLabel.trim() : "";
              return key || label ? { key, label } : null;
            }
            return null;
          })
          .filter((item): item is RegisteredAssetRejectType => item !== null)
      : typeof rawRejectTypes === "string" && rawRejectTypes.trim()
        ? rawRejectTypes
            .split(",")
            .map((item) => item.trim())
            .filter(Boolean)
            .map((key) => ({ key, label: "" }))
        : [];
    parsed.push({
      assetId,
      assetStatus:
        typeof status === "string"
          ? status
          : status === undefined || status === null
            ? ""
            : String(status),
      assetInfoId: normalizeId(rawInfoId),
      workOrderId: normalizeId(rawWorkOrderId),
      ...(normalizeId(rawRemark) ? { remark: normalizeId(rawRemark) } : {}),
      ...(normalizeId(rawFinishTime) ? { finishTime: normalizeId(rawFinishTime) } : {}),
      ...(normalizeId(rawAuditUserName) ? { auditUserName: normalizeId(rawAuditUserName) } : {}),
      ...(rejectTypes.length > 0 ? { rejectTypes } : {}),
    });
  }
  return parsed;
}

/** 建设主体枚举：服务端为提交值的权威来源（本地 i18n 常量仅服务市场卡片展示）。 */
export async function queryPublishConstructionTypes(): Promise<PublishConstructionType[]> {
  const response = await publishFetch(
    "/asset/api/v1/out/manager/constructionTypes",
    undefined,
    "建设主体加载失败",
  );
  const data = await readPublishEnvelope<unknown>(response, "建设主体加载失败");
  if (!Array.isArray(data)) throw new AssetApiError("建设主体数据格式无效");
  return data
    .filter(
      (item): item is { key: string; label: string } =>
        typeof item === "object"
        && item !== null
        && typeof Reflect.get(item, "key") === "string"
        && typeof Reflect.get(item, "label") === "string",
    )
    .map((item) => ({ key: item.key, label: item.label }));
}

/** 领域树（两级：一级=businessTypeId，二级=businessFuncId）。 */
export async function queryPublishDomainTree(): Promise<PublishDomainNode[]> {
  const response = await publishFetch(
    "/mw2yunxi/rbacmgr/api/web/domain/info",
    undefined,
    "领域数据加载失败",
  );
  const data = await readPublishEnvelope<unknown>(response, "领域数据加载失败");
  if (!Array.isArray(data)) throw new AssetApiError("领域数据格式无效");
  return data.filter(filterDomainNode);
}

/**
 * 指定范围·组织查询（GET /mw2yunxi/rbacmgr/api/web/org/vo，与领域树同族 rbacmgr 接口）。
 * 参数均非必填：parentId=0 取一级组织、parentId={orgId} 取子组织（树懒加载）；
 * vagueCondition 为组织模糊搜索条件（搜索框入口）。
 */
export async function queryPublishScopeOrgs(params: {
  parentId?: string;
  vagueCondition?: string;
}): Promise<PublishScopeOrgNode[]> {
  const query = new URLSearchParams();
  if (params.parentId?.trim()) query.set("parentId", params.parentId.trim());
  if (params.vagueCondition?.trim()) query.set("vagueCondition", params.vagueCondition.trim());
  const suffix = query.toString();
  const response = await publishFetch(
    `/mw2yunxi/rbacmgr/api/web/org/vo${suffix ? `?${suffix}` : ""}`,
    undefined,
    "组织数据加载失败",
  );
  const data = await readPublishEnvelope<unknown>(response, "组织数据加载失败");
  return parseScopeOrgNodes(data, params.parentId);
}

/**
 * 指定范围·人员分页（GET /mw2yunxi/rbacmgr/api/web/user/nonsensitive）。
 * orgId 缺省=不限组织（纯人员搜索）；vagueCondition 为组织/人员模糊条件；
 * pageNum 默认 1；pageSize 默认 50、上限 100（服务端契约）。
 */
export async function queryNonsensitiveUsers(params: {
  orgId?: string;
  vagueCondition?: string;
  pageNum?: number;
  pageSize?: number;
}): Promise<ScopeUserPage> {
  const query = new URLSearchParams();
  if (params.orgId?.trim()) query.set("orgId", params.orgId.trim());
  if (params.vagueCondition?.trim()) query.set("vagueCondition", params.vagueCondition.trim());
  query.set("pageNum", String(Math.max(1, params.pageNum ?? 1)));
  query.set("pageSize", String(Math.min(100, Math.max(1, params.pageSize ?? 50))));
  const response = await publishFetch(
    `/mw2yunxi/rbacmgr/api/web/user/nonsensitive?${query.toString()}`,
    undefined,
    "人员列表加载失败",
  );
  const data = await readPublishEnvelope<unknown>(response, "人员列表加载失败");
  return parseScopeUserPage(data);
}

/** 组织 data 容错解析：行提取走 extractEnvelopeRows，逐行收敛 id/orgName。
 * expectedParentId 仅懒加载请求传入：当唯一元素为「请求的父节点自身 + children」包裹
 * 形态（实测 /org/superior 家族如此返回）时解包其 children；其余形态嵌套 children
 * 一律不消费（子级由懒加载按需拉取）。 */
export function parseScopeOrgNodes(data: unknown, expectedParentId?: string): PublishScopeOrgNode[] {
  let rows = extractEnvelopeRows(data);
  if (rows.length === 1 && expectedParentId !== undefined) {
    const first = rows[0];
    if (typeof first === "object" && first !== null) {
      const children = Reflect.get(first, "children");
      const id = Reflect.get(first, "id");
      if (Array.isArray(children) && String(id) === expectedParentId) rows = children;
    }
  }
  const nodes: PublishScopeOrgNode[] = [];
  for (const row of rows) {
    if (typeof row !== "object" || row === null) continue;
    const rawId = Reflect.get(row, "id");
    const rawName = Reflect.get(row, "orgName");
    if ((typeof rawId !== "string" && typeof rawId !== "number") || typeof rawName !== "string") continue;
    const id = String(rawId).trim();
    const orgName = rawName.trim();
    if (!id || !orgName) continue;
    const rawOrgPath = Reflect.get(row, "orgPath");
    nodes.push({
      id,
      orgName,
      ...(typeof rawOrgPath === "string" && rawOrgPath.trim() ? { orgPath: rawOrgPath.trim() } : {}),
    });
  }
  return nodes;
}

/** 人员 data 容错解析：行提取走 extractEnvelopeRows；人员字段兼容 userName|realName|name，
 * 姓名（realName）优先——register 的 userName 语义为姓名，缺失时回退 userName/name；
 * orgId 响应缺失时不下发（选择器按所属组织节点补齐归属）。 */
export function parseScopeUserPage(data: unknown): ScopeUserPage {
  const rows = extractEnvelopeRows(data);
  let total: number | null = null;
  if (!Array.isArray(data) && typeof data === "object" && data !== null) {
    const rawTotal = Reflect.get(data, "total");
    if (typeof rawTotal === "number" && Number.isFinite(rawTotal)) {
      total = rawTotal;
    } else if (typeof rawTotal === "string" && rawTotal.trim() && Number.isFinite(Number(rawTotal))) {
      total = Number(rawTotal);
    }
  }
  const users: PublishScopeUser[] = [];
  for (const row of rows) {
    if (typeof row !== "object" || row === null) continue;
    const rawId = Reflect.get(row, "userId") ?? Reflect.get(row, "id");
    const rawName = Reflect.get(row, "realName") ?? Reflect.get(row, "userName") ?? Reflect.get(row, "name");
    if ((typeof rawId !== "string" && typeof rawId !== "number") || typeof rawName !== "string") continue;
    const userId = String(rawId).trim();
    const userName = rawName.trim();
    if (!userId || !userName) continue;
    const rawOrgId = Reflect.get(row, "orgId");
    const rawOrgName = Reflect.get(row, "orgName");
    const rawRealName = Reflect.get(row, "realName");
    users.push({
      userId,
      userName,
      ...(typeof rawRealName === "string" && rawRealName.trim() ? { realName: rawRealName.trim() } : {}),
      ...(typeof rawOrgId === "string" && rawOrgId.trim() ? { orgId: rawOrgId.trim() } : {}),
      ...(typeof rawOrgName === "string" && rawOrgName.trim() ? { orgName: rawOrgName.trim() } : {}),
    });
  }
  return { users, total };
}

function filterDomainNode(value: unknown): value is PublishDomainNode {
  if (typeof value !== "object" || value === null) return false;
  const id = Reflect.get(value, "id");
  const name = Reflect.get(value, "domainName");
  if (typeof id !== "string" || typeof name !== "string") return false;
  const children = Reflect.get(value, "children");
  if (children !== undefined && children !== null && !Array.isArray(children)) return false;
  return true;
}

/** 云端「模型请求策略」定义：moduleName/configKeys 对应云端配置服务（configType=skill）的请求字段。 */
export type ModelPolicyDefinition = {
  readonly moduleName: string;
  readonly configKeys: ReadonlyArray<string>;
};

/** 一个使用云端模型策略的入口集合；teamSlugs 是内置专家团包 slug。 */
export type ModelPolicyCapability = {
  readonly id: string;
  readonly policyIds: ReadonlyArray<string>;
  readonly teamSlugs: ReadonlyArray<string>;
};

export const MODEL_POLICY_DEFINITIONS: Readonly<Record<string, ModelPolicyDefinition>>;
export const MODEL_POLICY_PARSERS: Readonly<Record<string, (values: Record<string, string>) => unknown>>;
export const MODEL_POLICY_IDS: Readonly<{ autoRouterAllowedModels: "auto-router-allowed-models" }>;
export const MODEL_POLICY_CAPABILITIES: ReadonlyArray<ModelPolicyCapability>;
export const MODEL_POLICY_CAPABILITY_IDS: Readonly<{ deepInsight: "deep-insight" }>;

/** 解析 `ALLOWED_MODELS`（JSON 数组字符串，元素形如 `provider/model`）；不合法返回 null。 */
export function parseAllowedModels(raw: unknown): ReadonlyArray<string> | null;

export function getModelPolicyDefinition(policyId: string): ModelPolicyDefinition | null;
export function getModelPolicyParser(policyId: string): ((values: Record<string, string>) => unknown) | null;
export function getModelPolicyCapability(capabilityId: string): ModelPolicyCapability | null;
export function modelPolicyIdsForCapability(capabilityId: string): ReadonlyArray<string>;
export function modelCapabilityIdForTeamSlug(teamSlug: string): string | null;

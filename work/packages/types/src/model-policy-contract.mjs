/**
 * 云端「模型请求策略」契约：主进程与渲染层共用的唯一事实源。
 *
 * 一个策略（policy）= 一个从云端配置服务拉取的变量 + 它的解析/校验规则；主进程的
 * 预取、重试、身份生命周期与缓存由 `apps/desktop/electron/mobilework/
 * cloud-model-policies.mjs` 统一处理，这里只描述「拉什么、怎么解析」。
 *
 * 一个能力（capability）= 一组需要使用某些策略的入口（当前按内置专家团 slug
 * 识别）。新增能力或调整生效范围只改这里；新增策略同时在这里登记 definition 与
 * parser，主进程无需新增代码。端到端接入步骤见
 * `docs/designs/cloud-model-policy-allowed-models.md`。
 */

/**
 * 策略定义。
 *
 * - `moduleName` / `configKeys` 对应云端配置服务（`configType=skill`）的请求字段；
 *   与 `mobilework-maf`、`mobile_search` 等既有模块同协议，见
 *   `apps/desktop/electron/mobilework/cloud-credential-request.mjs`。
 * - 变量值必须是协议允许的非空、已 trim、无 NUL 的字符串，语义由对应 parser 解释。
 */
export const MODEL_POLICY_DEFINITIONS = Object.freeze({
  "auto-router-allowed-models": Object.freeze({
    moduleName: "mobilework-models",
    configKeys: Object.freeze(["ALLOWED_MODELS"]),
  }),
});

/**
 * `allowed_models` 的元素是 `provider/model` 形式的模型引用，与网关 auto-router
 * 契约一致（如 `deepseek/deepseek-v4-flash`）。任何不合法元素都判为「云端配置
 * 本身错误」——整份配置不生效，回退内置清单；不做部分采纳，避免半个候选清单让
 * 路由行为不可预期。
 */
const MODEL_REF_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]*\/[A-Za-z0-9][A-Za-z0-9._-]*$/;

/**
 * 解析 `ALLOWED_MODELS`：JSON 数组字符串（如 `["a/b","c/d"]`）。
 * 返回去重后的冻结数组；格式不合法、数组为空或任一元素不合规返回 null。
 *
 * @param {unknown} raw
 * @returns {ReadonlyArray<string> | null}
 */
export function parseAllowedModels(raw) {
  if (typeof raw !== "string" || !raw) return null;
  let value;
  try {
    value = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!Array.isArray(value) || value.length === 0) return null;
  const models = [];
  for (const item of value) {
    if (typeof item !== "string" || !MODEL_REF_PATTERN.test(item)) return null;
    if (!models.includes(item)) models.push(item);
  }
  return Object.freeze(models);
}

/**
 * 策略 id → 变量解析器。`values` 是 `requestCloudCredentials` 解密后的字符串表；
 * 解析失败返回 null（调用方判为确定性失败：不重试、不缓存、回退内置行为）。
 */
export const MODEL_POLICY_PARSERS = Object.freeze({
  "auto-router-allowed-models": (values) => parseAllowedModels(values.ALLOWED_MODELS),
});

/** 代码内引用策略 id 的唯一入口，避免各处写裸字符串。 */
export const MODEL_POLICY_IDS = Object.freeze({
  autoRouterAllowedModels: "auto-router-allowed-models",
});

/**
 * 能力定义：`teamSlugs` 是内置专家团包的 slug（事实源为
 * `apps/desktop/resources/presets/teams/manifest.json`，由
 * `model-policy-contract.test.mjs` 守护两边一致）。
 *
 * 2026-10 首批接入：首页「深度洞察」场景的四个专家团。四个团共用同一份
 * `ALLOWED_MODELS` 云端变量；后续新场景登记为新能力条目即可，生效范围仍严格
 * 限定在登记的 slug 内。
 */
export const MODEL_POLICY_CAPABILITIES = Object.freeze([
  Object.freeze({
    id: "deep-insight",
    policyIds: Object.freeze([MODEL_POLICY_IDS.autoRouterAllowedModels]),
    teamSlugs: Object.freeze([
      "deepinsight-mw",
      "deepinsight-zyzx-mw-light",
      "deeptrading-agent-team",
      "shoppers-pro",
    ]),
  }),
]);

/** 能力 id 的代码内引用入口。 */
export const MODEL_POLICY_CAPABILITY_IDS = Object.freeze({
  deepInsight: "deep-insight",
});

/**
 * @param {string} policyId
 * @returns {{ moduleName: string, configKeys: ReadonlyArray<string> } | null}
 */
export function getModelPolicyDefinition(policyId) {
  if (typeof policyId !== "string" || !Object.hasOwn(MODEL_POLICY_DEFINITIONS, policyId)) return null;
  return MODEL_POLICY_DEFINITIONS[policyId];
}

/**
 * @param {string} policyId
 * @returns {((values: Record<string, string>) => unknown) | null}
 */
export function getModelPolicyParser(policyId) {
  if (typeof policyId !== "string" || !Object.hasOwn(MODEL_POLICY_PARSERS, policyId)) return null;
  return MODEL_POLICY_PARSERS[policyId];
}

/**
 * @param {string} capabilityId
 * @returns {{ id: string, policyIds: ReadonlyArray<string>, teamSlugs: ReadonlyArray<string> } | null}
 */
export function getModelPolicyCapability(capabilityId) {
  if (typeof capabilityId !== "string") return null;
  return MODEL_POLICY_CAPABILITIES.find((capability) => capability.id === capabilityId) ?? null;
}

/**
 * @param {string} capabilityId
 * @returns {ReadonlyArray<string>}
 */
export function modelPolicyIdsForCapability(capabilityId) {
  return getModelPolicyCapability(capabilityId)?.policyIds ?? Object.freeze([]);
}

/**
 * 团队 slug → 能力 id。未登记返回 null（= 该会话不受云端策略影响，沿用内置行为）。
 *
 * @param {string} teamSlug
 * @returns {string | null}
 */
export function modelCapabilityIdForTeamSlug(teamSlug) {
  if (typeof teamSlug !== "string" || !teamSlug.trim()) return null;
  const normalized = teamSlug.trim();
  for (const capability of MODEL_POLICY_CAPABILITIES) {
    if (capability.teamSlugs.includes(normalized)) return capability.id;
  }
  return null;
}

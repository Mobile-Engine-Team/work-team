import { SKILL_NAME_PATTERN } from "./skill-metadata.mjs";
import { skillAuthEnvNameError } from "./skill-auth-env.mjs";

export const MOBILEWORK_AUTH_TOOL_NAME = "mobilework_auth_request";
export const MOBILEWORK_AUTH_CONTRACT_VERSION = 1;
export const MOBILEWORK_AUTH_NAMESPACES = ["mobilework", "mobileclaw", "openclaw"];

function isRecord(value) {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function stringField(value, key) {
  const candidate = isRecord(value) ? value[key] : undefined;
  return typeof candidate === "string" ? candidate.trim() : "";
}

function uniqueStrings(value) {
  if (!Array.isArray(value)) return [];
  const result = [];
  const seen = new Set();
  for (const candidate of value) {
    if (typeof candidate !== "string") continue;
    const item = candidate.trim();
    if (!item || seen.has(item)) continue;
    seen.add(item);
    result.push(item);
  }
  return result;
}

function stringGroups(value) {
  if (!Array.isArray(value)) return [];
  return value.map(uniqueStrings).filter((group) => group.length > 0);
}

function selectNamespace(metadata) {
  if (!isRecord(metadata)) return null;
  for (const source of MOBILEWORK_AUTH_NAMESPACES) {
    if (Object.prototype.hasOwnProperty.call(metadata, source)) {
      return { source, value: metadata[source] };
    }
  }
  return null;
}

function normalizePurposes(value) {
  if (!isRecord(value)) return {};
  const result = {};
  for (const [name, purpose] of Object.entries(value)) {
    if (typeof purpose !== "string") continue;
    const normalized = purpose.trim();
    if (normalized) result[name] = normalized;
  }
  return result;
}

function normalizeEnvironmentContract(block) {
  const requires = isRecord(block) && isRecord(block.requires) ? block.requires : {};
  const env = requires.env;
  if (Array.isArray(env)) {
    return {
      requiredAll: uniqueStrings(env),
      requiredAny: [],
      optional: [],
      purposes: {},
    };
  }
  if (!isRecord(env)) {
    return { requiredAll: [], requiredAny: [], optional: [], purposes: {} };
  }
  return {
    requiredAll: uniqueStrings(env.requiredAll),
    requiredAny: stringGroups(env.requiredAny),
    optional: uniqueStrings(env.optional),
    purposes: normalizePurposes(env.purposes),
  };
}

export function normalizeSkillAuthContract(frontmatter, options = {}) {
  if (!isRecord(frontmatter)) return null;
  const metadata = isRecord(frontmatter.metadata) ? frontmatter.metadata : {};
  const selected = selectNamespace(metadata);
  if (!selected || !isRecord(selected.value)) return null;

  const environment = normalizeEnvironmentContract(selected.value);
  const declaredEnv = uniqueStrings([
    ...environment.requiredAll,
    ...environment.requiredAny.flat(),
    ...environment.optional,
  ]);
  const explicitAuthSkillId = stringField(selected.value, "authSkillId");
  const skillName = stringField(frontmatter, "name");
  const directoryName = typeof options.directoryName === "string"
    ? options.directoryName.trim()
    : "";
  const legacyFallback = selected.source !== "mobilework"
    && !explicitAuthSkillId
    && skillName
    && directoryName === skillName;
  const rawVersion = selected.value.authContractVersion;
  const authContractVersion = typeof rawVersion === "number" && Number.isInteger(rawVersion)
    ? rawVersion
    : null;

  return {
    source: selected.source,
    skillName,
    authSkillId: explicitAuthSkillId || (legacyFallback ? skillName : ""),
    authContractVersion,
    packageVersion: stringField(metadata, "version") || null,
    tools: uniqueStrings(isRecord(selected.value.requires) ? selected.value.requires.tools : []),
    ...environment,
    declaredEnv,
    usedLegacyIdFallback: Boolean(legacyFallback),
  };
}

function addViolation(result, code, field, message, value) {
  result.push({ code, field, message, ...(value === undefined ? {} : { value }) });
}

export function validateExternalSkillAuthContract(contract, options = {}) {
  const violations = [];
  const directoryName = typeof options.directoryName === "string"
    ? options.directoryName.trim()
    : "";

  if (!contract || typeof contract !== "object") {
    addViolation(violations, "AUTH_NOT_DECLARED", "metadata", "Skill 未声明 MobileWork 鉴权合同");
    return violations;
  }
  if (!SKILL_NAME_PATTERN.test(contract.skillName)) {
    addViolation(violations, "SKILL_NAME_INVALID", "name", "Skill name 必须是小写 kebab-case", contract.skillName);
  }
  if (!SKILL_NAME_PATTERN.test(contract.authSkillId)) {
    addViolation(violations, "AUTH_SKILL_ID_INVALID", "authSkillId", "authSkillId 必须是小写 kebab-case", contract.authSkillId);
  }
  if (
    !directoryName
    || contract.skillName !== directoryName
    || contract.authSkillId !== directoryName
  ) {
    addViolation(
      violations,
      "AUTH_SKILL_ID_MISMATCH",
      "authSkillId",
      "外部 Skill 的目录名、name 与 authSkillId 必须完全一致",
      contract.authSkillId,
    );
  }
  if (
    contract.source === "mobilework"
    && contract.authContractVersion !== MOBILEWORK_AUTH_CONTRACT_VERSION
  ) {
    addViolation(
      violations,
      "AUTH_CONTRACT_VERSION_UNSUPPORTED",
      "authContractVersion",
      `authContractVersion 必须为 ${MOBILEWORK_AUTH_CONTRACT_VERSION}`,
      contract.authContractVersion,
    );
  }
  if (!contract.tools.includes(MOBILEWORK_AUTH_TOOL_NAME)) {
    addViolation(
      violations,
      "AUTH_TOOL_REQUIRED",
      "requires.tools",
      `requires.tools 必须包含 ${MOBILEWORK_AUTH_TOOL_NAME}`,
    );
  }

  const locations = new Map();
  for (const name of contract.requiredAll) locations.set(name, ["requiredAll"]);
  for (const [index, group] of contract.requiredAny.entries()) {
    for (const name of group) {
      const fields = locations.get(name) ?? [];
      fields.push(`requiredAny[${index}]`);
      locations.set(name, fields);
    }
  }
  for (const name of contract.optional) {
    const fields = locations.get(name) ?? [];
    fields.push("optional");
    locations.set(name, fields);
  }

  const aliases = new Set();
  for (const [name, fields] of locations) {
    if (fields.length > 1) {
      addViolation(
        violations,
        "AUTH_ENV_DUPLICATED",
        fields.join(","),
        `变量 ${name} 不能同时出现在多个声明位置`,
        name,
      );
    }
    const envError = skillAuthEnvNameError(name);
    if (envError) addViolation(violations, envError, fields[0], `变量 ${name} 无效、已退役或受运行时保护`, name);
    const alias = name.toUpperCase();
    if (aliases.has(alias)) addViolation(violations, "ENV_NOT_ALLOWED", fields[0], `变量 ${name} 存在大小写冲突`, name);
    aliases.add(alias);
    if (contract.source === "mobilework" && (!Object.hasOwn(contract.purposes, name) || !contract.purposes[name])) {
      addViolation(
        violations,
        "AUTH_PURPOSE_REQUIRED",
        `purposes.${name}`,
        `变量 ${name} 必须声明用途`,
        name,
      );
    }
  }
  return violations;
}

function compareUtf8(left, right) {
  const encoder = new TextEncoder();
  const leftBytes = encoder.encode(left);
  const rightBytes = encoder.encode(right);
  const length = Math.min(leftBytes.length, rightBytes.length);
  for (let index = 0; index < length; index += 1) {
    if (leftBytes[index] !== rightBytes[index]) return leftBytes[index] - rightBytes[index];
  }
  return leftBytes.length - rightBytes.length;
}

export function canonicalSkillAuthContract(contract) {
  const sort = (values) => [...values].sort(compareUtf8);
  const requiredAny = contract.requiredAny
    .map(sort)
    .sort((left, right) => compareUtf8(left.join("\0"), right.join("\0")));
  const purposes = {};
  for (const name of sort(contract.declaredEnv)) {
    if (Object.hasOwn(contract.purposes, name) && contract.purposes[name]) purposes[name] = contract.purposes[name];
  }
  return {
    source: contract.source,
    authContractVersion: contract.authContractVersion,
    authSkillId: contract.authSkillId,
    skillName: contract.skillName,
    requiredAll: sort(contract.requiredAll),
    requiredAny,
    optional: sort(contract.optional),
    // 兼容诊断 API 的序列化结构；只允许声明或显式请求选择变量。
    computedAtomicGroups: [],
    purposes,
  };
}

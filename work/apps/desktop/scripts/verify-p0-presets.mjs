import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { LEGACY_MOBILEWORK_SKILL_CREATOR_SKILL_IDS } from "../electron/mobilework/mobilework-skill-creator-policy.mjs";
import { REQUIRED_SYSTEM_SKILL_IDS } from "../electron/mobilework/system-skill-policy.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(HERE, "..", "..", "..");
const PRESETS_ROOT = path.resolve(HERE, "..", "resources", "presets");
const ALLOWLIST_FILE = path.join(PRESETS_ROOT, "p0-allowlist.json");
const INTERNAL_EXPERT_IDS = ["collab-task-splitter", "collab-result-merger", "collab-code-conflict-resolver"];
const LEGACY_SKILL_PACKAGE_IDS = LEGACY_MOBILEWORK_SKILL_CREATOR_SKILL_IDS;

function readJson(file) {
  return JSON.parse(readFileSync(file, "utf8"));
}

function sorted(values) {
  return [...values].sort((a, b) => a.localeCompare(b));
}

function assertSameSet(label, actual, expected) {
  const actualSorted = sorted(actual);
  const expectedSorted = sorted(expected);
  const actualKey = JSON.stringify(actualSorted);
  const expectedKey = JSON.stringify(expectedSorted);
  if (actualKey !== expectedKey) {
    const actualSet = new Set(actualSorted);
    const expectedSet = new Set(expectedSorted);
    const extra = actualSorted.filter((item) => !expectedSet.has(item));
    const missing = expectedSorted.filter((item) => !actualSet.has(item));
    throw new Error(`${label} mismatch: extra=${JSON.stringify(extra)} missing=${JSON.stringify(missing)}`);
  }
}

function listDirs(dir) {
  return readdirSync(dir, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name);
}

function assertPackagesExist(kind, ids) {
  const root = path.join(PRESETS_ROOT, kind);
  for (const id of ids) {
    const skillFile = kind === "skills" ? "SKILL.md" : "expert.json";
    const file = path.join(root, id, skillFile);
    if (!existsSync(file)) throw new Error(`${kind} package missing ${skillFile}: ${id}`);
  }
}

function publishedAllowlistedIds(kind, allowlistedIds, excludedIds = []) {
  const excluded = new Set(excludedIds);
  const allowlisted = new Set(allowlistedIds);
  const packaged = listDirs(path.join(PRESETS_ROOT, kind))
    .filter((id) => !excluded.has(id));
  const unapproved = packaged.filter((id) => !allowlisted.has(id));
  if (unapproved.length > 0) {
    throw new Error(`${kind} packages are not allowlisted: ${JSON.stringify(sorted(unapproved))}`);
  }
  return packaged;
}

const allowlist = readJson(ALLOWLIST_FILE);
const manifest = readJson(path.join(PRESETS_ROOT, "manifest.json"));
const expertsManifest = readJson(path.join(PRESETS_ROOT, "experts", "manifest.json"));
const teamsManifest = readJson(path.join(PRESETS_ROOT, "teams", "manifest.json"));
const classification = readJson(path.join(PRESETS_ROOT, "scene-classification.json"));

const expectedPublicSkills = publishedAllowlistedIds(
  "skills",
  allowlist.skills.map((item) => item.id),
  [...REQUIRED_SYSTEM_SKILL_IDS, ...LEGACY_SKILL_PACKAGE_IDS],
);
const expectedSkills = [...expectedPublicSkills, ...REQUIRED_SYSTEM_SKILL_IDS];
const expectedPublicExperts = publishedAllowlistedIds(
  "experts",
  allowlist.experts.map((item) => item.id),
  INTERNAL_EXPERT_IDS,
);
const expectedInternalExperts = INTERNAL_EXPERT_IDS.filter((id) => (
  existsSync(path.join(PRESETS_ROOT, "experts", id))
));
const expectedExperts = [...expectedPublicExperts, ...expectedInternalExperts];
const expectedTeams = publishedAllowlistedIds(
  "teams",
  allowlist.teams.map((item) => item.slug),
);

const actualSkills = manifest.skills.map((item) => item.id);
const actualPublicSkills = manifest.skills.filter((item) => item.internal !== true).map((item) => item.id);
const actualInternalSkills = manifest.skills.filter((item) => item.internal === true).map((item) => item.id);
const actualExperts = expertsManifest.experts.map((item) => item.id);
const actualPublicExperts = expertsManifest.experts.filter((item) => item.internal !== true).map((item) => item.id);
const actualInternalExperts = expertsManifest.experts.filter((item) => item.internal === true).map((item) => item.id);
const actualTeams = teamsManifest.teams.map((item) => item.slug);

assertSameSet("skills manifest", actualSkills, expectedSkills);
assertSameSet("skills public manifest", actualPublicSkills, expectedPublicSkills);
assertSameSet("skills internal manifest", actualInternalSkills, REQUIRED_SYSTEM_SKILL_IDS);
assertSameSet(
  "skills required-at-startup manifest",
  manifest.skills.filter((item) => item.requiredAtStartup === true).map((item) => item.id),
  REQUIRED_SYSTEM_SKILL_IDS,
);
assertSameSet(
  "skills packages",
  listDirs(path.join(PRESETS_ROOT, "skills")),
  [...expectedSkills, ...LEGACY_SKILL_PACKAGE_IDS],
);
assertSameSet("experts manifest", actualExperts, expectedExperts);
assertSameSet("experts public manifest", actualPublicExperts, expectedPublicExperts);
assertSameSet("experts internal manifest", actualInternalExperts, expectedInternalExperts);
assertSameSet("experts packages", listDirs(path.join(PRESETS_ROOT, "experts")), expectedExperts);
assertSameSet("teams manifest", actualTeams, expectedTeams);
assertSameSet("teams packages", listDirs(path.join(PRESETS_ROOT, "teams")), expectedTeams);

// 动态更新前置：每个发布条目必须携带语义合法的 version（comparePresetVersions 依赖，
// 见 docs/prd/builtin-preset-dynamic-update.md §3.1/§3.5）。格式 V<major>.<minor>.<patch>，
// 兼容无 V 前缀写法；缺 version 或格式非法都视为发布流水线漏写。
function assertValidPresetVersion(kind, items) {
  for (const item of items) {
    const id = item.id ?? item.slug;
    if (typeof item.version !== "string" || !/^V?\d+\.\d+\.\d+$/.test(item.version)) {
      throw new Error(`${kind} 条目 version 语义不合法: ${id} -> ${JSON.stringify(item.version)}`);
    }
  }
}

assertValidPresetVersion("skills", manifest.skills);
assertValidPresetVersion("experts", expertsManifest.experts);
assertValidPresetVersion("teams", teamsManifest.teams);

// 动态更新前置：asset-mapping.<prod|uat>.json（resources/preset-asset-mapping/，构建期
// 只进当前环境那份）必须为两份合法的「preset id → assetId」平面映射，且覆盖全部
// 参与动态更新的发布条目：公共技能/专家/专家团 + 内部系统技能（组 C，含组 B 的两个
// 公共条目）。组 A 的 mobilework-knowledge 由 knowledge-cloud-sync 通道路径叠写云端
// 配置中心文本，不按 assetId 定位资产，故豁免登记。缺 key 的条目在运行时按无云端
// 资源 fail-open，静默关闭该条目的更新通道——发布前必须在这里拦截。
// 常量开关：资产平台尚未回填 assetId、需临时跳过该项校验（含缺 key 与空值）时置 true，
// 本地开发/未接入云端更新阶段使用；全部上架后改回 false 走严格校验。
const SKIP_ASSET_MAPPING_CHECK = true;
const ASSET_MAPPING_EXEMPT_SKILL_IDS = ["mobilework-knowledge"];
const ASSET_MAPPING_DIR = path.join(PRESETS_ROOT, "..", "preset-asset-mapping");
if (!SKIP_ASSET_MAPPING_CHECK) {
  const expectedAssetMappingIds = new Set([
    ...expectedPublicSkills,
    ...expectedPublicExperts,
    ...expectedTeams,
    ...REQUIRED_SYSTEM_SKILL_IDS.filter((id) => !ASSET_MAPPING_EXEMPT_SKILL_IDS.includes(id)),
  ]);
  for (const envName of ["prod", "uat"]) {
    const mappingFile = path.join(ASSET_MAPPING_DIR, `asset-mapping.${envName}.json`);
    let assetMapping;
    try {
      assetMapping = readJson(mappingFile);
    } catch {
      throw new Error(`asset-mapping.${envName}.json 缺失或不是合法 JSON: ${mappingFile}`);
    }
    if (!assetMapping || typeof assetMapping !== "object" || Array.isArray(assetMapping)) {
      throw new Error(`asset-mapping.${envName}.json 必须是 preset id → assetId 的平面对象`);
    }
    for (const [id, assetId] of Object.entries(assetMapping)) {
      if (typeof assetId !== "string" || !assetId.trim()) {
        throw new Error(`asset-mapping.${envName}.json 条目 assetId 非法: ${id}`);
      }
      if (!expectedAssetMappingIds.has(id)) {
        throw new Error(`asset-mapping.${envName}.json 含未发布条目: ${id}`);
      }
    }
    const missing = [...expectedAssetMappingIds].filter((id) => !(id in assetMapping));
    if (missing.length > 0) {
      throw new Error(`asset-mapping.${envName}.json 缺 key: ${JSON.stringify(sorted(missing))}`);
    }
  }
}

assertPackagesExist("skills", expectedSkills);
assertPackagesExist("skills", LEGACY_SKILL_PACKAGE_IDS);
assertPackagesExist("experts", expectedExperts);
assertPackagesExist("teams", expectedTeams);

const expectedClassification = [
  ...allowlist.experts.map((item) => `expert:${item.id}`),
  ...allowlist.teams.map((item) => `team:${item.slug}`),
];
assertSameSet("scene classification", Object.keys(classification.items ?? {}), expectedClassification);

// 全局 agent 池（~/.mobilework/skills-activated/agents）是扁平命名空间：文件名就是
// agent id，后装的包会直接覆写同名文件。而「发布哪些 agent」只认 expert.json 的
// primary_agent/subagents（expert-catalog.mjs readExpertPackageManifest），包里多出来的
// .md 永远不会发布。这三条不变量就守这两件事，缺一都会让专家团在真机上串味或跑空。
function packageAgentIds(kind, slug) {
  const dir = path.join(PRESETS_ROOT, kind, slug);
  const manifestValue = readJson(path.join(dir, "expert.json"));
  const primaryAgentId = (manifestValue.primary_agent ?? manifestValue.agent ?? {}).id;
  if (!primaryAgentId) throw new Error(`${kind}/${slug}: expert.json 缺少 primary_agent.id`);
  const declared = [primaryAgentId, ...(manifestValue.subagents ?? []).map((role) => role?.id)].filter(Boolean);
  const agentsDir = path.join(dir, ".opencode", "agents");
  const onDisk = existsSync(agentsDir)
    ? readdirSync(agentsDir).filter((name) => name.endsWith(".md")).map((name) => name.slice(0, -3))
    : [];
  for (const id of declared) {
    if (!onDisk.includes(id)) throw new Error(`${kind}/${slug}: 声明的 agent 无对应文件 .opencode/agents/${id}.md`);
  }
  for (const id of onDisk) {
    if (!declared.includes(id)) {
      throw new Error(`${kind}/${slug}: .opencode/agents/${id}.md 未在 expert.json 声明，永远不会发布到全局 agent 池`);
    }
  }
  return declared;
}

const agentOwner = new Map();
for (const [kind, slugs] of [["teams", expectedTeams], ["experts", expectedExperts]]) {
  for (const slug of slugs) {
    for (const agentId of packageAgentIds(kind, slug)) {
      const previous = agentOwner.get(agentId);
      if (previous) {
        throw new Error(`agent id collision: ${agentId} 同时属于 ${previous} 与 ${kind}/${slug}`);
      }
      agentOwner.set(agentId, `${kind}/${slug}`);
    }
  }
}

const referencedIcons = new Set(manifest.skills.map((item) => item.icon).filter(Boolean));
const iconRoot = path.join(REPO_ROOT, "apps", "app", "public", "skill-icons");
if (existsSync(iconRoot)) {
  for (const icon of referencedIcons) {
    if (!existsSync(path.join(iconRoot, icon))) {
      throw new Error(`skill icon missing: ${icon}`);
    }
  }
}

console.log(
  JSON.stringify(
    {
      ok: true,
      source: allowlist.source,
      counts: {
        experts: actualPublicExperts.length,
        internalExperts: actualInternalExperts.length,
        totalExperts: actualExperts.length,
        teams: actualTeams.length,
        skills: actualPublicSkills.length,
        internalSkills: actualInternalSkills.length,
        totalSkills: actualSkills.length,
        icons: referencedIcons.size,
        packagedAgents: agentOwner.size,
      },
    },
    null,
    2,
  ),
);

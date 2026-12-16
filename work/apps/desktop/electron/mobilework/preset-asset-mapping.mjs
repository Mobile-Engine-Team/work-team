// 内置 preset 的云端资产归属映射读取（主进程）。
//
// asset-mapping.<uat|prod>.json 描述「内置 preset id → 当前环境资产平台 assetId」的
// 归属关系，供动态更新按 presetId 定位云端资产（docs/prd/builtin-preset-dynamic-update.md
// §3.2）。uat/prod 的 assetId 由资产平台各自分配、两套不一致，因此源文件按 env 各一份，
// 构建期由 electron-builder 的 extraResources filter 只拷当前环境那份（与
// 运行配置同一规则），运行时按 build-info.json 的 buildEnv 挑文件。
//
// 目录解析与 presets.mjs 的 presetsDir() 同构：
//   1. mappingDir 参数 / MOBILEWORK_PRESET_ASSET_MAPPING_DIR 环境变量（dev/测试）
//   2. process.resourcesPath/preset-asset-mapping（打包态 extraResources）
//   3. <repo>/apps/desktop/resources/preset-asset-mapping（dev 回退）
//
// 环境解析与 trusted-mobilework-context.mjs 同构：
//   build-info.json 的 buildEnv（打包态事实源）> MOBILEWORK_ENV（dev 注入），缺省 uat。
//
// 读取失败（文件缺失/JSON 损坏/值非法）一律 fail-open 返回空映射：上层按
// 「无 assetId = 无云端资源」处理，不取详情、不比对版本，直接走内置包（PRD §3.5）。
// 严格校验（文件存在、公共 preset 全量覆盖）在 verify-p0-presets.mjs 做构建期拦截。

import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { readBuildEnvironment } from "./trusted-mobilework-context.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));

/** @param {unknown} value @returns {"uat" | "prod" | null} */
function normalizedEnvironment(value) {
  const environment = String(value ?? "").trim().toLowerCase();
  if (environment === "uat") return "uat";
  if (environment === "prod") return "prod";
  return null;
}

/**
 * 解析当前构建环境：显式 environment 参数优先（测试/显式调用方），
 * 其次 build-info.json 的 buildEnv（打包态；dev 仓库无此文件），
 * 再次 MOBILEWORK_ENV（electron-dev.mjs 注入），缺省 uat。
 * 返回 null 表示「build-info 存在但 buildEnv 非法」——不回落环境变量，
 * 与 resolveTrustedMobileworkContext 的语义一致（宁可无映射也不猜环境）。
 *
 * @param {{
 *   environment?: string | null,
 *   resourcesPath?: string | null,
 *   desktopRoot?: string | null,
 * }} [options]
 * @returns {"uat" | "prod" | null}
 */
export function resolvePresetAssetMappingEnvironment({
  environment,
  resourcesPath = process.resourcesPath,
  desktopRoot = path.resolve(HERE, "..", ".."),
} = {}) {
  // 显式传值即为调用方意图：非法值原样判 null（宁可无映射也不猜环境），
  // 不回落 build-info / 环境变量，避免掩盖调用方 bug。
  if (environment !== undefined && environment !== null) {
    return normalizedEnvironment(environment);
  }

  const buildInfoCandidates = [];
  if (resourcesPath) buildInfoCandidates.push(path.resolve(resourcesPath, "build-info.json"));
  if (desktopRoot) {
    const candidate = path.join(path.resolve(desktopRoot), "resources", "build-info.json");
    if (!buildInfoCandidates.includes(candidate)) buildInfoCandidates.push(candidate);
  }
  for (const candidate of buildInfoCandidates) {
    const result = readBuildEnvironment(candidate);
    if (!result.found) continue;
    return result.value;
  }
  return normalizedEnvironment(process.env.MOBILEWORK_ENV) ?? "uat";
}

function parseMapping(raw) {
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null;
  /** @type {Record<string, string>} */
  const mapping = {};
  for (const [id, assetId] of Object.entries(parsed)) {
    const key = String(id ?? "").trim();
    const value = typeof assetId === "string" ? assetId.trim() : "";
    if (!key || !value) continue;
    mapping[key] = value;
  }
  return mapping;
}

/**
 * 读取当前环境的映射清单。返回 `{ environment, mapping }`；文件缺失或损坏时
 * mapping 为空对象（fail-open）。`environment` 为 null 时同样只返回空映射。
 *
 * @param {{
 *   environment?: string | null,
 *   mappingDir?: string | null,
 *   resourcesPath?: string | null,
 *   desktopRoot?: string | null,
 * }} [options]
 * @returns {Promise<{ environment: "uat" | "prod" | null, mapping: Record<string, string> }>}
 */
export async function readPresetAssetMapping({
  environment,
  mappingDir,
  resourcesPath = process.resourcesPath,
  desktopRoot,
} = {}) {
  const env = resolvePresetAssetMappingEnvironment({ environment, resourcesPath, desktopRoot });
  if (!env) {
    /** @type {Record<string, string>} */
    const emptyMapping = {};
    return { environment: env, mapping: emptyMapping };
  }

  const fileName = `asset-mapping.${env}.json`;
  // 显式 mappingDir（参数 / 环境变量）是权威目录：文件缺失或损坏时按「无云端资源」
  // 处理，不回落仓库副本——否则测试与显式覆盖会被仓库内容悄悄污染。
  const explicitDir = mappingDir?.trim() || process.env.MOBILEWORK_PRESET_ASSET_MAPPING_DIR?.trim() || null;
  const candidates = explicitDir
    ? [explicitDir]
    : [
        resourcesPath ? path.join(resourcesPath, "preset-asset-mapping") : null,
        path.resolve(HERE, "..", "..", "resources", "preset-asset-mapping"),
      ].filter(Boolean);
  const seen = new Set();
  for (const dir of candidates) {
    if (seen.has(dir)) continue;
    seen.add(dir);
    const file = path.join(dir, fileName);
    if (!existsSync(file)) continue;
    try {
      const mapping = parseMapping(await readFile(file, "utf8"));
      if (mapping) return { environment: env, mapping };
    } catch {
      // 读取异常按损坏处理，继续找下一个候选目录。
    }
    console.warn(`[preset-asset-mapping] 映射清单无效（按无云端资源处理）: ${file}`);
  }
  /** @type {Record<string, string>} */
  const emptyMapping = {};
  return { environment: env, mapping: emptyMapping };
}

/**
 * 按 presetId 解析当前环境的 assetId；未登记（含映射缺失/损坏）返回 null，
 * 上层按「无云端资源」短路（PRD §3.5 fail-open）。
 *
 * @param {string | null | undefined} presetId
 * @param {Parameters<typeof readPresetAssetMapping>[0]} [options]
 * @returns {Promise<string | null>}
 */
export async function resolveEnvAssetId(presetId, options = {}) {
  const id = String(presetId ?? "").trim();
  if (!id) return null;
  const { mapping } = await readPresetAssetMapping(options);
  return mapping[id] ?? null;
}

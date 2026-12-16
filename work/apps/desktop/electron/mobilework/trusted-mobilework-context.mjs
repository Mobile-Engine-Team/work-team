import { readFileSync } from "node:fs";
import path from "node:path";
import { mobileworkGatewayMatchesEnvironment } from "@openwork/types/mobilework-environment";

const BUILD_INFO_FILE = "build-info.json";

/** @param {unknown} value @returns {"uat" | "prod" | null} */
function normalizedEnvironment(value) {
  const environment = String(value ?? "").trim().toLowerCase();
  if (environment === "uat") return "uat";
  if (environment === "prod") return "prod";
  return null;
}

function originOf(value) {
  try {
    const url = new URL(String(value ?? "").trim());
    if (url.protocol !== "http:" && url.protocol !== "https:") return null;
    return url.origin === "null" ? null : url.origin;
  } catch {
    return null;
  }
}

/**
 * 读取 build-info.json 的 buildEnv（packaged 态事实源），供 preset-asset-mapping.mjs 复用。
 * @returns {{ found: boolean, value: "uat" | "prod" | null }}
 */
export function readBuildEnvironment(filePath, read = readFileSync) {
  let raw;
  try {
    raw = read(filePath, "utf8");
  } catch (error) {
    return error?.code === "ENOENT"
      ? { found: false, value: null }
      : { found: true, value: null };
  }
  try {
    return { found: true, value: normalizedEnvironment(JSON.parse(raw).buildEnv) };
  } catch {
    return { found: true, value: null };
  }
}

/**
 * Resolve the two context values that Auth needs after ambient filtering.
 * Packaged builds are pinned by the app-owned build-info.json; development
 * builds use the non-canonical MOBILEWORK_ENV selector. The gateway is always
 * derived from the app-owned demo environment loaded before user overlays.
 *
 * @param {{
 *   desktopRoot?: string | null,
 *   resourcesPath?: string | null,
 *   trustedDemoEnv?: Record<string, string | undefined>,
 *   environmentHint?: string | null,
 *   requireBuildInfo?: boolean,
 *   read?: typeof readFileSync,
 * }} [options]
 * @returns {Readonly<{ MOBILEWORK_ENV_NAME?: "uat" | "prod", MOBILEWORK_GATEWAY_BASE?: string }>}
 */
export function resolveTrustedMobileworkContext({
  desktopRoot,
  resourcesPath,
  trustedDemoEnv = {},
  environmentHint,
  requireBuildInfo = false,
  read = readFileSync,
} = {}) {
  const buildInfoCandidates = [];
  const addBuildInfo = (value) => {
    const raw = String(value ?? "").trim();
    if (!raw || !path.isAbsolute(raw)) return;
    const candidate = path.resolve(raw, BUILD_INFO_FILE);
    if (!buildInfoCandidates.includes(candidate)) buildInfoCandidates.push(candidate);
  };
  addBuildInfo(resourcesPath);
  let buildInfoFound = false;
  let environmentFromBuildInfo = null;
  for (const candidate of buildInfoCandidates) {
    const result = readBuildEnvironment(candidate, read);
    if (!result.found) continue;
    buildInfoFound = true;
    environmentFromBuildInfo = result.value;
    break;
  }
  const environment = environmentFromBuildInfo
    ?? (buildInfoFound || requireBuildInfo ? null : normalizedEnvironment(environmentHint));
  const gatewayBase =
    originOf(trustedDemoEnv.MOBILEWORK_GATEWAY_BASE)
    ?? originOf(trustedDemoEnv.CMCC_BASE)
    ?? originOf(trustedDemoEnv.OIDC_BASE_URL);
  if (environment && gatewayBase && !mobileworkGatewayMatchesEnvironment(gatewayBase, environment)) return Object.freeze({});
  return Object.freeze({
    ...(environment ? { MOBILEWORK_ENV_NAME: environment } : {}),
    ...(gatewayBase ? { MOBILEWORK_GATEWAY_BASE: gatewayBase } : {}),
  });
}

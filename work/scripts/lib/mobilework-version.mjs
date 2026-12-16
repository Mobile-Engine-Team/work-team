/**
 * MobileWork 双轨版本：productVersion（对外 MW-Vx.y.z）+ semverVersion（对内 tooling）。
 *
 * 产品版本的命名与排序规则是单一事实源，见
 * packages/types/src/product-version.mjs（构建脚本与桌面更新链路共用）：
 *   - 产品版本：MW-Vx.y.z，首次版本固定为 MW-V1.0.1。
 *   - fix   → z + 1（MW-V1.0.1 → MW-V1.0.2）
 *   - minor → y + 1 且 z 归零（MW-V1.0.2 → MW-V1.1.0）
 *   - major → x + 1 且 y、z 归零（MW-V1.1.0 → MW-V2.0.0）
 *
 * semverVersion 是 package.json 使用的纯 x.y.z（如 1.0.1）；releaseSequence 仍作为
 * 构建/安装包内部排序序号（build-info.json 的 versionCode），不进入 semver 字符串。
 * OTA 因云端不下发 versionCode，按 productVersion 字符串排序。
 */
import { readFile, writeFile } from "node:fs/promises";

import {
  PRODUCT_PREFIX,
  formatProductVersion as formatProductVersionParts,
  parseProductVersion as parseProductVersionParts,
} from "../../packages/types/src/product-version.mjs";

export { PRODUCT_PREFIX };

/** 首次版本号。 */
export const INITIAL_PRODUCT_VERSION = "MW-V1.0.1";

/**
 * @typedef {Object} MobileworkVersionState
 * @property {number} major
 * @property {number} minor
 * @property {number} patch
 * @property {number} releaseSequence monotonic; drives build-info versionCode
 */

/**
 * @typedef {Object} VersionSnapshot
 * @property {string} productVersion
 * @property {string} semverVersion
 * @property {MobileworkVersionState} state
 */

/** @param {MobileworkVersionState} state @returns {string} */
export function formatProductVersion(state) {
  return formatProductVersionParts({
    major: state.major,
    minor: state.minor,
    patch: state.patch,
  });
}

/** @param {MobileworkVersionState} state @returns {string} */
export function toSemverVersion(state) {
  return `${state.major}.${state.minor}.${state.patch}`;
}

/**
 * 解析产品版本号，返回快照（releaseSequence 缺省 0）。
 * 结构不符合 MW-Vx.y.z 时抛错。
 * @param {string} productVersion
 * @returns {VersionSnapshot}
 */
export function parseProductVersion(productVersion) {
  const trimmed = productVersion.trim();
  const parsed = parseProductVersionParts(trimmed);
  if (!parsed) {
    throw new Error(`Invalid product version: ${productVersion}`);
  }
  return snapshotFromState({
    major: parsed.major,
    minor: parsed.minor,
    patch: parsed.patch,
    releaseSequence: 0,
  });
}

/** @param {MobileworkVersionState} state @returns {VersionSnapshot} */
export function snapshotFromState(state) {
  return {
    productVersion: formatProductVersion(state),
    semverVersion: toSemverVersion(state),
    state,
  };
}

/**
 * 下一次发版的 releaseSequence：恒为当前 +1。
 *
 * 它是 build-info.json 的 versionCode，必须单调递增——包括 custom / bump:set 手工
 * 指定版本号时（版本号可以回退，序号不能）。
 * @param {MobileworkVersionState} state
 */
export function nextReleaseSequence(state) {
  return state.releaseSequence + 1;
}

/**
 * custom / `bump:set` 的目标序号：没指定就取当前 +1；指定了必须大于当前。
 *
 * 交互式输入与 CLI 的 `--release-sequence=` 共用这一条规则，避免两处对「合法序号」的判断漂移。
 * @param {MobileworkVersionState} state
 * @param {string | number | undefined} requested 未提供时返回 nextReleaseSequence(state)
 */
export function resolveCustomReleaseSequence(state, requested) {
  if (requested === undefined || requested === "") return nextReleaseSequence(state);
  const sequence = Number(requested);
  if (!Number.isSafeInteger(sequence) || sequence <= state.releaseSequence) {
    throw new Error(
      `releaseSequence 必须是大于当前 ${state.releaseSequence} 的整数（收到 ${requested}）`,
    );
  }
  return sequence;
}

/**
 * 标准 semver 升级：fix 只加 patch；minor 加 minor 并归零 patch；major 加 major
 * 并归零 minor、patch。三种模式的 releaseSequence 都按当前 +1。
 * @param {MobileworkVersionState} state
 * @param {"fix" | "major" | "minor"} mode
 * @returns {VersionSnapshot}
 */
export function bumpVersionState(state, mode) {
  /** @type {MobileworkVersionState} */
  const next = { ...state, releaseSequence: nextReleaseSequence(state) };

  if (mode === "fix") {
    next.patch = state.patch + 1;
    return snapshotFromState(next);
  }

  if (mode === "minor") {
    next.minor = state.minor + 1;
    next.patch = 0;
    return snapshotFromState(next);
  }

  if (mode === "major") {
    next.major = state.major + 1;
    next.minor = 0;
    next.patch = 0;
    return snapshotFromState(next);
  }

  throw new Error(`Unknown bump mode: ${mode}`);
}

/**
 * 从版本号本身推快照。
 *
 * 不传 releaseSequence 时按 0 兜底，这是「手里只有版本号」的场合（缺少
 * mobileworkVersion 字段的旧 constants.json）用的；发版写路径必须显式传入序号
 * （见 resolveCustomReleaseSequence），否则 versionCode 会从 0 重新起算。
 * @param {string} productVersion
 * @param {number | undefined} releaseSequence
 */
export function snapshotFromProductVersion(productVersion, releaseSequence) {
  const parsed = parseProductVersion(productVersion);
  const state = { ...parsed.state, releaseSequence: releaseSequence ?? 0 };
  return snapshotFromState(state);
}

/** @param {Record<string, unknown>} constants */
export function readVersionFromConstants(constants) {
  const productVersion = String(constants.productVersion ?? "").trim();
  if (!productVersion) {
    throw new Error("constants.json is missing productVersion");
  }
  const parsed = parseProductVersionParts(productVersion);
  if (!parsed) {
    throw new Error(`constants.json productVersion is invalid: ${productVersion}`);
  }
  const raw = constants.mobileworkVersion;
  const record =
    raw && typeof raw === "object" && raw !== null ? /** @type {Record<string, unknown>} */ (raw) : {};
  const releaseSequence = Number(record.releaseSequence ?? 0);
  if (!Number.isSafeInteger(releaseSequence) || releaseSequence < 0) {
    throw new Error("constants.json mobileworkVersion.releaseSequence is invalid");
  }
  return snapshotFromState({ ...parsed, releaseSequence });
}

/** @param {string} constantsPath */
export async function loadVersionSnapshot(constantsPath) {
  const constants = JSON.parse(await readFile(constantsPath, "utf8"));
  return readVersionFromConstants(constants);
}

/**
 * @param {string} constantsPath
 * @param {VersionSnapshot} snapshot
 * @param {boolean} dryRun
 */
export async function writeVersionSnapshot(constantsPath, snapshot, dryRun) {
  const constants = JSON.parse(await readFile(constantsPath, "utf8"));
  constants.productVersion = snapshot.productVersion;
  constants.mobileworkVersion = snapshot.state;
  if (!dryRun) {
    await writeFile(constantsPath, JSON.stringify(constants, null, 2) + "\n", "utf8");
  }
  return constants;
}

/** Compare semver strings used in package.json (-1 / 0 / 1 / null). */
export function compareSemverVersions(left, right) {
  const parsedLeft = parseSemver(left);
  const parsedRight = parseSemver(right);
  if (!parsedLeft || !parsedRight) return null;

  const releaseCount = Math.max(parsedLeft.release.length, parsedRight.release.length);
  for (let index = 0; index < releaseCount; index += 1) {
    const leftPart = parsedLeft.release[index] ?? 0;
    const rightPart = parsedRight.release[index] ?? 0;
    if (leftPart !== rightPart) return leftPart < rightPart ? -1 : 1;
  }

  return comparePrereleaseIdentifiers(parsedLeft.prerelease, parsedRight.prerelease);
}

function parseSemver(value) {
  const normalized = value.trim().replace(/^v/i, "");
  if (!normalized) return null;

  const [versionCore] = normalized.split("+", 1);
  if (!versionCore) return null;

  const [releasePart, prereleasePart = ""] = versionCore.split("-", 2);
  const release = releasePart.split(".").map((segment) => Number(segment));
  if (!release.length || release.some((segment) => !Number.isInteger(segment) || segment < 0)) {
    return null;
  }

  const prerelease = prereleasePart
    .split(".")
    .flatMap((segment) => {
      const trimmed = segment.trim();
      return trimmed ? [trimmed] : [];
    });

  return { release, prerelease };
}

function comparePrereleaseIdentifiers(left, right) {
  if (!left.length && !right.length) return 0;
  if (!left.length) return 1;
  if (!right.length) return -1;

  const count = Math.max(left.length, right.length);
  for (let index = 0; index < count; index += 1) {
    const leftPart = left[index];
    const rightPart = right[index];
    if (leftPart === undefined) return -1;
    if (rightPart === undefined) return 1;

    const leftNumeric = /^\d+$/.test(leftPart) ? Number(leftPart) : null;
    const rightNumeric = /^\d+$/.test(rightPart) ? Number(rightPart) : null;

    if (leftNumeric !== null && rightNumeric !== null) {
      if (leftNumeric !== rightNumeric) return leftNumeric < rightNumeric ? -1 : 1;
      continue;
    }

    if (leftNumeric !== null) return -1;
    if (rightNumeric !== null) return 1;

    const comparison = leftPart.localeCompare(rightPart);
    if (comparison !== 0) return comparison < 0 ? -1 : 1;
  }

  return 0;
}

/** @param {string} tag e.g. release/MW-V1.0.1-20260805143022-abc1234 */
export function parseReleaseTag(tag) {
  const trimmed = tag.trim();
  const match = trimmed.match(/^release\/(.+)-(\d{14})-([0-9a-f]+)$/i);
  if (!match) {
    throw new Error(`Invalid release tag: ${tag}`);
  }
  return {
    productVersion: match[1],
    stamp: match[2],
    sha: match[3],
  };
}

/** @param {string} productVersion @param {string} stamp @param {string} sha */
export function formatReleaseTag(productVersion, stamp, sha) {
  return `release/${productVersion}-${stamp}-${sha}`;
}

/** @param {string} productVersion @param {string} shortSha */
export function formatBuildId(productVersion, shortSha) {
  return `${productVersion}+${shortSha}`;
}

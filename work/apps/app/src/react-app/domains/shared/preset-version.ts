/**
 * 内置 preset 版本比较（docs/prd/builtin-preset-dynamic-update.md §3.5）。
 *
 * 语义是 semver 子集：major.minor.patch，缺段补 0；预发布段按 semver 规则
 * 逐标识符比较（数值标识符按数值、且低于字母标识符）；build 元数据不参与比较。
 * 前导 `V`/`v` 剥离——manifest 约定 `V1.0.0`，云端 `installPackage.packageVersion`
 * 可能是 `1.0.0`，两者视为相等。解析失败的版本按 `0.0.0` 处理
 * （§3.5：本地无 version 字段的存量安装视为 0.0.0 → 必然判定需更新）。
 */

/** `1.0.0` / `1.0.0-alpha.1`（无预发布段时为 null）。 */
export type ParsedPresetVersion = {
  major: number;
  minor: number;
  patch: number;
  prerelease: string[] | null;
};

/**
 * 解析单个版本。非字符串、空白、无法识别的格式一律按 0.0.0 处理；
 * 预发布段解析失败时仅丢弃预发布信息（主干版本仍参与比较）。
 */
export function parsePresetVersion(version: string): ParsedPresetVersion {
  const normalized = (typeof version === "string" ? version : "").trim().replace(/^[vV]/, "");
  const match = /^(\d+)(?:\.(\d+))?(?:\.(\d+))?(?:-([0-9A-Za-z.-]+))?(?:\+.*)?$/.exec(normalized);
  if (!match) return { major: 0, minor: 0, patch: 0, prerelease: null };
  return {
    major: Number(match[1] ?? 0),
    minor: Number(match[2] ?? 0),
    patch: Number(match[3] ?? 0),
    prerelease: match[4] ? match[4].split(".") : null,
  };
}

function comparePrereleaseIdentifiers(left: string, right: string): number {
  const leftNumeric = /^\d+$/.test(left);
  const rightNumeric = /^\d+$/.test(right);
  // semver：数值标识符按数值比较；数值标识符低于字母标识符。
  if (leftNumeric && rightNumeric) {
    const difference = Number(left) - Number(right);
    return difference < 0 ? -1 : difference > 0 ? 1 : 0;
  }
  if (leftNumeric) return -1;
  if (rightNumeric) return 1;
  return left < right ? -1 : left > right ? 1 : 0;
}

function comparePrerelease(
  left: string[] | null,
  right: string[] | null,
): number {
  // 正式版 > 预发布版；双方都缺省视为相等（build 元数据不参与）。
  if (left === null && right === null) return 0;
  if (left === null) return 1;
  if (right === null) return -1;
  const length = Math.min(left.length, right.length);
  for (let index = 0; index < length; index += 1) {
    const compared = comparePrereleaseIdentifiers(left[index], right[index]);
    if (compared !== 0) return compared;
  }
  // 前缀相同：标识符更多的一方更大（1.0.0-alpha.1 > 1.0.0-alpha）。
  return left.length === right.length ? 0 : left.length < right.length ? -1 : 1;
}

/**
 * 比较两个 preset 版本：local < remote 返回 -1，相等返回 0，local > remote 返回 1。
 * 「需更新」判定为 `comparePresetVersions(local, remote) < 0`。
 */
export function comparePresetVersions(local: string, remote: string): -1 | 0 | 1 {
  const parsedLocal = parsePresetVersion(local);
  const parsedRemote = parsePresetVersion(remote);
  const fields: Array<[number, number]> = [
    [parsedLocal.major, parsedRemote.major],
    [parsedLocal.minor, parsedRemote.minor],
    [parsedLocal.patch, parsedRemote.patch],
  ];
  for (const [left, right] of fields) {
    if (left !== right) return left < right ? -1 : 1;
  }
  const prerelease = comparePrerelease(parsedLocal.prerelease, parsedRemote.prerelease);
  return prerelease < 0 ? -1 : prerelease > 0 ? 1 : 0;
}

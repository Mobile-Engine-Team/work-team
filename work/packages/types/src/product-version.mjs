// ── MobileWork 产品版本号命名与排序（单一事实源） ──────────────────────
// OTA 的 latestVersion、安装包 productVersion、当前安装版本都使用同一套命名规则。
// 云端已确认 check-update 不返回 versionCode（2026-10-26 实测），客户端只能按版本
// 字符串判断「目标是否比当前新」；解析与排序集中在这里，构建脚本与桌面更新链路
// 共用，避免两处正则漂移。
//
// 命名规则（2026-10-31 起，版本号单独另起）：
//   - 产品版本 MW-Vx.y.z：x、y、z 均为非负整数，展示/下发统一带 `MW-V` 前缀，
//     如 MW-V1.0.1。解析同时接受 MW-V1.0.1 / MV-V1.0.1 / V1.0.1 / 1.0.1 四种写法
//     （MW- 与 MV- 手误互认，避免云端录入口径漂移时 fail-closed 拒升），便于云端
//     门户录入 x.x.x 后由客户端归一。
//   - 首次版本固定为 MW-V1.0.1。
//   - 升级规则（标准 semver）：fix → z+1；minor → y+1 且 z=0；major → x+1 且
//     y=z=0。
//   - 旧 JZA-MW-日期版本线与 -MMDDfix 修复后缀均已删除，不再参与解析或比较。
//
// 排序规则：按 major/minor/patch 数值比较。任一侧无法解析时 compareProductVersions
// 返回 null，调用方必须把「无法比较」与「不比当前新」分开处理，绝不能把 null 当成
// 有更新。

export const PRODUCT_PREFIX = "MW-V";

export const PRODUCT_VERSION_PREFIX = PRODUCT_PREFIX;

/** 产品版本号：MW-Vx.y.z；MW-V / MV-V / V 前缀可省略（不单独接受 MW- / MV-）。 */
export const PRODUCT_VERSION_PATTERN = /^(?:(?:MW-|MV-)?V)?(\d+)\.(\d+)\.(\d+)$/;

/**
 * @typedef {{
 *   major: number,
 *   minor: number,
 *   patch: number,
 * }} ParsedProductVersion
 */

/**
 * 解析产品版本号。结构不符合命名规则时返回 null（不抛错，便于更新链路把
 * 「无法比较」与「不比当前新」分开处理）。
 * @param {unknown} value
 * @returns {ParsedProductVersion | null}
 */
export function parseProductVersion(value) {
  if (typeof value !== "string") return null;
  const match = value.trim().match(PRODUCT_VERSION_PATTERN);
  if (!match) return null;
  return {
    major: Number(match[1]),
    minor: Number(match[2]),
    patch: Number(match[3]),
  };
}

/**
 * 规范化的对外产品版本号（MW-Vx.y.z）。
 * @param {ParsedProductVersion} parsed
 * @returns {string}
 */
export function formatProductVersion(parsed) {
  return `${PRODUCT_PREFIX}${parsed.major}.${parsed.minor}.${parsed.patch}`;
}

/** 三段数值比较：left < right → -1，相等 → 0，left > right → 1。 */
function compareSemantic(a, b) {
  for (const key of ["major", "minor", "patch"]) {
    if (a[key] !== b[key]) return a[key] < b[key] ? -1 : 1;
  }
  return 0;
}

/**
 * 比较两个产品版本号：left < right → -1，相等 → 0，left > right → 1；
 * 任一侧格式非法 → null。
 * @param {unknown} left
 * @param {unknown} right
 * @returns {-1 | 0 | 1 | null}
 */
export function compareProductVersions(left, right) {
  const a = parseProductVersion(left);
  const b = parseProductVersion(right);
  if (!a || !b) return null;
  return compareSemantic(a, b);
}

/**
 * candidate 是否严格新于 current；任一侧无法解析时返回 null。
 * @param {unknown} candidate
 * @param {unknown} current
 * @returns {boolean | null}
 */
export function isProductVersionNewer(candidate, current) {
  const compared = compareProductVersions(candidate, current);
  return compared == null ? null : compared > 0;
}

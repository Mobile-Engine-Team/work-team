/**
 * 敏感（凭据类）路径清单（SSOT）与「read 权限强问询」规则生成。
 *
 * 为什么在共享包：同一份清单要喂两处 ——
 * 1. 应用层命令定级（`shell-risk.ts: isCredentialPath`，判断 `cat .env`）；
 * 2. 会话规则集构造（`session-permission.mjs`，给 `read` 写显式 ask pattern）。
 * 两份清单会漂移成「命令行拦得住、read 工具放过去」的缺口。
 *
 * 引擎侧匹配：`Wildcard.match` 的 `*` 会跨过 `/`，pattern 先做反斜杠归一
 * （见引擎 `normalizePathPattern`），因此下面生成的 pattern 三平台通用。
 */

/** 凭据文件名（小写比较；命中即判高）。 */
export const CREDENTIAL_PATH_PATTERNS = Object.freeze([
  ".env",
  ".env.local",
  ".env.production",
  ".npmrc",
  ".netrc",
  ".pgpass",
  ".git-credentials",
  "id_rsa",
  "id_dsa",
  "id_ecdsa",
  "id_ed25519",
  "credentials",
  "credentials.json",
  ".htpasswd",
  "keystore",
  "secrets.json",
  "token.json",
]);

/** 凭据文件扩展名（小写比较，含点）。 */
export const CREDENTIAL_PATH_EXTENSIONS = Object.freeze([
  ".pem",
  ".key",
  ".pfx",
  ".p12",
  ".jks",
  ".keystore",
  ".asc",
  ".ppk",
  // macOS 系统钥匙串（SRS 4.1.9：读系统凭据存储 L3）。
  ".keychain",
  ".keychain-db",
]);

/** 凭据目录段：命中任一即判高（如 `~/.ssh/id_ed25519`、`~/.aws/credentials`、`~/Library/Keychains`）。 */
export const CREDENTIAL_PATH_SEGMENTS = Object.freeze([
  ".ssh",
  ".aws",
  ".gnupg",
  ".docker",
  ".kube",
  "keychains",
]);

/**
 * `read` 权限的显式 ask patterns（SRS 4.1.9：读凭据 L3）。
 *
 * 只覆盖凭据面，普通读仍然完全放行 —— 读普通文件 L0，不该为它产生任何请求。
 * `*\/.env.*` 这种形态引擎的 wildcard 支持（`*` 跨段），不必逐个枚举环境名。
 *
 * @returns {string[]}
 */
export function credentialReadPatterns() {
  const patterns = new Set();
  for (const name of CREDENTIAL_PATH_PATTERNS) patterns.add(`*/${name}`);
  patterns.add("*/.env.*");
  for (const extension of CREDENTIAL_PATH_EXTENSIONS) patterns.add(`*${extension}`);
  for (const segment of CREDENTIAL_PATH_SEGMENTS) patterns.add(`*/${segment}/*`);
  return [...patterns];
}

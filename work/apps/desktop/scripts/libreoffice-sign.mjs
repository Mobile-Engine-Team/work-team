import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { randomBytes } from "node:crypto";
import { tmpdir } from "node:os";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";

const require = createRequire(import.meta.url);
// 与 app 打包同一个签名器（electron-builder 内部也用它），避免自己写 codesign 遍历。
const { signAsync } = require("@electron/osx-sign");

/** 列出钥匙串里的 codesigning 身份（name + 唯一哈希）。 */
export function listCodesignIdentities(listImpl = defaultListImpl) {
  return listImpl();
}

function defaultListImpl(keychainFile = null) {
  const args = ["find-identity", "-v", "-p", "codesigning"];
  if (keychainFile) args.push(keychainFile);
  const listed = spawnSync("/usr/bin/security", args, { encoding: "utf8" });
  return (listed.stdout ?? "")
    .split("\n")
    .map((line) => {
      const match = line.match(/^\s*\d+\)\s*([0-9A-F]{40})\s+"(.+)"\s*$/);
      return match ? { hash: match[1], name: match[2] } : null;
    })
    .filter(Boolean);
}

/**
 * 解析签名身份：与 app 打包（app-builder-lib codeSign/macCodeSign.findIdentity）同规则——
 * CSC_NAME 优先，为空且 CSC_IDENTITY_AUTO_DISCOVERY !== "false" 时自动找 Developer ID Application，
 * 否则不签名。区别只是按哈希给出候选：同名证书（本地实测有 3 个同名实例）用名字解析会随机命中，
 * 其中一个不可用；按哈希逐个尝试才是确定的。
 * @returns {{ identities: string[], source: string }}
 */
export function resolveSignIdentities(
  env = process.env,
  platform = process.platform,
  listIdentities = listCodesignIdentities,
) {
  if (platform !== "darwin") return { identities: [], source: `非 macOS（${platform}）` };
  const listed = listIdentities();
  const explicit = (env.CSC_NAME ?? "").trim();
  if (explicit) {
    const matched = listed.filter((item) => item.name === explicit || item.hash === explicit);
    if (matched.length > 0) {
      return { identities: matched.map((item) => item.hash), source: `CSC_NAME（匹配 ${matched.length} 个实例）` };
    }
    // 不在 security 列表里（如 CI 从 p12 导入到临时钥匙串）：原样交给 codesign 解析。
    return { identities: [explicit], source: "CSC_NAME（交给 codesign 解析）" };
  }
  if (env.CSC_IDENTITY_AUTO_DISCOVERY === "false") {
    return { identities: [], source: "CSC_IDENTITY_AUTO_DISCOVERY=false（app 同规则：不签名）" };
  }
  const developerId = listed.filter((item) => item.name.startsWith("Developer ID Application: "));
  return developerId.length > 0
    ? { identities: developerId.map((item) => item.hash), source: `自动发现 ${developerId.length} 个 Developer ID 实例` }
    : { identities: [], source: "钥匙串里没有 Developer ID Application 身份" };
}

/** 默认的执行器：同步跑一条命令并收集输出（测试可注入替换）。 */
const defaultExec = (cmd, argv) => spawnSync(cmd, argv, { encoding: "utf8" });

/** 跑一条 security 命令，失败即抛（签名前置步骤不允许静默失败）。 */
function runSecurity(args, { exec = defaultExec } = {}) {
  const result = exec("/usr/bin/security", args);
  if (result.status !== 0) {
    throw new Error(`security ${args[0]} 失败：${(result.stderr ?? result.stdout ?? "").trim() || result.status}`);
  }
  return result;
}

/**
 * 签名前的证书准备，流程与 electron-builder 完全一致：
 *   读 CSC_LINK（base64 或本地 p12 路径）→ 建临时钥匙串 → 导入证书 → 加入搜索列表 → 列出身份；
 *   返回的 cleanup() 负责删除临时钥匙串（构建结束调用，与 electron-builder 的 disposeOnBuildFinish 对齐）。
 *
 * 为什么要自己建：CI 上 electron-builder 的钥匙串在它自己的构建结束时就被删了，轮到本脚本时
 * `security find-identity` 里什么都没有 → 会静默"不签名"。这里自己导入，两个命令的用法就一致了：
 *   CSC_LINK=… CSC_KEY_PASSWORD=… pnpm package:electron
 *   CSC_LINK=… CSC_KEY_PASSWORD=… pnpm package:libreoffice
 *
 * 不设 CSC_LINK 时退回原行为（用系统钥匙串里已有的身份），本地开发不受影响。
 *
 * @returns {{ identities: string[], source: string, keychainFile: string | null, cleanup: () => void }}
 */
export function prepareSigningKeychain({
  env = process.env,
  platform = process.platform,
  // 必须带默认值：调用方（build-libreoffice-component.mjs）不传 exec，
  // 而下面「加入搜索列表」那步要读 list-keychains 的 stdout —— 缺省成 undefined 会在
  // 设置了 CSC_LINK 的 CI 上直接 TypeError: exec is not a function。
  exec = defaultExec,
  mkTempDir = () => mkdtempSync(join(tmpdir(), "mw-lo-keychain-")),
  decodeLink = (link) => Buffer.from(link, "base64"),
  listFromKeychain = (keychainFile) => listCodesignIdentities(() => defaultListImpl(keychainFile)),
  identityFilter = () => true,
} = {}) {
  const noop = { keychainFile: null, cleanup: () => {} };
  if (platform !== "darwin") {
    return { identities: [], source: `非 macOS（${platform}）`, ...noop };
  }
  const cscLink = String(env.CSC_LINK ?? "").trim();
  if (!cscLink) {
    const { identities, source } = resolveSignIdentities(env, platform);
    return { identities, source, ...noop };
  }

  const password = randomBytes(32).toString("base64");
  const dir = mkTempDir();
  const keychainFile = join(dir, "signing.keychain-db");
  const certPath = join(dir, "cert.p12");
  writeFileSync(certPath, decodeLink(cscLink), { mode: 0o600 });
  let cleaned = false;
  const cleanup = () => {
    if (cleaned) return;
    cleaned = true;
    try {
      runSecurity(["delete-keychain", keychainFile], { exec });
    } catch {
      // 删除失败不影响产物；临时目录随进程退出清理
    }
    rmSync(dir, { recursive: true, force: true });
  };
  try {
    runSecurity(["create-keychain", "-p", password, keychainFile], { exec });
    runSecurity(["set-keychain-settings", "-lut", "21600", keychainFile], { exec });
    runSecurity(["unlock-keychain", "-p", password, keychainFile], { exec });
    runSecurity([
      "import", certPath, "-k", keychainFile,
      "-P", String(env.CSC_KEY_PASSWORD ?? ""),
      "-T", "/usr/bin/codesign",
    ], { exec });
    runSecurity(["set-key-partition-list", "-S", "apple-tool:,apple:,codesign:", "-s", "-k", password, keychainFile], { exec });
    // 加入用户搜索列表（append 现有列表，别覆盖）
    const listed = runSecurity(["list-keychains", "-d", "user"], { exec });
    const existing = String(listed.stdout ?? "").split("\n").map((l) => l.trim().replace(/^"|"$/g, "")).filter(Boolean);
    runSecurity(["list-keychains", "-d", "user", "-s", keychainFile, ...existing], { exec });
  } catch (error) {
    cleanup();
    throw error;
  }

  // 身份筛选同样属于准备事务，失败时不能遗留已解锁的临时钥匙串。
  let identities;
  try {
    identities = listFromKeychain(keychainFile).filter(identityFilter).map((item) => item.hash);
    if (identities.length === 0) throw new Error('证书未提供可用的签名身份（本地公证需 Developer ID Application 与对应私钥）');
  } catch (error) {
    cleanup();
    throw error;
  }
  return {
    identities,
    source: `CSC_LINK 临时钥匙串（匹配 ${identities.length} 个实例）`,
    keychainFile,
    cleanup,
  };
}

/**
 * 导出 .app 现有签名的 entitlements：LibreOffice 依赖 allow-jit / disable-library-validation /
 * disable-executable-page-protection 等，重签必须原样带上，否则内置组件可能起不来。
 * @returns {string | null} 临时 plist 路径（调用方负责清理所在目录）
 */
function extractEntitlements(appPath) {
  const result = spawnSync("/usr/bin/codesign", ["-d", "--entitlements", ":-", appPath], { encoding: "utf8" });
  const xml = (result.stdout ?? "").trim();
  if (!xml.includes("<plist")) return null;
  const dir = mkdtempSync(join(tmpdir(), "mw-lo-entitlements-"));
  const plistPath = join(dir, "entitlements.plist");
  writeFileSync(plistPath, xml, "utf8");
  return plistPath;
}

/** 用 @electron/osx-sign 对 .app 做 Developer ID 签名（Hardened Runtime + 时间戳）并校验。 */
export async function signAppBundle({ appPath, identities }) {
  const entitlements = extractEntitlements(appPath);
  const entitlementsDir = entitlements ? dirname(entitlements) : null;
  let lastError = "没有候选身份";
  try {
    for (const [index, identity] of identities.entries()) {
      try {
        await signAsync({
          app: appPath,
          identity,
          platform: "darwin",
          hardenedRuntime: true,
          optionsForFile: () => (entitlements ? { entitlements } : {}),
        });
      } catch (error) {
        lastError = `${error?.message ?? error}`;
        console.log(`[libreoffice] 候选身份 ${index + 1}/${identities.length}（${identity}）签名失败，继续下一个`);
        continue;
      }
      const verify = spawnSync("/usr/bin/codesign", ["--verify", "--deep", "--strict", appPath], { encoding: "utf8" });
      if (verify.status !== 0) {
        lastError = `签名校验失败：${(verify.stderr ?? "").trim()}`;
        continue;
      }
      return { ok: true, identity, entitlementsPreserved: entitlements !== null };
    }
    return {
      ok: false,
      reason: `${lastError}（所有候选身份都不可用：私钥使用权限未授予当前进程时表现为 errSecInternalComponent）`,
    };
  } finally {
    if (entitlementsDir) rmSync(entitlementsDir, { recursive: true, force: true });
  }
}

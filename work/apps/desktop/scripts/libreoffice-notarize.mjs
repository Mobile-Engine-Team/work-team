import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

// 与 app 打包（scripts/electron-after-sign.cjs）同一套机制与判据：notarytool + API Key、
// 断言 Accepted、staple 重试（CloudKit 票据有延迟）。浮出重复实现是为了不碰 CI 已绿的 app 链路。
const STAPLE_ATTEMPTS = 3;
const STAPLE_RETRY_DELAY_MS = 30_000;
const sleepSync = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

/**
 * 公证凭据：MACOS_NOTARIZE=true 且 API Key 三件套齐全才开启（app 同规则）。
 * @returns {{ enabled: boolean, reason?: string, keyPath?: string, keyId?: string, issuer?: string }}
 */
export function resolveNotarizeCredentials(env = process.env) {
  if (env.MACOS_NOTARIZE !== "true") {
    return { enabled: false, reason: 'MACOS_NOTARIZE !== "true"（app 同规则）' };
  }

  // ① API Key（CI 与 app 打包口径）：--key / --key-id / --issuer
  const keyPath = (env.APPLE_API_KEY_PATH ?? "").trim();
  const keyId = (env.APPLE_API_KEY ?? "").trim();
  const issuer = (env.APPLE_API_ISSUER ?? "").trim();
  if (keyPath && keyId && issuer) {
    if (!existsSync(keyPath)) return { enabled: false, reason: `APPLE_API_KEY_PATH 不存在：${keyPath}` };
    return { enabled: true, mode: "apiKey", keyPath, keyId, issuer };
  }

  // ② Apple ID + App 专用密码（本机与 moa 口径）：--apple-id / --password / --team-id
  const appleId = (env.APPLE_ID ?? "").trim();
  const password = (env.APPLE_ID_PASSWORD ?? env.APPLE_APP_SPECIFIC_PASSWORD ?? "").trim();
  const teamId = (env.APPLE_TEAM_ID ?? env.APPLE_TEAMID ?? "").trim();
  if (appleId && password && teamId) {
    return { enabled: true, mode: "appleId", appleId, password, teamId };
  }

  const missing = [
    ["APPLE_API_KEY_PATH", keyPath],
    ["APPLE_API_KEY", keyId],
    ["APPLE_API_ISSUER", issuer],
  ].filter(([, value]) => !value).map(([name]) => name);
  if (missing.length < 3) {
    return { enabled: false, reason: `API Key 凭据不全（缺 ${missing.join(" / ")}），或改用 APPLE_ID + APPLE_ID_PASSWORD + APPLE_TEAM_ID` };
  }
  return { enabled: false, reason: "没有公证凭据：API Key 三件套与 Apple ID 三件套都未提供" };
}

function parseSubmissionId(output) {
  return String(output).match(/^\s*id:\s*([0-9a-f-]{36})\s*$/m)?.[1] ?? null;
}

function parseStatus(output) {
  return String(output).match(/^\s*status:\s*(.+)$/m)?.[1]?.trim() ?? null;
}

/** zip → notarytool submit --wait → 断言 Accepted → staple → validate。 */
export function notarizeAppBundle({ appPath, credentials }) {
  const keyArgs =
    credentials.mode === "apiKey"
      ? ["--key", credentials.keyPath, "--key-id", credentials.keyId, "--issuer", credentials.issuer]
      : ["--apple-id", credentials.appleId, "--password", credentials.password, "--team-id", credentials.teamId];
  const tempDir = mkdtempSync(join(tmpdir(), "mw-lo-notary-"));
  try {
    const zipPath = join(tempDir, "libreoffice-notary.zip");
    const zip = spawnSync("ditto", ["-c", "-k", "--keepParent", appPath, zipPath], { stdio: "inherit" });
    if (zip.status !== 0) return { ok: false, reason: `ditto 打包失败（${zip.status}）` };

    const submit = spawnSync("xcrun", ["notarytool", "submit", zipPath, "--wait", ...keyArgs], { encoding: "utf8" });
    const output = `${submit.stdout ?? ""}\n${submit.stderr ?? ""}`;
    if (submit.status !== 0) {
      return { ok: false, reason: `notarytool submit 失败（${submit.status}）：${output.trim().slice(-600)}` };
    }
    const submissionId = parseSubmissionId(output);
    if (!submissionId) return { ok: false, reason: `无法解析公证提交 id：${output.trim().slice(-600)}` };

    const info = spawnSync("xcrun", ["notarytool", "info", submissionId, ...keyArgs], { encoding: "utf8" });
    const status = info.status === 0 ? parseStatus(info.stdout ?? "") : null;
    if (status !== "Accepted") {
      spawnSync("xcrun", ["notarytool", "log", submissionId, ...keyArgs], { stdio: "inherit" });
      return { ok: false, reason: `公证状态不是 Accepted（实际：${status ?? "unknown"}），拒绝明细见上方 log` };
    }

    let stapleFailure = null;
    for (let attempt = 1; attempt <= STAPLE_ATTEMPTS; attempt += 1) {
      const staple = spawnSync("xcrun", ["stapler", "staple", appPath], { encoding: "utf8" });
      if (staple.status === 0) {
        stapleFailure = null;
        break;
      }
      // stapler 把结果写在 stdout（不是 stderr），两边都取。
      stapleFailure = ((staple.stdout ?? "") + (staple.stderr ?? "")).trim() || `stapler 退出码 ${staple.status}`;
      if (attempt < STAPLE_ATTEMPTS) {
        console.log(`[libreoffice] stapler 第 ${attempt}/${STAPLE_ATTEMPTS} 次失败，${STAPLE_RETRY_DELAY_MS / 1000}s 后重试`);
        sleepSync(STAPLE_RETRY_DELAY_MS);
      }
    }
    if (stapleFailure) return { ok: false, reason: `stapler staple 失败：${stapleFailure}` };

    const validate = spawnSync("xcrun", ["stapler", "validate", appPath], { encoding: "utf8" });
    if (validate.status !== 0) {
      const detail = ((validate.stdout ?? "") + (validate.stderr ?? "")).trim() || `退出码 ${validate.status}`;
      return { ok: false, reason: `stapler validate 失败：${detail}` };
    }
    return { ok: true, submissionId };
  } finally {
    rmSync(tempDir, { recursive: true, force: true });
  }
}

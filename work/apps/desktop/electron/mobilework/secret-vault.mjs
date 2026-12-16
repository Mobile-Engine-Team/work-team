// SM4 (国密) secret vault — encrypts model / tool keys at rest.
//
// PRD: apps/app/pr/mobilework-secret-encryption.md (方案 C). Issue #233.
//
// Two-layer key model:
//   - DEK (data encryption key): 16-byte SM4 key. Generated lazily on first
//     use and persisted to ~/.mobilework/vault-key-sm4 — a persistent-root
//     file shared by packaged/dev builds using the same persistent root.
//     UAT has its own persistent root.
//       * Windows: the file can hold two wraps of the same DEK, one line each:
//           mw1:  Electron safeStorage wrap, which can depend on the profile's
//                 <userData>/Local State and fail across packaged/dev builds.
//           mwd1: raw DPAPI (CurrentUser) wrap, see dpapi-wrap.mjs — bound to
//                 the Windows user only, readable by every flavor. This is the
//                 wrap the vault design documents ("用户态作用域").
//         `mw1:` stays the FIRST line so older released builds (single-line
//         readers) keep working after a rollback; new builds prefer `mwd1:`.
//       * macOS: the file holds the DEK wrapped by Electron safeStorage
//         (OS keychain) — no plaintext master key ever touches disk.
//       * Linux: only a real OS keychain backend (gnome_libsecret / kwallet*)
//         may protect the DEK. basic_text / unknown / locked keychains fail
//         closed without creating a plaintext master key. A legacy plaintext
//         DEK is backed up and wrapped as the SAME key only when that protection
//         is available; otherwise the original file stays untouched.
//   - Field values: SM4-CBC + HMAC-SM3 (encrypt-then-MAC), serialized as
//     "mw-sm4:<base64 envelope>".
//
// Why not node:crypto SM4? Electron 35 ships BoringSSL, which does not expose
// SM4; even OpenSSL lacks sm4-gcm. So we use the pure-JS `sm-crypto` and add our
// own HMAC-SM3 for integrity. randomBytes() (RNG, not a cipher) stays on
// node:crypto — it is available under BoringSSL.
//
// Safe to import under plain node:test: sm-crypto + safeStorage resolve lazily,
// and a fake DEK adapter can be injected via setVaultKeyAdapter().

import { createRequire } from "node:module";
import { randomBytes } from "node:crypto";
import { constants as FS_CONSTANTS, copyFileSync, existsSync, mkdirSync, readFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { mobileworkRoot } from "@openwork/mobilework-paths";
import {
  MARKER as SS_MARKER,
  encryptString as safeStorageWrap,
  decryptString as safeStorageUnwrap,
  decryptStringDetailed as safeStorageUnwrapDetailed,
  hasOsKeychainProtection,
  isOsKeychainBackend,
  isSafeStorageAvailable,
  selectedStorageBackend,
} from "./safe-storage.mjs";
import { MARKER as DPAPI_MARKER, protectBytes, unprotectBytes } from "./dpapi-wrap.mjs";
import { writeFileDurableSync } from "./atomic-write.mjs";
import { chmodPrivateFileSync } from "./private-fs.mjs";

const require = createRequire(import.meta.url);

// ---------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------

/** Ciphertext field marker. A stored value NOT starting with this is treated as
 *  legacy plaintext (read passthrough → re-encrypted on next save). */
const MARKER = "mw-sm4:";
const ENVELOPE_SCHEMA = 1;
const VAULT_KEY_FILENAME = "vault-key-sm4";

// vaultMode values, surfaced to 设置 → 软件配置 (see PRD §8).
export const VAULT_MODE = {
  ENCRYPTED: "encrypted", // DEK wrapped by safeStorage / DPAPI
  KEY_FILE_PLAINTEXT: "key-file-plaintext", // legacy non-Linux fallback: 0600 plaintext key file
  UNAVAILABLE: "unavailable", // DEK could not be obtained
};

/**
 * Why the vault is UNAVAILABLE (see `vaultUnavailableReason()`). The login
 * boundary turns this into user-facing copy, so each value must be a fact we
 * actually observed — never a guess:
 *
 * - `keychain-locked`: a real OS keychain backend is selected, but its key is
 *   not available in this process (`safeStorage.isEncryptionAvailable()` false,
 *   i.e. a locked keyring / a secret service that is not answering). The
 *   persisted `mw1:` DEK is intact — the user can unlock the keychain and retry.
 * - `keychain-mismatch`: the keychain IS usable, yet the persisted wrapped DEK
 *   won't unwrap (keyring item reset, key file copied from another machine / OS
 *   user, or an `mwd1:` DPAPI blob sealed by a different Windows user).
 *   Fails closed by design.
 * - `no-keychain`: Linux tells us there is no usable OS keychain at all
 *   (`basic_text`, i.e. the desktop environment was not recognized or
 *   `--password-store=basic` was passed).
 * - `persist-failed`: a DEK was produced but the key file could not be written.
 * - `unknown`: no backend fact to classify with (Windows DPAPI / macOS Keychain
 *   expose none, Electron has not picked a Linux backend yet before `ready`, or
 *   nothing was recorded). Conservative default — callers must fall back to the
 *   generic copy instead of promising a fix.
 */
export const VAULT_UNAVAILABLE_REASON = Object.freeze({
  KEYCHAIN_LOCKED: "keychain-locked",
  KEYCHAIN_MISMATCH: "keychain-mismatch",
  NO_KEYCHAIN: "no-keychain",
  PERSIST_FAILED: "persist-failed",
  UNKNOWN: "unknown",
});

// ---------------------------------------------------------------------------
// Config dir (overridable for tests — mirrors store.mjs)
// ---------------------------------------------------------------------------

let _configDir = mobileworkRoot(os.homedir());

/** @param {string} dir */
export function _setConfigDir(dir) {
  _configDir = dir;
  resetDekState();
}
export function _resetConfigDir() {
  _configDir = mobileworkRoot(os.homedir());
  resetDekState();
}

function vaultKeyPath() {
  return path.join(_configDir, VAULT_KEY_FILENAME);
}

// ---------------------------------------------------------------------------
// Test injection: replace the DEK provider so unit tests can run without a real
// keychain (mirrors store.mjs setSafeStorageAdapter). adapter: { getDek(): Buffer }
// ---------------------------------------------------------------------------

let _dekAdapter = null;
export function setVaultKeyAdapter(adapter) {
  _dekAdapter = adapter;
  resetDekState();
}
export function _resetVaultKeyAdapter() {
  _dekAdapter = null;
  resetDekState();
}

// safeStorage indirection so unit tests can exercise the wrapped-DEK branch
// without a real OS keychain (there is no Electron under node:test). Defaults to
// the real safe-storage.mjs helpers.
let _vaultPlatform = process.platform;
export function _setVaultPlatformForTests(platform) {
  _vaultPlatform = platform ?? process.platform;
  resetDekState();
}
export function _resetVaultPlatformForTests() {
  _vaultPlatform = process.platform;
  resetDekState();
}
const REAL_SAFE_STORAGE = {
  isAvailable: isSafeStorageAvailable,
  wrap: safeStorageWrap,
  unwrap: safeStorageUnwrap,
  unwrapDetailed: safeStorageUnwrapDetailed,
  selectedBackend: selectedStorageBackend,
};
let _ss = REAL_SAFE_STORAGE;
/** @type {import("@openwork/types/secure-storage").SecureStorageStatus | null} */
let _storageProbe = null;

export function _resetStorageProbeForTests() {
  _storageProbe = null;
}

/** 只读取已完成的检查，不因渲染层查询再次触发系统授权。 */
export function secureStorageStatus() {
  if (_storageProbe?.state === "ready" && _vaultMode === VAULT_MODE.UNAVAILABLE) {
    return storageFailure("key-unreadable", "retry");
  }
  return _storageProbe;
}

/**
 * @param {"access-unavailable" | "no-keychain" | "key-unreadable"} reason
 * @param {"retry" | "restart"} recovery
 * @returns {import("@openwork/types/secure-storage").SecureStorageStatus}
 */
function storageFailure(reason, recovery) {
  return { state: "unavailable", reason, recovery };
}

/**
 * 启动及用户主动重试共用同一次真实加解密检查。Electron 35 不提供
 * 「拒绝 / 关闭」的可靠区分，统一报告访问不可用，不猜测用户操作。
 * macOS 的 Chromium 会缓存首次钥匙串失败，必须重启进程才能重新授权。
 * Linux 后端也可能缓存不可用结果；Windows 先允许原地重试一次。
 * @param {{ retry?: boolean }} options
 */
export function checkSecureStorage({ retry = false } = {}) {
  const recovery = _vaultPlatform === "win32" && !retry ? "retry" : "restart";
  try {
    const protection = safeStorageProtection();
    if (!protection.canProtect) {
      _storageProbe = storageFailure(
        _vaultPlatform === "linux" && protection.backend === "basic_text"
          ? "no-keychain" : "access-unavailable",
        recovery,
      );
    } else {
      const probe = _ss.wrap("mw-boot-probe");
      _storageProbe = probe && _ss.unwrap(probe) === "mw-boot-probe"
        ? { state: "ready" }
        : storageFailure("access-unavailable", recovery);
    }
  } catch {
    _storageProbe = storageFailure("access-unavailable", recovery);
  }
  if (retry && _storageProbe.state === "ready") retryVaultUnwrap();
  return secureStorageStatus();
}

export function _setSafeStorageForTests(adapter) {
  _ss = { selectedBackend: () => "gnome_libsecret", ...adapter };
  resetDekState();
}
export function _resetSafeStorageForTests() {
  _ss = REAL_SAFE_STORAGE;
  resetDekState();
}
function safeStorageProtection() {
  const available = Boolean(_ss.isAvailable());
  const backend = typeof _ss.selectedBackend === "function"
    ? _ss.selectedBackend()
    : selectedStorageBackend();
  return {
    available,
    backend,
    canProtect: hasOsKeychainProtection({ platform: _vaultPlatform, available, backend }),
  };
}

// DPAPI indirection (the `mwd1:` wrap, see dpapi-wrap.mjs) so unit tests can
// exercise the cross-flavor branch without real PowerShell. Default: enabled
// only in the Electron main process on Windows — plain node (unit tests,
// tooling) must stay hermetic, mirroring how safeStorage resolves to nothing
// outside Electron. adapter: { wrap(base64): "mwd1:…", unwrapDetailed(line) }.
const DPAPI_ENABLED_BY_DEFAULT = process.platform === "win32" && Boolean(process.versions.electron);
const REAL_DPAPI = {
  wrap: (plainB64) => {
    const blob = protectBytes(Buffer.from(plainB64, "utf8"));
    return blob ? DPAPI_MARKER + blob.toString("base64") : null;
  },
  unwrapDetailed: (line) => {
    const blob = Buffer.from(line.slice(DPAPI_MARKER.length), "base64");
    const out = unprotectBytes(blob);
    return {
      plaintext: out.plaintext ? out.plaintext.toString("utf8") : null,
      available: out.available,
      error: out.error,
      backend: out.backend,
    };
  },
};
let _dpapi = DPAPI_ENABLED_BY_DEFAULT ? REAL_DPAPI : null;
export function _setDpapiForTests(adapter) {
  _dpapi = adapter;
  resetDekState();
}
export function _resetDpapiForTests() {
  _dpapi = DPAPI_ENABLED_BY_DEFAULT ? REAL_DPAPI : null;
  resetDekState();
}
function dpapiUsable() {
  return Boolean(_dpapi);
}

// ---------------------------------------------------------------------------
// sm-crypto lazy resolve
// ---------------------------------------------------------------------------

let _sm = undefined;
function sm() {
  if (_sm !== undefined) return _sm;
  try {
    _sm = require("sm-crypto");
  } catch {
    _sm = null;
  }
  return _sm;
}

// ---------------------------------------------------------------------------
// DEK acquisition + persistence
// ---------------------------------------------------------------------------

/** @type {Buffer | null | undefined} */
let _dekCache = undefined;
/** @type {string | undefined} */
let _vaultMode = undefined;
/** Cause recorded by the resolution that left the vault UNAVAILABLE
 *  (VAULT_UNAVAILABLE_REASON | null). Read by vaultUnavailableReason(). */
let _unavailableReason = null;

// A persisted `mw1:` DEK that will not unwrap right now is usually a boot race,
// not a lost key: after an installer-driven restart (NSIS taskkill → immediate
// relaunch) Chromium's OSCrypt `Local State` / the OS keychain can still be
// locked, and macOS `security` and Linux libsecret are just as lazy. Treating
// the FIRST failure as permanent pinned the whole process to UNAVAILABLE and
// made the session read wipe the persisted login. So: bounded retries with
// backoff inside one process, then fail closed for real (different OS user /
// reset keychain / corrupted file) — never re-generate the DEK, which would
// orphan every existing `mw-sm4:` value. Budget: 6 attempts inside 2 minutes
// (first attempt + retries after 2s / 8s / 20s / 40s / 50s).
const DEFAULT_UNWRAP_RETRY_DELAYS_MS = [2_000, 8_000, 20_000, 40_000, 50_000];
/** Test seam: retry schedule (one entry per retry, so attempts = length + 1). */
let _unwrapRetryDelaysMs = DEFAULT_UNWRAP_RETRY_DELAYS_MS;
let _unwrapAttempts = 0;
let _unwrapLastAttemptAt = 0;
/** Last unwrap failure detail (message only — never key material). */
let _unwrapLastError = "";

/** @param {number[] | undefined} delays */
export function _setUnwrapRetryDelaysForTests(delays) {
  _unwrapRetryDelaysMs = delays ?? DEFAULT_UNWRAP_RETRY_DELAYS_MS;
  _resetUnwrapFailureState();
}

function _resetUnwrapFailureState() {
  _unwrapAttempts = 0;
  _unwrapLastAttemptAt = 0;
  _unwrapLastError = "";
}

function resetDekState() {
  _dekCache = undefined;
  _vaultMode = undefined;
  _unavailableReason = null;
  _resetUnwrapFailureState();
}

/** True while another unwrap attempt is due; false once throttled or spent. */
function unwrapRetryDue(now) {
  if (_unwrapAttempts === 0) return true;
  if (!unwrapRetryPending()) return false;
  const delay = _unwrapRetryDelaysMs[_unwrapAttempts - 1];
  return now - _unwrapLastAttemptAt >= delay;
}

/** True while the process may still recover the wrapped DEK. */
function unwrapRetryPending() {
  return _unwrapAttempts < _unwrapRetryDelaysMs.length + 1;
}

/**
 * Unwrap the persisted DEK through safeStorage. Test doubles only implement the
 * value-returning `unwrap`, so fall back to it (no exception detail to report —
 * but still record which backend is selected, since that is what tells a real
 * keychain apart from `basic_text`).
 * @param {string} raw
 * @returns {{ plaintext: string | null, available: boolean, error: string | null, backend: string | null }}
 */
function unwrapWrappedDek(raw) {
  const protection = safeStorageProtection();
  if (!protection.canProtect) {
    return {
      plaintext: null,
      available: protection.available,
      backend: protection.backend,
      error: "safeStorage does not provide OS keychain protection",
    };
  }
  if (typeof _ss.unwrapDetailed === "function") return _ss.unwrapDetailed(raw);
  return {
    plaintext: _ss.unwrap(raw),
    available: protection.available,
    error: null,
    backend: protection.backend,
  };
}

/**
 * Classify a failed unwrap of an `mw1:` DEK from what safeStorage reports.
 * A selected keychain backend + no available key = the keychain exists but is
 * locked/unreachable (the user can unlock it); a usable keychain that still
 * cannot unwrap this blob = foreign/reset keychain item (fail closed for good).
 *
 * Electron only names a backend on Linux (`basic_text` = recognized DE with no
 * real keychain, `unknown` = before `ready`). Windows/macOS expose no such fact,
 * so there we report `unknown` rather than asserting a cause we did not observe
 * — they keep the generic "environment cannot store the login" copy.
 * @param {{ available: boolean, backend: string | null }} unwrap
 */
function keychainUnavailableReason({ available, backend }) {
  if (!backend || backend === "unknown") return VAULT_UNAVAILABLE_REASON.UNKNOWN;
  if (!isOsKeychainBackend(backend)) return VAULT_UNAVAILABLE_REASON.NO_KEYCHAIN;
  return available === false
    ? VAULT_UNAVAILABLE_REASON.KEYCHAIN_LOCKED
    : VAULT_UNAVAILABLE_REASON.KEYCHAIN_MISMATCH;
}

/** Diagnostic only: file path + attempt state + exception message, no key data. */
function logUnwrapFailure(keyPath, { available, backend, error }, label = "safeStorage") {
  const spent = !unwrapRetryPending();
  console.warn(
    `[secret-vault] ${VAULT_KEY_FILENAME} (${keyPath}) is ${label}-wrapped but ` +
      `${label} could not unwrap it (attempt ${_unwrapAttempts}/${_unwrapRetryDelaysMs.length + 1}, ` +
      `${label} available=${available}, backend=${backend ?? "n/a"}, cause=${_unavailableReason}` +
      `${error ? `, error=${error}` : ""}) — ` +
      (spent ? "retry budget spent, treating as permanent (fail closed)" : "will retry"),
  );
}

/**
 * 尝试一条包裹；轮次和退避由 getDek 统一控制，不让首条失败阻断后备包裹。
 * @param {string} keyPath
 * @param {string} line full marker line ("mw1:…" / "mwd1:…")
 * @param {{ label: string, unwrapFn: (line: string) => { plaintext: string | null, available: boolean, error: string | null, backend: string | null }, classify: (unwrap: { available: boolean, backend: string | null }) => string }} strategy
 * @returns {Buffer | null} the DEK on success, null on failure.
 */
function unwrapWrappedLine(keyPath, line, { label, unwrapFn, classify }) {
  const unwrap = unwrapFn(line);
  const decoded = unwrap.plaintext ? Buffer.from(unwrap.plaintext, "base64") : null;
  if (decoded?.byteLength === 16) {
    _resetUnwrapFailureState();
    _dekCache = decoded;
    _vaultMode = VAULT_MODE.ENCRYPTED;
    _unavailableReason = null;
    return _dekCache;
  }
  _unwrapLastError = unwrap.error ?? `${label} returned no value`;
  _unavailableReason = classify(unwrap);
  logUnwrapFailure(keyPath, unwrap, label);
  // Unreadable for now (different machine/keychain, or just not ready yet)
  // → fail closed for this call: do NOT silently re-generate, or we'd
  // orphan the encrypted data. Keep retrying until the budget is spent.
  _vaultMode = VAULT_MODE.UNAVAILABLE;
  return null;
}

/**
 * Converge an existing key file on the two-line wrapped format — `mw1:` first
 * (older released builds read a single line and must keep working), `mwd1:`
 * second (the cross-flavor wrap new builds prefer). Best-effort: any failure
 * keeps the file as-is; the DEK is already resolved by the time this runs.
 * Never introduced for a file without an `mw1:` line — an `mwd1:`-only file
 * makes an older build regenerate over it and orphan the encrypted data.
 * @param {string} keyPath
 * @param {string[]} lines current file lines
 * @param {Buffer} dek resolved DEK
 */
function persistWrappedKeyFile(keyPath, lines, dek) {
  if (!dpapiUsable()) return;
  if (lines.some((line) => line.startsWith(DPAPI_MARKER))) return;
  const ssLine = lines.find((line) => line.startsWith(SS_MARKER));
  if (!ssLine) return;
  try {
    const dpapiWrapped = _dpapi.wrap(dek.toString("base64"));
    if (!dpapiWrapped) return;
    writeFileDurableSync(keyPath, `${ssLine}\n${dpapiWrapped}\n`);
    chmodSafe(keyPath);
  } catch {
    // rotation is an upgrade, not a requirement — the readable wrap stays put
  }
}

function backupLegacyPlaintextKey(keyPath) {
  const backupPath = `${keyPath}.plaintext-backup`;
  const current = readFileSync(keyPath);
  if (existsSync(backupPath)) {
    if (!readFileSync(backupPath).equals(current)) {
      throw new Error("legacy plaintext key backup differs from the original");
    }
  } else {
    copyFileSync(keyPath, backupPath, FS_CONSTANTS.COPYFILE_EXCL);
  }
  chmodSafe(backupPath);
}

/**
 * Resolve the 16-byte SM4 data key. Order: test adapter → key file →
 * generate + persist. Caches the result and refuses to replace unreadable keys.
 * @returns {Buffer | null}
 */
function getDek() {
  // 用户拒绝/关闭系统授权后停驻，等待显式重试。不创建明文密钥，不覆盖旧密钥。
  if (_storageProbe?.state === "unavailable") {
    _vaultMode = VAULT_MODE.UNAVAILABLE;
    _unavailableReason = _storageProbe.reason === "no-keychain"
      ? VAULT_UNAVAILABLE_REASON.NO_KEYCHAIN : VAULT_UNAVAILABLE_REASON.UNKNOWN;
    return null;
  }
  if (_dekCache !== undefined) return _dekCache;

  // 1. Test adapter.
  if (_dekAdapter && typeof _dekAdapter.getDek === "function") {
    _dekCache = _dekAdapter.getDek();
    _vaultMode = VAULT_MODE.ENCRYPTED;
    _unavailableReason = null;
    return _dekCache;
  }

  // 2. Existing key file: wrapped lines (mw1: / mwd1:) or a plaintext key.
  const keyPath = vaultKeyPath();
  if (existsSync(keyPath)) {
    try {
      const lines = readFileSync(keyPath, "utf8")
        .split(/\r?\n/)
        .map((line) => line.trim())
        .filter(Boolean);
      const dpapiLine = lines.find((line) => line.startsWith(DPAPI_MARKER)) ?? null;
      const ssLine = lines.find((line) => line.startsWith(SS_MARKER)) ?? null;
      if (dpapiLine || ssLine) {
        // 一轮内先尝试 DPAPI，再尝试 safeStorage；两者共用轮次而非抢占尝试预算。
        const now = Date.now();
        if (!unwrapRetryDue(now)) {
          _vaultMode = VAULT_MODE.UNAVAILABLE;
          return null;
        }
        _unwrapAttempts += 1;
        _unwrapLastAttemptAt = now;
        if (dpapiLine && dpapiUsable()) {
          unwrapWrappedLine(keyPath, dpapiLine, {
            label: "DPAPI",
            unwrapFn: (line) => _dpapi.unwrapDetailed(line),
            classify: ({ available }) =>
              available ? VAULT_UNAVAILABLE_REASON.KEYCHAIN_MISMATCH : VAULT_UNAVAILABLE_REASON.UNKNOWN,
          });
        }
        if (!_dekCache && ssLine) {
          unwrapWrappedLine(keyPath, ssLine, {
            label: "safeStorage",
            unwrapFn: (line) => unwrapWrappedDek(line),
            classify: keychainUnavailableReason,
          });
        }
        if (_dekCache) {
          persistWrappedKeyFile(keyPath, lines, _dekCache);
          return _dekCache;
        }
        _vaultMode = VAULT_MODE.UNAVAILABLE;
        if (!unwrapRetryPending()) _dekCache = null;
        _unavailableReason = _unavailableReason ?? VAULT_UNAVAILABLE_REASON.UNKNOWN;
        return null;
      }
      const key = Buffer.from(lines[0] ?? "", "base64");
      if (key.byteLength === 16) {
        if (_vaultPlatform !== "linux") {
          _dekCache = key;
          _vaultMode = VAULT_MODE.KEY_FILE_PLAINTEXT;
          _unavailableReason = null;
          return _dekCache;
        }
        const protection = safeStorageProtection();
        if (!protection.canProtect) {
          _dekCache = null;
          _vaultMode = VAULT_MODE.UNAVAILABLE;
          _unavailableReason = keychainUnavailableReason(protection);
          return null;
        }
        try {
          const wrapped = _ss.wrap(key.toString("base64"));
          if (!wrapped) {
            _dekCache = null;
            _vaultMode = VAULT_MODE.UNAVAILABLE;
            _unavailableReason = VAULT_UNAVAILABLE_REASON.PERSIST_FAILED;
            return null;
          }
          backupLegacyPlaintextKey(keyPath);
          writeFileDurableSync(keyPath, `${wrapped}\n`);
          chmodSafe(keyPath);
          _dekCache = key;
          _vaultMode = VAULT_MODE.ENCRYPTED;
          _unavailableReason = null;
          return _dekCache;
        } catch {
          _dekCache = null;
          _vaultMode = VAULT_MODE.UNAVAILABLE;
          _unavailableReason = VAULT_UNAVAILABLE_REASON.PERSIST_FAILED;
          return null;
        }
      }
    } catch {
      // 既有密钥读失败不能通过重新生成来恢复，否则会使已有密文永久失效。
    }
    console.warn(`[secret-vault] existing master key unreadable or invalid (${keyPath}); preserving file`);
    _dekCache = null;
    _vaultMode = VAULT_MODE.UNAVAILABLE;
    _unavailableReason = VAULT_UNAVAILABLE_REASON.UNKNOWN;
    return null;
  }

  // 3. Generate + persist. On Windows write BOTH wraps (mw1: first keeps older
  // released builds readable, mwd1: makes the DEK cross-flavor).
  const protection = safeStorageProtection();
  if (_vaultPlatform === "linux" && !protection.canProtect) {
    _dekCache = null;
    _vaultMode = VAULT_MODE.UNAVAILABLE;
    _unavailableReason = keychainUnavailableReason(protection);
    return null;
  }
  const dek = randomBytes(16);
  try {
    mkdirSync(path.dirname(keyPath), { recursive: true });
    const dekB64 = dek.toString("base64");
    const wrappedLines = [];
    if (protection.available) {
      const wrapped = _ss.wrap(dekB64);
      if (wrapped) wrappedLines.push(wrapped);
    }
    // 新文件必须保留旧版能识别的 mw1 行；不能写 DPAPI-only 或明文替代它。
    if (dpapiUsable() && wrappedLines.length === 0) {
      _vaultMode = VAULT_MODE.UNAVAILABLE;
      _unavailableReason = VAULT_UNAVAILABLE_REASON.UNKNOWN;
      return null;
    }
    if (dpapiUsable()) {
      const wrapped = _dpapi.wrap(dekB64);
      if (wrapped) wrappedLines.push(wrapped);
    }
    if (wrappedLines.length > 0) {
      writeFileDurableSync(keyPath, `${wrappedLines.join("\n")}\n`);
      chmodSafe(keyPath);
      _dekCache = dek;
      _vaultMode = VAULT_MODE.ENCRYPTED;
      _unavailableReason = null;
      return _dekCache;
    }
    if (_vaultPlatform === "linux") {
      _dekCache = null;
      _vaultMode = VAULT_MODE.UNAVAILABLE;
      _unavailableReason = VAULT_UNAVAILABLE_REASON.PERSIST_FAILED;
      return null;
    }
    writeFileDurableSync(keyPath, `${dek.toString("base64")}\n`);
    chmodSafe(keyPath);
    _dekCache = dek;
    _vaultMode = VAULT_MODE.KEY_FILE_PLAINTEXT;
    _unavailableReason = null;
    return _dekCache;
  } catch {
    _dekCache = null;
    _vaultMode = VAULT_MODE.UNAVAILABLE;
    _unavailableReason = VAULT_UNAVAILABLE_REASON.PERSIST_FAILED;
    return _dekCache;
  }
}

function chmodSafe(p) {
  try {
    chmodPrivateFileSync(p);
  } catch {
    /* best-effort (Windows) */
  }
}

// ---------------------------------------------------------------------------
// SM crypto primitives (via sm-crypto)
// Verified against sm-crypto 0.3.14: sm3(str|byte[]) -> 64-hex; sm4.encrypt/
// decrypt with { mode:"cbc", iv:<hex>, output:"string" } -> hex I/O.
// ---------------------------------------------------------------------------

/** SM3 hash → hex string. @param {string|number[]} input */
function sm3Hex(input) {
  const lib = sm();
  if (!lib) throw new Error("sm-crypto unavailable");
  return lib.sm3(input);
}

/** Derive domain-separated subkeys from the DEK so the same key isn't used for
 *  both encryption and MAC. @param {Buffer} dek */
function subkeys(dek) {
  const dekHex = dek.toString("hex");
  const encKeyHex = sm3Hex(`mw-enc:${dekHex}`).slice(0, 32); // 16 bytes
  const macKeyHex = sm3Hex(`mw-mac:${dekHex}`); // 32 bytes
  return { encKeyHex, macKeyHex };
}

/** SM4-CBC encrypt. @returns hex ciphertext */
function sm4CbcEncrypt(plain, keyHex, ivHex) {
  const lib = sm();
  if (!lib) throw new Error("sm-crypto unavailable");
  return lib.sm4.encrypt(plain, keyHex, { mode: "cbc", iv: ivHex, output: "string" });
}

/** SM4-CBC decrypt. @returns utf8 plaintext */
function sm4CbcDecrypt(ctHex, keyHex, ivHex) {
  const lib = sm();
  if (!lib) throw new Error("sm-crypto unavailable");
  return lib.sm4.decrypt(ctHex, keyHex, { mode: "cbc", iv: ivHex, output: "string" });
}

/** HMAC-SM3 over hex-encoded message, keyed by hex key. sm-crypto's sm3 has no
 *  HMAC mode, so build it from the raw hash (block size 64 bytes). Returns hex. */
function hmacSm3(keyHex, msgHex) {
  const BLOCK = 64;
  let key = hexToBytes(keyHex);
  if (key.length > BLOCK) key = hexToBytes(sm3Hex(key));
  if (key.length < BLOCK) key = key.concat(new Array(BLOCK - key.length).fill(0));
  const oPad = key.map((b) => b ^ 0x5c);
  const iPad = key.map((b) => b ^ 0x36);
  const inner = sm3Hex(iPad.concat(hexToBytes(msgHex)));
  return sm3Hex(oPad.concat(hexToBytes(inner)));
}

function hexToBytes(hex) {
  const out = [];
  for (let i = 0; i < hex.length; i += 2) out.push(parseInt(hex.slice(i, i + 2), 16));
  return out;
}

// ---------------------------------------------------------------------------
// Public API
// ---------------------------------------------------------------------------

/** True when a DEK is obtainable (so encryptSecret will produce ciphertext). */
export function isVaultReady() {
  return getDek() !== null;
}

/** Current vault mode (for diagnostics). */
export function vaultMode() {
  getDek();
  return _vaultMode ?? VAULT_MODE.UNAVAILABLE;
}

/**
 * True while the DEK might still become readable inside this process: a retry
 * already failed but the bounded budget is not spent. Callers that must not
 * destroy persisted state (store.mjs session read) use this to tell a boot-race
 * failure apart from a permanent one (different OS user / reset keychain /
 * corrupted file). Pure state read — it does not trigger another attempt.
 */
export function isVaultTransientlyUnavailable() {
  return _dekCache === undefined && _vaultMode === VAULT_MODE.UNAVAILABLE;
}

/**
 * Why the DEK could not be obtained — a VAULT_UNAVAILABLE_REASON value, or null
 * while the vault is usable. Pure read of the last resolution: it neither
 * re-attempts nor logs, so a caller that just saw `isVaultReady() === false` can
 * classify the very failure it hit. Callers must keep the generic "environment
 * cannot store the login" copy for UNKNOWN — only a reason we observed earns
 * cause-specific guidance.
 * @returns {string | null}
 */
export function vaultUnavailableReason() {
  if (_vaultMode !== VAULT_MODE.UNAVAILABLE) return null;
  return _unavailableReason ?? VAULT_UNAVAILABLE_REASON.UNKNOWN;
}

/**
 * Drop a latched UNAVAILABLE result and resolve the DEK once more. A
 * user-initiated retry (login save) calls this: `getDek()` otherwise pins the
 * process to `null` for good once the retry budget is spent, so a user who just
 * unlocked the OS keychain — or removed a stuck key file, which then falls
 * through to "generate + persist" — could never recover without restarting the
 * app. Never overwrites a readable key: a `mw1:` file that will not unwrap still
 * fails closed.
 * @returns {string} vault mode after the retry
 */
export function retryVaultUnwrap() {
  if (_vaultMode !== VAULT_MODE.UNAVAILABLE) return vaultMode();
  resetDekState();
  return vaultMode();
}

/**
 * Boot warmup: `safeStorage.encryptString("mw-boot-probe")` only proves that
 * NEW strings can be wrapped — it says nothing about the persisted `mw1:` DEK
 * the whole vault depends on. Verify that one too, retrying briefly with short
 * backoff, because right after an installer-driven restart OSCrypt / the OS
 * keychain can still be locked. Resolves to the vault mode afterwards; never
 * generates a key file.
 * @param {{ delaysMs?: number[], logger?: { log?: Function, warn?: Function } }} [options]
 * @returns {Promise<string>}
 */
export async function warmupVaultKey({ delaysMs = [1_000, 3_000], logger = console } = {}) {
  if (_storageProbe?.state === "unavailable") return VAULT_MODE.UNAVAILABLE;
  let mode = vaultMode();
  if (mode !== VAULT_MODE.UNAVAILABLE) {
    logger.log?.(`[secret-vault] vault key warmup: ${mode}`);
    return mode;
  }
  for (const delay of delaysMs) {
    if (!isVaultTransientlyUnavailable()) break; // permanent — stop retrying
    await new Promise((resolve) => setTimeout(resolve, delay));
    mode = vaultMode();
    if (mode !== VAULT_MODE.UNAVAILABLE) break;
  }
  if (mode === VAULT_MODE.UNAVAILABLE) {
    logger.warn?.(
      `[secret-vault] vault key warmup: still UNAVAILABLE (${
        isVaultTransientlyUnavailable() ? "transient, will retry on next read" : "permanent"
      }, cause=${_unavailableReason ?? VAULT_UNAVAILABLE_REASON.UNKNOWN}${
        _unwrapLastError ? `, last error: ${_unwrapLastError}` : ""
      })`,
    );
  }
  return mode;
}

/** Log the at-rest encryption status once at boot (no UI — main-process
 *  diagnostics). Warns when running degraded so testers/ops can spot it in logs.
 *  @param {{ log?: Function, warn?: Function }} [logger] override for testing */
export function logVaultStatus(logger = console) {
  const mode = vaultMode();
  if (mode === VAULT_MODE.ENCRYPTED) {
    logger.log?.("[secret-vault] at-rest encryption: SM4; master key protected by the OS user scope (DPAPI/safeStorage)");
  } else if (mode === VAULT_MODE.KEY_FILE_PLAINTEXT) {
    logger.warn?.(
      "[secret-vault] at-rest encryption: SM4, but the master key is a plaintext 0600 file (no OS keychain available). Data is encrypted; the key sits on disk.",
    );
  } else {
    // Distinguish "not readable yet" from "permanently unreadable" so ops can
    // tell an upgrade boot race from a reset keychain without reading the code.
    // `reason` keeps its historical transient/permanent meaning; `cause` is the
    // observed failure classification the login prompt is derived from.
    const reason = isVaultTransientlyUnavailable()
      ? "transient (retrying)"
      : "permanent (retry budget spent)";
    logger.warn?.(
      `[secret-vault] at-rest encryption UNAVAILABLE — secrets cannot be encrypted/decrypted. ` +
        `Check vault-key-sm4 / keychain. reason=${reason}` +
        `, cause=${_unavailableReason ?? VAULT_UNAVAILABLE_REASON.UNKNOWN}` +
        `${_unwrapLastError ? `, last error: ${_unwrapLastError}` : ""}`,
    );
  }
  return mode;
}

/**
 * Encrypt a secret string for at-rest storage.
 * - Empty / whitespace-only input is returned as-is (never encrypt "no value").
 * - Already-encrypted (mw-sm4:) input is returned unchanged (idempotent).
 * - If the vault is unavailable, THROWS — callers must fail closed, never fall
 *   back to plaintext (see PRD §6).
 * @param {string} plain
 * @returns {string}
 */
export function encryptSecret(plain) {
  if (typeof plain !== "string" || plain.length === 0) return plain ?? "";
  if (plain.startsWith(MARKER)) return plain;
  const dek = getDek();
  if (!dek) throw new Error("secret-vault: DEK unavailable, refusing to store plaintext");
  return encryptWithKey(plain, dek);
}

/**
 * Key-parameterized envelope encrypt（与 encryptSecret 同格式 mw-sm4:）。
 * 账号级 DEK（personal-docs）等「非主 vault」密钥的加密走这里，信封格式
 * 只此一份。空串/已是密文的原样返回，与 encryptSecret 语义一致。
 * @param {string} plain
 * @param {Buffer} dek 16-byte SM4 key
 * @returns {string}
 */
export function encryptWithKey(plain, dek) {
  if (typeof plain !== "string" || plain.length === 0) return plain ?? "";
  if (plain.startsWith(MARKER)) return plain;
  if (!Buffer.isBuffer(dek) || dek.byteLength !== 16) {
    throw new Error("secret-vault: encryptWithKey requires a 16-byte DEK");
  }
  const { encKeyHex, macKeyHex } = subkeys(dek);
  const ivHex = randomBytes(16).toString("hex");
  const ctHex = sm4CbcEncrypt(plain, encKeyHex, ivHex);
  const macHex = hmacSm3(macKeyHex, ivHex + ctHex);
  const envelope = { v: ENVELOPE_SCHEMA, alg: "sm4-cbc", iv: ivHex, ct: ctHex, mac: macHex };
  return MARKER + Buffer.from(JSON.stringify(envelope), "utf8").toString("base64");
}

/**
 * Decrypt a value produced by encryptSecret.
 * - Values NOT starting with mw-sm4: are legacy plaintext → returned unchanged
 *   (lazy migration: they get encrypted on the next save).
 * - MAC mismatch / malformed envelope → returns "" (tamper/corruption evident;
 *   caller should prompt the user to re-enter that key). Never throws on bad
 *   ciphertext so one broken field can't crash the whole config load.
 * @param {string} stored
 * @returns {string}
 */
export function decryptSecret(stored) {
  if (typeof stored !== "string" || !stored.startsWith(MARKER)) return stored ?? "";
  const dek = getDek();
  if (!dek) return "";
  return decryptWithKey(stored, dek);
}

/**
 * Key-parameterized envelope decrypt. MAC 失败/信封损坏返回 ""（与
 * decryptSecret 同口径）；需要区分「空文档」与「损坏」的调用方用
 * decryptWithKeyDetailed。
 * @param {string} stored
 * @param {Buffer} dek
 * @returns {string}
 */
export function decryptWithKey(stored, dek) {
  return decryptWithKeyDetailed(stored, dek).plain;
}

/**
 * @param {string} stored
 * @param {Buffer} dek
 * @returns {{ ok: boolean, plain: string }} ok=false 表示密文损坏/MAC 不匹配
 *   （或密钥形态不对），plain 为 ""。
 */
export function decryptWithKeyDetailed(stored, dek) {
  if (typeof stored !== "string" || !stored.startsWith(MARKER)) {
    return { ok: false, plain: "" };
  }
  if (!Buffer.isBuffer(dek) || dek.byteLength !== 16) return { ok: false, plain: "" };
  try {
    const envelope = JSON.parse(Buffer.from(stored.slice(MARKER.length), "base64").toString("utf8"));
    if (!envelope || envelope.alg !== "sm4-cbc" || typeof envelope.iv !== "string") return { ok: false, plain: "" };
    const { encKeyHex, macKeyHex } = subkeys(dek);
    const expectedMac = hmacSm3(macKeyHex, envelope.iv + envelope.ct);
    if (!timingSafeEqualHex(expectedMac, envelope.mac)) return { ok: false, plain: "" };
    return { ok: true, plain: sm4CbcDecrypt(envelope.ct, encKeyHex, envelope.iv) };
  } catch {
    return { ok: false, plain: "" };
  }
}

/** True iff a stored value is a vault ciphertext. */
export function isEncrypted(stored) {
  return typeof stored === "string" && stored.startsWith(MARKER);
}

/** Constant-time-ish hex compare (avoid early-exit MAC oracle). */
function timingSafeEqualHex(a, b) {
  if (typeof a !== "string" || typeof b !== "string" || a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

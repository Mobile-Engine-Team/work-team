// Electron safeStorage adapter for encrypting secrets at rest.
//
// This module is safe to import under plain node:test: it lazily resolves the
// electron safeStorage API at call time. In a non-Electron process the resolve
// step returns null and the encrypt/decrypt helpers return null so the caller
// can decide whether to fail closed or use an injected test adapter.

import { createRequire } from "node:module";

const require = createRequire(import.meta.url);

let _safeStorage = undefined;

function resolveSafeStorage() {
  if (_safeStorage !== undefined) return _safeStorage;
  try {
    const electron = require("electron");
    const ss = electron?.safeStorage;
    if (
      ss &&
      typeof ss.isEncryptionAvailable === "function" &&
      typeof ss.encryptString === "function" &&
      typeof ss.decryptString === "function"
    ) {
      _safeStorage = ss;
    } else {
      _safeStorage = null;
    }
  } catch {
    _safeStorage = null;
  }
  return _safeStorage;
}

/** Ciphertext marker for safeStorage-wrapped values ("mw1:" + base64). */
export const MARKER = "mw1:";

/**
 * Electron's Linux password-manager backend names that mean a REAL OS keychain
 * is in play. `basic_text` (and anything unrecognized) means Chromium fell back
 * to a hardcoded key — there is no keychain to unlock and nothing to retry.
 * @see https://www.electronjs.org/docs/latest/api/safe-storage#safestoragegetselectedstoragebackend-linux
 */
const OS_KEYCHAIN_BACKENDS = new Set(["gnome_libsecret", "kwallet", "kwallet5", "kwallet6"]);

/** @param {string | null | undefined} backend */
export function isOsKeychainBackend(backend) {
  return typeof backend === "string" && OS_KEYCHAIN_BACKENDS.has(backend);
}

/**
 * Whether the current platform/backend can provide real OS-backed protection.
 * Non-Linux platforms keep the existing safeStorage availability semantics.
 * @param {{ platform?: string, available: boolean, backend?: string | null }} options
 */
export function hasOsKeychainProtection({ platform = process.platform, available, backend }) {
  if (!available) return false;
  return platform !== "linux" || isOsKeychainBackend(backend);
}

/**
 * Linux only: the password-manager backend Chromium OSCrypt selected for this
 * process — `gnome_libsecret` on Deepin/GNOME/UKUI/…, `kwallet*` on KDE,
 * `basic_text` when no real keychain is available, `unknown` before `ready`.
 * Returns null on other platforms and outside Electron.
 *
 * This is a *selection* fact, not a liveness probe: it still reads
 * `gnome_libsecret` while the keyring is locked. Pair it with
 * `isSafeStorageAvailable()` to tell "keychain exists but unusable right now"
 * (locked — the user can unlock it) apart from "no keychain at all".
 * @returns {string | null}
 */
export function selectedStorageBackend() {
  const ss = resolveSafeStorage();
  if (!ss || typeof ss.getSelectedStorageBackend !== "function") return null;
  try {
    return ss.getSelectedStorageBackend();
  } catch {
    return null;
  }
}

export function isSafeStorageAvailable() {
  const ss = resolveSafeStorage();
  if (!ss) return false;
  try {
    return Boolean(ss.isEncryptionAvailable());
  } catch {
    return false;
  }
}

/**
 * Encrypt a UTF-8 string with the OS keychain (Electron safeStorage).
 *
 * @param {string} plain
 * @returns {string | null} base64-encoded ciphertext with a version marker,
 *   or null if safeStorage is unavailable.
 */
export function encryptString(plain) {
  const ss = resolveSafeStorage();
  if (!ss || !isSafeStorageAvailable()) return null;
  try {
    const buf = ss.encryptString(String(plain));
    return MARKER + Buffer.from(buf).toString("base64");
  } catch {
    return null;
  }
}

/**
 * Decrypt a string previously returned by encryptString.
 *
 * @param {string} stored
 * @returns {string | null} plaintext, or null if the value is not encrypted
 *   or decryption fails.
 */
export function decryptString(stored) {
  return decryptStringDetailed(stored).plaintext;
}

/**
 * Decrypt with failure detail. `decryptString` is the value-only view of this;
 * vault diagnostics (see secret-vault.mjs) need to tell a transiently locked
 * OSCrypt / keychain apart from a permanent one, and the swallowed exception is
 * the only evidence available for that.
 *
 * Never includes key material: `error` is an exception message, not a value.
 *
 * @param {string} stored
 * @returns {{ plaintext: string | null, available: boolean, error: string | null, backend: string | null }}
 */
export function decryptStringDetailed(stored) {
  const available = isSafeStorageAvailable();
  const backend = selectedStorageBackend();
  if (typeof stored !== "string" || !stored.startsWith(MARKER)) {
    return { plaintext: null, available, error: `not a ${MARKER} value`, backend };
  }
  const ss = resolveSafeStorage();
  if (!ss) {
    return { plaintext: null, available, error: "electron safeStorage unavailable", backend };
  }
  try {
    const b64 = stored.slice(MARKER.length);
    return {
      plaintext: ss.decryptString(Buffer.from(b64, "base64")),
      available,
      error: null,
      backend,
    };
  } catch (error) {
    return {
      plaintext: null,
      available,
      backend,
      error: error instanceof Error ? error.message : String(error),
    };
  }
}

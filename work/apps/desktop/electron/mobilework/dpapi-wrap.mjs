// Windows DPAPI wrapper for the secret-vault DEK (marker "mwd1:").
//
// Windows safeStorage can use a profile-specific Chromium OSCrypt key from
// <userData>/Local State
// (`os_crypt.encrypted_key`, itself DPAPI-wrapped). userData is per app flavor
// (packaged: ~/.mobilework/electron, dev: ~/.mobilework/electron-dev) while the
// vault key file sits in the flavor-SHARED persistent root (~/.mobilework) — so
// a DEK wrapped by one flavor can never be unwrapped by the other and login
// fails closed in it ("safeStorage could not unwrap it", backend=n/a).
// Raw DPAPI (CurrentUser) has no per-profile key: anything sealed under one
// Windows user account unseals for every process of that user, which is the
// user-scoped guarantee the vault design already documents.
//
// Implementation: the in-box Windows PowerShell exposes DPAPI through
// [Security.Cryptography.ProtectedData]. We shell out once per operation
// (synchronously — it slots into secret-vault's sync getDek()) and keep the
// payload tiny (the vault adapter supplies the DEK as UTF-8 base64 bytes).
// Payloads travel as bytes over
// stdin/stdout: command lines containing FromBase64String / -EncodedCommand are
// exactly the patterns corporate AV/EDR rules block (observed on a target
// machine: spawn denied with no output). No payload is interpolated into the
// command line; PowerShell passes stdin bytes directly to DPAPI without a
// base64 conversion command. The first spawn-level failure (PowerShell missing,
// blocked, timed out) is cached as "unusable" for the process so a broken
// machine degrades to the legacy safeStorage wrap instead of re-paying the
// stall on every call; DPAPI crypto failures (wrong user / corrupted blob)
// are per-payload and never cached.

import { spawnSync } from "node:child_process";

/** Key-file line marker: `mwd1:` + base64(DPAPI blob of the DEK bytes). */
export const MARKER = "mwd1:";

const POWERSHELL_TIMEOUT_MS = 10_000;

const PROTECT_SCRIPT =
  "try { " +
  "Add-Type -AssemblyName System.Security; " +
  "$stdin = [Console]::OpenStandardInput(); " +
  "$ms = New-Object System.IO.MemoryStream; " +
  "$stdin.CopyTo($ms); " +
  "$sealed = [Security.Cryptography.ProtectedData]::Protect($ms.ToArray(), $null, " +
  "[Security.Cryptography.DataProtectionScope]::CurrentUser); " +
  "$out = [Console]::OpenStandardOutput(); " +
  "$out.Write($sealed, 0, $sealed.Length); " +
  "} catch { [Console]::Error.WriteLine($_.Exception.Message); exit 1 }";

const UNPROTECT_SCRIPT = PROTECT_SCRIPT.replace("::Protect(", "::Unprotect(");

/** Set once a spawn-level failure is observed; retries in-process are then
 *  pointless (PowerShell will not start working mid-session). */
let _hardUnavailable = false;

/**
 * @param {"protect" | "unprotect"} mode
 * @param {Buffer} payload raw bytes in (DEK bytes / DPAPI blob)
 * @returns {{ ok: true, output: Buffer } | { ok: false, error: string, hardUnavailable: boolean }}
 */
function runProtectedData(mode, payload) {
  const result = spawnSync(
    "powershell.exe",
    ["-NoProfile", "-NonInteractive", "-Command", mode === "protect" ? PROTECT_SCRIPT : UNPROTECT_SCRIPT],
    { input: payload, timeout: POWERSHELL_TIMEOUT_MS, windowsHide: true, encoding: "buffer" },
  );
  if (result.error) {
    _hardUnavailable = true;
    return { ok: false, hardUnavailable: true, error: `powershell spawn failed: ${result.error.message ?? result.error}` };
  }
  if (result.status !== 0) {
    const detail = (result.stderr ?? Buffer.alloc(0)).toString("utf8").trim()
      || `exit code ${result.status ?? "null"} (signal ${result.signal ?? "none"})`;
    // A killed/never-started process means the tool cannot be relied on; a
    // clean exit 1 is DPAPI refusing THIS payload (wrong user, corrupted blob)
    // — per-payload, never cached.
    const hardUnavailable = result.status === null;
    if (hardUnavailable) _hardUnavailable = true;
    return { ok: false, hardUnavailable, error: detail };
  }
  if (!result.stdout || result.stdout.length === 0) {
    return { ok: false, hardUnavailable: false, error: "PowerShell produced no output" };
  }
  return { ok: true, output: result.stdout };
}

/**
 * False once unsupported or a spawn-level failure was observed. Purely
 * advisory: callers may still attempt an operation and get a per-payload error.
 * @returns {boolean}
 */
export function isDpapiWrapUsable() {
  return process.platform === "win32" && !_hardUnavailable;
}

/**
 * Seal bytes under the current Windows user.
 * @param {Buffer} plain raw bytes to seal
 * @returns {Buffer | null} DPAPI blob, or null on failure.
 */
export function protectBytes(plain) {
  if (!isDpapiWrapUsable() || !Buffer.isBuffer(plain) || plain.length === 0) return null;
  const run = runProtectedData("protect", plain);
  return run.ok ? run.output : null;
}

/**
 * Unseal a blob produced by protectBytes. Shape-compatible with
 * safe-storage.mjs `decryptStringDetailed` so secret-vault treats both wraps
 * uniformly; `backend` names the wrap for diagnostics.
 *
 * Never includes key material: `error` is an exception message, not a value.
 *
 * @param {Buffer} blob DPAPI blob bytes
 * @returns {{ plaintext: Buffer | null, available: boolean, error: string | null, backend: string }}
 */
export function unprotectBytes(blob) {
  const available = isDpapiWrapUsable();
  if (!Buffer.isBuffer(blob) || blob.length === 0) {
    return { plaintext: null, available, error: "not a DPAPI blob", backend: "dpapi" };
  }
  if (!available) {
    return { plaintext: null, available, error: "DPAPI wrap marked unusable in this process", backend: "dpapi" };
  }
  const run = runProtectedData("unprotect", blob);
  if (run.ok === false) {
    return { plaintext: null, available: isDpapiWrapUsable(), error: run.error, backend: "dpapi" };
  }
  return { plaintext: run.output, available: true, error: null, backend: "dpapi" };
}

/** Test seam: clear the cached spawn-level failure. */
export function _resetDpapiWrapStateForTests() {
  _hardUnavailable = false;
}

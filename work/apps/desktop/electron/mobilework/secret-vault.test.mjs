// Unit tests for secret-vault.mjs (SM4 + HMAC-SM3 at-rest encryption).
// Uses a temp config dir + an injected DEK adapter so no real keychain / no
// sm-crypto keychain wrapping is needed. Run: `node --test secret-vault.test.mjs`
// (once sm-crypto is installed in the workspace).

import { afterEach, beforeEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import {
  encryptSecret,
  encryptWithKey,
  decryptSecret,
  isEncrypted,
  isVaultReady,
  isVaultTransientlyUnavailable,
  retryVaultUnwrap,
  vaultMode,
  vaultUnavailableReason,
  warmupVaultKey,
  logVaultStatus,
  setVaultKeyAdapter,
  _resetVaultKeyAdapter,
  _setSafeStorageForTests,
  _resetSafeStorageForTests,
  _setDpapiForTests,
  _resetDpapiForTests,
  _setVaultPlatformForTests,
  _resetVaultPlatformForTests,
  _setUnwrapRetryDelaysForTests,
  _setConfigDir,
  _resetConfigDir,
  VAULT_MODE,
  VAULT_UNAVAILABLE_REASON,
} from "./secret-vault.mjs";

// Deterministic 16-byte DEK for tests.
const FAKE_DEK = Buffer.from("0123456789abcdef0123456789abcdef", "hex");

let tempDir = "";

beforeEach(async () => {
  // 默认替身模拟 libsecret；必须显式选择 Linux，不能依赖测试宿主的平台。
  // Windows 专属用例在自己的 beforeEach 中覆盖。
  _setVaultPlatformForTests("linux");
  tempDir = await mkdtemp(path.join(os.tmpdir(), "mw-vault-test-"));
  _setConfigDir(tempDir);
  // DPAPI defaults to Electron-main-on-Windows only; tests must stay hermetic
  // (no real PowerShell), so every test starts with the seam off and opts in.
  _setDpapiForTests(null);
  setVaultKeyAdapter({ getDek: () => FAKE_DEK });
});

afterEach(async () => {
  _resetVaultKeyAdapter();
  _resetDpapiForTests();
  _resetVaultPlatformForTests();
  _resetConfigDir();
  _setUnwrapRetryDelaysForTests(undefined);
  if (tempDir && existsSync(tempDir)) await rm(tempDir, { recursive: true, force: true });
});

describe("secret-vault: round-trip", () => {
  it("encrypts then decrypts back to the original", () => {
    for (const s of ["sk-abc123", "很长的中文密钥🔐", "a".repeat(4096), "Bearer x.y.z"]) {
      const enc = encryptSecret(s);
      assert.ok(enc.startsWith("mw-sm4:"), "ciphertext is marked");
      assert.notEqual(enc, s);
      assert.equal(decryptSecret(enc), s);
    }
  });

  it("empty / non-string passes through unchanged", () => {
    assert.equal(encryptSecret(""), "");
    assert.equal(decryptSecret(""), "");
  });

  it("is idempotent — re-encrypting ciphertext is a no-op", () => {
    const once = encryptSecret("token");
    assert.equal(encryptSecret(once), once);
  });

  it("legacy plaintext passes through decryptSecret unchanged", () => {
    assert.equal(decryptSecret("sk-legacy-plaintext"), "sk-legacy-plaintext");
    assert.equal(isEncrypted("sk-legacy-plaintext"), false);
  });

  it("randomizes IV — same plaintext yields different ciphertext", () => {
    assert.notEqual(encryptSecret("dup"), encryptSecret("dup"));
  });
});

describe("secret-vault: integrity (HMAC-SM3)", () => {
  it("rejects a tampered ciphertext (returns empty)", () => {
    const enc = encryptSecret("secret");
    const raw = JSON.parse(Buffer.from(enc.slice("mw-sm4:".length), "base64").toString("utf8"));
    raw.ct = raw.ct.slice(0, -2) + (raw.ct.endsWith("00") ? "11" : "00");
    const tampered = "mw-sm4:" + Buffer.from(JSON.stringify(raw), "utf8").toString("base64");
    assert.equal(decryptSecret(tampered), "");
  });

  it("rejects a stripped MAC", () => {
    const enc = encryptSecret("secret");
    const raw = JSON.parse(Buffer.from(enc.slice("mw-sm4:".length), "base64").toString("utf8"));
    raw.mac = "00".repeat(32);
    const bad = "mw-sm4:" + Buffer.from(JSON.stringify(raw), "utf8").toString("base64");
    assert.equal(decryptSecret(bad), "");
  });
});

describe("secret-vault: key file management", () => {
  it("reports ENCRYPTED mode with an injected adapter", () => {
    assert.equal(isVaultReady(), true);
    assert.equal(vaultMode(), VAULT_MODE.ENCRYPTED);
  });
});

// The following exercise the real getDek() (no DEK adapter). safeStorage is
// stubbed via _setSafeStorageForTests since there is no Electron under node:test.
describe("secret-vault: real getDek() paths", () => {
  const keyFile = () => path.join(tempDir, "vault-key-sm4");

  beforeEach(() => {
    _resetVaultKeyAdapter(); // drop the fake DEK; exercise getDek() for real
    _setConfigDir(tempDir);
  });
  afterEach(() => {
    _resetSafeStorageForTests();
  });

  it("Linux basic_text、unknown 或锁定时不创建明文主密钥", () => {
    for (const testCase of [
      { available: true, backend: "basic_text", reason: VAULT_UNAVAILABLE_REASON.NO_KEYCHAIN },
      { available: true, backend: "unknown", reason: VAULT_UNAVAILABLE_REASON.UNKNOWN },
      { available: false, backend: "gnome_libsecret", reason: VAULT_UNAVAILABLE_REASON.KEYCHAIN_LOCKED },
      { available: false, backend: null, reason: VAULT_UNAVAILABLE_REASON.UNKNOWN },
    ]) {
      let wrapCalls = 0;
      _setSafeStorageForTests({
        isAvailable: () => testCase.available,
        selectedBackend: () => testCase.backend,
        wrap: () => { wrapCalls += 1; return null; },
        unwrap: () => null,
      });
      assert.equal(isVaultReady(), false);
      assert.equal(vaultMode(), VAULT_MODE.UNAVAILABLE);
      assert.equal(vaultUnavailableReason(), testCase.reason);
      assert.equal(existsSync(keyFile()), false);
      assert.equal(wrapCalls, 0);
    }
  });

  it("safeStorage available → key file holds an mw1:-wrapped DEK, ENCRYPTED mode", () => {
    // Fake safeStorage: reversible base64 with an mw1: marker.
    _setSafeStorageForTests({
      isAvailable: () => true,
      wrap: (s) => "mw1:" + Buffer.from(s, "utf8").toString("base64"),
      unwrap: (s) => (s.startsWith("mw1:") ? Buffer.from(s.slice(4), "base64").toString("utf8") : null),
    });
    const enc = encryptSecret("k2");
    assert.equal(vaultMode(), VAULT_MODE.ENCRYPTED);
    const raw = readFileSync(keyFile(), "utf8").trim();
    assert.ok(raw.startsWith("mw1:"), "DEK is safeStorage-wrapped on disk");
    // A fresh module state re-reads the wrapped key and still decrypts.
    _resetSafeStorageForTests();
    _setSafeStorageForTests({
      isAvailable: () => true,
      wrap: (s) => "mw1:" + Buffer.from(s, "utf8").toString("base64"),
      unwrap: (s) => (s.startsWith("mw1:") ? Buffer.from(s.slice(4), "base64").toString("utf8") : null),
    });
    assert.equal(decryptSecret(enc), "k2");
  });

  it("Linux 历史明文 DEK 在真实密钥环可用时以同一把密钥包裹并保留备份", () => {
    const original = `${FAKE_DEK.toString("base64")}\n`;
    const legacyCiphertext = encryptWithKey("legacy-secret", FAKE_DEK);
    writeFileSync(keyFile(), original);
    const reversible = () => ({
      isAvailable: () => true,
      wrap: (s) => "mw1:" + Buffer.from(s, "utf8").toString("base64"),
      unwrap: (s) => (s.startsWith("mw1:") ? Buffer.from(s.slice(4), "base64").toString("utf8") : null),
    });
    _setSafeStorageForTests(reversible());

    assert.equal(vaultMode(), VAULT_MODE.ENCRYPTED);
    assert.ok(readFileSync(keyFile(), "utf8").startsWith("mw1:"));
    const backup = `${keyFile()}.plaintext-backup`;
    assert.equal(readFileSync(backup, "utf8"), original);
    if (process.platform !== "win32") {
      assert.equal(statSync(keyFile()).mode & 0o777, 0o600);
      assert.equal(statSync(backup).mode & 0o777, 0o600);
    }
    _setSafeStorageForTests(reversible());
    assert.equal(decryptSecret(legacyCiphertext), "legacy-secret");
  });

  it("Linux 历史明文 DEK 在密钥环锁定时保留原文件并阻断", () => {
    const original = `${FAKE_DEK.toString("base64")}\n`;
    writeFileSync(keyFile(), original);
    _setSafeStorageForTests({ isAvailable: () => false, wrap: () => null, unwrap: () => null });

    assert.equal(isVaultReady(), false);
    assert.equal(vaultUnavailableReason(), VAULT_UNAVAILABLE_REASON.KEYCHAIN_LOCKED);
    assert.equal(readFileSync(keyFile(), "utf8"), original);
    assert.equal(existsSync(`${keyFile()}.plaintext-backup`), false);
    assert.throws(() => encryptSecret("blocked"), /DEK unavailable/);
  });

  it("Linux 历史明文 DEK 包裹失败时不覆盖原文件", () => {
    const original = `${FAKE_DEK.toString("base64")}\n`;
    writeFileSync(keyFile(), original);
    _setSafeStorageForTests({ isAvailable: () => true, wrap: () => null, unwrap: () => null });

    assert.equal(isVaultReady(), false);
    assert.equal(vaultUnavailableReason(), VAULT_UNAVAILABLE_REASON.PERSIST_FAILED);
    assert.equal(readFileSync(keyFile(), "utf8"), original);
    assert.equal(existsSync(`${keyFile()}.plaintext-backup`), false);
  });

  it("Linux 历史明文 DEK 备份不一致时拒绝迁移", () => {
    const original = `${FAKE_DEK.toString("base64")}\n`;
    const backup = `${keyFile()}.plaintext-backup`;
    writeFileSync(keyFile(), original);
    writeFileSync(backup, "different-backup\n");
    _setSafeStorageForTests({
      isAvailable: () => true,
      wrap: (s) => "mw1:" + Buffer.from(s, "utf8").toString("base64"),
      unwrap: () => null,
    });

    assert.equal(isVaultReady(), false);
    assert.equal(vaultUnavailableReason(), VAULT_UNAVAILABLE_REASON.PERSIST_FAILED);
    assert.equal(readFileSync(keyFile(), "utf8"), original);
    assert.equal(readFileSync(backup, "utf8"), "different-backup\n");
  });

  it("wrapped key file that safeStorage can't unwrap → UNAVAILABLE once the retry budget is spent, fails closed", () => {
    writeFileSync(keyFile(), "mw1:garbage-from-another-machine\n");
    _setUnwrapRetryDelaysForTests([]); // single attempt → permanent, no waiting
    _setSafeStorageForTests({ isAvailable: () => true, wrap: () => null, unwrap: () => null });
    assert.equal(isVaultReady(), false);
    assert.equal(vaultMode(), VAULT_MODE.UNAVAILABLE);
    assert.equal(isVaultTransientlyUnavailable(), false);
    assert.throws(() => encryptSecret("k4"), /DEK unavailable/);
    // Fail closed: the unreadable key file is never re-generated.
    assert.equal(readFileSync(keyFile(), "utf8").trim(), "mw1:garbage-from-another-machine");
  });

  it("retries a transient unwrap failure and caches the DEK once it succeeds", () => {
    writeFileSync(keyFile(), "mw1:locked-at-boot\n");
    _setUnwrapRetryDelaysForTests([0, 0]); // retry immediately; budget = 3 attempts
    let attempts = 0;
    _setSafeStorageForTests({
      isAvailable: () => true,
      wrap: (s) => "mw1:" + Buffer.from(s, "utf8").toString("base64"),
      unwrap: () => {
        attempts += 1;
        return attempts === 1 ? null : FAKE_DEK.toString("base64");
      },
    });

    // First read fails (OSCrypt/keychain not ready yet) → not ready, still
    // retryable, and the persisted key file must be left alone.
    assert.equal(vaultMode(), VAULT_MODE.UNAVAILABLE);
    assert.equal(isVaultTransientlyUnavailable(), true);
    assert.equal(readFileSync(keyFile(), "utf8").trim(), "mw1:locked-at-boot");

    // Second read retries and recovers the same DEK → ENCRYPTED.
    assert.equal(vaultMode(), VAULT_MODE.ENCRYPTED);
    assert.equal(isVaultTransientlyUnavailable(), false);
    assert.equal(decryptSecret(encryptSecret("k5")), "k5");
  });

  it("throttled retries don't burn the budget or spam unwrap attempts", () => {
    writeFileSync(keyFile(), "mw1:still-locked\n");
    _setUnwrapRetryDelaysForTests([60_000]); // one retry, far in the future
    let attempts = 0;
    _setSafeStorageForTests({
      isAvailable: () => true,
      wrap: () => null,
      unwrap: () => {
        attempts += 1;
        return null;
      },
    });

    assert.equal(vaultMode(), VAULT_MODE.UNAVAILABLE);
    assert.equal(isVaultTransientlyUnavailable(), true);
    // A second read inside the backoff window reports UNAVAILABLE without a new
    // unwrap attempt, and the vault stays retryable.
    assert.equal(vaultMode(), VAULT_MODE.UNAVAILABLE);
    assert.equal(attempts, 1);
    assert.equal(isVaultTransientlyUnavailable(), true);
  });

  it("warmupVaultKey retries the persisted wrapped DEK at boot", async () => {
    writeFileSync(keyFile(), "mw1:locked-at-boot\n");
    _setUnwrapRetryDelaysForTests([0, 0]);
    let attempts = 0;
    _setSafeStorageForTests({
      isAvailable: () => true,
      wrap: (s) => "mw1:" + Buffer.from(s, "utf8").toString("base64"),
      unwrap: () => {
        attempts += 1;
        return attempts < 3 ? null : FAKE_DEK.toString("base64");
      },
    });
    const logger = { log: () => {}, warn: () => {} };
    assert.equal(await warmupVaultKey({ delaysMs: [0, 0], logger }), VAULT_MODE.ENCRYPTED);
    assert.equal(attempts, 3);
  });
});

describe("secret-vault: unavailable reason + user-initiated retry", () => {
  const keyFile = () => path.join(tempDir, "vault-key-sm4");

  /** safeStorage double: a real keychain backend whose key is / is not there. */
  function keychainDouble({ available, backend, plaintext = null, error = null }) {
    return {
      isAvailable: () => available,
      selectedBackend: () => backend,
      wrap: () => null,
      unwrap: () => plaintext,
      unwrapDetailed: () => ({ plaintext, available, error, backend }),
    };
  }

  beforeEach(() => {
    _resetVaultKeyAdapter(); // drop the fake DEK; exercise getDek() for real
    _setConfigDir(tempDir);
  });
  afterEach(() => {
    _resetSafeStorageForTests();
  });

  it("real keychain backend + no available key → keychain-locked (user can unlock)", () => {
    writeFileSync(keyFile(), "mw1:sealed-by-the-keyring\n");
    _setUnwrapRetryDelaysForTests([]); // single attempt → permanent for the process
    _setSafeStorageForTests(
      keychainDouble({ available: false, backend: "gnome_libsecret", error: "decryption failed" }),
    );

    assert.equal(isVaultReady(), false);
    assert.equal(vaultUnavailableReason(), VAULT_UNAVAILABLE_REASON.KEYCHAIN_LOCKED);
    // Fail closed: a locked keyring never re-generates the DEK.
    assert.equal(readFileSync(keyFile(), "utf8").trim(), "mw1:sealed-by-the-keyring");
  });

  it("usable keychain that still can't unwrap the blob → keychain-mismatch", () => {
    writeFileSync(keyFile(), "mw1:from-another-machine\n");
    _setUnwrapRetryDelaysForTests([]);
    _setSafeStorageForTests(
      keychainDouble({ available: true, backend: "gnome_libsecret", error: "decryption failed" }),
    );

    assert.equal(isVaultReady(), false);
    assert.equal(vaultUnavailableReason(), VAULT_UNAVAILABLE_REASON.KEYCHAIN_MISMATCH);
  });

  it("no keychain backend at all (basic_text) → no-keychain, the legacy 'unsupported' case", () => {
    writeFileSync(keyFile(), "mw1:hardcoded-key-blob\n");
    _setUnwrapRetryDelaysForTests([]);
    _setSafeStorageForTests(
      keychainDouble({ available: false, backend: "basic_text", error: "decryption failed" }),
    );

    assert.equal(isVaultReady(), false);
    assert.equal(vaultUnavailableReason(), VAULT_UNAVAILABLE_REASON.NO_KEYCHAIN);
  });

  // Electron names the Linux backend only; Windows DPAPI / macOS Keychain give
  // no such fact, so those platforms must NOT claim a cause they cannot observe.
  for (const { platform, backend } of [
    { platform: "win32 (DPAPI)", backend: null },
    { platform: "darwin (Keychain)", backend: null },
    { platform: "linux before app ready", backend: "unknown" },
  ]) {
    it(`${platform} (no backend fact) → unknown, keeps the generic copy`, () => {
      writeFileSync(keyFile(), "mw1:sealed-elsewhere\n");
      _setUnwrapRetryDelaysForTests([]);
      _setSafeStorageForTests(
        keychainDouble({ available: true, backend, error: "decryption failed" }),
      );

      assert.equal(isVaultReady(), false);
      assert.equal(vaultUnavailableReason(), VAULT_UNAVAILABLE_REASON.UNKNOWN);
      // Fail closed everywhere: no DEK re-generation outside the deletion path.
      assert.equal(readFileSync(keyFile(), "utf8").trim(), "mw1:sealed-elsewhere");
    });
  }

  it("retryVaultUnwrap drops the latched failure and picks the key up once unlocked", () => {
    writeFileSync(keyFile(), "mw1:sealed-by-the-keyring\n");
    _setUnwrapRetryDelaysForTests([]); // budget spent on the first attempt
    let unlocked = false;
    _setSafeStorageForTests({
      isAvailable: () => unlocked,
      wrap: () => null,
      unwrap: () => (unlocked ? FAKE_DEK.toString("base64") : null),
      unwrapDetailed: () => ({
        plaintext: unlocked ? FAKE_DEK.toString("base64") : null,
        available: unlocked,
        error: null,
        backend: "gnome_libsecret",
      }),
    });

    // Locked: the process is pinned to UNAVAILABLE (budget spent) …
    assert.equal(isVaultReady(), false);
    assert.equal(vaultUnavailableReason(), VAULT_UNAVAILABLE_REASON.KEYCHAIN_LOCKED);

    // … the user unlocks the keychain and retries login, without restarting.
    unlocked = true;
    assert.equal(retryVaultUnwrap(), VAULT_MODE.ENCRYPTED);
    assert.equal(isVaultReady(), true);
    assert.equal(vaultUnavailableReason(), null);
    assert.equal(decryptSecret(encryptSecret("k6")), "k6");
  });

  it("retryVaultUnwrap 在密钥环仍锁定时不会借删除旧文件生成明文 DEK", async () => {
    writeFileSync(keyFile(), "mw1:unreadable\n");
    _setUnwrapRetryDelaysForTests([]);
    _setSafeStorageForTests(
      keychainDouble({ available: false, backend: "gnome_libsecret", error: "decryption failed" }),
    );
    assert.equal(isVaultReady(), false);

    await rm(keyFile(), { force: true });
    assert.equal(retryVaultUnwrap(), VAULT_MODE.UNAVAILABLE);
    assert.equal(vaultUnavailableReason(), VAULT_UNAVAILABLE_REASON.KEYCHAIN_LOCKED);
    assert.equal(existsSync(keyFile()), false);
    assert.throws(() => encryptSecret("k7"), /DEK unavailable/);
  });

  it("retryVaultUnwrap leaves a usable vault (and its key file) untouched", () => {
    writeFileSync(keyFile(), "mw1:sealed-by-the-keyring\n");
    _setSafeStorageForTests({
      isAvailable: () => true,
      wrap: () => null,
      unwrap: () => FAKE_DEK.toString("base64"),
      unwrapDetailed: () => ({
        plaintext: FAKE_DEK.toString("base64"),
        available: true,
        error: null,
        backend: "gnome_libsecret",
      }),
    });

    assert.equal(vaultMode(), VAULT_MODE.ENCRYPTED);
    assert.equal(retryVaultUnwrap(), VAULT_MODE.ENCRYPTED);
    assert.equal(readFileSync(keyFile(), "utf8").trim(), "mw1:sealed-by-the-keyring");
  });
});

// The mwd1: DPAPI wrap exists so the DEK — which lives in the flavor-SHARED
// persistent root — unseals in every app flavor (packaged / dev). Electron 35
// safeStorage on Windows is Chromium OSCrypt keyed by <userData>/Local State,
// so an mw1:-only file is flavor-locked; regression tests for that failure.
describe("secret-vault: Windows DPAPI wrap (mwd1:, cross-flavor)", () => {
  const keyFile = () => path.join(tempDir, "vault-key-sm4");
  const b64 = (s) => Buffer.from(s, "utf8").toString("base64");

  /** Reversible mwd1: fake (base64 instead of a real DPAPI blob). */
  function dpapiFake() {
    return {
      wrap: (b64Payload) => "mwd1:" + b64(b64Payload),
      unwrapDetailed: (line) =>
        line.startsWith("mwd1:")
          ? { plaintext: Buffer.from(line.slice(5), "base64").toString("utf8"), available: true, error: null, backend: "dpapi" }
          : { plaintext: null, available: true, error: `not a mwd1: value`, backend: "dpapi" },
    };
  }

  /** safeStorage fake standing in for one flavor's OSCrypt key. */
  function ssFake() {
    return {
      isAvailable: () => true,
      wrap: (s) => "mw1:" + b64(s),
      unwrap: (s) => (s.startsWith("mw1:") ? Buffer.from(s.slice(4), "base64").toString("utf8") : null),
    };
  }

  beforeEach(() => {
    _resetVaultKeyAdapter(); // exercise getDek() for real
    _setVaultPlatformForTests("win32");
    _setConfigDir(tempDir);
  });
  afterEach(() => {
    _resetSafeStorageForTests();
    _resetVaultPlatformForTests();
  });

  it("generation writes BOTH wraps with the mw1: line first (older builds read a single line)", () => {
    _setSafeStorageForTests(ssFake());
    _setDpapiForTests(dpapiFake());
    const enc = encryptSecret("k-d1");
    assert.equal(vaultMode(), VAULT_MODE.ENCRYPTED);
    const lines = readFileSync(keyFile(), "utf8").trim().split("\n");
    assert.equal(lines.length, 2);
    assert.ok(lines[0].startsWith("mw1:"), "first line must stay the safeStorage wrap");
    assert.ok(lines[1].startsWith("mwd1:"), "second line is the DPAPI wrap");
    // Fresh resolution re-reads the file and prefers the DPAPI line.
    _setDpapiForTests(dpapiFake());
    assert.equal(decryptSecret(enc), "k-d1");
  });

  it("the same two-line file unseals in a second flavor whose safeStorage key differs (the fixed bug)", () => {
    // Flavor A (packaged) generates the key file.
    _setSafeStorageForTests(ssFake());
    _setDpapiForTests(dpapiFake());
    const enc = encryptSecret("k-x");
    // Flavor B (dev): different userData → different OSCrypt key → safeStorage
    // decryption fails exactly like on the reported machine, while DPAPI (same
    // Windows user) still unseals the mwd1: line.
    _setDpapiForTests(dpapiFake()); // fresh resolution in "flavor B"
    _setSafeStorageForTests({
      isAvailable: () => true,
      wrap: () => null,
      unwrap: () => null,
      unwrapDetailed: () => ({
        plaintext: null,
        available: true,
        error: "Error while decrypting the ciphertext provided to safeStorage.decryptString.",
        backend: null,
      }),
    });
    assert.equal(decryptSecret(enc), "k-x");
  });

  it("an mw1:-only key file gains an mwd1: line after a successful read (rotation)", () => {
    _setSafeStorageForTests(ssFake());
    _setDpapiForTests(dpapiFake());
    writeFileSync(keyFile(), `mw1:${b64(FAKE_DEK.toString("base64"))}\n`);
    assert.equal(vaultMode(), VAULT_MODE.ENCRYPTED);
    const lines = readFileSync(keyFile(), "utf8").trim().split("\n");
    assert.equal(lines.length, 2);
    assert.ok(lines[0].startsWith("mw1:"), "the legacy line is preserved first");
    assert.ok(lines[1].startsWith("mwd1:"));
    const sealed = Buffer.from(lines[1].slice("mwd1:".length), "base64").toString("utf8");
    assert.equal(sealed, FAKE_DEK.toString("base64"), "the same DEK is wrapped for DPAPI");
  });

  it("an undecryptable mwd1: line falls back to the mw1: line within the same resolution", () => {
    _setSafeStorageForTests(ssFake());
    _setDpapiForTests({
      wrap: () => null,
      unwrapDetailed: () => ({ plaintext: null, available: true, error: "blob sealed by another user", backend: "dpapi" }),
    });
    writeFileSync(keyFile(), `mw1:${b64(FAKE_DEK.toString("base64"))}\nmwd1:corrupted-or-foreign\n`);
    // 使用生产默认间隔；零延迟会掩盖 DPAPI 失败抢占 safeStorage 尝试的回归。
    assert.equal(vaultMode(), VAULT_MODE.ENCRYPTED);
    assert.equal(decryptSecret(encryptSecret("k-fb")), "k-fb");
  });

  it("an mwd1:-only file DPAPI cannot unwrap fails closed and is never regenerated", () => {
    _setDpapiForTests({
      wrap: () => null,
      unwrapDetailed: () => ({ plaintext: null, available: true, error: "wrong Windows user", backend: "dpapi" }),
    });
    _setUnwrapRetryDelaysForTests([]); // single attempt → permanent
    writeFileSync(keyFile(), "mwd1:sealed-by-someone-else\n");
    assert.equal(isVaultReady(), false);
    assert.equal(vaultMode(), VAULT_MODE.UNAVAILABLE);
    assert.equal(vaultUnavailableReason(), VAULT_UNAVAILABLE_REASON.KEYCHAIN_MISMATCH);
    assert.equal(readFileSync(keyFile(), "utf8").trim(), "mwd1:sealed-by-someone-else");
  });

  it("DPAPI unavailable → generation degrades to the legacy mw1:-only file", () => {
    _setSafeStorageForTests(ssFake());
    _setDpapiForTests(null);
    encryptSecret("k-nodpapi");
    const lines = readFileSync(keyFile(), "utf8").trim().split("\n");
    assert.equal(lines.length, 1);
    assert.ok(lines[0].startsWith("mw1:"));
    assert.equal(vaultMode(), VAULT_MODE.ENCRYPTED);
  });

  for (const available of [true, false]) {
    it(`safeStorage 无法生成包裹时不创建 DPAPI-only 文件（available=${available}）`, () => {
      _setSafeStorageForTests({ isAvailable: () => available, wrap: () => null, unwrap: () => null });
      _setDpapiForTests(dpapiFake());
      assert.equal(isVaultReady(), false);
      assert.equal(existsSync(keyFile()), false);
    });
  }

  it("两个包裹均失败时每轮都尝试二者，预算耗尽后不再重试或改写密钥", () => {
    let ssAttempts = 0;
    let dpapiAttempts = 0;
    const original = "mw1:unreadable\nmwd1:unreadable\n";
    writeFileSync(keyFile(), original);
    _setSafeStorageForTests({
      isAvailable: () => true, wrap: () => null,
      unwrap: () => { ssAttempts += 1; return null; },
    });
    _setDpapiForTests({
      wrap: () => null,
      unwrapDetailed: () => {
        dpapiAttempts += 1;
        return { plaintext: null, available: true, error: "fixture", backend: "dpapi" };
      },
    });
    _setUnwrapRetryDelaysForTests([0]);
    for (let call = 0; call < 4; call += 1) assert.equal(isVaultReady(), false);
    assert.equal(ssAttempts, 2);
    assert.equal(dpapiAttempts, 2);
    assert.equal(isVaultTransientlyUnavailable(), false);
    assert.equal(readFileSync(keyFile(), "utf8"), original);
  });

  it("已有损坏密钥不会被新生成的主密钥覆盖", () => {
    writeFileSync(keyFile(), "invalid-key-file\n");
    _setSafeStorageForTests(ssFake());
    _setDpapiForTests(dpapiFake());
    assert.equal(isVaultReady(), false);
    assert.equal(readFileSync(keyFile(), "utf8"), "invalid-key-file\n");
  });

  it("包裹解出的数据不足 16 字节时拒绝使用且保留原文件", () => {
    const original = `mw1:${b64(Buffer.alloc(15).toString("base64"))}\n`;
    writeFileSync(keyFile(), original);
    _setSafeStorageForTests(ssFake());
    _setDpapiForTests(null);
    _setUnwrapRetryDelaysForTests([]);
    assert.equal(isVaultReady(), false);
    assert.equal(readFileSync(keyFile(), "utf8"), original);
  });
});

describe("secret-vault: logVaultStatus (boot diagnostics)", () => {
  function capture() {
    const logs = [];
    const warns = [];
    return { logger: { log: (m) => logs.push(m), warn: (m) => warns.push(m) }, logs, warns };
  }

  it("logs (not warns) when encryption is keychain-backed", () => {
    setVaultKeyAdapter({ getDek: () => Buffer.from("0".repeat(32), "hex") }); // ENCRYPTED
    const c = capture();
    assert.equal(logVaultStatus(c.logger), VAULT_MODE.ENCRYPTED);
    assert.equal(c.logs.length, 1);
    assert.equal(c.warns.length, 0);
    _resetVaultKeyAdapter();
  });

  it("warns when the Linux keychain is unavailable instead of claiming plaintext protection", () => {
    _resetVaultKeyAdapter();
    _setConfigDir(tempDir);
    _setSafeStorageForTests({ isAvailable: () => false, wrap: () => null, unwrap: () => null });
    const c = capture();
    assert.equal(logVaultStatus(c.logger), VAULT_MODE.UNAVAILABLE);
    assert.equal(c.warns.length, 1);
    _resetSafeStorageForTests();
  });
});

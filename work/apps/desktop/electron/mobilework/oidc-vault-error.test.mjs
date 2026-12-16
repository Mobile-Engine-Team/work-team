// Unit tests for the OIDC login-failure payload mapping (oidc.mjs).
// Focus: a secret-vault refusal caused by a LOCKED OS keychain must keep its own
// error identity all the way to the renderer instead of collapsing into the
// generic authOidcLogin fallback. Run: `node --test oidc-vault-error.test.mjs`.

import { describe, it } from "node:test";
import assert from "node:assert/strict";

import { OIDC_ERROR_ID, oidcFailureFromError } from "./oidc.mjs";

/** The error store.mjs throws when the vault refuses to persist the login. */
function vaultRefusal(vaultReason) {
  return Object.assign(
    new Error(
      vaultReason === "keychain-locked"
        ? "secret-vault: the OS keychain is locked, so the persisted DEK cannot be read"
        : "当前环境不支持安全保存登录态",
    ),
    { vaultReason },
  );
}

describe("oidc: login failure payload", () => {
  it("maps a locked keychain to its own error id and keeps the raw message for diagnostics", () => {
    assert.deepEqual(oidcFailureFromError(vaultRefusal("keychain-locked")), {
      ok: false,
      errorId: OIDC_ERROR_ID.vaultKeychainLocked,
      error: "secret-vault: the OS keychain is locked, so the persisted DEK cannot be read",
    });
  });

  it("keeps an error that already carries its own errorId", () => {
    const error = Object.assign(new Error("timeout"), { errorId: OIDC_ERROR_ID.timeout });
    assert.equal(oidcFailureFromError(error).errorId, OIDC_ERROR_ID.timeout);
  });

  it("maps a missing OS keychain to its own error id (Linux without a real keyring)", () => {
    assert.deepEqual(oidcFailureFromError(vaultRefusal("no-keychain")), {
      ok: false,
      errorId: OIDC_ERROR_ID.vaultNoKeychain,
      error: "当前环境不支持安全保存登录态",
    });
  });

  it("falls back to the generic identity for the other vault causes and bare errors", () => {
    for (const vaultReason of ["keychain-mismatch", "persist-failed", "unknown"]) {
      const failure = oidcFailureFromError(vaultRefusal(vaultReason));
      assert.equal(failure.errorId, OIDC_ERROR_ID.fallback);
      assert.equal(failure.error, "当前环境不支持安全保存登录态");
    }
    assert.deepEqual(oidcFailureFromError(new Error("boom")), {
      ok: false,
      errorId: OIDC_ERROR_ID.fallback,
      error: "boom",
    });
  });

  it("uses the caller's message when the error carries none", () => {
    assert.equal(oidcFailureFromError({}, "OIDC 回调处理异常").error, "OIDC 回调处理异常");
  });
});

import { describe, it } from "node:test";
import assert from "node:assert/strict";

import { hasOsKeychainProtection, isOsKeychainBackend } from "./safe-storage.mjs";

describe("safe-storage OS keychain protection", () => {
  it("接受 libsecret 与 KWallet 后端", () => {
    for (const backend of ["gnome_libsecret", "kwallet", "kwallet5", "kwallet6"]) {
      assert.equal(isOsKeychainBackend(backend), true);
      assert.equal(hasOsKeychainProtection({ platform: "linux", available: true, backend }), true);
    }
  });

  it("Linux basic_text、未知后端和不可用密钥环不算真实保护", () => {
    for (const backend of ["basic_text", "unknown", null, "other"]) {
      assert.equal(hasOsKeychainProtection({ platform: "linux", available: true, backend }), false);
    }
    assert.equal(
      hasOsKeychainProtection({ platform: "linux", available: false, backend: "gnome_libsecret" }),
      false,
    );
  });

  it("非 Linux 保持现有 safeStorage 可用性语义，不要求 Linux 后端名", () => {
    assert.equal(hasOsKeychainProtection({ platform: "win32", available: true, backend: null }), true);
    assert.equal(hasOsKeychainProtection({ platform: "darwin", available: true, backend: null }), true);
    assert.equal(hasOsKeychainProtection({ platform: "darwin", available: false, backend: null }), false);
  });
});

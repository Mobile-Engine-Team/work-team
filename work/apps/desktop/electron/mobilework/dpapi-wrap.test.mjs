import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { test } from "node:test";
import { protectBytes, unprotectBytes, isDpapiWrapUsable, _resetDpapiWrapStateForTests } from "./dpapi-wrap.mjs";

test("Windows 当前用户的 DPAPI 二进制往返和损坏载荷分类", { skip: process.platform !== "win32" }, () => {
  _resetDpapiWrapStateForTests();
  const plain = randomBytes(16);
  const sealed = protectBytes(plain);
  assert.ok(sealed, "系统 PowerShell 必须能生成 DPAPI 包裹");
  const opened = unprotectBytes(sealed);
  assert.deepEqual(opened.plaintext, plain, opened.error);
  const invalid = unprotectBytes(Buffer.from("invalid DPAPI fixture"));
  assert.equal(invalid.plaintext, null);
  assert.equal(invalid.available, true);
  assert.equal(isDpapiWrapUsable(), true);
});

test("空载荷不会触发系统加密或被当作已解包", () => {
  assert.equal(protectBytes(Buffer.alloc(0)), null);
  assert.equal(unprotectBytes(Buffer.alloc(0)).plaintext, null);
});

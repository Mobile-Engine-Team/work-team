import assert from "node:assert/strict";
import { createRequire } from "node:module";
import test from "node:test";

const require = createRequire(import.meta.url);
const { assertObfuscateStagingReady } = require("./electron-before-pack.cjs");

test("混淆默认开启，显式 off 才允许直调 electron-builder", async () => {
  await assert.rejects(
    assertObfuscateStagingReady({ env: {} }),
    /必须通过 electron-builder-run\.mjs 打包/,
  );
  await assert.rejects(
    assertObfuscateStagingReady({ env: { MOBILEWORK_OBFUSCATE: "on" } }),
    /必须通过 electron-builder-run\.mjs 打包/,
  );
  await assert.doesNotReject(
    assertObfuscateStagingReady({
      env: { MOBILEWORK_OBFUSCATE: "on", MOBILEWORK_OBFUSCATE_STAGING: "1" },
    }),
  );
  await assert.doesNotReject(
    assertObfuscateStagingReady({ env: { MOBILEWORK_OBFUSCATE: "off" } }),
  );
});

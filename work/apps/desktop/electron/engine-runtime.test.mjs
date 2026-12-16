import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { MOBILE_CODER_HOST_BINARY, resolveEngineRuntime } from "./engine-runtime.mjs";

test("安装包必须找到 mobile-coder 入口，开发态允许未安装引擎", () => {
  const parent = path.resolve("outputs");
  mkdirSync(parent, { recursive: true });
  const root = mkdtempSync(path.join(parent, "engine-runtime-"));
  const desktopRoot = path.join(root, "apps/desktop");
  const resourcesPath = path.join(root, "resources");
  const options = { desktopRoot, resourcesPath, env: {} };
  const put = (file, value) => { mkdirSync(path.dirname(file), { recursive: true }); writeFileSync(file, value); };
  try {
    put(path.join(root, "constants.json"), JSON.stringify({ engineProvider: "mobile-coder" }));
    assert.deepEqual(resolveEngineRuntime({ ...options, packaged: false }), { provider: "mobile-coder", entry: null });
    const devEntry = path.join(root, "vendor/mobile-coder-runtime/serve.ts");
    put(devEntry, "");
    assert.equal(resolveEngineRuntime({ ...options, packaged: false }).entry, devEntry);
    assert.throws(() => resolveEngineRuntime({ ...options, packaged: true }), /缺少引擎配置/);
    put(path.join(resourcesPath, "server/dist/constants.json"), JSON.stringify({ engineProvider: "mobile-coder" }));
    assert.throws(() => resolveEngineRuntime({ ...options, packaged: true }), /入口不存在/);
    const packagedEntry = path.join(resourcesPath, "mobile-coder-runtime", MOBILE_CODER_HOST_BINARY);
    put(packagedEntry, "");
    assert.equal(resolveEngineRuntime({ ...options, packaged: true }).entry, packagedEntry);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

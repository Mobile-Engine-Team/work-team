import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import test from "node:test";

const require = createRequire(import.meta.url);
const electronBuilderPackage = require.resolve("electron-builder/package.json");
const electronBuilderRequire = createRequire(electronBuilderPackage);
const appBuilderPackage = electronBuilderRequire.resolve("app-builder-lib/package.json");
const appBuilderRequire = createRequire(appBuilderPackage);

test("NSIS installer respects shortVersionWindows for MW-V product versions", () => {
  const nsisTargetPath = appBuilderRequire.resolve("app-builder-lib/out/targets/nsis/NsisTarget.js");
  const contents = readFileSync(nsisTargetPath, "utf8");
  assert.match(
    contents,
    /VIProductVersion:\s*appInfo\.shortVersionWindows\s*\|\|\s*appInfo\.getVersionInWeirdWindowsForm\(\)/,
    "NsisTarget must prefer shortVersionWindows before parsing extraMetadata.version",
  );
});

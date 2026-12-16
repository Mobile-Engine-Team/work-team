import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import YAML from "yaml";
import { resolveVenusguardResourceBundle, verifyVenusguardBundle } from "../electron/mobilework/venusguard-install.mjs";

const desktopRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

test("仓库实际插件清单合法且哈希与交付包一致", async () => {
  await verifyVenusguardBundle(resolveVenusguardResourceBundle({ desktopRoot, resourcesPath: null }));
});

test("all desktop platforms ship the same portable VenusGuard bundle", async () => {
  const config = YAML.parse(await readFile(path.join(desktopRoot, "electron-builder.yml"), "utf8"));
  const common = config.extraResources.find((entry) => entry?.from === "resources/plugins");
  assert.deepEqual(common, {
    from: "resources/plugins",
    to: "plugins",
    filter: ["venusguard.tgz", "venusguard.manifest.json"],
  });
  for (const platform of ["mac", "linux", "win"]) {
    assert.equal(
      config[platform]?.extraResources?.some((entry) => entry?.from === "resources/plugins"),
      false,
    );
  }
});

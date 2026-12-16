import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { MAC_PACKAGING_SHELL } from "./desktop-release-stage.mjs";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);
const DESKTOP_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const WORKSPACE_ROOT = path.resolve(DESKTOP_ROOT, "../..");

function resolveOsxSignRequire() {
  const electronBuilderPackage = require.resolve("electron-builder/package.json");
  const electronBuilderRequire = createRequire(electronBuilderPackage);
  const appBuilderPackage = electronBuilderRequire.resolve("app-builder-lib/package.json");
  const appBuilderRequire = createRequire(appBuilderPackage);
  const osxSignPackage = appBuilderRequire.resolve("@electron/osx-sign/package.json");
  return createRequire(osxSignPackage);
}

test("osx-sign walk caps concurrent filesystem operations", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "mobilework-osx-sign-walk-"));
  const osxSignRequire = resolveOsxSignRequire();
  const fs = require("node:fs");
  const originalOpen = fs.open;
  let activeOpens = 0;
  let maxActiveOpens = 0;

  try {
    await Promise.all(
      Array.from({ length: 96 }, (_, index) =>
        writeFile(path.join(root, `binary-${index}`), Buffer.from([0x00, 0x01, 0x02])),
      ),
    );

    fs.open = (...args) => {
      const callback = args.pop();
      activeOpens += 1;
      maxActiveOpens = Math.max(maxActiveOpens, activeOpens);
      setTimeout(() => {
        originalOpen(...args, (...callbackArgs) => {
          activeOpens -= 1;
          callback(...callbackArgs);
        });
      }, 5);
    };

    const { walkAsync } = osxSignRequire("@electron/osx-sign");
    await walkAsync(root);

    assert.equal(maxActiveOpens, 32);
  } finally {
    fs.open = originalOpen;
    await rm(root, { recursive: true, force: true });
  }
});

test("desktop release reports and validates macOS file descriptor limits", async () => {
  const workflow = await readFile(
    path.join(WORKSPACE_ROOT, ".github", "workflows", "build-desktop-release.yml"),
    "utf8",
  );

  assert.match(workflow, /node apps\/desktop\/scripts\/desktop-release-stage\.mjs app/);
  assert.match(MAC_PACKAGING_SHELL, /fd_soft_before=\$\(ulimit -Sn\)/);
  assert.match(MAC_PACKAGING_SHELL, /fd_hard_before=\$\(ulimit -Hn\)/);
  assert.match(MAC_PACKAGING_SHELL, /macOS fd limits for electron-builder: soft=\$fd_soft hard=\$fd_hard/);
  assert.match(MAC_PACKAGING_SHELL, /fd_soft < 10240/);
  assert.match(MAC_PACKAGING_SHELL, /fd hard limit '\$fd_hard' is not numeric or unlimited/);
  assert.match(MAC_PACKAGING_SHELL, /fd_soft > fd_hard/);
});

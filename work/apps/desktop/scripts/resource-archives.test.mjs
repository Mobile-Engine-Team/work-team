import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";

// 测试临时目录放在工作区内。
const SCRATCH_ROOT = path.resolve(".codex-artifacts", "resource-archives-tests");
await mkdir(SCRATCH_ROOT, { recursive: true });

import {
  buildResourceArchiveMetaContent,
  bundleMatchesMeta,
  createResourceArchives,
  ensurePackagedResourceArchives,
  extractResourceArchives,
  RESOURCE_ARCHIVE_SPECS,
  resourceArchiveNamesForPlatform,
} from "../electron/mobilework/resource-archives.mjs";
import { resolveTarCommand, readExtractFailures, writeExtractFailure } from "../electron/mobilework/sidecar-archives.mjs";
import { archiveExtensionForComponent, resolveArchiveFormat } from "../electron/mobilework/archive-format.mjs";

describe("resource-archives", () => {
  it("clears the component's own failure marker after a successful re-extraction", async () => {
    const root = await mkdtemp(path.join(SCRATCH_ROOT, "mw-resource-component-failure-"));
    try {
      const resourcesDir = path.join(root, "resources");
      const seedDir = path.join(resourcesDir, "opencode-plugin-seed");
      await mkdir(path.join(seedDir, "node_modules", "pkg"), { recursive: true });
      await writeFile(path.join(seedDir, RESOURCE_ARCHIVE_SPECS["opencode-plugin-seed"].markerFile), "1.2.3\n", "utf8");
      await writeFile(path.join(seedDir, "node_modules", "pkg", "index.js"), "ok\n", "utf8");

      const archiveDir = path.join(root, "archives");
      createResourceArchives({
        resourcesDir,
        outDir: archiveDir,
        tarCommand: resolveTarCommand(),
        force: true,
        names: ["opencode-plugin-seed"],
      });

      const destResources = path.join(root, "installed", "resources");
      const stale = writeExtractFailure(destResources, "opencode-plugin-seed", new Error("上一轮失败"));
      assert.equal(existsSync(stale.file), true);

      const result = extractResourceArchives({
        archiveRoot: archiveDir,
        resourcesPath: destResources,
        tarCommand: resolveTarCommand(),
      });

      assert.deepEqual(result.extracted, ["opencode-plugin-seed"]);
      assert.equal(existsSync(stale.file), false);
      assert.deepEqual(readExtractFailures(destResources), []);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("clears the previous aggregate failure marker after a successful run", async () => {
    const root = await mkdtemp(path.join(SCRATCH_ROOT, "mw-resource-aggregate-"));
    try {
      const resourcesDir = path.join(root, "resources");
      const seedDir = path.join(resourcesDir, "opencode-plugin-seed");
      await mkdir(path.join(seedDir, "node_modules", "pkg"), { recursive: true });
      await writeFile(path.join(seedDir, RESOURCE_ARCHIVE_SPECS["opencode-plugin-seed"].markerFile), "1.2.3\n", "utf8");
      await writeFile(path.join(seedDir, "node_modules", "pkg", "index.js"), "ok\n", "utf8");

      const installedRoot = path.join(root, "installed");
      const resourcesPath = path.join(installedRoot, "resources");
      const archiveRoot = path.join(resourcesPath, "resource-archives");
      await mkdir(archiveRoot, { recursive: true });
      createResourceArchives({
        resourcesDir,
        outDir: archiveRoot,
        tarCommand: resolveTarCommand(),
        force: true,
        names: ["opencode-plugin-seed"],
      });

      const targetRoot = path.join(installedRoot, "components");
      const stale = writeExtractFailure(targetRoot, "resource-archives", new Error("上一轮整体失败"));
      assert.equal(existsSync(stale.file), true);

      const result = ensurePackagedResourceArchives({ resourcesPath, targetRoot, env: {} });

      assert.deepEqual(result.failed, []);
      assert.equal(existsSync(stale.file), false);
      assert.deepEqual(readExtractFailures(targetRoot), []);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("creates and extracts opencode-plugin-seed idempotently", async () => {
    const root = await mkdtemp(path.join(SCRATCH_ROOT, "mw-resource-archives-"));
    try {
      const resourcesDir = path.join(root, "resources");
      const seedDir = path.join(resourcesDir, "opencode-plugin-seed");
      await mkdir(path.join(seedDir, "node_modules", "pkg"), { recursive: true });
      await writeFile(path.join(seedDir, RESOURCE_ARCHIVE_SPECS["opencode-plugin-seed"].markerFile), "1.2.3\n", "utf8");
      await writeFile(path.join(seedDir, "node_modules", "pkg", "index.js"), "ok\n", "utf8");

      const archiveDir = path.join(root, "archives");
      createResourceArchives({
        resourcesDir,
        outDir: archiveDir,
        tarCommand: resolveTarCommand(),
        force: true,
        names: ["opencode-plugin-seed"],
      });

      const destResources = path.join(root, "installed", "resources");
      const first = extractResourceArchives({
        archiveRoot: archiveDir,
        resourcesPath: destResources,
        tarCommand: resolveTarCommand(),
      });
      assert.deepEqual(first.extracted, ["opencode-plugin-seed"]);
      assert.equal(
        existsSync(path.join(destResources, "opencode-plugin-seed", "node_modules", "pkg", "index.js")),
        true,
      );

      await rm(path.join(destResources, "opencode-plugin-seed", "node_modules", "pkg", "index.js"));
      const second = extractResourceArchives({
        archiveRoot: archiveDir,
        resourcesPath: destResources,
        tarCommand: resolveTarCommand(),
      });
      assert.deepEqual(second.extracted, []);
      assert.deepEqual(second.skipped, ["opencode-plugin-seed"]);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});

describe("ensurePackagedResourceArchives", () => {
  it("no-ops on non-windows platforms", () => {
    if (process.platform === "win32") return;
    assert.deepEqual(ensurePackagedResourceArchives({ resourcesPath: "/tmp/fake" }), {
      extracted: [],
      skipped: [],
      locked: [],
      failed: [],
    });
  });
});

describe("resourceArchiveNamesForPlatform", () => {
  it("packages only plugin and preset resources on all platforms", () => {
    assert.deepEqual(resourceArchiveNamesForPlatform("win32"), [
      "opencode-plugin-seed",
      "presets",
    ]);
    assert.deepEqual(resourceArchiveNamesForPlatform("linux"), [
      "opencode-plugin-seed",
      "presets",
    ]);
    assert.deepEqual(resourceArchiveNamesForPlatform("darwin"), [
      "opencode-plugin-seed",
      "presets",
    ]);
  });
});

describe("resource markers", () => {
  it("preserves plugin and preset marker behavior", async t => {
    const resourcesDir = await mkdtemp(path.join(SCRATCH_ROOT, "markers-"));
    t.after(() => rm(resourcesDir, { recursive: true, force: true }));
    for (const name of ["opencode-plugin-seed", "presets"]) {
      const spec = RESOURCE_ARCHIVE_SPECS[name];
      const root = path.join(resourcesDir, spec.resourcesSubdir);
      await mkdir(root, { recursive: true });
      await writeFile(path.join(root, spec.markerFile), "marker-a\n");
      await writeFile(path.join(root, "payload.txt"), "before");
      assert.equal(buildResourceArchiveMetaContent(root, spec), "marker-a");
      await writeFile(path.join(root, "payload.txt"), "after");
      assert.equal(buildResourceArchiveMetaContent(root, spec), "marker-a");
      assert.equal(bundleMatchesMeta(root, spec, ["marker-a"]), true);
      await writeFile(path.join(root, spec.markerFile), "marker-b\n");
      assert.equal(buildResourceArchiveMetaContent(root, spec), "marker-b");
      assert.equal(bundleMatchesMeta(root, spec, ["marker-a"]), false);
    }
  });
});

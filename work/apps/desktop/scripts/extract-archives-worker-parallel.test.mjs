import { describe, it, after } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(here, "../../..");
const workerPath = path.join(repoRoot, "apps/desktop/electron/mobilework/extract-archives-worker.mjs");
const scratchRoot = path.join(repoRoot, ".codex-artifacts", "extract-worker-parallel-test");
mkdirSync(scratchRoot, { recursive: true });

const { createResourceArchives, RESOURCE_ARCHIVE_SPECS } = await import(
  pathToFileURL(path.join(repoRoot, "apps/desktop/electron/mobilework/resource-archives.mjs")).href
);
const { createSidecarArchives, resolveTarCommand } = await import(
  pathToFileURL(path.join(repoRoot, "apps/desktop/electron/mobilework/sidecar-archives.mjs")).href
);

const scratchDirs = [];

after(() => {
  for (const dir of scratchDirs) rmSync(dir, { recursive: true, force: true });
});

function makeFixture({ badPython = false } = {}) {
  const root = mkdtempSync(path.join(scratchRoot, "fixture-"));
  scratchDirs.push(root);
  const resourcesPath = path.join(root, "resources");
  const componentsRoot = path.join(root, "components");
  const resourceArchives = path.join(resourcesPath, "resource-archives");
  const sidecarArchives = path.join(resourcesPath, "sidecar-archives");

  const seedSpec = RESOURCE_ARCHIVE_SPECS["opencode-plugin-seed"];
  const seedDir = path.join(resourcesPath, "opencode-plugin-seed");
  mkdirSync(seedDir, { recursive: true });
  writeFileSync(path.join(seedDir, seedSpec.markerFile), "1.0.0-test\n");
  mkdirSync(path.join(seedDir, "node_modules", "pkg"), { recursive: true });
  writeFileSync(path.join(seedDir, "node_modules", "pkg", "index.js"), "seed\n");
  createResourceArchives({
    resourcesDir: resourcesPath,
    outDir: resourceArchives,
    archiveFormat: "tar.gz",
    tarCommand: resolveTarCommand(),
    force: true,
    names: ["opencode-plugin-seed"],
  });

  const sidecarDir = path.join(root, "sidecar-source");
  const pythonDir = path.join(sidecarDir, "python");
  mkdirSync(path.join(pythonDir, "bin"), { recursive: true });
  writeFileSync(path.join(pythonDir, ".mobilework-py-version"), "3.13.0-test\n");
  writeFileSync(path.join(pythonDir, "bin", "python.exe"), "python\n");
  createSidecarArchives({
    sidecarDir,
    outDir: sidecarArchives,
    archiveFormat: "tar.gz",
    tarCommand: resolveTarCommand(),
    force: true,
    names: ["python"],
  });
  if (badPython) writeFileSync(path.join(sidecarArchives, "python.tar.gz"), "not a tar archive");

  return { root, resourcesPath, componentsRoot };
}

function runWorker(fixture, extraEnv = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [workerPath, fixture.componentsRoot, fixture.resourcesPath], {
      env: {
        ...process.env,
        MOBILEWORK_ARCHIVE_FORMAT: "tar.gz",
        MOBILEWORK_COMPONENT_EXTRACTION_PARALLEL: "1",
        MOBILEWORK_COMPONENT_EXTRACT_CONCURRENCY: "3",
        ...extraEnv,
      },
      stdio: ["ignore", "ignore", "pipe", "ipc"],
      windowsHide: true,
    });
    const messages = [];
    let stderr = "";
    child.stderr.on("data", (chunk) => { stderr += String(chunk); });
    child.on("message", (message) => messages.push(message));
    child.on("error", reject);
    child.on("exit", (code) => {
      const done = messages.find((message) => message?.type === "done");
      if (code !== 0 || !done) {
        reject(new Error(`worker exit=${code} stderr=${stderr.slice(-500)} messages=${JSON.stringify(messages)}`));
        return;
      }
      resolve({ done, messages });
    });
  });
}

describe("extract-archives-worker 并行任务池", () => {
  it("并行解出多个组件并写完成标记", async () => {
    const fixture = makeFixture();
    const { done } = await runWorker(fixture);
    assert.deepEqual(done.resources.failed, []);
    assert.deepEqual(done.sidecars.failed, []);
    assert.deepEqual(done.resources.extracted.sort(), ["opencode-plugin-seed"]);
    assert.deepEqual(done.sidecars.extracted.sort(), ["python"]);
    assert.equal(existsSync(path.join(fixture.componentsRoot, ".extract-state", "opencode-plugin-seed.done")), true);
    assert.equal(existsSync(path.join(fixture.componentsRoot, ".extract-state", "python.done")), true);
  });

  it("同包第二次启动直接跳过", async () => {
    const fixture = makeFixture();
    await runWorker(fixture);
    const { done } = await runWorker(fixture);
    assert.deepEqual(done.resources.skipped.sort(), ["opencode-plugin-seed"]);
    assert.deepEqual(done.sidecars.skipped.sort(), ["python"]);
    assert.deepEqual(done.resources.extracted, []);
    assert.deepEqual(done.sidecars.extracted, []);
  });

  it("某个组件失败时其他组件仍继续，失败项落 .failed", async () => {
    const fixture = makeFixture({ badPython: true });
    const { done } = await runWorker(fixture);
    assert.deepEqual(done.resources.extracted.sort(), ["opencode-plugin-seed"]);
    assert.equal(done.sidecars.failed.some((item) => item.name === "python"), true);
    assert.equal(existsSync(path.join(fixture.componentsRoot, ".extract-state", "python.failed")), true);
    assert.equal(existsSync(path.join(fixture.componentsRoot, ".extract-state", "opencode-plugin-seed.done")), true);
  });

  it("关闭并行时走串行回退并完成解压", async () => {
    const fixture = makeFixture();
    const { done } = await runWorker(fixture, { MOBILEWORK_COMPONENT_EXTRACTION_PARALLEL: "0" });
    assert.deepEqual(done.resources.extracted.sort(), ["opencode-plugin-seed"]);
    assert.deepEqual(done.sidecars.extracted.sort(), ["python"]);
    assert.equal(existsSync(path.join(fixture.componentsRoot, ".extract-state", "python.done")), true);
  });
});

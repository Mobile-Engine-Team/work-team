import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import { startMcpProxy, stopMcpProxy } from "./mcp-proxy.mjs";

describe("MCP proxy registry path", () => {
  it("copies the legacy dev registry only when the stable target is missing", async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "mobilework-mcp-path-"));
    const legacy = path.join(root, "runtime-home", ".mobilework", "mcp-proxy-registry.json");
    const stable = path.join(root, "system-home", ".mobilework", "mcp-proxy-registry.json");
    await mkdir(path.dirname(legacy), { recursive: true });
    await writeFile(legacy, "{}\n", "utf8");

    try {
      await startMcpProxy({
        registryFilePath: stable,
        legacyRegistryFilePaths: [legacy],
      });
      assert.equal(await readFile(stable, "utf8"), "{}\n");
      assert.equal(await readFile(legacy, "utf8"), "{}\n");
    } finally {
      await stopMcpProxy();
      await rm(root, { recursive: true, force: true });
    }
  });

  it("never overwrites an existing stable registry with the legacy copy", async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "mobilework-mcp-path-existing-"));
    const legacy = path.join(root, "runtime-home", ".mobilework", "mcp-proxy-registry.json");
    const stable = path.join(root, "system-home", ".mobilework", "mcp-proxy-registry.json");
    await mkdir(path.dirname(legacy), { recursive: true });
    await mkdir(path.dirname(stable), { recursive: true });
    await writeFile(legacy, "{\"legacy\":true}\n", "utf8");
    await writeFile(stable, "{\"stable\":true}\n", "utf8");

    try {
      await startMcpProxy({
        registryFilePath: stable,
        legacyRegistryFilePaths: [legacy],
      });
      assert.equal(await readFile(stable, "utf8"), "{\"stable\":true}\n");
    } finally {
      await stopMcpProxy();
      await rm(root, { recursive: true, force: true });
    }
  });
});

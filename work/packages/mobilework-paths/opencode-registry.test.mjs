import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import { ensureOpencodeRegistryConfig } from "./opencode-registry.mjs";

async function withTmp(run) {
  const root = await mkdtemp(path.join(os.tmpdir(), "mw-opencode-registry-"));
  try {
    return await run(root);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

describe("ensureOpencodeRegistryConfig", () => {
  it("creates the config directory and registry mirror", async () => {
    await withTmp(async (root) => {
      const target = path.join(root, "workspace", ".opencode");
      const result = await ensureOpencodeRegistryConfig(target);

      assert.deepEqual(result, { ok: true, created: true });
      assert.match(await readFile(path.join(target, ".npmrc"), "utf8"), /registry=https:\/\//);
    });
  });

  it("preserves an existing user-managed .npmrc", async () => {
    await withTmp(async (root) => {
      const npmrc = path.join(root, ".npmrc");
      await writeFile(npmrc, "registry=https://example.test\n", "utf8");

      const result = await ensureOpencodeRegistryConfig(root);

      assert.deepEqual(result, { ok: true, created: false });
      assert.equal(await readFile(npmrc, "utf8"), "registry=https://example.test\n");
    });
  });

  it("rejects an empty directory", async () => {
    assert.deepEqual(await ensureOpencodeRegistryConfig(""), {
      ok: false,
      created: false,
      diagnostic: "dir is required",
    });
  });
});

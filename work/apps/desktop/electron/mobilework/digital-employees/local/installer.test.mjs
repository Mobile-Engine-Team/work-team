import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { it } from "node:test";

import { installAgent } from "./installer.mjs";

it("rejects an invalid package instead of returning a failed installation", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "mobilework-invalid-employee-"));
  const previousExpertsDir = process.env.MOBILEWORK_EXPERTS_DIR;
  process.env.MOBILEWORK_EXPERTS_DIR = path.join(root, "experts");
  try {
    const archive = path.join(root, "invalid.zip");
    await writeFile(archive, "not a zip archive");
    await assert.rejects(installAgent("invalid-employee", archive), (error) => {
      assert.ok(error instanceof Error);
      assert.match(error.message, /安装失败/);
      assert.ok(error.cause);
      return true;
    });
  } finally {
    if (previousExpertsDir === undefined) delete process.env.MOBILEWORK_EXPERTS_DIR;
    else process.env.MOBILEWORK_EXPERTS_DIR = previousExpertsDir;
    await rm(root, { recursive: true, force: true });
  }
});

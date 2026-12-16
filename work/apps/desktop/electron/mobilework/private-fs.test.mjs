import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { chmod, mkdir, mkdtemp, rm, stat, writeFile } from "node:fs/promises";
import path from "node:path";

import {
  chmodPrivateFileSync,
  ensurePrivateDirectorySync,
  ensurePrivateDirectoryTreeSync,
} from "./private-fs.mjs";

async function withTempDir(fn) {
  const output = path.resolve("outputs");
  await mkdir(output, { recursive: true });
  const dir = await mkdtemp(path.join(output, "private-fs-"));
  try {
    return await fn(dir);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

function modeOf(target, stats) {
  return stats.mode & 0o777;
}

describe("private-fs", () => {
  it("创建并校正账号目录树为 0700", async () => {
    await withTempDir(async (root) => {
      const account = path.join(root, "users", "a");
      const nested = path.join(account, "skills-activated");
      await mkdir(account, { recursive: true });
      await chmod(account, 0o755);

      ensurePrivateDirectoryTreeSync(account, nested);

      if (process.platform !== "win32") {
        assert.equal(modeOf(account, await stat(account)), 0o700);
        assert.equal(modeOf(path.dirname(nested), await stat(path.dirname(nested))), 0o700);
        assert.equal(modeOf(nested, await stat(nested)), 0o700);
      }
    });
  });

  it("拒绝越过账号根，普通目录创建也使用 0700", async () => {
    await withTempDir(async (root) => {
      assert.throws(() => ensurePrivateDirectoryTreeSync(path.join(root, "account"), path.join(root, "outside")));
      const directory = path.join(root, "private");
      ensurePrivateDirectorySync(directory);
      if (process.platform !== "win32") assert.equal(modeOf(directory, await stat(directory)), 0o700);
    });
  });

  it("既有敏感文件校正为 0600", async () => {
    await withTempDir(async (root) => {
      const file = path.join(root, "secret.json");
      await writeFile(file, "{}\n", { mode: 0o644 });
      await chmod(file, 0o644);
      chmodPrivateFileSync(file);
      if (process.platform !== "win32") assert.equal(modeOf(file, await stat(file)), 0o600);
    });
  });
});

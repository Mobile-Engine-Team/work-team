import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, readdir, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import { fsyncSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { writeFileDurable, writeFileDurableSync } from "./atomic-write.mjs";
import { PRIVATE_FILE_MODE } from "./private-fs.mjs";

describe("writeFileDurable", () => {
  it("writes the exact content and leaves no tmp file behind", async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "mw-durable-"));
    const target = path.join(dir, "nested", "file.json");
    await writeFileDurable(target, "hello\n");
    assert.equal(await readFile(target, "utf8"), "hello\n");
    const files = await readdir(path.dirname(target));
    assert.deepEqual(files, ["file.json"]);
  });

  it("overwrites an existing file", async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "mw-durable-"));
    const target = path.join(dir, "file.json");
    await writeFile(target, "old");
    await writeFileDurable(target, "new");
    assert.equal(await readFile(target, "utf8"), "new");
  });

  it("passes mode to open for sensitive files", async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "mw-durable-"));
    const target = path.join(dir, "file.json");
    const { open: realOpen } = await import("node:fs/promises");
    let seenMode;
    await writeFileDurable(target, "secret", {
      mode: 0o600,
      open: async (file, flags, mode) => {
        seenMode = mode;
        return realOpen(file, flags, mode);
      },
    });
    assert.equal(seenMode, 0o600);
    if (process.platform !== "win32") {
      assert.equal((await stat(target)).mode & 0o777, 0o600);
    }
  });

  it("fsyncs the tmp file before renaming it into place", async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "mw-durable-"));
    const target = path.join(dir, "file.json");
    const calls = [];
    const { open: realOpen, rename: realRename } = await import("node:fs/promises");
    // 拦截 handle.sync：wrapper 的调用顺序即 writeFileDurable 内部的真实顺序。
    const probeOpen = async (file, flags) => {
      const handle = await realOpen(file, flags);
      const originalSync = handle.sync.bind(handle);
      handle.sync = async () => {
        calls.push("sync");
        return originalSync();
      };
      return handle;
    };
    await writeFileDurable(target, "data", {
      open: probeOpen,
      rename: async (from, to) => {
        calls.push("rename");
        return realRename(from, to);
      },
    });
    assert.equal(await readFile(target, "utf8"), "data");
    // fsync 必须发生在 rename 之前——这是「数据先于元数据落盘」的顺序保证。
    assert.deepEqual(calls, ["sync", "rename"]);
  });

  it("仅在显式请求时使用私有权限，默认 open 行为不变", async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "mw-durable-"));
    const { open: realOpen } = await import("node:fs/promises");
    const modes = [];
    const probeOpen = async (file, flags, mode) => {
      modes.push(mode);
      return realOpen(file, flags, mode);
    };
    await writeFileDurable(path.join(dir, "default.json"), "default", { open: probeOpen });
    const privateTarget = path.join(dir, "private.json");
    await writeFileDurable(privateTarget, "private", { open: probeOpen, mode: PRIVATE_FILE_MODE });
    assert.deepEqual(modes, [undefined, PRIVATE_FILE_MODE]);
    if (process.platform !== "win32") assert.equal(statSync(privateTarget).mode & 0o777, 0o600);
  });

  it("removes the tmp file and rethrows when rename fails", async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "mw-durable-"));
    const target = path.join(dir, "file.json");
    await assert.rejects(
      writeFileDurable(target, "data", {
        rename: async () => {
          throw new Error("EPERM: rename blocked");
        },
      }),
      /EPERM/,
    );
    assert.deepEqual(await readdir(dir), []);
  });
});

describe("writeFileDurableSync", () => {
  const fixture = (run) => {
    const output = path.resolve(import.meta.dirname, "../../../../outputs");
    mkdirSync(output, { recursive: true });
    const root = mkdtempSync(path.join(output, "vault-atomic-"));
    try { run(root); } finally {
      assert.ok(root.startsWith(output + path.sep));
      rmSync(root, { recursive: true, force: true });
    }
  };

  it("新文件和替换文件都完整落盘，临时文件保持私有权限", () => fixture((root) => {
    const target = path.join(root, "vault-key-sm4");
    writeFileDurableSync(target, "old-key\n");
    let renamed = false;
    let synced = false;
    writeFileDurableSync(target, "new-key\n", {
      sync: (fd) => { fsyncSync(fd); synced = true; },
      rename: (from, to) => {
        assert.equal(synced, true);
        assert.equal(readFileSync(target, "utf8"), "old-key\n");
        assert.equal(readFileSync(from, "utf8"), "new-key\n");
        if (process.platform !== "win32") assert.equal(statSync(from).mode & 0o777, 0o600);
        renameSync(from, to);
        renamed = true;
      },
    });
    assert.equal(renamed, true);
    assert.equal(readFileSync(target, "utf8"), "new-key\n");
    assert.deepEqual(readdirSync(root), ["vault-key-sm4"]);
  }));

  for (const stage of ["sync", "rename"]) {
    it(`${stage} 失败保留原密钥并移除临时文件`, () => fixture((root) => {
      const target = path.join(root, "vault-key-sm4");
      writeFileSync(target, "original-key\n");
      assert.throws(() => writeFileDurableSync(target, "replacement\n", {
        [stage]: () => { throw new Error("fixture failure"); },
      }), /fixture failure/);
      assert.equal(readFileSync(target, "utf8"), "original-key\n");
      assert.deepEqual(readdirSync(root), ["vault-key-sm4"]);
    }));
  }
});

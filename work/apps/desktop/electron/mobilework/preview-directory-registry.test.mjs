import { describe, it, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, writeFile, symlink, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import {
  PREVIEW_HANDLE_PATTERN,
  cleanupPreviewDirectories,
  listPreviewHandles,
  previewDirectoryFor,
  registerPreviewDirectory,
  resolvePreviewResource,
  revokePreviewDirectory,
  safePreviewPathname,
  _previewDirectoryCount,
} from "./preview-directory-registry.mjs";

/**
 * 传输无关的预览目录注册表。
 *
 * 请求语义（405 / 416 / Range / MIME）由承载层自己测，见 `preview-http-server.test.mjs`。
 * 本文件只锁注册表本身——handle 生命周期、路径校验、文件定位的三重防线。
 */

async function withTempDir(run) {
  const root = await mkdtemp(path.join(os.tmpdir(), "preview-registry-"));
  try {
    await run(root);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

describe("预览目录注册表", () => {
  beforeEach(() => cleanupPreviewDirectories());

  it("登记后可读回目录，revoke 后立即失效", async () => {
    await withTempDir(async (root) => {
      const { handle, directory } = await registerPreviewDirectory(root);
      assert.match(handle, PREVIEW_HANDLE_PATTERN);
      assert.equal(directory, path.resolve(root));
      assert.equal(previewDirectoryFor(handle), path.resolve(root));
      assert.equal(_previewDirectoryCount(), 1);

      assert.equal(revokePreviewDirectory(handle), true);
      assert.equal(previewDirectoryFor(handle), null);
      // 未知 handle 视为已作废，返回 false 而非抛错。
      assert.equal(revokePreviewDirectory(handle), false);
      assert.equal(_previewDirectoryCount(), 0);
    });
  });

  it("listPreviewHandles 按登记先后返回——承载层据此做淘汰", async () => {
    await withTempDir(async (root) => {
      const a = path.join(root, "a");
      const b = path.join(root, "b");
      await mkdir(a);
      await mkdir(b);
      const first = await registerPreviewDirectory(a);
      const second = await registerPreviewDirectory(b);
      assert.deepEqual(listPreviewHandles(), [first.handle, second.handle]);
    });
  });

  it("拒非绝对路径 / 非目录 / 符号链接目录", async () => {
    await withTempDir(async (root) => {
      await assert.rejects(() => registerPreviewDirectory("relative/dir"), /预览资源目录无效/);
      await assert.rejects(() => registerPreviewDirectory(""), /预览资源目录无效/);

      const file = path.join(root, "a-file");
      await writeFile(file, "x", "utf8");
      await assert.rejects(() => registerPreviewDirectory(file), /预览资源目录无效/);

      const real = path.join(root, "real");
      await mkdir(real);
      const link = path.join(root, "link");
      await symlink(real, link);
      await assert.rejects(() => registerPreviewDirectory(link), /预览资源目录无效/);
    });
  });

  it("safePreviewPathname 拒编码过的 NUL / 斜杠 / 反斜杠与穿越段", () => {
    // 字面量前置检查：这些解码后会绕过分段校验，必须在解码前拒掉。
    assert.equal(safePreviewPathname("/%2e%2e/x"), null);
    assert.equal(safePreviewPathname("/%2f/x"), null);
    assert.equal(safePreviewPathname("/%5c/x"), null);
    assert.equal(safePreviewPathname("/%00"), null);
    // 分段校验：`.` 与 `..` 在 isPortablePathSegment 里被挡掉。
    assert.equal(safePreviewPathname("/../x"), null);
    assert.equal(safePreviewPathname("/a/../../x"), null);
    assert.equal(safePreviewPathname("/a\\b"), null);
    assert.equal(safePreviewPathname("no-leading-slash"), null);
    // 正常路径按原样归一化，允许任意层级。
    assert.equal(safePreviewPathname("/index.html"), "index.html");
    assert.equal(safePreviewPathname("/assets/css/x.css"), "assets/css/x.css");
    assert.equal(safePreviewPathname("/%E4%B8%AD%E6%96%87.html"), "中文.html");
  });

  it("resolvePreviewResource：未登记 handle、空路径、目录本身一律 null", async () => {
    await withTempDir(async (root) => {
      await writeFile(path.join(root, "index.html"), "<p>x</p>", "utf8");
      const sub = path.join(root, "sub");
      await mkdir(sub);
      const { handle } = await registerPreviewDirectory(root);

      assert.equal(await resolvePreviewResource("deadbeef".repeat(4), "index.html"), null);
      assert.equal(await resolvePreviewResource(handle, ""), null);
      assert.equal(await resolvePreviewResource(handle, "missing.html"), null);
      // 目录不是文件 —— lstat 那道防线。
      assert.equal(await resolvePreviewResource(handle, "sub"), null);

      const found = await resolvePreviewResource(handle, "index.html");
      assert.equal(found?.target, path.join(path.resolve(root), "index.html"));
      assert.equal(found?.size, 8);
    });
  });

  it("前缀校验拦住 resolve 后逃出根的路径", async () => {
    await withTempDir(async (root) => {
      const inside = path.join(root, "inside");
      await mkdir(inside);
      await writeFile(path.join(root, "outside.txt"), "secret", "utf8");
      const { handle } = await registerPreviewDirectory(inside);

      // 直接绕过 safePreviewPathname 喂穿越段：前缀校验是第二道防线，必须独立成立。
      assert.equal(await resolvePreviewResource(handle, "../outside.txt"), null);
      assert.equal(await resolvePreviewResource(handle, "../../etc/hosts"), null);
    });
  });

  it("符号链接文件被拒——防用软链把目录外的文件借进来", async () => {
    await withTempDir(async (root) => {
      const dir = path.join(root, "dir");
      await mkdir(dir);
      const secret = path.join(root, "secret.txt");
      await writeFile(secret, "secret", "utf8");
      await symlink(secret, path.join(dir, "linked.txt"));
      const { handle } = await registerPreviewDirectory(dir);

      assert.equal(await resolvePreviewResource(handle, "linked.txt"), null);
    });
  });

  it("cleanupPreviewDirectories 清空全部登记", async () => {
    await withTempDir(async (root) => {
      const a = path.join(root, "a");
      await mkdir(a);
      await registerPreviewDirectory(root);
      await registerPreviewDirectory(a);
      assert.equal(_previewDirectoryCount(), 2);
      cleanupPreviewDirectories();
      assert.equal(_previewDirectoryCount(), 0);
      assert.deepEqual(listPreviewHandles(), []);
    });
  });
});

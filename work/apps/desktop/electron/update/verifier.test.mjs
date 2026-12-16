// verifier.mjs：全量包校验器（size + MD5）的测试。

import { beforeEach, afterEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import { computeMd5, verifyArtifact } from "./verifier.mjs";

function makeBuffer(size, seed = 0) {
  const buf = Buffer.alloc(size);
  for (let i = 0; i < size; i += 1) buf[i] = (i * 37 + seed * 13 + 11) % 256;
  return buf;
}

const md5Of = (buf) => createHash("md5").update(buf).digest("hex");

describe("verifier", () => {
  let dir;
  let filePath;

  async function seed(size = 64 * 1024, seed = 0) {
    const buf = makeBuffer(size, seed);
    await writeFile(filePath, buf);
    return buf;
  }

  beforeEach(async () => {
    dir = await mkdtemp(path.join(os.tmpdir(), "mw-verify-"));
    filePath = path.join(dir, "pkg.bin");
  });
  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  it("computeMd5 全量流式计算,与 crypto 一致", async () => {
    const buf = await seed();
    assert.equal(await computeMd5(filePath), md5Of(buf));
  });

  it("size + md5 全通过 → ok:true 并返回 size/md5", async () => {
    const buf = await seed();
    const result = await verifyArtifact({
      filePath,
      expectedSize: buf.length,
      expectedMd5: md5Of(buf),
    });
    assert.equal(result.ok, true);
    assert.equal(result.size, buf.length);
    assert.equal(result.md5, md5Of(buf));
  });

  it("size 不符 → size-mismatch", async () => {
    const buf = await seed();
    const result = await verifyArtifact({
      filePath,
      expectedSize: buf.length + 1,
      expectedMd5: md5Of(buf),
    });
    assert.equal(result.ok, false);
    assert.equal(result.failReason, "size-mismatch");
  });

  it("md5 不符 → md5-mismatch", async () => {
    const buf = await seed();
    const result = await verifyArtifact({
      filePath,
      expectedSize: buf.length,
      expectedMd5: md5Of(makeBuffer(1)),
    });
    assert.equal(result.ok, false);
    assert.equal(result.failReason, "md5-mismatch");
  });

  it("md5 大小写不敏感", async () => {
    const buf = await seed();
    const result = await verifyArtifact({
      filePath,
      expectedSize: buf.length,
      expectedMd5: md5Of(buf).toUpperCase(),
    });
    assert.equal(result.ok, true);
  });
});

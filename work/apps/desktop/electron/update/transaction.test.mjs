import { describe, it } from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import os from "node:os";
import { mkdir, mkdtemp, readdir, rm, stat } from "node:fs/promises";

import {
  TRANSACTION_SCHEMA_VERSION,
  stripSensitiveQuery,
  serializeTransaction,
  writeTransaction,
  readTransaction,
  clearTransaction,
} from "./transaction.mjs";

async function withTmpDir(t) {
  const dir = await mkdtemp(path.join(os.tmpdir(), "update-txn-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

function baseTxn(overrides = {}) {
  return {
    transactionId: "upd_20260812_20260802000_devicehash",
    appCode: "mobilework",
    targetProductVersion: "MW-V1.0.2",
    state: "downloaded",
    createdAt: "2026-08-12T10:00:00.000Z",
    updatedAt: "2026-08-12T10:05:00.000Z",
    force: true,
    betaOnly: true,
    releaseNote: "修复已知问题",
    updateDate: "2026/08/12",
    artifact: {
      expectedSize: 52428800,
      packageMd5: "e10adc3949ba59abbe56e057f20f883e",
      packagePath: "/tmp/mobilework-update/download/MobileWork-MW-V1.0.2-linux.deb",
      fileName: "MobileWork-MW-V1.0.2-linux.deb",
    },
    ...overrides,
  };
}

describe("stripSensitiveQuery", () => {
  it("剥离 query/hash/userinfo,保留 scheme+host+pathname", () => {
    assert.equal(
      stripSensitiveQuery("https://user:pass@download.example.com/api/v1/app/download?userId=U1&token=SECRET#frag"),
      "https://download.example.com/api/v1/app/download",
    );
  });

  it("非法 URL throw", () => {
    assert.throws(() => stripSensitiveQuery("not a url"), /invalid download URL/);
  });
});

describe("serializeTransaction", () => {
  it("schemaVersion=5,只保留契约字段,未知字段与敏感内容丢弃", () => {
    const out = serializeTransaction({
      ...baseTxn(),
      downloadUrl: "https://download.example.com/api/v1/app/download?token=SECRET",
      token: "SECRET",
      nestedSecret: { apiKey: "SECRET" },
    });
    assert.equal(out.schemaVersion, TRANSACTION_SCHEMA_VERSION);
    assert.equal(out.token, undefined);
    assert.equal(out.nestedSecret, undefined);
    assert.equal(out.downloadUrl, "https://download.example.com/api/v1/app/download");
    assert.equal(out.force, true);
    assert.equal(out.betaOnly, true);
    assert.equal(out.releaseNote, "修复已知问题");
    assert.equal(out.artifact.fileName, "MobileWork-MW-V1.0.2-linux.deb");
  });

  it("betaOnly（内测版发布标注）只认严格 true：旧事务文件缺该字段/非 true 一律 false", () => {
    assert.equal(serializeTransaction(baseTxn()).betaOnly, true);
    assert.equal(serializeTransaction(baseTxn({ betaOnly: undefined })).betaOnly, false);
    assert.equal(serializeTransaction(baseTxn({ betaOnly: "true" })).betaOnly, false);
  });

  it("非对象输入 throw", () => {
    assert.throws(() => serializeTransaction(null), /expected an object/);
    assert.throws(() => serializeTransaction([]), /expected an object/);
  });
});

describe("writeTransaction / readTransaction / clearTransaction", () => {
  it("原子写入后可读回,内容经白名单序列化", async (t) => {
    const dir = await withTmpDir(t);
    const filePath = path.join(dir, "control", "update-transaction.json");
    await writeTransaction(filePath, baseTxn({ token: "SECRET" }));
    const txn = await readTransaction(filePath);
    assert.equal(txn.state, "downloaded");
    assert.equal(txn.targetProductVersion, "MW-V1.0.2");
    assert.equal(txn.betaOnly, true, "内测标注随事务落盘,重启恢复完成提示据此还原文案");
    assert.equal(txn.token, undefined);
  });

  it("目录不存在时自动创建;写入后无残留 .tmp 文件", async (t) => {
    const dir = await withTmpDir(t);
    const filePath = path.join(dir, "deep", "nested", "update-transaction.json");
    await writeTransaction(filePath, baseTxn());
    const entries = await readdir(path.join(dir, "deep", "nested"));
    assert.deepEqual(entries, ["update-transaction.json"]);
  });

  it("新建目录只有当前用户可访问", { skip: process.platform === "win32" }, async (t) => {
    const dir = await withTmpDir(t);
    const file = path.join(dir, "root", "control", "txn.json");
    await writeTransaction(file, baseTxn());
    assert.equal((await stat(path.join(dir, "root"))).mode & 0o777, 0o700);
    assert.equal((await stat(path.dirname(file))).mode & 0o777, 0o700);
  });

  it("写入失败时不留下临时文件", async (t) => {
    const dir = await withTmpDir(t);
    const file = path.join(dir, "txn.json");
    await mkdir(file);
    await assert.rejects(writeTransaction(file, baseTxn()));
    assert.deepEqual(await readdir(dir), ["txn.json"]);
  });

  it("文件不存在 read 返回 null;损坏文件抛错", async (t) => {
    const dir = await withTmpDir(t);
    const missing = path.join(dir, "missing.json");
    assert.equal(await readTransaction(missing), null);

    const corrupt = path.join(dir, "corrupt.json");
    await import("node:fs/promises").then((fs) => fs.writeFile(corrupt, "{not json"));
    await assert.rejects(readTransaction(corrupt), /corrupt transaction file/);
  });

  it("clearTransaction 幂等(文件不存在不报错)", async (t) => {
    const dir = await withTmpDir(t);
    const filePath = path.join(dir, "update-transaction.json");
    await clearTransaction(filePath);
    await writeTransaction(filePath, baseTxn());
    await clearTransaction(filePath);
    assert.equal(await readTransaction(filePath), null);
    await clearTransaction(filePath);
  });
});

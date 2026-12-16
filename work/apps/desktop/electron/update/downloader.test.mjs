// downloader.mjs：断点续传下载器的本地 HTTP 测试。
//
// 用 node:http 起临时端口的 Range 服务器，覆盖：全新下载 / 断点续传 / 200 清空重下 /
// 超大小失败 / 有限退避 / 中止。

import { describe, it, before, after } from "node:test";
import assert from "node:assert/strict";
import { createWriteStream } from "node:fs";
import { createServer } from "node:http";
import { mkdtemp, readFile, rm, writeFile, access } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import { downloadArtifact } from "./downloader.mjs";

/** 生成确定性的伪随机字节。 */
function makeBuffer(size) {
  const buf = Buffer.alloc(size);
  for (let i = 0; i < size; i += 1) {
    buf[i] = (i * 37 + 11) % 256;
  }
  return buf;
}

/** 监听临时端口并返回端口号。 */
async function listen(server) {
  await new Promise((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
  const address = server.address();
  return typeof address === "object" && address !== null ? address.port : 0;
}

/** 起一个支持 Range 的本地服务器；ignoreRange=true 时无视 Range 一律 200 全量。 */
async function startServer(buffer, { ignoreRange = false } = {}) {
  const server = createServer((req, res) => {
    const rangeHeader = req.headers.range;
    const match = ignoreRange ? null : rangeHeader?.match(/^bytes=(\d+)-$/);
    if (match) {
      const start = Number(match[1]);
      if (start >= buffer.length) {
        res.writeHead(416, { "Content-Range": `bytes */${buffer.length}` });
        res.end();
        return;
      }
      const chunk = buffer.subarray(start);
      res.writeHead(206, {
        "Content-Range": `bytes ${start}-${buffer.length - 1}/${buffer.length}`,
        "Content-Length": chunk.length,
        "Accept-Ranges": "bytes",
      });
      res.end(chunk);
      return;
    }
    res.writeHead(200, {
      "Content-Length": buffer.length,
      "Accept-Ranges": "bytes",
    });
    res.end(buffer);
  });
  const port = await listen(server);
  return {
    port,
    url: `http://127.0.0.1:${port}/package`,
    close: () => new Promise((resolve) => server.close(resolve)),
  };
}

async function exists(filePath) {
  try {
    await access(filePath);
    return true;
  } catch {
    return false;
  }
}

describe("downloadArtifact", () => {
  let server;
  let buffer;
  let targetDir;

  before(async () => {
    buffer = makeBuffer(200_000);
    server = await startServer(buffer);
    targetDir = await mkdtemp(path.join(os.tmpdir(), "mw-dl-"));
  });

  after(async () => {
    await server.close();
    await rm(targetDir, { recursive: true, force: true });
  });

  it("全新下载：size 正确、resumedFrom=0、内容与源一致", async () => {
    const dir = path.join(targetDir, "fresh");
    const result = await downloadArtifact({ url: server.url, targetDir: dir, expectedSize: buffer.length });
    assert.equal(result.size, buffer.length);
    assert.equal(result.resumedFrom, 0);
    const downloaded = await readFile(path.join(dir, "package.part"));
    assert.deepEqual(downloaded, buffer);
  });

  it("断点续传：预置 .part 前缀后追加，resumedFrom=断点", async () => {
    const dir = path.join(targetDir, "resume");
    const { mkdir } = await import("node:fs/promises");
    await mkdir(dir, { recursive: true });
    const k = 100_000;
    await writeFile(path.join(dir, "package.part"), buffer.subarray(0, k));

    const result = await downloadArtifact({ url: server.url, targetDir: dir, expectedSize: buffer.length });
    assert.equal(result.size, buffer.length);
    assert.equal(result.resumedFrom, k);
    const downloaded = await readFile(path.join(dir, "package.part"));
    assert.deepEqual(downloaded, buffer);
  });

  it("服务器忽略 Range（200）：清空重下，resumedFrom=0", async () => {
    const dir = path.join(targetDir, "restart");
    const { mkdir } = await import("node:fs/promises");
    await mkdir(dir, { recursive: true });
    // 预置一份错误的 .part，验证被清空
    await writeFile(path.join(dir, "package.part"), Buffer.from("stale-garbage-data-that-must-go"));

    const ignore = await startServer(buffer, { ignoreRange: true });
    try {
      const result = await downloadArtifact({ url: ignore.url, targetDir: dir, expectedSize: buffer.length });
      assert.equal(result.size, buffer.length);
      assert.equal(result.resumedFrom, 0);
      const downloaded = await readFile(path.join(dir, "package.part"));
      assert.deepEqual(downloaded, buffer);
    } finally {
      await ignore.close();
    }
  });

  it("超过 expectedSize：确定性失败、删除 .part、不退避重试", async () => {
    const dir = path.join(targetDir, "oversize");
    const sleepCalls = [];
    const sleep = async (ms) => {
      sleepCalls.push(ms);
    };
    await assert.rejects(
      downloadArtifact({
        url: server.url,
        targetDir: dir,
        expectedSize: buffer.length - 1,
        sleep,
        backoffDelays: [1, 2, 3],
      }),
      /exceeds expected/,
    );
    assert.equal(sleepCalls.length, 0, "确定性错误不应触发退避重试");
    assert.equal(await exists(path.join(dir, "package.part")), false, ".part 应被删除");
  });

  it("下载到网页（200 + text/html 小页面）：确定性失败，错误信息带 HTTP 状态与 content-type", async () => {
    const html = Buffer.from("<!doctype html><html><body>login page</body></html>", "utf8");
    const page = createServer((_req, res) => {
      res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
      res.end(html);
    });
    const port = await listen(page);
    const dir = path.join(targetDir, "html-page");
    const sleepCalls = [];
    const sleep = async (ms) => {
      sleepCalls.push(ms);
    };
    try {
      await assert.rejects(
        downloadArtifact({
          url: `http://127.0.0.1:${port}/installer-1.1.0.exe`,
          targetDir: dir,
          expectedSize: 838860800,
          sleep,
          backoffDelays: [1, 2, 3],
        }),
        /received \d+ bytes, expected 838860800 \(HTTP 200, text\/html; charset=utf-8\)/,
      );
      assert.equal(sleepCalls.length, 0, "确定性错误不应触发退避重试");
      assert.equal(await exists(path.join(dir, "package.part")), false, ".part 应被删除");
    } finally {
      await new Promise((resolve) => page.close(resolve));
    }
  });

  it("非 2xx：按 backoffDelays 有限退避，超次后抛错", async () => {
    const dir = path.join(targetDir, "backoff");
    const failing = createServer((_req, res) => {
      res.writeHead(500, { "Content-Type": "text/plain" });
      res.end("boom");
    });
    const port = await listen(failing);

    const sleepCalls = [];
    const sleep = async (ms) => {
      sleepCalls.push(ms);
    };
    const logs = [];
    try {
      await assert.rejects(
        downloadArtifact({
          url: `http://127.0.0.1:${port}/package`,
          targetDir: dir,
          expectedSize: buffer.length,
          sleep,
          backoffDelays: [1, 2, 3],
          log: (message) => logs.push(message),
        }),
        /after 4 attempts/,
      );
      assert.deepEqual(sleepCalls, [1, 2, 3]);
      // 每次失败尝试与退避等待都留诊断痕迹（§重试纪律：[retry] label attempt n/max）。
      const failed = logs.filter((line) => /failed/.test(line));
      const waits = logs.filter((line) => /in \d+ms$/.test(line));
      assert.equal(failed.length, 4);
      assert.match(failed[0], /^\[retry\] update-download attempt 1\/4 failed/);
      assert.match(failed[3], /^\[retry\] update-download attempt 4\/4 failed/);
      assert.deepEqual(
        waits.map((line) => Number(line.match(/in (\d+)ms$/)?.[1])),
        [1, 2, 3],
      );
    } finally {
      await new Promise((resolve) => failing.close(resolve));
    }
  });

  it("AbortSignal 触发中止", async () => {
    const dir = path.join(targetDir, "abort");
    const controller = new AbortController();
    // 一个永不结束、但能响应中止的服务器
    const slow = createServer((_req, res) => {
      res.writeHead(200, { "Content-Length": buffer.length });
      const timer = setInterval(() => res.write(buffer.subarray(0, 1000)), 5);
      res.on("close", () => clearInterval(timer));
    });
    const port = await listen(slow);
    try {
      const p = downloadArtifact({
        url: `http://127.0.0.1:${port}/package`,
        targetDir: dir,
        expectedSize: buffer.length,
        signal: controller.signal,
        backoffDelays: [1, 2],
      });
      setTimeout(() => controller.abort(), 20);
      await assert.rejects(p, /aborted|abort/i);
    } finally {
      await new Promise((resolve) => slow.close(resolve));
    }
  });
});

describe("downloadArtifact 写盘失败", () => {
  /** 真实 WriteStream + 假 fs：不写盘地触发错误事件。 */
  function failingStreamFactory(fakeFs) {
    return (filePath, options) => createWriteStream(filePath, { ...options, fs: { close: (_fd, cb) => cb(null), ...fakeFs } });
  }

  async function downloadWith(fakeFs) {
    const dir = await mkdtemp(path.join(os.tmpdir(), "update-dl-fail-"));
    const uncaught = [];
    const onUncaught = (err) => uncaught.push(err);
    process.on("uncaughtException", onUncaught);
    let fetchCount = 0;
    try {
      const error = await downloadArtifact({
        url: "http://example.invalid/package",
        targetDir: path.join(dir, "1.0.2"),
        expectedSize: 16,
        fetchImpl: async () => {
          fetchCount += 1;
          return new Response(Buffer.alloc(16));
        },
        sleep: async () => {},
        backoffDelays: [1],
        createWriteStreamImpl: failingStreamFactory(fakeFs),
      }).then(() => null, (err) => err);
      await new Promise((resolve) => setImmediate(resolve));
      return { dir, error, uncaught, fetchCount };
    } finally {
      process.off("uncaughtException", onUncaught);
    }
  }

  it("ENOSPC 是永久错误：不重试、不留 .part、不产生未捕获异常", async () => {
    const { dir, error, uncaught, fetchCount } = await downloadWith({
      open: (_path, _flags, _mode, cb) => cb(null, 99),
      write: (_fd, _buffer, _offset, _length, _position, cb) =>
        cb(Object.assign(new Error("no space left on device"), { code: "ENOSPC" })),
    });
    assert.match(error.message, /no space left/);
    assert.equal(fetchCount, 1);
    assert.deepEqual(uncaught, []);
    await assert.rejects(access(path.join(dir, "1.0.2", "package.part")));
    await rm(dir, { recursive: true, force: true });
  });

  it("目录被清理导致打开失败：按失败返回，不产生未捕获异常", async () => {
    const { dir, error, uncaught } = await downloadWith({
      open: (_path, _flags, _mode, cb) => cb(Object.assign(new Error("gone"), { code: "ENOENT" })),
      write: (_fd, _buffer, _offset, _length, _position, cb) => cb(null, 0),
    });
    assert.ok(error instanceof Error);
    assert.deepEqual(uncaught, []);
    await rm(dir, { recursive: true, force: true });
  });
});

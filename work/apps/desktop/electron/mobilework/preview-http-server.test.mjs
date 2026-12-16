import { describe, it, afterEach } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, writeFile, symlink, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import {
  MAX_CONCURRENT_PREVIEW_SERVERS,
  cleanupPreviewResources,
  handlePreviewHttpRequest,
  parsePreviewHttpPath,
  registerPreviewDirectory,
  revokePreviewDirectory,
  setPreviewServerLogger,
  _previewServerCount,
  _previewServerPort,
} from "./preview-http-server.mjs";

/**
 * 预览 HTTP server 池。
 *
 * 路径校验的三重防线在 `preview-directory-registry.test.mjs` 里已锁；本文件测承载层
 * 特有的部分：端口起停、并发上限淘汰、**跨 handle 访问被拒**、以及请求语义
 * （405 / 404 / Range / MIME）。
 */

const dirs = [];

async function tempDirWith(files) {
  const root = await mkdtemp(path.join(os.tmpdir(), "preview-http-"));
  dirs.push(root);
  for (const [rel, content] of Object.entries(files)) {
    const target = path.join(root, rel);
    await mkdir(path.dirname(target), { recursive: true });
    await writeFile(target, content, "utf8");
  }
  return root;
}

afterEach(async () => {
  await cleanupPreviewResources();
  await Promise.all(dirs.splice(0).map((d) => rm(d, { recursive: true, force: true })));
});

const HANDLE_A = "a".repeat(32);

describe("parsePreviewHttpPath", () => {
  it("首段必须是合法 handle", () => {
    assert.equal(parsePreviewHttpPath(`/${HANDLE_A}/index.html`)?.handle, HANDLE_A);
    assert.equal(parsePreviewHttpPath("/not-a-handle/index.html"), null);
    assert.equal(parsePreviewHttpPath("/ABCDEF0123456789abcdef0123456789/x"), null); // 大写非法
    assert.equal(parsePreviewHttpPath("/"), null);
    assert.equal(parsePreviewHttpPath(""), null);
  });

  it("目录根按 index.html 处理", () => {
    assert.equal(parsePreviewHttpPath(`/${HANDLE_A}`)?.relativePath, "index.html");
    assert.equal(parsePreviewHttpPath(`/${HANDLE_A}/`)?.relativePath, "index.html");
  });

  it("查询串与 hash 不参与文件定位", () => {
    assert.equal(parsePreviewHttpPath(`/${HANDLE_A}/a.js?v=1#x`)?.relativePath, "a.js");
  });

  it("穿越段一律拒绝", () => {
    for (const bad of ["/../x", "/%2e%2e/x", "/%2f/x", "/%5c/x", "/%00", "/a/../../x"]) {
      assert.equal(parsePreviewHttpPath(`/${HANDLE_A}${bad}`), null, `应拒绝 ${bad}`);
    }
  });
});

describe("预览 HTTP server 池", () => {
  it("登记后端口可用，能取到文件；revoke 后端口真的关闭", async () => {
    const root = await tempDirWith({ "index.html": "<h1>hi</h1>", "style.css": "body{color:red}" });
    const { handle, resourceBaseUrl } = await registerPreviewDirectory(root);

    assert.match(resourceBaseUrl, new RegExp(`^http://127\\.0\\.0\\.1:\\d+/${handle}/$`));
    const port = _previewServerPort(handle);
    assert.ok(port && port > 0);

    const html = await fetch(`${resourceBaseUrl}index.html`);
    assert.equal(html.status, 200);
    assert.equal(html.headers.get("content-type"), "text/html; charset=utf-8");
    assert.equal(await html.text(), "<h1>hi</h1>");

    // 目录根回退到 index.html
    const root200 = await fetch(resourceBaseUrl);
    assert.equal(root200.status, 200);

    const css = await fetch(`${resourceBaseUrl}style.css`);
    assert.equal(css.status, 200);
    assert.equal(css.headers.get("content-type"), "text/css; charset=utf-8");
    assert.equal(css.headers.get("x-content-type-options"), "nosniff");

    assert.equal(await revokePreviewDirectory(handle), true);
    assert.equal(_previewServerPort(handle), null);
    await assert.rejects(() => fetch(`http://127.0.0.1:${port}/${handle}/index.html`));
  });

  it("每个预览拿到不同端口——这是选定的隔离粒度", async () => {
    const a = await tempDirWith({ "index.html": "a" });
    const b = await tempDirWith({ "index.html": "b" });
    const first = await registerPreviewDirectory(a);
    const second = await registerPreviewDirectory(b);

    assert.notEqual(_previewServerPort(first.handle), _previewServerPort(second.handle));
    assert.equal(await (await fetch(`${first.resourceBaseUrl}index.html`)).text(), "a");
    assert.equal(await (await fetch(`${second.resourceBaseUrl}index.html`)).text(), "b");
  });

  it("跨 handle 访问被拒——即便端口对，handle 不对也 404", async () => {
    const a = await tempDirWith({ "index.html": "a" });
    const b = await tempDirWith({ "secret.txt": "s" });
    const first = await registerPreviewDirectory(a);
    const second = await registerPreviewDirectory(b);
    const portA = _previewServerPort(first.handle);

    const crossed = await fetch(`http://127.0.0.1:${portA}/${second.handle}/secret.txt`);
    assert.equal(crossed.status, 404);
  });

  it("超出并发上限时淘汰最早的，并留下日志", async () => {
    const logs = [];
    setPreviewServerLogger({ log: (m) => logs.push(m) });
    try {
      const handles = [];
      for (let i = 0; i <= MAX_CONCURRENT_PREVIEW_SERVERS; i += 1) {
        const dir = await tempDirWith({ "index.html": String(i) });
        handles.push((await registerPreviewDirectory(dir)).handle);
      }
      // 最早那个应被淘汰，总数不超过上限。
      assert.equal(_previewServerCount(), MAX_CONCURRENT_PREVIEW_SERVERS);
      assert.equal(_previewServerPort(handles[0]), null);
      assert.ok(logs.some((m) => m.includes("并发上限")), "淘汰必须留日志，不做静默截断");
    } finally {
      setPreviewServerLogger(null);
    }
  });

  it("404 / 405 / 符号链接", async () => {
    const root = await tempDirWith({ "index.html": "x" });
    const outside = await tempDirWith({ "secret.txt": "s" });
    await symlink(path.join(outside, "secret.txt"), path.join(root, "linked.txt"));
    const { handle, resourceBaseUrl } = await registerPreviewDirectory(root);

    assert.equal((await fetch(`${resourceBaseUrl}missing.html`)).status, 404);
    assert.equal((await fetch(`${resourceBaseUrl}linked.txt`)).status, 404);

    const post = await fetch(`${resourceBaseUrl}index.html`, { method: "POST" });
    assert.equal(post.status, 405);
    assert.equal(post.headers.get("allow"), "GET, HEAD");

    const head = await fetch(`${resourceBaseUrl}index.html`, { method: "HEAD" });
    assert.equal(head.status, 200);
    assert.equal(await head.text(), "");

    // handler 层直接断言跨 handle 拒绝（不经网络）。
    const wrong = await handlePreviewHttpRequest(
      { method: "GET", url: `/${HANDLE_A}/index.html` },
      handle,
    );
    assert.equal(wrong.status, 404);
  });

  it("Range：合法区间 206，非法 416", async () => {
    const root = await tempDirWith({ "data.bin": "0123456789" });
    const { resourceBaseUrl } = await registerPreviewDirectory(root);

    const ranged = await fetch(`${resourceBaseUrl}data.bin`, { headers: { Range: "bytes=2-5" } });
    assert.equal(ranged.status, 206);
    assert.equal(await ranged.text(), "2345");

    const bad = await fetch(`${resourceBaseUrl}data.bin`, { headers: { Range: "bytes=99-200" } });
    assert.equal(bad.status, 416);
  });

  it("登记返回 resourceBaseUrl，不额外回传过期信息", async () => {
    const root = await tempDirWith({ "index.html": "x" });
    const registered = await registerPreviewDirectory(root);
    assert.deepEqual(Object.keys(registered).sort(), ["handle", "resourceBaseUrl"]);
  });

  it("并发上限：淘汰最早登记的预览并记录日志", async () => {
    const logs = [];
    setPreviewServerLogger({ log: (m) => logs.push(m) });
    try {
      const oldest = await registerPreviewDirectory(await tempDirWith({ "index.html": "old" }));
      for (let i = 0; i < MAX_CONCURRENT_PREVIEW_SERVERS; i += 1) {
        await registerPreviewDirectory(await tempDirWith({ "index.html": String(i) }));
      }
      assert.equal(_previewServerPort(oldest.handle), null, "最早登记的预览应被淘汰");
      assert.equal(_previewServerCount(), MAX_CONCURRENT_PREVIEW_SERVERS);
      assert.ok(logs.some((m) => m.includes("淘汰最早的预览")), "日志应写明淘汰动作");
    } finally {
      setPreviewServerLogger(null);
    }
  });

  it("cleanupPreviewResources 关闭全部 server", async () => {
    const a = await tempDirWith({ "index.html": "a" });
    const b = await tempDirWith({ "index.html": "b" });
    await registerPreviewDirectory(a);
    const second = await registerPreviewDirectory(b);
    const port = _previewServerPort(second.handle);
    assert.equal(_previewServerCount(), 2);

    await cleanupPreviewResources();
    assert.equal(_previewServerCount(), 0);
    await assert.rejects(() => fetch(`http://127.0.0.1:${port}/${second.handle}/index.html`));
  });

  it("目录非法时不留幽灵条目", async () => {
    await assert.rejects(() => registerPreviewDirectory("relative/dir"), /预览资源目录无效/);
    assert.equal(_previewServerCount(), 0);
  });
});

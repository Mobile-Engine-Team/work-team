import assert from "node:assert/strict";
import { mkdtemp, mkdir, rm, symlink, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import {
  MOBILEWORK_SHELL_HOST,
  MOBILEWORK_SHELL_SCHEME,
} from "@openwork/mobilework-paths/constants";

import {
  handleShellRequest,
  installShellProtocol,
  parseShellPath,
  resolveShellTarget,
  SHELL_PRIVILEGES,
} from "./shell-protocol.mjs";

function request(url, method = "GET") {
  return { url, method, headers: { get: () => null } };
}

async function createFixture(t) {
  const root = await mkdtemp(path.join(os.tmpdir(), "mw-shell-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  await mkdir(path.join(root, "assets"), { recursive: true });
  await writeFile(path.join(root, "index.html"), "<!doctype html><title>MobileWork</title>");
  await writeFile(path.join(root, "assets", "app.js"), "export const ok = true;\n");
  await writeFile(path.join(root, "assets", "app.css"), "body { color: red; }\n");
  await writeFile(path.join(root, "assets", "font.ttf"), Buffer.from([0, 1, 2, 3]));
  await writeFile(path.join(root, "assets", "pixel.png"), Buffer.from([0x89, 0x50]));
  return root;
}

test("只接受固定 host、无凭据/端口、逐段安全的 app-dist 路径", () => {
  assert.deepEqual(
    parseShellPath(`${MOBILEWORK_SHELL_SCHEME}://${MOBILEWORK_SHELL_HOST}/assets/app.js`),
    ["assets", "app.js"],
  );
  assert.deepEqual(
    parseShellPath(`${MOBILEWORK_SHELL_SCHEME}://${MOBILEWORK_SHELL_HOST}/index.html#/session`),
    ["index.html"],
  );

  for (const url of [
    "file:///opt/MobileWork/app-dist/index.html",
    `${MOBILEWORK_SHELL_SCHEME}://evil/index.html`,
    `${MOBILEWORK_SHELL_SCHEME}://${MOBILEWORK_SHELL_HOST}:80/index.html`,
    `${MOBILEWORK_SHELL_SCHEME}://${MOBILEWORK_SHELL_HOST}/assets%2Fapp.js`,
    `${MOBILEWORK_SHELL_SCHEME}://${MOBILEWORK_SHELL_HOST}/assets%5Capp.js`,
    `${MOBILEWORK_SHELL_SCHEME}://${MOBILEWORK_SHELL_HOST}/assets//app.js`,
    `${MOBILEWORK_SHELL_SCHEME}://${MOBILEWORK_SHELL_HOST}/assets/`,
    `${MOBILEWORK_SHELL_SCHEME}://${MOBILEWORK_SHELL_HOST}/assets/app.js%00.png`,
    "not a url",
  ]) {
    assert.equal(parseShellPath(url), null, url);
  }
});

test("按扩展名给 MIME，并给跨源模块脚本所需的 CORS 头", async (t) => {
  const root = await createFixture(t);

  const html = await handleShellRequest(root, request(`${MOBILEWORK_SHELL_SCHEME}://${MOBILEWORK_SHELL_HOST}/index.html`));
  assert.equal(html.status, 200);
  assert.equal(html.headers.get("content-type"), "text/html; charset=utf-8");
  assert.equal(html.headers.get("access-control-allow-origin"), "*");
  assert.equal(html.headers.get("x-content-type-options"), "nosniff");

  const js = await handleShellRequest(root, request(`${MOBILEWORK_SHELL_SCHEME}://${MOBILEWORK_SHELL_HOST}/assets/app.js`));
  assert.equal(js.status, 200);
  assert.equal(js.headers.get("content-type"), "text/javascript; charset=utf-8");
  assert.equal(await js.text(), "export const ok = true;\n");

  const font = await handleShellRequest(root, request(`${MOBILEWORK_SHELL_SCHEME}://${MOBILEWORK_SHELL_HOST}/assets/font.ttf`));
  assert.equal(font.status, 200);
  assert.equal(font.headers.get("content-type"), "font/ttf");

  const png = await handleShellRequest(root, request(`${MOBILEWORK_SHELL_SCHEME}://${MOBILEWORK_SHELL_HOST}/assets/pixel.png`));
  assert.equal(png.status, 200);
  assert.equal(png.headers.get("content-type"), "image/png");
});

test("HEAD 返回头但无 body；目录/缺失/符号链接/非法方法一律拒绝", async (t) => {
  const root = await createFixture(t);
  const outside = await mkdtemp(path.join(os.tmpdir(), "mw-shell-outside-"));
  t.after(() => rm(outside, { recursive: true, force: true }));
  await writeFile(path.join(outside, "secret.txt"), "secret");
  await symlink(path.join(outside, "secret.txt"), path.join(root, "assets", "leak.txt"));

  const head = await handleShellRequest(root, request(`${MOBILEWORK_SHELL_SCHEME}://${MOBILEWORK_SHELL_HOST}/assets/app.js`, "HEAD"));
  assert.equal(head.status, 200);
  assert.equal(head.headers.get("content-length"), String("export const ok = true;\n".length));
  assert.equal(await head.text(), "");

  for (const url of [
    `${MOBILEWORK_SHELL_SCHEME}://${MOBILEWORK_SHELL_HOST}/assets`,
    `${MOBILEWORK_SHELL_SCHEME}://${MOBILEWORK_SHELL_HOST}/assets/leak.txt`,
    `${MOBILEWORK_SHELL_SCHEME}://${MOBILEWORK_SHELL_HOST}/missing.js`,
    `${MOBILEWORK_SHELL_SCHEME}://evil/index.html`,
  ]) {
    assert.equal((await handleShellRequest(root, request(url))).status, 404, url);
  }

  const post = await handleShellRequest(root, request(`${MOBILEWORK_SHELL_SCHEME}://${MOBILEWORK_SHELL_HOST}/assets/app.js`, "POST"));
  assert.equal(post.status, 405);
  assert.equal(post.headers.get("allow"), "GET, HEAD");
});

test("协议注册：standard + codeCache，且 handler 绑定 app-dist 根", async (t) => {
  const root = await createFixture(t);
  let registeredScheme = "";
  /** @type {((request: { url: string, method: string, headers: { get: () => null } }) => Promise<Response>) | null} */
  let registeredHandler = null;
  installShellProtocol({
    handle(scheme, handler) {
      registeredScheme = scheme;
      registeredHandler = handler;
    },
  }, root);

  assert.equal(registeredScheme, MOBILEWORK_SHELL_SCHEME);
  const handler = registeredHandler;
  assert.equal(typeof handler, "function");
  if (typeof handler !== "function") return;
  assert.equal(SHELL_PRIVILEGES.standard, true);
  assert.equal(SHELL_PRIVILEGES.codeCache, true);
  assert.equal(SHELL_PRIVILEGES.corsEnabled, true);

  const response = await handler(request(`${MOBILEWORK_SHELL_SCHEME}://${MOBILEWORK_SHELL_HOST}/assets/app.js`));
  assert.equal(response.status, 200);
  assert.equal(await response.text(), "export const ok = true;\n");

  // URL 解析器会先把 %2e%2e 归一成 .. 再消解；落到 app-dist 根内的 etc/passwd，
  // 不能逃到父目录。父目录里的同名文件也必须 404。
  assert.equal(
    (await handleShellRequest(root, request(`${MOBILEWORK_SHELL_SCHEME}://${MOBILEWORK_SHELL_HOST}/%2e%2e/secret.txt`))).status,
    404,
  );
});

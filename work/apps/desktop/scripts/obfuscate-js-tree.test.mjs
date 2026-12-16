import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import path from "node:path";
import test from "node:test";

import { obfuscateJsTree } from "./obfuscate-js-tree.mjs";

const artifacts = path.resolve(import.meta.dirname, "../../../.codex-artifacts/obfuscate-js-tree-tests");
const require = createRequire(import.meta.url);

test("混淆保留导出名与 JSON import，并重命名局部标识符", async (t) => {
  await mkdir(artifacts, { recursive: true });
  const root = await mkdtemp(path.join(artifacts, "case-"));
  t.after(() => rm(root, { recursive: true, force: true }));

  await writeFile(path.join(root, "package.json"), JSON.stringify({ type: "module" }), "utf8");
  await writeFile(path.join(root, "data.json"), JSON.stringify({ value: 1 }), "utf8");
  await writeFile(
    path.join(root, "sample.js"),
    [
      'import data from "./data.json" with { type: "json" };',
      "export function keepMe(value) {",
      "  return `${value}:${data.value}:KEEP_ME`;",
      "}",
      "",
    ].join("\n"),
    "utf8",
  );

  const result = obfuscateJsTree(root);
  assert.equal(result.files, 1);
  assert.ok(result.bytesAfter > 0);

  const output = await readFile(path.join(root, "sample.js"), "utf8");
  assert.match(output, /keepMe/);
  assert.match(output, /mw_/);
  assert.match(output, /with\s*\{\s*type:\s*['"]json['"]\s*\}/);
});

test("空目录直接失败，空文件跳过", async (t) => {
  await mkdir(artifacts, { recursive: true });
  const root = await mkdtemp(path.join(artifacts, "case-"));
  t.after(() => rm(root, { recursive: true, force: true }));

  assert.throws(() => obfuscateJsTree(root), /没有找到可混淆的 JS 产物/);

  await writeFile(path.join(root, "package.json"), JSON.stringify({ type: "module" }), "utf8");
  await writeFile(path.join(root, "empty.js"), "", "utf8");
  const result = obfuscateJsTree(root);
  assert.equal(result.files, 1);
  assert.equal(result.bytesAfter, 0);
});

test("CJS 产物混淆后仍可 require", async (t) => {
  await mkdir(artifacts, { recursive: true });
  const root = await mkdtemp(path.join(artifacts, "case-cjs-"));
  t.after(() => rm(root, { recursive: true, force: true }));

  await writeFile(
    path.join(root, "sample.cjs"),
    'module.exports = { keepMe(value) { return `${value}:KEEP_ME`; } };\n',
    "utf8",
  );

  const result = obfuscateJsTree(root, { extensions: [".cjs"] });
  assert.equal(result.files, 1);

  const mod = require(path.join(root, "sample.cjs"));
  assert.equal(mod.keepMe("v"), "v:KEEP_ME");
});

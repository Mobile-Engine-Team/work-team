import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import test from "node:test";

import { minifyServerDist } from "./minify-server.mjs";

const artifacts = path.resolve(import.meta.dirname, "../../../.codex-artifacts/minify-server-tests");

test("去注释、保留字符串与导出名，并补回 JSON import attribute", async (t) => {
  await mkdir(artifacts, { recursive: true });
  const root = await mkdtemp(path.join(artifacts, "case-"));
  t.after(() => rm(root, { recursive: true, force: true }));

  await writeFile(path.join(root, "package.json"), JSON.stringify({ type: "module" }), "utf8");
  await writeFile(path.join(root, "data.json"), JSON.stringify({ value: 1 }), "utf8");
  await writeFile(
    path.join(root, "sample.js"),
    [
      "// 这段注释必须消失",
      'import data from "./data.json" with { type: "json" };',
      "export function keepMe(value) {",
      "  return `${value}:${data.value}:KEEP_ME`;",
      "}",
      "const notice = 'import x from \"./fake.json\" failed';",
      "",
    ].join("\n"),
    "utf8",
  );

  const result = minifyServerDist(root);
  assert.equal(result.files, 1);
  assert.ok(result.bytesAfter < result.bytesBefore);

  const output = await readFile(path.join(root, "sample.js"), "utf8");
  assert.doesNotMatch(output, /这段注释必须消失/);
  assert.match(output, /KEEP_ME/);
  assert.match(output, /keepMe/);
  assert.match(output, /with \{ type: "json" \}/);
  assert.match(output, /import x from "\.\/fake\.json"/);
  assert.doesNotMatch(output, /import x from "\.\/fake\.json" with/);
});

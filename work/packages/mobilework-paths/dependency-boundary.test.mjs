import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

// Zero-dependency entry contract: index.mjs / constants.mjs / skill-entry.mjs are inlined by
// `bun build --target node` into self-contained opencode plugin bundles, so
// any third-party import here breaks those bundles at runtime (issue #388).
// JSONC config helpers that need jsonc-parser live in config.mjs instead
// (@openwork/mobilework-paths/config).
const here = path.dirname(fileURLToPath(import.meta.url));

function referencedSpecifiers(fileName) {
  const source = readFileSync(path.join(here, fileName), "utf8");
  const specifiers = [];
  for (const match of source.matchAll(/from\s*"([^"]+)"/g)) {
    specifiers.push(match[1]);
  }
  for (const match of source.matchAll(/import\s*"([^"]+)"/g)) {
    specifiers.push(match[1]);
  }
  return specifiers;
}

describe("dependency boundary", () => {
  it("directory-identity.mjs 零 import（渲染层与插件 bundle 都要能直接内联）", () => {
    assert.deepEqual(referencedSpecifiers("directory-identity.mjs"), []);
  });

  for (const fileName of ["index.mjs", "constants.mjs", "skill-entry.mjs"]) {
    it(`${fileName} 只引用 Node 内建模块与受同一边界测试约束的包内模块`, () => {
      const specifiers = referencedSpecifiers(fileName);
      if (fileName === "index.mjs") assert.ok(specifiers.length > 0);
      for (const specifier of specifiers) {
        assert.ok(
          specifier.startsWith("node:") || specifier === "./constants.mjs" || specifier === "./skill-entry.mjs",
          `${fileName} references forbidden specifier: ${specifier}`,
        );
      }
    });
  }
});

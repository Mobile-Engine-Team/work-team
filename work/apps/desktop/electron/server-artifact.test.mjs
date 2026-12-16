import { test } from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { resolveServerArtifact } from "./server-artifact.mjs";

const root = path.dirname(fileURLToPath(import.meta.url));
const relative = "service/prompt-enhancement-entry.js";
const dev = path.resolve(root, "../../server/dist", relative);
const bundled = path.resolve(root, "../server/dist", relative);
const resourceRoot = path.resolve(root, "test-resources");
const resource = path.resolve(resourceRoot, "server/dist", relative);
for (const [isDev, expected] of [[true, dev], [false, bundled]]) {
  test(`server library prefers the ${isDev ? "development" : "packaged"} artifact`, () => {
    assert.equal(resolveServerArtifact(relative, { isDev, resourcesPath: resourceRoot, exists: () => true }), expected);
  });
}
test("packaged resource fallback and unavailable library are explicit", () => {
  assert.equal(resolveServerArtifact(relative, { isDev: false, resourcesPath: resourceRoot, exists: (p) => p === resource }), resource);
  assert.throws(() => resolveServerArtifact(relative, { exists: () => false }), /Server artifact unavailable/);
});

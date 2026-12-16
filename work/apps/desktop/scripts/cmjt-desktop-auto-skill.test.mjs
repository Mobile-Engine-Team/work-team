import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SKILL_DIR = path.join(
  HERE,
  "..",
  "resources",
  "presets",
  "skills",
  "cmjt-desktop-auto",
);
const SKILL = path.join(SKILL_DIR, "SKILL.md");
const REQUIREMENTS = path.join(SKILL_DIR, "requirements.lock");

test("bundles the cmjt-desktop-auto wheel pinned by SKILL.md", async () => {
  const skill = await readFile(SKILL, "utf8");
  const wheelName = skill.match(/^wheel = Path\("([^"/\\]+\.whl)"\)$/m)?.[1];
  const expected = skill.match(/^expected = "([0-9a-f]{64})"$/m)?.[1];

  assert.ok(wheelName, "SKILL.md must declare a local wheel filename");
  assert.ok(expected, "SKILL.md must declare a lowercase SHA-256 digest");

  const digest = createHash("sha256")
    .update(await readFile(path.join(SKILL_DIR, wheelName)))
    .digest("hex");
  assert.equal(digest, expected);
});

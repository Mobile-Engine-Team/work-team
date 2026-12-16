import assert from "node:assert/strict";
import test from "node:test";

import {
  manifestOnlyPresetSkills,
  preservedUnpublishedSkillIds,
  publicPresetSkill,
  shouldRemovePresetSkillDirectory,
} from "./build-skill-presets-policy.mjs";

test("deduplicates required and legacy unpublished package ids", () => {
  assert.deepEqual(
    preservedUnpublishedSkillIds(
      ["required-skill", "shared-skill"],
      ["legacy-skill", "shared-skill", ""],
    ),
    ["required-skill", "shared-skill", "legacy-skill"],
  );
});

test("removes only unapproved skill package directories", () => {
  const allowed = new Set(["public-skill"]);
  const preserved = new Set(["legacy-skill"]);
  const directory = (name) => ({ name, isDirectory: () => true });
  const file = { name: "loose-file", isDirectory: () => false };

  assert.equal(shouldRemovePresetSkillDirectory(directory("public-skill"), allowed, preserved), false);
  assert.equal(shouldRemovePresetSkillDirectory(directory("legacy-skill"), allowed, preserved), false);
  assert.equal(shouldRemovePresetSkillDirectory(directory("unapproved-skill"), allowed, preserved), true);
  assert.equal(shouldRemovePresetSkillDirectory(file, allowed, preserved), false);
});

test("strips private startup policy from public manifest entries", () => {
  const existing = {
    id: "mobilework-expert-manager",
    packaged: true,
    internal: true,
    requiredAtStartup: true,
  };

  assert.deepEqual(publicPresetSkill(existing), {
    id: "mobilework-expert-manager",
    packaged: true,
  });
  assert.deepEqual(publicPresetSkill(undefined), {});
  assert.equal(existing.internal, true);
  assert.equal(existing.requiredAtStartup, true);
});

test("updates manifest-only policies without external skill sources", () => {
  assert.deepEqual(manifestOnlyPresetSkills([
    { id: "creator", name: "Old", packaged: true, defaultEnabled: false },
    { id: "internal", internal: true, requiredAtStartup: true, defaultEnabled: true },
  ], [
    { id: "creator", name: "Creator", defaultEnabled: true },
  ]), [
    { id: "creator", name: "Old", packaged: true, defaultEnabled: true },
    { id: "internal", internal: true, requiredAtStartup: true, defaultEnabled: true },
  ]);
});

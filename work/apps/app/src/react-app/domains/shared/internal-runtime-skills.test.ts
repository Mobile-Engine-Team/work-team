import { describe, expect, test } from "bun:test";

import {
  isInternalRuntimeSkillId,
  isRequiredSystemSkillId,
  userManageableSkills,
} from "./internal-runtime-skills";

describe("internal runtime skill policy", () => {
  test("hides both legacy skill package ids", () => {
    expect(isInternalRuntimeSkillId("skill-manager")).toBe(true);
    expect(isInternalRuntimeSkillId("skill-creator")).toBe(true);
    expect(isInternalRuntimeSkillId("mobilework-skill-creator")).toBe(false);
    expect(isInternalRuntimeSkillId("mobilework-expert-manager")).toBe(false);
    expect(isInternalRuntimeSkillId("public-skill")).toBe(false);
  });

  test("recognizes required system skills", () => {
    expect(isRequiredSystemSkillId("mindmap")).toBe(true);
    expect(isRequiredSystemSkillId("cmit-browser")).toBe(true);
    expect(isRequiredSystemSkillId("cmjt-desktop-auto")).toBe(true);
    expect(isRequiredSystemSkillId("public-skill")).toBe(false);
  });

  test("filters manifest, legacy id, and name-only internal skills", () => {
    const skills = [
      { id: "public-skill" },
      { id: "private-runtime", internal: true },
      { id: "mobilework-expert-manager" },
      { id: "skill-manager" },
      { id: "skill-creator" },
      { id: "", name: "skill-creator" },
    ];

    expect(userManageableSkills(skills)).toEqual([
      { id: "public-skill" },
      { id: "mobilework-expert-manager" },
    ]);
  });
});

import { describe, expect, test } from "bun:test";

import { resolveSkillConstructionType } from "./skill-construction-type";

describe("resolveSkillConstructionType", () => {
  test("maps API enum values", () => {
    expect(resolveSkillConstructionType("headquarters")).toBe("headquarters");
    expect(resolveSkillConstructionType("provincial")).toBe("provincial");
    expect(resolveSkillConstructionType("external")).toBe("external");
  });

  test("maps Chinese labels from the design", () => {
    expect(resolveSkillConstructionType("总部统建")).toBe("headquarters");
    expect(resolveSkillConstructionType("省专公司")).toBe("provincial");
    expect(resolveSkillConstructionType("外部生态")).toBe("external");
  });

  test("ignores blank and unknown values", () => {
    expect(resolveSkillConstructionType(undefined)).toBeUndefined();
    expect(resolveSkillConstructionType("  ")).toBeUndefined();
    expect(resolveSkillConstructionType("other")).toBeUndefined();
  });
});

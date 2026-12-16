import { describe, expect, test } from "bun:test";

import { isSkillEnabled, isSkillInvokeEnabled } from "./skill-enablement";

describe("isSkillEnabled", () => {
  test("treats explicit enabled:false as off even when installed", () => {
    expect(isSkillEnabled(
      { id: "meeting-and-brief", defaultEnabled: true },
      { "meeting-and-brief": { installed: true, enabled: false } },
    )).toBe(false);
  });

  test("treats installed without enabled flag as on", () => {
    expect(isSkillEnabled(
      { id: "meeting-and-brief", defaultEnabled: false },
      { "meeting-and-brief": { installed: true } },
    )).toBe(true);
  });
});

describe("isSkillInvokeEnabled", () => {
  test("drops skills the registry explicitly disabled", () => {
    expect(isSkillInvokeEnabled("meeting-and-brief", {
      "meeting-and-brief": { installed: true, enabled: false },
    })).toBe(false);
  });

  test("keeps skills with no registry row", () => {
    expect(isSkillInvokeEnabled("workday-calendar", {})).toBe(true);
  });

  test("canonicalizes legacy skill-creator ids", () => {
    expect(isSkillInvokeEnabled("skill-creator", {
      "mobilework-skill-creator": { enabled: false },
    })).toBe(false);
  });
});

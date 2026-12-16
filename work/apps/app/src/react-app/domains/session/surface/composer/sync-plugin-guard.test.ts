import { describe, expect, test } from "bun:test";

import {
  shouldSkipSyncPluginUpdate,
  shouldUpdateSkillChipLabels,
  computeForceRebuild,
  type SyncPluginRefs,
  type SyncPluginProps,
} from "./sync-plugin-guard";

describe("shouldUpdateSkillChipLabels", () => {
  test("no skill chips → skip the editor update", () => {
    expect(shouldUpdateSkillChipLabels([], { skill1: "技能一" })).toBe(false);
  });

  test("new map reference with identical labels → skip the editor update", () => {
    const chips = [{ skillName: "skill1", displayName: "技能一" }];
    const recreatedMap = { skill1: "技能一" };

    expect(shouldUpdateSkillChipLabels(chips, recreatedMap)).toBe(false);
  });

  test("new or changed display name → update the editor", () => {
    const chips = [{ skillName: "skill1", displayName: undefined }];

    expect(shouldUpdateSkillChipLabels(chips, { skill1: "技能一" })).toBe(true);
  });

  test("removed display name → update the chip back to its skill name", () => {
    const chips = [{ skillName: "skill1", displayName: "技能一" }];

    expect(shouldUpdateSkillChipLabels(chips, {})).toBe(true);
  });

  test("identical icon visual → skip the editor update", () => {
    const chips = [
      {
        skillName: "skill1",
        displayName: "技能一",
        iconSrc: "/skill-icons/a.svg",
        iconTone: "bg-orange",
      },
    ];

    expect(
      shouldUpdateSkillChipLabels(
        chips,
        { skill1: "技能一" },
        { skill1: { src: "/skill-icons/a.svg", toneClassName: "bg-orange" } },
      ),
    ).toBe(false);
  });

  test("new icon src → update the chip icon", () => {
    const chips = [{ skillName: "skill1", displayName: "技能一", iconSrc: undefined }];

    expect(
      shouldUpdateSkillChipLabels(
        chips,
        { skill1: "技能一" },
        { skill1: { src: "/skill-icons/a.svg", toneClassName: "bg-orange" } },
      ),
    ).toBe(true);
  });

  test("new icon tone → update the chip icon", () => {
    const chips = [
      { skillName: "skill1", displayName: "技能一", iconSrc: undefined, iconTone: undefined },
    ];

    expect(
      shouldUpdateSkillChipLabels(
        chips,
        { skill1: "技能一" },
        { skill1: { toneClassName: "bg-purple" } },
      ),
    ).toBe(true);
  });
});

/**
 * Build refs and props that share the same object references.
 * When refs and props point to the same objects, shouldSkipSyncPluginUpdate
 * should return true (all references identical).
 */
function makeSharedRefsAndProps(
  overrides: {
    refs?: Partial<SyncPluginRefs>;
    props?: Partial<SyncPluginProps>;
  } = {},
): { refs: SyncPluginRefs; props: SyncPluginProps } {
  const mentionsObj = overrides.refs?.mentionsRef ?? {};
  const pastedArr = overrides.refs?.pastedTextRef;
  const skillsObj = overrides.refs?.skillDisplayNamesRef;

  const refs: SyncPluginRefs = {
    valueRef: overrides.refs?.valueRef ?? "hello",
    mentionsRef: mentionsObj,
    pastedTextRef: pastedArr,
    skillDisplayNamesRef: skillsObj,
  };

  const props: SyncPluginProps = {
    value: overrides.props?.value ?? (overrides.refs?.valueRef ?? "hello"),
    mentions: overrides.props?.mentions ?? mentionsObj,
    pastedText: overrides.props?.pastedText ?? pastedArr,
    skillDisplayNames: overrides.props?.skillDisplayNames ?? skillsObj,
  };

  return { refs, props };
}

describe("shouldSkipSyncPluginUpdate", () => {
  test("all references identical → skip (return true)", () => {
    const { refs, props } = makeSharedRefsAndProps();
    expect(shouldSkipSyncPluginUpdate(refs, props)).toBe(true);
  });

  test("value reference changed → do not skip", () => {
    const { refs, props } = makeSharedRefsAndProps();
    const propsChanged: SyncPluginProps = { ...props, value: "different" };
    expect(shouldSkipSyncPluginUpdate(refs, propsChanged)).toBe(false);
  });

  test("mentions reference changed → do not skip", () => {
    const { refs, props } = makeSharedRefsAndProps();
    const newMentions = { agent1: "agent" as const };
    const propsChanged: SyncPluginProps = { ...props, mentions: newMentions };
    expect(shouldSkipSyncPluginUpdate(refs, propsChanged)).toBe(false);
  });

  test("pastedText same reference → skip", () => {
    const pasted = [{ label: "1", lines: 5 }];
    const { refs, props } = makeSharedRefsAndProps({
      refs: { pastedTextRef: pasted },
      props: { pastedText: pasted },
    });
    expect(shouldSkipSyncPluginUpdate(refs, props)).toBe(true);
  });

  test("pastedText different reference (same content) → do not skip", () => {
    const pasted = [{ label: "1", lines: 5 }];
    const { refs, props } = makeSharedRefsAndProps({
      refs: { pastedTextRef: pasted },
    });
    const newPasted = [{ label: "1", lines: 5 }];
    const propsChanged: SyncPluginProps = { ...props, pastedText: newPasted };
    expect(shouldSkipSyncPluginUpdate(refs, propsChanged)).toBe(false);
  });

  test("skillDisplayNames same reference → skip", () => {
    const skills = { skill1: "Skill One" };
    const { refs, props } = makeSharedRefsAndProps({
      refs: { skillDisplayNamesRef: skills },
      props: { skillDisplayNames: skills },
    });
    expect(shouldSkipSyncPluginUpdate(refs, props)).toBe(true);
  });

  test("skillDisplayNames different reference (same content) → do not skip", () => {
    const skills = { skill1: "Skill One" };
    const { refs, props } = makeSharedRefsAndProps({
      refs: { skillDisplayNamesRef: skills },
    });
    const newSkills = { skill1: "Skill One" };
    const propsChanged: SyncPluginProps = { ...props, skillDisplayNames: newSkills };
    expect(shouldSkipSyncPluginUpdate(refs, propsChanged)).toBe(false);
  });

  test("one of four references changed → do not skip", () => {
    const { refs, props } = makeSharedRefsAndProps();
    // Same undefined reference for pastedText → skip
    expect(shouldSkipSyncPluginUpdate(refs, props)).toBe(true);

    const pasted = [{ label: "1", lines: 3 }];
    const propsChanged: SyncPluginProps = { ...props, pastedText: pasted };
    expect(shouldSkipSyncPluginUpdate(refs, propsChanged)).toBe(false);
  });

  test("undefined pastedText/skillDisplayNames handled correctly", () => {
    // Both refs and props have undefined → skip
    const { refs, props } = makeSharedRefsAndProps();
    expect(shouldSkipSyncPluginUpdate(refs, props)).toBe(true);

    // ref has undefined but props has value → do not skip
    const pasted = [{ label: "1", lines: 3 }];
    const propsChanged: SyncPluginProps = { ...props, pastedText: pasted };
    expect(shouldSkipSyncPluginUpdate(refs, propsChanged)).toBe(false);
  });

  test("string value comparison is reference equality (not value equality)", () => {
    const { refs, props } = makeSharedRefsAndProps({
      refs: { valueRef: "hello" },
      props: { value: "hello" },
    });
    expect(shouldSkipSyncPluginUpdate(refs, props)).toBe(true);

    const props2: SyncPluginProps = { ...props, value: "world" };
    expect(shouldSkipSyncPluginUpdate(refs, props2)).toBe(false);
  });
});

describe("computeForceRebuild", () => {
  test("newValue empty, currentText non-empty → force rebuild", () => {
    expect(computeForceRebuild("", "hello world")).toBe(true);
  });

  test("newValue empty, currentText also empty → no force rebuild", () => {
    expect(computeForceRebuild("", "")).toBe(false);
  });

  test("newValue empty, currentText whitespace only → no force rebuild", () => {
    expect(computeForceRebuild("", "   ")).toBe(false);
  });

  test("newValue non-empty, currentText non-empty → no force rebuild", () => {
    expect(computeForceRebuild("hello", "hello")).toBe(false);
  });

  test("newValue non-empty, currentText empty → no force rebuild", () => {
    expect(computeForceRebuild("hello", "")).toBe(false);
  });

  test("newValue whitespace only, currentText non-empty → force rebuild", () => {
    expect(computeForceRebuild("   ", "hello world")).toBe(true);
  });
});

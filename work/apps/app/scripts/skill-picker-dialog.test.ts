import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";

import {
  getSkillPickerDisplayName,
  getSkillPickerFallbackIconLabel,
  getSkillPickerIconSrc,
  resolveSkillPickerIconUrl,
  getSkillPickerHoverTip,
  getSkillPickerIconToneClassName,
  getSkillPickerChipIconVisual,
  skillPickerDescriptionClassName,
  skillPickerDialogContentClassName,
  skillPickerRowClassName,
} from "../src/react-app/domains/session/surface/composer/skill-picker-dialog.presentation";

describe("skill picker dialog presentation", () => {
  test("uses the skill name directly instead of prefixing a slash command", () => {
    expect(getSkillPickerDisplayName("design-taste-frontend")).toBe("design-taste-frontend");
  });

  test("prefers the expert workspace display name when available", () => {
    expect(getSkillPickerDisplayName("cmcc-ppt-builder", "PPT 生成")).toBe("PPT 生成");
  });

  test("uses the expert workspace skill icon asset when available", () => {
    expect(getSkillPickerIconSrc("cmcc-ppt-builder.svg")).toBe("/skill-icons/cmcc-ppt-builder.svg");
    expect(getSkillPickerFallbackIconLabel("cmcc-ppt-builder", "PPT 生成")).toBe("P");
    expect(getSkillPickerFallbackIconLabel("excel", "表格分析")).toBe("表");
  });

  test("prefers iconDownloadUrl over local skill-icons, matching expert workspace", () => {
    expect(
      resolveSkillPickerIconUrl({
        displayIcon: "cmcc-ppt-builder.svg",
        iconDownloadUrl: "http://example.test/asset/icon.png",
      }),
    ).toBe("http://example.test/asset/icon.png");
    expect(resolveSkillPickerIconUrl({ displayIcon: "cmcc-ppt-builder.svg" })).toBe(
      "/skill-icons/cmcc-ppt-builder.svg",
    );
  });

  test("matches the compact MasterGo skill panel geometry", () => {
    expect(skillPickerDialogContentClassName).toContain("h-[386px]");
    expect(skillPickerDialogContentClassName).toContain("w-[283px]");
    // 壳层 p-0；列表区 px-3 + 行 px-2 → 内容 20px（对齐模型 940:42137）。
    expect(skillPickerDialogContentClassName).toContain("p-0");
    expect(skillPickerDialogContentClassName).not.toContain("px-4");
    // 边框：浅色透明；深色描边 --mw-divider（#444548）。
    expect(skillPickerDialogContentClassName).toContain("border-transparent");
    expect(skillPickerDialogContentClassName).toContain("dark:border-[color:var(--mw-divider)]");
    expect(skillPickerDialogContentClassName).toContain("shadow-[0_0_10px_rgba(0,0,0,0.1)]");
    expect(skillPickerDialogContentClassName).not.toContain("border-[var(--mw-card-line)]");
    expect(skillPickerRowClassName).toContain("h-11");
    expect(skillPickerRowClassName).toContain("px-2");
    expect(skillPickerDescriptionClassName).toContain("truncate");

    const dialogSource = readFileSync(
      new URL("../src/react-app/domains/session/surface/composer/skill-picker-dialog.tsx", import.meta.url),
      "utf8",
    );
    expect(dialogSource).toContain("px-3 pt-[15px]");
    expect(dialogSource).toContain("shrink-0 px-4 pb-4");
    expect(dialogSource).toContain("composer.manage_skill");
    expect(dialogSource).toContain("ManageSkillIcon");
  });

  test("cycles through token-backed icon tones", () => {
    expect(getSkillPickerIconToneClassName(0)).toContain("--mw-skill-accent-orange");
    expect(getSkillPickerIconToneClassName(4)).toContain("--mw-skill-accent-cyan");
    expect(getSkillPickerIconToneClassName(5)).toContain("--mw-skill-accent-orange");
  });

  test("exposes both the skill title and full description for the hover tip", () => {
    const description = "A long skill description that should be truncated visually but available on hover.";

    expect(
      getSkillPickerHoverTip({
        name: "ai-ppt",
        displayName: "AI PPT",
        description,
      }),
    ).toEqual({
      title: "AI PPT",
      description,
    });
    expect(getSkillPickerHoverTip({ name: "ai-ppt" })).toEqual({
      title: "ai-ppt",
      description: undefined,
    });
  });

  test("chip icon visual reuses picker tones and image urls", () => {
    expect(
      getSkillPickerChipIconVisual(
        { displayIcon: "cmcc-ppt-builder.svg", iconDownloadUrl: "http://example.test/icon.png" },
        1,
      ),
    ).toEqual({
      src: "http://example.test/icon.png",
      toneClassName: getSkillPickerIconToneClassName(1),
    });
    expect(getSkillPickerChipIconVisual({}, 3).toneClassName).toBe(getSkillPickerIconToneClassName(3));
  });

  test("hover tip title stays left-aligned with the description", () => {
    const source = readFileSync(
      new URL("../src/react-app/domains/session/surface/composer/picker-hover-tip.tsx", import.meta.url),
      "utf8",
    );

    expect(source).toContain('className="w-full text-[12px] leading-5 text-[var(--mw-gray-1)]"');
    expect(source).not.toContain("text-center text-[12px] leading-5 text-[var(--mw-gray-1)]");
  });

  test("drops the tone background while an icon image shows, so rounded icons do not leak corner color", () => {
    const iconSource = readFileSync(
      new URL("../src/react-app/domains/session/surface/composer/skill-picker-icon.tsx", import.meta.url),
      "utf8",
    );

    expect(iconSource).toContain('showImage ? { background: "transparent" } : undefined');
  });
});

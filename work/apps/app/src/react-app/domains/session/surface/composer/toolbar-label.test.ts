import { describe, expect, it } from "bun:test";

import {
  COMPOSER_EXPERT_LABEL_MAX_CHARS,
  COMPOSER_SELECTED_LABEL_MAX_CHARS,
  composerModelBlocksSend,
  composerShowsPleaseSelectModel,
  composerToolbarExpertLabel,
  composerToolbarModelLabel,
  truncateComposerSelectedLabel,
} from "./toolbar-label";

describe("truncateComposerSelectedLabel", () => {
  it("keeps names within the 20-character cap", () => {
    expect(truncateComposerSelectedLabel("数据分析师")).toBe("数据分析师");
    expect(truncateComposerSelectedLabel("a".repeat(COMPOSER_SELECTED_LABEL_MAX_CHARS))).toBe(
      "a".repeat(COMPOSER_SELECTED_LABEL_MAX_CHARS),
    );
  });

  it("appends an ellipsis after the first 20 characters", () => {
    const source = "这是一段超过二十个字符的模型显示名称ABCD";
    expect(source.length).toBeGreaterThan(COMPOSER_SELECTED_LABEL_MAX_CHARS);
    expect(truncateComposerSelectedLabel(source)).toBe(
      `${source.slice(0, COMPOSER_SELECTED_LABEL_MAX_CHARS)}...`,
    );
  });
});

describe("composerToolbarExpertLabel", () => {
  it("caps expert names at 10 characters", () => {
    expect(truncateComposerSelectedLabel("数据分析师", COMPOSER_EXPERT_LABEL_MAX_CHARS)).toBe(
      "数据分析师",
    );
    expect(composerToolbarExpertLabel("推荐产品经理和架构师协作")).toEqual({
      full: "推荐产品经理和架构师协作",
      display: "推荐产品经理和架构师...",
    });
  });
});

describe("composerToolbarModelLabel", () => {
  it("falls back to idle when no model is selected", () => {
    expect(composerToolbarModelLabel({ providerID: "", modelID: "" }, "自动")).toEqual({
      full: "",
      display: "",
      selected: false,
    });
  });

  it("uses the auto label for the auto model", () => {
    expect(
      composerToolbarModelLabel({ providerID: "mw-auto", modelID: "auto" }, "自动"),
    ).toEqual({
      full: "自动",
      display: "自动",
      selected: true,
    });
  });

  it("clears the selected pill when the current model is unavailable", () => {
    expect(
      composerToolbarModelLabel(
        { providerID: "kimi", modelID: "kimi.5" },
        "自动",
        { unavailable: true },
      ),
    ).toEqual({
      full: "",
      display: "",
      selected: false,
    });
  });
});

describe("composerModelBlocksSend", () => {
  it("blocks send only after readiness has settled on an unavailable model", () => {
    expect(composerModelBlocksSend({ modelUnavailable: true, modelPreparing: false })).toBe(true);
    expect(composerModelBlocksSend({ modelUnavailable: true, modelPreparing: true })).toBe(false);
    expect(composerModelBlocksSend({ modelUnavailable: false, modelPreparing: false })).toBe(false);
  });
});

describe("composerShowsPleaseSelectModel", () => {
  it("only prompts when a previously selected model is gone", () => {
    expect(
      composerShowsPleaseSelectModel({
        modelUnavailable: true,
        modelPreparing: false,
        model: { providerID: "kimi", modelID: "kimi.5" },
      }),
    ).toBe(true);
    expect(
      composerShowsPleaseSelectModel({
        modelUnavailable: true,
        modelPreparing: false,
        model: { providerID: "", modelID: "" },
      }),
    ).toBe(false);
    expect(
      composerShowsPleaseSelectModel({
        modelUnavailable: false,
        modelPreparing: false,
        model: { providerID: "mw-auto", modelID: "auto" },
      }),
    ).toBe(false);
  });
});

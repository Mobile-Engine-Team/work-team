import { describe, expect, test } from "bun:test";

import type { ModelOption } from "../src/app/types";
import {
  formatModelSeriesLabel,
  groupModelOptionsBySupplier,
  modelOptionKey,
} from "../src/components/model-select-groups";

function model(
  providerID: string,
  modelID: string,
  supplier?: string,
): ModelOption {
  return {
    providerID,
    modelID,
    title: modelID,
    description: supplier,
    behaviorTitle: "Reasoning",
    behaviorLabel: "Default",
    behaviorDescription: "",
    behaviorValue: null,
    isFree: false,
    isConnected: true,
  };
}

describe("groupModelOptionsBySupplier", () => {
  test("formats Chinese and Latin supplier series labels like the product design", () => {
    expect(formatModelSeriesLabel("{provider}系列", "MoMA")).toBe("MoMA 系列");
    expect(formatModelSeriesLabel("{provider}系列", "聚智")).toBe("聚智系列");
    expect(formatModelSeriesLabel("{provider} Series", "MoMA")).toBe("MoMA Series");
    expect(formatModelSeriesLabel("{provider} Series", "聚智")).toBe("聚智 Series");
  });

  test("keeps different suppliers in different groups and preserves runtime order", () => {
    const grouping = groupModelOptionsBySupplier(
      [
        model("moma-deepseek-r1", "deepseek-r1", "MoMA"),
        model("juzhi-dsv4", "dsv4", "聚智"),
        model("deepseek", "deepseek-v3", "DeepSeek"),
      ],
      new Set(),
    );

    expect(grouping.supplierGroups.map((group) => group.supplier)).toEqual([
      "MoMA",
      "聚智",
      "DeepSeek",
    ]);
  });

  test("combines models from the same supplier", () => {
    const grouping = groupModelOptionsBySupplier(
      [
        model("moma-jiutian-lan-35b", "jiutian-lan-35b", "MoMA"),
        model("moma-deepseek-v3", "deepseek-v3", "MoMA"),
      ],
      new Set(),
    );

    expect(grouping.supplierGroups).toHaveLength(1);
    expect(grouping.supplierGroups[0]?.models).toHaveLength(2);
  });

  test("groups moma/dsv4 with other MoMA models, not with 聚智 dsv4", () => {
    const grouping = groupModelOptionsBySupplier(
      [
        model("moma-jiutian-lan-35b", "jiutian-lan-35b", "MoMA"),
        model("moma-dsv4", "moma/dsv4", "MoMA"),
        model("juzhi-dsv4", "dsv4", "聚智"),
      ],
      new Set(),
    );

    expect(grouping.supplierGroups.map((group) => group.supplier)).toEqual(["MoMA", "聚智"]);
    expect(grouping.supplierGroups[0]?.models.map((option) => option.modelID)).toEqual([
      "jiutian-lan-35b",
      "moma/dsv4",
    ]);
    expect(grouping.supplierGroups[1]?.models.map((option) => option.modelID)).toEqual(["dsv4"]);
  });

  test("normalizes supplier whitespace and casing while preserving the first label", () => {
    const grouping = groupModelOptionsBySupplier(
      [
        model("moma-one", "one", "MoMA"),
        model("moma-two", "two", "  moma  "),
      ],
      new Set(),
    );

    expect(grouping.supplierGroups).toEqual([
      {
        id: "supplier:moma",
        supplier: "MoMA",
        models: [
          expect.objectContaining({ modelID: "one" }),
          expect.objectContaining({ modelID: "two" }),
        ],
      },
    ]);
  });

  test("keeps Auto out of supplier groups", () => {
    const grouping = groupModelOptionsBySupplier(
      [
        model("mw-auto", "auto", "智能推荐"),
        model("juzhi-dsv4", "dsv4", "聚智"),
      ],
      new Set(),
    );

    expect(grouping.supplierGroups).toHaveLength(1);
    expect(grouping.supplierGroups[0]?.models.map((option) => option.modelID)).toEqual(["dsv4"]);
  });

  test("collects saved custom models in a separate group", () => {
    const custom = model("my-openai", "gpt-custom", "My Provider");
    const grouping = groupModelOptionsBySupplier(
      [model("juzhi-glm5", "glm-5", "聚智"), custom],
      new Set([modelOptionKey(custom)]),
    );

    expect(grouping.supplierGroups.map((group) => group.supplier)).toEqual(["聚智"]);
    expect(grouping.customModels).toEqual([custom]);
  });

  test("matches custom models by the exact provider and model pair", () => {
    const custom = model("shared-provider", "custom", "Shared");
    const builtin = model("shared-provider", "builtin", "Shared");
    const grouping = groupModelOptionsBySupplier(
      [custom, builtin],
      new Set([modelOptionKey(custom)]),
    );

    expect(grouping.customModels).toEqual([custom]);
    expect(grouping.supplierGroups[0]?.models).toEqual([builtin]);
  });

  test("uses collision-free structured model keys", () => {
    expect(modelOptionKey(model("a/b", "c", "A"))).not.toBe(
      modelOptionKey(model("a", "b/c", "A")),
    );
  });

  test("falls back to a readable provider id when the runtime name is blank", () => {
    const grouping = groupModelOptionsBySupplier(
      [model("direct-jiutian", "lan", "  ")],
      new Set(),
    );

    expect(grouping.supplierGroups[0]).toMatchObject({
      id: "supplier:direct jiutian",
      supplier: "Direct Jiutian",
    });
  });
});

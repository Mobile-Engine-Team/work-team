import { describe, expect, test } from "bun:test";

import {
  PROVIDER_SLICE_CONNECTED,
  PROVIDER_SLICE_HEADER,
  sliceProviderListForConnected,
} from "./provider-slice.mjs";

function providerList() {
  return {
    all: [
      { id: "anthropic", name: "Anthropic", source: "builtin", models: { "claude-x": { name: "Claude X" } } },
      { id: "openai", name: "OpenAI", source: "builtin", models: { "gpt-x": { name: "GPT X" }, "gpt-y": { name: "GPT Y" } } },
      { id: "my-gateway", name: "My Gateway", source: "custom", models: { "gw-1": { name: "GW 1" } } },
      { id: "no-models-builtin", name: "Empty", source: "builtin" },
    ],
    connected: ["anthropic", "my-gateway"],
    default: { anthropic: "claude-x" },
  };
}

describe("sliceProviderListForConnected", () => {
  test("只保留 connected provider 的 models，其余剔 models 留壳", () => {
    const sliced = sliceProviderListForConnected(providerList());
    if (!sliced) throw new Error("expected sliced payload");
    const byId = new Map(sliced.all.map((p) => [p.id, p]));
    expect(byId.get("anthropic").models).toEqual({ "claude-x": { name: "Claude X" } });
    expect(byId.get("my-gateway").models).toEqual({ "gw-1": { name: "GW 1" } });
    expect(byId.get("openai").models).toBeUndefined();
    expect(byId.get("openai").name).toBe("OpenAI");
    expect(byId.get("no-models-builtin").models).toBeUndefined();
    expect(sliced.connected).toEqual(["anthropic", "my-gateway"]);
    expect(sliced.default).toEqual({ anthropic: "claude-x" });
  });

  test("source=custom 不作保留条件（受管引擎把全量 catalog 也标 custom）", () => {
    const sliced = sliceProviderListForConnected({
      all: [
        { id: "catalog-entry", source: "custom", models: { m1: { name: "M1" } } },
        { id: "real-gateway", source: "custom", models: { m2: { name: "M2" } } },
      ],
      connected: ["real-gateway"],
      default: {},
    });
    if (!sliced) throw new Error("expected sliced payload");
    const byId = new Map(sliced.all.map((p) => [p.id, p]));
    expect(byId.get("catalog-entry").models).toBeUndefined();
    expect(byId.get("real-gateway").models).toEqual({ m2: { name: "M2" } });
  });

  test("非 provider-list 形状返回 null（调用方原样透传）", () => {
    expect(sliceProviderListForConnected(null)).toBeNull();
    expect(sliceProviderListForConnected({ all: [] })).toBeNull();
    expect(sliceProviderListForConnected({ all: [], connected: "x" })).toBeNull();
    expect(sliceProviderListForConnected({ foo: 1 })).toBeNull();
  });

  test("契约常量稳定（server 与渲染层共享）", () => {
    expect(PROVIDER_SLICE_HEADER).toBe("x-mw-provider-slice");
    expect(PROVIDER_SLICE_CONNECTED).toBe("connected");
  });
});

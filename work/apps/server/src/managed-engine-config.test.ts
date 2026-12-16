import { describe, expect, test } from "bun:test";
import { composeManagedEngineInlineConfig } from "./managed-engine-config.js";

const PRODUCT_RUNTIME = {
  $schema: "https://opencode.ai/config.json",
  default_agent: "build",
  agent: {
    build: {
      description: "MobileWork default agent",
      mode: "primary",
      permission: { question: "allow" },
    },
  },
  permission: {
    websearch: "deny",
    recording_start: "deny",
    external_directory: {
      "/managed/skills/mobilework-knowledge/*": "allow",
    },
  },
  compaction: { preserve_recent_tokens: 20_000 },
  plugin: ["/builtin/maf-shield.ts", "/builtin/otel.ts", "/builtin/system-prompt-merge.ts"],
  mcp: { blueprint: { type: "remote", url: "http://127.0.0.1:8787/blueprint/mcp" } },
} satisfies Record<string, unknown>;

function compose(hostInherited: Record<string, unknown> | undefined) {
  return composeManagedEngineInlineConfig({ hostInherited, productRuntime: PRODUCT_RUNTIME });
}

describe("composeManagedEngineInlineConfig", () => {
  test("没有继承输入时原样保留产品运行时配置", () => {
    expect(compose(undefined)).toEqual(PRODUCT_RUNTIME as Record<string, unknown>);
  });

  test("空继承对象不改变产品运行时配置", () => {
    expect(compose({})).toEqual(PRODUCT_RUNTIME as Record<string, unknown>);
  });

  test("继承输入只提供部分键时产品配置仍在（本缺陷的核心不变量）", () => {
    const composed = compose({
      model: "fixture/model",
      permission: { read: "allow" },
    });

    expect(composed.model).toBe("fixture/model");
    expect(composed.permission).toEqual({
      read: "allow",
      websearch: "deny",
      recording_start: "deny",
      external_directory: { "/managed/skills/mobilework-knowledge/*": "allow" },
    });
    expect(composed.default_agent).toBe("build");
    expect(composed.agent).toEqual(PRODUCT_RUNTIME.agent);
    expect(composed.compaction).toEqual({ preserve_recent_tokens: 20_000 });
    expect(composed.plugin).toEqual(PRODUCT_RUNTIME.plugin);
  });

  test("同键冲突时产品运行时层覆盖继承层（默认 agent / agent 定义 / compaction）", () => {
    const composed = compose({
      default_agent: "host-agent",
      agent: {
        build: { description: "host", mode: "subagent", permission: { question: "deny" } },
        custom: { mode: "subagent" },
      },
      compaction: { preserve_recent_tokens: 1 },
    });

    expect(composed.default_agent).toBe("build");
    expect(composed.agent).toEqual({
      build: {
        description: "MobileWork default agent",
        mode: "primary",
        permission: { question: "allow" },
      },
      custom: { mode: "subagent" },
    });
    expect(composed.compaction).toEqual({ preserve_recent_tokens: 20_000 });
  });

  test("继承层独有的键保留：model / instructions / 自定义 MCP / 宿主子 agent", () => {
    const external = { type: "remote", url: "https://user.example/mcp", enabled: false };
    const composed = compose({
      model: "fixture/model",
      instructions: ["{file:AGENTS.md}"],
      mcp: { external },
      agent: { review: { mode: "subagent" } },
      theme: "mobilework",
    });

    expect(composed.model).toBe("fixture/model");
    expect(composed.instructions).toEqual(["{file:AGENTS.md}"]);
    expect(composed.theme).toBe("mobilework");
    expect(composed.agent).toMatchObject({ review: { mode: "subagent" } });
    expect(composed.mcp).toMatchObject({ external });
  });

  test("mcp 深合：产品条目覆盖同名继承条目，其余继承条目保留", () => {
    const userBlueprint = { type: "remote", url: "https://host.example/blueprint" };
    const external = { type: "remote", url: "https://user.example/mcp" };
    const composed = compose({ mcp: { blueprint: userBlueprint, external } });

    expect(composed.mcp).toEqual({
      blueprint: PRODUCT_RUNTIME.mcp.blueprint,
      external,
    });
  });

  test("plugin 数组按低层→高层拼接，并只对重复的 JSON 标量去重", () => {
    const composed = compose({
      plugin: ["/host/custom.ts", "/builtin/maf-shield.ts", "npm-plugin"],
    });

    expect(composed.plugin).toEqual([
      "/host/custom.ts",
      "/builtin/maf-shield.ts",
      "npm-plugin",
      "/builtin/otel.ts",
      "/builtin/system-prompt-merge.ts",
    ]);
  });

  test("数组里的重复标量按低层出现顺序保留一份", () => {
    const composed = composeManagedEngineInlineConfig({
      hostInherited: { instructions: ["a.md", "b.md"], experimental: { hook: [true, 1] } },
      productRuntime: { instructions: ["b.md", "c.md"], experimental: { hook: [1, "1"] } },
    });

    expect(composed.instructions).toEqual(["a.md", "b.md", "c.md"]);
    expect(composed.experimental).toEqual({ hook: [true, 1, "1"] });
  });

  test("runtimeOverlays.config 覆盖两层，runtimeOverlays.omit 删除最终键", () => {
    const composed = composeManagedEngineInlineConfig({
      hostInherited: { server: { port: 1 }, provider: { host: {} } },
      productRuntime: PRODUCT_RUNTIME,
      runtimeOverlays: {
        config: { provider: { product: {} }, server: { port: 2 } },
        omit: ["provider", "$schema"],
      },
    });

    expect(composed.provider).toBeUndefined();
    expect(composed.$schema).toBeUndefined();
    expect(composed.server).toEqual({ port: 2 });
    expect(composed.agent).toEqual(PRODUCT_RUNTIME.agent);
  });

  test("高层显式 null 覆盖低层值；低层 null 在没有高层时保留", () => {
    const composed = composeManagedEngineInlineConfig({
      hostInherited: { a: "host", b: null },
      productRuntime: { a: null },
    });

    expect(composed.a).toBeNull();
    expect(composed.b).toBeNull();
  });

  test("compose 不修改任何输入对象", () => {
    const hostInherited = { permission: { read: "allow" }, plugin: ["host-plugin"] };
    const productRuntime = { ...PRODUCT_RUNTIME };
    const hostSnapshot = structuredClone(hostInherited);
    const productSnapshot = structuredClone(productRuntime);

    composeManagedEngineInlineConfig({
      hostInherited,
      productRuntime,
      runtimeOverlays: { config: { default_agent: "overlay" }, omit: ["plugin"] },
    });

    expect(hostInherited).toEqual(hostSnapshot);
    expect(productRuntime).toEqual(productSnapshot);
  });

  test("继承 JSON 里的 __proto__ 键按普通自有属性处理，不污染原型链", () => {
    const hostInherited = JSON.parse('{"__proto__":{"polluted":true},"model":"fixture/model"}') as Record<string, unknown>;
    const composed = compose(hostInherited);

    expect(composed.model).toBe("fixture/model");
    expect(Object.getPrototypeOf(composed)).toBe(Object.prototype);
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
    expect(Object.hasOwn(composed, "__proto__")).toBe(true);
    expect(JSON.parse(JSON.stringify(composed)).model).toBe("fixture/model");
  });
});

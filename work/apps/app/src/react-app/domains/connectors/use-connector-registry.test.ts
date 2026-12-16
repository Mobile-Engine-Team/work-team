import { describe, expect, test } from "bun:test";

import * as connectorRegistry from "./use-connector-registry";

function exportedFunction(name: string): unknown {
  return Object.getOwnPropertyDescriptor(connectorRegistry, name)?.value;
}

describe("custom connector global registry authority", () => {
  test("ignores stale user-created metadata when the global definition was deleted", () => {
    const merge = exportedFunction("mergeConnectorOverrides");
    expect(typeof merge).toBe("function");
    if (typeof merge !== "function") return;

    const id = "custom-conn-mail-old";
    const result = merge(
      {
        servers: {
          [id]: {
            updatedAt: 1,
            secrets: {},
            baseSettings: {},
          },
        },
        workspaceOverrides: {},
        revision: "deleted",
      },
      {
        [id]: {
          connected: true,
          lifecycleState: "connected",
          secrets: { password: "stale" },
          custom: {
            id,
            name: "mail",
            category: "自定义",
            icon: "🔌",
            description: "stale workspace definition",
            authType: "none",
            defaultConnected: false,
          },
        },
      },
    );

    expect(result[id]).toEqual({
      connected: true,
      lifecycleState: "connected",
    });
  });

  test("keeps global metadata authoritative while preserving workspace lifecycle state", () => {
    const merge = exportedFunction("mergeConnectorOverrides");
    expect(typeof merge).toBe("function");
    if (typeof merge !== "function") return;

    const id = "custom-conn-mail-live";
    const globalCustom = {
      id,
      name: "global mail",
      category: "自定义",
      icon: "🔌",
      description: "authoritative definition",
      authType: "none",
      defaultConnected: false,
    };
    const result = merge(
      {
        servers: {
          [id]: {
            server: { type: "local", command: ["uv"] },
            secrets: { password: "global" },
            custom: globalCustom,
            baseSettings: { headers: { "X-Source": "global" } },
          },
        },
        workspaceOverrides: {},
        revision: "live",
      },
      {
        [id]: {
          connected: true,
          lifecycleState: "connected",
          secrets: { password: "stale-workspace" },
          custom: { ...globalCustom, name: "stale workspace mail" },
          baseSettings: { headers: { "X-Source": "workspace" } },
        },
      },
    );

    expect(result[id]).toEqual({
      secrets: { password: "global" },
      custom: globalCustom,
      baseSettings: { headers: { "X-Source": "global" } },
      connected: true,
      lifecycleState: "connected",
    });
  });

  test("does not produce a global metadata write for lifecycle-only state", () => {
    const toMeta = exportedFunction("connectorMetaPatchFromOverride");
    expect(typeof toMeta).toBe("function");
    if (typeof toMeta !== "function") return;

    expect(toMeta({ connected: false, lifecycleState: "unconfigured" })).toBeNull();
  });

  test("persists global metadata before the workspace lifecycle overlay", async () => {
    const persist = exportedFunction("persistConnectorOverride");
    expect(typeof persist).toBe("function");
    if (typeof persist !== "function") return;

    const writes: string[] = [];
    await Reflect.apply(persist, undefined, [
      "custom-conn-mail-live",
      {
        connected: true,
        lifecycleState: "connected",
        secrets: { password: "secret" },
      },
      async () => {
        writes.push("global");
      },
      async () => {
        writes.push("workspace");
      },
    ]);

    expect(writes).toEqual(["global", "workspace"]);
  });

  test("does not publish workspace success when the authoritative global write fails", async () => {
    const persist = exportedFunction("persistConnectorOverride");
    expect(typeof persist).toBe("function");
    if (typeof persist !== "function") return;

    let workspaceWriteCalled = false;
    const result = Reflect.apply(persist, undefined, [
      "custom-conn-mail-live",
      {
        connected: true,
        lifecycleState: "connected",
        custom: {
          id: "custom-conn-mail-live",
          name: "mail",
          category: "自定义",
          icon: "🔌",
          description: "mail",
          authType: "none",
          defaultConnected: false,
        },
      },
      async () => {
        throw new Error("global registry unavailable");
      },
      async () => {
        workspaceWriteCalled = true;
      },
    ]);

    await expect(result).rejects.toThrow("global registry unavailable");
    expect(workspaceWriteCalled).toBe(false);
  });
});

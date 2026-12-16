import { describe, expect, test } from "bun:test";

import * as permissionModule from "./tool-selection-permissions";
import * as connectorRegistryModule from "../../../connectors/use-connector-registry";

function exportedFunction(module: object, name: string): unknown {
  return Object.getOwnPropertyDescriptor(module, name)?.value;
}

describe("WorkBuddy-style two-layer MCP selection", () => {
  test("globally connected MCP renders as available without a workspace lifecycle marker", () => {
    const resolveConnected = exportedFunction(
      connectorRegistryModule,
      "resolveConnectorConnected",
    );
    expect(typeof resolveConnected).toBe("function");
    if (typeof resolveConnected !== "function") return;

    const connected: unknown = Reflect.apply(resolveConnected, undefined, [
      {
        servers: {
          CONNECTOR_0000001: {
            server: { type: "remote", url: "https://example.invalid/mcp", enabled: true },
          },
        },
        workspaceOverrides: {},
        revision: "global-connected",
      },
      {},
      { id: "CONNECTOR_0000001", defaultConnected: false },
    ]);

    expect(connected).toBe(true);
  });

  test("builds one session permission per globally connected connector", () => {
    const buildRules = exportedFunction(
      permissionModule,
      "buildToolSelectionPermissionRules",
    );
    expect(typeof buildRules).toBe("function");
    if (typeof buildRules !== "function") return;

    const rules: unknown = Reflect.apply(buildRules, undefined, [{
      connectedIds: [
        "custom-conn-chinamobile-mail-msn21iax0",
        "CONNECTOR.0000001.map",
      ],
      selectedIds: ["CONNECTOR.0000001.map"],
    }]);

    expect(rules).toEqual([
      {
        permission: "CONNECTOR_0000001_map_*",
        pattern: "*",
        action: "allow",
      },
      {
        permission: "custom-conn-chinamobile-mail-msn21iax0_*",
        pattern: "*",
        action: "deny",
      },
      { permission: "websearch", pattern: "*", action: "deny" },
    ]);
  });

  test("orders overlapping namespaces from broad to specific", () => {
    const buildRules = exportedFunction(
      permissionModule,
      "buildToolSelectionPermissionRules",
    );
    expect(typeof buildRules).toBe("function");
    if (typeof buildRules !== "function") return;

    expect(Reflect.apply(buildRules, undefined, [{
      connectedIds: ["foo_bar", "foo"],
      selectedIds: ["foo_bar"],
    }])).toEqual([
      { permission: "foo_*", pattern: "*", action: "deny" },
      { permission: "foo_bar_*", pattern: "*", action: "allow" },
      { permission: "websearch", pattern: "*", action: "deny" },
    ]);
  });

  test("fails closed when different connector ids sanitize to the same namespace", () => {
    const buildRules = exportedFunction(
      permissionModule,
      "buildToolSelectionPermissionRules",
    );
    expect(typeof buildRules).toBe("function");
    if (typeof buildRules !== "function") return;

    expect(Reflect.apply(buildRules, undefined, [{
      connectedIds: ["foo.bar", "foo_bar"],
      selectedIds: ["foo.bar"],
    }])).toEqual([
      { permission: "foo_bar_*", pattern: "*", action: "deny" },
      { permission: "websearch", pattern: "*", action: "deny" },
    ]);
  });

  test("only appends rules whose effective session action changed", () => {
    const changedRules = exportedFunction(
      permissionModule,
      "toolSelectionRulesNeedingAppend",
    );
    expect(typeof changedRules).toBe("function");
    if (typeof changedRules !== "function") return;

    const desired = [
      {
        permission: "custom-conn-mail_*",
        pattern: "*",
        action: "deny",
      },
      {
        permission: "CONNECTOR_0000001_map_*",
        pattern: "*",
        action: "allow",
      },
    ];
    const current = [
      { permission: "*", pattern: "*", action: "allow" },
      { permission: "custom-conn-mail_*", pattern: "*", action: "deny" },
    ];

    expect(Reflect.apply(changedRules, undefined, [current, desired])).toEqual([]);
    expect(Reflect.apply(changedRules, undefined, [
      [...current, { permission: "*", pattern: "*", action: "allow" }],
      desired,
    ])).toEqual([desired[0]]);
    expect(Reflect.apply(changedRules, undefined, [
      [...current, { permission: "custom-conn-mail_*", pattern: "*", action: "allow" }],
      desired,
    ])).toEqual([desired[0]]);
  });
});

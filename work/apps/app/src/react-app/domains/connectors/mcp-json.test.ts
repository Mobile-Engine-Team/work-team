import { describe, expect, test } from "bun:test";

import { draftsToMcpServersJson, mcpServersToDrafts } from "./mcp-json";

describe("mcpServersToDrafts", () => {
  test("stdio: command + args + env → local command[]", () => {
    const { drafts, error } = mcpServersToDrafts(
      JSON.stringify({
        mcpServers: {
          everything: { command: "npx", args: ["-y", "@modelcontextprotocol/server-everything"], env: { A: "1" } },
        },
      }),
    );
    expect(error).toBeUndefined();
    expect(drafts).toHaveLength(1);
    expect(drafts[0]!.name).toBe("everything");
    expect(drafts[0]!.mcp).toEqual({
      type: "local",
      command: ["npx", "-y", "@modelcontextprotocol/server-everything"],
      environment: { A: "1" },
    });
  });

  test("remote: url + headers, type sse → sse transport", () => {
    const { drafts } = mcpServersToDrafts(
      JSON.stringify({ mcpServers: { erp: { type: "sse", url: "https://x/mcp", headers: { Authorization: "Bearer t" } } } }),
    );
    expect(drafts[0]!.mcp).toEqual({
      type: "remote",
      url: "https://x/mcp",
      transport: "sse",
      headers: { Authorization: "Bearer t" },
    });
  });

  test("remote: type http → streamable-http", () => {
    const { drafts } = mcpServersToDrafts(JSON.stringify({ mcpServers: { s: { type: "http", url: "https://y" } } }));
    expect(drafts[0]!.mcp.transport).toBe("streamable-http");
  });

  test("infers local from command and remote from url when type absent", () => {
    const { drafts } = mcpServersToDrafts(
      JSON.stringify({ mcpServers: { a: { command: "node", args: ["s.js"] }, b: { url: "https://z" } } }),
    );
    expect(drafts.find((d) => d.name === "a")!.mcp.type).toBe("local");
    expect(drafts.find((d) => d.name === "b")!.mcp.type).toBe("remote");
  });

  test("batch: multiple servers all imported", () => {
    const { drafts, error } = mcpServersToDrafts(
      JSON.stringify({ mcpServers: { a: { command: "x" }, b: { url: "https://b" }, c: { command: "y" } } }),
    );
    expect(error).toBeUndefined();
    expect(drafts.map((d) => d.name).sort()).toEqual(["a", "b", "c"]);
  });

  test("bad JSON → error, no drafts", () => {
    const { drafts, error } = mcpServersToDrafts("{ not json ");
    expect(drafts).toHaveLength(0);
    expect(error).toBeTruthy();
  });

  test("entry missing command/url → per-entry error, valid ones survive", () => {
    const { drafts, error } = mcpServersToDrafts(
      JSON.stringify({ mcpServers: { good: { command: "x" }, bad: { foo: 1 } } }),
    );
    expect(drafts.map((d) => d.name)).toEqual(["good"]);
    expect(error).toContain("bad");
  });

  test("tolerates bare servers map and engine mcp key", () => {
    expect(mcpServersToDrafts(JSON.stringify({ a: { command: "x" } })).drafts).toHaveLength(1);
    expect(mcpServersToDrafts(JSON.stringify({ mcp: { a: { type: "local", command: ["x"] } } })).drafts).toHaveLength(1);
  });
});

describe("draftsToMcpServersJson round-trip", () => {
  test("local round-trips through both directions", () => {
    const json = draftsToMcpServersJson([
      { name: "everything", mcp: { type: "local", command: ["npx", "-y", "pkg"], environment: { A: "1" } } },
    ]);
    const back = mcpServersToDrafts(json);
    expect(back.error).toBeUndefined();
    expect(back.drafts[0]!.mcp).toEqual({ type: "local", command: ["npx", "-y", "pkg"], environment: { A: "1" } });
  });

  test("remote round-trips through both directions", () => {
    const json = draftsToMcpServersJson([
      { name: "erp", mcp: { type: "remote", url: "https://x/mcp", transport: "streamable-http", headers: { H: "v" } } },
    ]);
    const back = mcpServersToDrafts(json);
    expect(back.drafts[0]!.mcp).toEqual({
      type: "remote",
      url: "https://x/mcp",
      transport: "streamable-http",
      headers: { H: "v" },
    });
  });

  test("empty drafts → { mcpServers: {} }", () => {
    expect(JSON.parse(draftsToMcpServersJson([]))).toEqual({ mcpServers: {} });
  });

  test("remote oauth clientId/secret/scope round-trips", () => {
    const json = draftsToMcpServersJson([
      {
        name: "figma",
        mcp: { type: "remote", url: "https://mcp.figma.com/mcp", transport: "streamable-http", oauth: { clientId: "cid", clientSecret: "sec", scope: "files:read" } },
      },
    ]);
    const back = mcpServersToDrafts(json);
    expect(back.drafts[0]!.mcp.oauth).toEqual({ clientId: "cid", clientSecret: "sec", scope: "files:read" });
  });
});

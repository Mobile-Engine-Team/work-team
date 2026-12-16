import { describe, expect, test } from "bun:test";
import { resolve } from "node:path";

import { buildWorkspaceInfos } from "./workspaces.js";

describe("buildWorkspaceInfos", () => {
  test("resolves local relative paths against the server cwd", () => {
    const cwd = resolve("server-root");
    const [workspace] = buildWorkspaceInfos(
      [{ name: "Local", path: "projects/local" }],
      cwd,
    );

    expect(workspace?.path).toBe(resolve(cwd, "projects/local"));
  });

  test("preserves remote runtime paths across server restarts", () => {
    const [workspace] = buildWorkspaceInfos(
      [
        {
          id: "ws_remote",
          name: "Remote",
          path: "D:\\projects\\remote",
          workspaceType: "remote",
          remoteType: "opencode",
          baseUrl: "https://runtime.example.test",
        },
      ],
      "/server/root",
    );

    expect(workspace?.path).toBe("D:\\projects\\remote");
  });
});

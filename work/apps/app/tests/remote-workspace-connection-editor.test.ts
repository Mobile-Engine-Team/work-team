import { describe, expect, it } from "bun:test";

import { OpenworkServerError } from "../src/app/lib/openwork-server";
import {
  buildRemoteWorkspaceConnectionPatch,
  persistRemoteWorkspaceConnection,
} from "../src/react-app/domains/workspace/use-remote-workspace-connection-editor";

describe("buildRemoteWorkspaceConnectionPatch", () => {
  it("preserves direct OpenCode routing while updating remote authentication", () => {
    expect(
      buildRemoteWorkspaceConnectionPatch(
        { remoteType: "opencode" },
        {
          openworkHostUrl: " https://opencode.example.test/ ",
          openworkToken: " remote-token ",
          directory: " /srv/project ",
          displayName: " Remote ",
        },
      ),
    ).toEqual({
      baseUrl: "https://opencode.example.test/",
      openworkHostUrl: null,
      openworkToken: "remote-token",
      openworkClientToken: "",
      openworkHostToken: "",
      opencode: {
        baseUrl: "https://opencode.example.test/",
        directory: "/srv/project",
        username: "opencode",
        password: "remote-token",
      },
      displayName: "Remote",
      path: "/srv/project",
      directory: "/srv/project",
      remoteType: "opencode",
    });
  });

  it("preserves a custom direct OpenCode username", () => {
    const patch = buildRemoteWorkspaceConnectionPatch(
      {
        remoteType: "opencode",
        opencode: { username: "custom-user" },
      },
      {
        openworkHostUrl: "https://runtime.example.test",
        openworkToken: "new-password",
        directory: "/runtime/project",
      },
    );

    expect(patch.opencode).toEqual({
      baseUrl: "https://runtime.example.test",
      directory: "/runtime/project",
      username: "custom-user",
      password: "new-password",
    });
  });

  it("persists through the server channel only (desktop registry retired)", async () => {
    const calls: string[] = [];
    const patch = buildRemoteWorkspaceConnectionPatch(
      { remoteType: "openwork" },
      {
        openworkHostUrl: "https://worker.example.test",
        openworkToken: "new-token",
        directory: "/remote/project",
      },
    );

    const result = await persistRemoteWorkspaceConnection({
      workspaceId: "rem_remote",
      patch,
      serverUpdater: {
        updateRemoteWorkspace: async () => {
          calls.push("server");
        },
      },
    });

    expect(result).toBe("server");
    expect(calls).toEqual(["server"]);
  });

  it("propagates server errors (no desktop fallback anymore)", async () => {
    const patch = buildRemoteWorkspaceConnectionPatch(
      { remoteType: "opencode" },
      {
        openworkHostUrl: "https://runtime.example.test",
        openworkToken: "password",
      },
    );

    await expect(
      persistRemoteWorkspaceConnection({
        workspaceId: "ws_desktop_only",
        patch,
        serverUpdater: {
          updateRemoteWorkspace: async () => {
            throw new OpenworkServerError(404, "unknown_workspace", "Not found");
          },
        },
      }),
      // OpenworkServerError 的 message 是本地化文案(非原始 "Not found")。
    ).rejects.toThrow("请求的资源不存在");

    await expect(
      persistRemoteWorkspaceConnection({
        workspaceId: "rem_remote",
        patch,
        serverUpdater: {
          updateRemoteWorkspace: async () => {
            throw new OpenworkServerError(500, "persist_failed", "Save failed");
          },
        },
      }),
    ).rejects.toThrow("请求未能完成");
  });

  it("rejects clearly when no server updater is available", async () => {
    const patch = buildRemoteWorkspaceConnectionPatch(
      { remoteType: "openwork" },
      { openworkHostUrl: "https://worker.example.test" },
    );
    await expect(
      persistRemoteWorkspaceConnection({ workspaceId: "rem_remote", patch }),
    ).rejects.toThrow("Remote workspace connection store is unavailable");
  });
});

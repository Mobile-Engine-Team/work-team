import { describe, expect, it } from "bun:test";

import {
  isRemoteWorkspace,
  resolveWorkspaceEndpoint,
  workspaceOpencodeAuth,
  workspaceServerId,
} from "../src/app/lib/workspace-endpoint";

describe("workspace endpoint routing", () => {
  it("routes ws_* direct OpenCode workspaces to their remote SDK endpoint", () => {
    const endpoint = resolveWorkspaceEndpoint(
      {
        id: "ws_7f1e",
        workspaceType: "remote",
        remoteType: "opencode",
        baseUrl: "https://opencode.example.test/",
        openworkToken: "remote-token",
        directory: "/srv/project",
        path: "",
      },
      { baseUrl: "http://127.0.0.1:8787", token: "local-token" },
    );

    expect(endpoint).not.toBeNull();
    expect(endpoint?.kind).toBe("remote-opencode");
    expect(endpoint?.baseUrl).toBe("http://127.0.0.1:8787");
    expect(endpoint?.token).toBe("local-token");
    expect(endpoint?.workspaceId).toBe("ws_7f1e");
    expect(endpoint?.mountedBaseUrl).toBe("http://127.0.0.1:8787/workspace/ws_7f1e");
    expect(endpoint?.opencodeBaseUrl).toBe("https://opencode.example.test");
    expect(endpoint?.opencodeDirectory).toBe("/srv/project");
    expect(endpoint ? workspaceOpencodeAuth(endpoint) : null).toEqual({
      username: "opencode",
      password: "remote-token",
      mode: "basic",
    });
  });

  it("uses the real nested OpenCode auth and runtime directory", () => {
    const endpoint = resolveWorkspaceEndpoint(
      {
        id: "ws_direct",
        workspaceType: "remote",
        remoteType: "opencode",
        baseUrl: "https://stale.example.test",
        directory: "/management/path",
        path: "/local/path",
        opencode: {
          baseUrl: " https://runtime.example.test/ ",
          directory: " /runtime/project ",
          username: " custom-user ",
          password: " custom-password ",
        },
      },
      { baseUrl: "http://127.0.0.1:8787", token: "local-token" },
    );

    expect(endpoint?.opencodeBaseUrl).toBe("https://runtime.example.test");
    expect(endpoint?.opencodeDirectory).toBe("/runtime/project");
    expect(endpoint ? workspaceOpencodeAuth(endpoint) : null).toEqual({
      username: "custom-user",
      password: "custom-password",
      mode: "basic",
    });
  });

  it("uses the default direct username only when migrating a password-only record", () => {
    const endpoint = resolveWorkspaceEndpoint(
      {
        id: "ws_direct",
        workspaceType: "remote",
        remoteType: "opencode",
        baseUrl: "https://runtime.example.test",
        path: "",
        opencode: { password: "explicit-password" },
      },
      { baseUrl: "http://127.0.0.1:8787", token: "local-token" },
    );

    expect(endpoint ? workspaceOpencodeAuth(endpoint) : null).toEqual({
      username: "opencode",
      password: "explicit-password",
      mode: "basic",
    });
  });

  it("treats remote workspace metadata as authoritative regardless of id prefix", () => {
    const workspace = {
      id: "ws_remote",
      // path 是 WorkspaceEndpointInput 的必填字段；远端工作区在桌面侧仍有本地
      // 挂载路径，此前 fixture 漏了它。
      path: "/tmp/ws_remote",
      workspaceType: "remote" as const,
      remoteType: "openwork" as const,
      openworkWorkspaceId: "ws_server",
    };
    expect(isRemoteWorkspace(workspace)).toBe(true);
    expect(workspaceServerId(workspace)).toBe("ws_server");
  });

  it("keeps local SDK and management tokens on the local runtime", () => {
    const endpoint = resolveWorkspaceEndpoint(
      {
        id: "ws_local",
        workspaceType: "local",
        path: "/Users/demo/project",
      },
      { baseUrl: "http://127.0.0.1:8787", token: "local-token" },
    );

    expect(endpoint?.kind).toBe("local-openwork");
    expect(endpoint?.token).toBe("local-token");
    expect(endpoint?.opencodeBaseUrl).toBe("http://127.0.0.1:8787/workspace/ws_local/opencode");
    expect(endpoint?.opencodeDirectory).toBe("/Users/demo/project");
    expect(endpoint ? workspaceOpencodeAuth(endpoint) : null).toEqual({
      token: "local-token",
      mode: "openwork",
    });
  });
});

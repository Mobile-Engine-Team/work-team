import { describe, expect, test } from "bun:test";

import { resolveWorkspaceEndpoint } from "../../../app/lib/workspace-endpoint";
import { engineClientInput } from "./use-engine-client";

const localServer = { baseUrl: "http://127.0.0.1:8787", token: "local-token" };

describe("engineClientInput", () => {
  test("本地工作区:挂载 URL + 本地 token(openwork 模式)+ 工作区路径", () => {
    const input = engineClientInput(
      resolveWorkspaceEndpoint(
        { id: "ws_local", workspaceType: "local", path: "/Users/me/project" },
        localServer,
      ),
    );

    expect(input).toEqual({
      baseUrl: "http://127.0.0.1:8787/workspace/ws_local/opencode",
      directory: "/Users/me/project",
      auth: { token: "local-token", mode: "openwork" },
      assertCurrent: expect.any(Function),
    });
  });

  test("本地服务无 token 时仍返回 client 入参(与 session-route 一致,不鉴权)", () => {
    const input = engineClientInput(
      resolveWorkspaceEndpoint(
        { id: "ws_local", workspaceType: "local", path: "/Users/me/project" },
        { baseUrl: "http://127.0.0.1:8787", token: "" },
      ),
    );

    expect(input?.auth).toBeUndefined();
    expect(input?.baseUrl).toBe("http://127.0.0.1:8787/workspace/ws_local/opencode");
  });

  test("remote-opencode 工作区:直连远端 SDK + Basic 鉴权 + 远端目录,不借本地 token/路径", () => {
    const input = engineClientInput(
      resolveWorkspaceEndpoint(
        {
          id: "ws_direct",
          workspaceType: "remote",
          remoteType: "opencode",
          baseUrl: "https://opencode.example.test/",
          openworkToken: "remote-token",
          directory: "/srv/project",
          path: "/local/should-not-be-used",
        },
        localServer,
      ),
    );

    expect(input).toEqual({
      baseUrl: "https://opencode.example.test",
      directory: "/srv/project",
      auth: { username: "opencode", password: "remote-token", mode: "basic" },
      assertCurrent: expect.any(Function),
    });
  });

  test("endpoint 不可用时返回 null", () => {
    expect(engineClientInput(null)).toBeNull();
    expect(
      engineClientInput(
        resolveWorkspaceEndpoint(
          { id: "ws_local", workspaceType: "local", path: "/Users/me/project" },
          { baseUrl: "", token: "" },
        ),
      ),
    ).toBeNull();
  });
});

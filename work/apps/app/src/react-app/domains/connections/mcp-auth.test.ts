import { afterEach, describe, expect, test } from "bun:test";
import { createServer } from "node:http";
import { createOpencodeClient } from "@opencode-ai/sdk/v2/client";
import { resolveMobileWorkConnectorError } from "../shared/errors/mobilework-error";
import { authenticateLocalMcp, isMcpRefreshTokenError } from "./mcp-auth";

const servers: ReturnType<typeof createServer>[] = [];
afterEach(async () => {
  await Promise.all(servers.splice(0).map(server => new Promise<void>((resolve, reject) => {
    server.close(error => error ? reject(error) : resolve());
  })));
});

async function fixture(respond: (request: Request) => Response) {
  const requests: Array<{ method: string; path: string; directory: string | null }> = [];
  const server = createServer(async (incoming, outgoing) => {
    if (!incoming.url || !incoming.method) throw new Error("测试请求缺少路径或方法");
    const url = new URL(incoming.url, "http://127.0.0.1");
    const request = new Request(url, { method: incoming.method });
    requests.push({ method: request.method, path: url.pathname, directory: url.searchParams.get("directory") });
    const response = respond(request);
    outgoing.writeHead(response.status, Object.fromEntries(response.headers));
    outgoing.end(await response.text());
  });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  servers.push(server);
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("测试服务未监听端口");
  return { requests, auth: createOpencodeClient({ baseUrl: `http://127.0.0.1:${address.port}` }).mcp.auth };
}

describe("当前引擎的 MCP 认证", () => {
  for (const directory of ["/Users/demo/工作空间", "C:\\Users\\demo\\工作空间", "/home/demo/workspace"]) {
    test(`重新认证只清除指定服务，并在同一工作区继续授权：${directory}`, async () => {
      const { auth, requests } = await fixture(request => Response.json(
        request.method === "DELETE" ? { success: true } : { status: "connected" },
      ));
      const status = await authenticateLocalMcp(auth, { name: "team-mcp", directory }, true);
      expect(status).toEqual({ status: "connected" });
      expect(requests).toEqual([
        { method: "DELETE", path: "/mcp/team-mcp/auth", directory },
        { method: "POST", path: "/mcp/team-mcp/auth/authenticate", directory },
      ]);
    });
  }

  test("普通认证不清除已有授权", async () => {
    const { auth, requests } = await fixture(() => Response.json({ status: "connected" }));
    await authenticateLocalMcp(auth, { name: "team-mcp", directory: "/workspace" });
    expect(requests.map(request => request.method)).toEqual(["POST"]);
  });

  test("清除授权失败时停止，不继续打开新授权", async () => {
    const { auth, requests } = await fixture(() => Response.json({ message: "reset failed" }, { status: 500 }));
    await expect(authenticateLocalMcp(auth, { name: "team-mcp", directory: "/workspace" }, true))
      .rejects.toThrow("reset failed");
    expect(requests.map(request => request.method)).toEqual(["DELETE"]);
  });

  test("授权失败状态原样返回，不能当成连接成功", async () => {
    const { auth } = await fixture(request => Response.json(
      request.method === "DELETE" ? { success: true } : { status: "failed", error: "authorization rejected" },
    ));
    expect(await authenticateLocalMcp(auth, { name: "team-mcp", directory: "/workspace" }, true))
      .toEqual({ status: "failed", error: "authorization rejected" });
  });

  test("标准错误转换后仍能识别刷新令牌失效，其他错误不显示重新授权入口", () => {
    for (const message of ["InvalidGrantError", "invalid_grant", "invalid refresh token", "invalid_refresh_token"]) {
      expect(isMcpRefreshTokenError(message)).toBe(true);
      expect(isMcpRefreshTokenError(resolveMobileWorkConnectorError(new Error(message), "mcpConnectFailed"))).toBe(true);
    }
    expect(isMcpRefreshTokenError(null)).toBe(false);
    expect(isMcpRefreshTokenError(resolveMobileWorkConnectorError(new Error("connection refused"), "mcpConnectFailed"))).toBe(false);
  });
});

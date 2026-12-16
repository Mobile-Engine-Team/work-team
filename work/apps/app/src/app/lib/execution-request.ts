import { WorkspaceChangedError } from "./workspace-changed-error";
import { EXECUTION_CONTEXT_HEADER, type ExecutionIdentity } from "@openwork/types/execution-identity";
import { assertExecutionIdentityCurrent, executionIdentitySignal, executionEngineSignal, getRuntimeConnectionSnapshot, localRuntimeAuthorityFor } from "./execution-identity";

export function createExecutionRequestScope(baseUrl: string, expectedIdentity?: ExecutionIdentity, capability: "server" | "engine" = "server") {
  if (!expectedIdentity) return undefined;
  assertExecutionIdentityCurrent(expectedIdentity);
  const authority = localRuntimeAuthorityFor(baseUrl);
  const engineRevision = getRuntimeConnectionSnapshot().engineRevision;
  const signal = authority ? AbortSignal.any([executionIdentitySignal(), authority.signal,
    ...(capability === "engine" ? [executionEngineSignal()] : [])]) : executionIdentitySignal();
  const assertCurrent = () => {
    assertExecutionIdentityCurrent(expectedIdentity);
    if (authority && capability === "engine" && getRuntimeConnectionSnapshot().engineRevision !== engineRevision) {
      throw new WorkspaceChangedError("引擎连接已更新，请重新读取连接");
    }
    if (authority && (localRuntimeAuthorityFor(baseUrl)?.serverInstanceId !== authority.serverInstanceId
      || localRuntimeAuthorityFor(baseUrl)?.connectionRevision !== authority.connectionRevision)) {
      throw new WorkspaceChangedError("服务连接已更新，请重新读取连接");
    }
  };
  return {
    assertCurrent,
    request(init: RequestInit): RequestInit {
      assertCurrent();
      const scoped = { ...init, signal: init.signal ? AbortSignal.any([init.signal, signal]) : signal };
      if (!authority) return scoped;
      const headers = new Headers(init.headers);
      const bytes = new TextEncoder().encode(JSON.stringify(expectedIdentity));
      const encoded = btoa(String.fromCharCode(...bytes)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
      headers.set(EXECUTION_CONTEXT_HEADER, encoded);
      // 本机端点无重定向契约，禁止凭据随重定向发送到其他来源。
      return { ...scoped, headers, redirect: "error" };
    },
  };
}
export type ExecutionRequestScope = ReturnType<typeof createExecutionRequestScope>;

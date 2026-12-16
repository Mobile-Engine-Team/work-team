// ui-control 桥的 `/expert-manager/*` 路由：引擎进程内的专家管理插件经此向主进程
// 取会话上下文、读源包、提交待确认提案，不经渲染层。
//
// 本文件只做 HTTP 形状映射：路径 → host 方法、协议级错误 → 状态码。业务逻辑全在
// expert-manager-control-host.mjs。host 依赖注入而非直接 import，保持纯函数可测。
//
// 状态码约定：**业务失败一律 200 + `{ ok: false, errorCode }`** —— 工具要把失败原因
// 转述给用户，包成 4xx/5xx 会被调用方当成传输故障吞掉。只有协议级问题（缺 sessionId、
// 未知动作、host 抛异常）才给非 200。

function inputObject(value) {
  return value && typeof value === "object" && !Array.isArray(value) ? value : {};
}

function sessionIdRequired() {
  return {
    statusCode: 400,
    body: {
      ok: false,
      causeCode: "expert_manager_session_required",
      message: "缺少 sessionId。",
    },
  };
}

/**
 * @param {{
 *   method: string,
 *   pathname: string,
 *   input?: unknown,
 *   host: {
 *     resolve: (sessionId: string) => Record<string, unknown> | Promise<Record<string, unknown>>,
 *     readSource: (sessionId: string) => Promise<Record<string, unknown>>,
 *     propose: (
 *       sessionId: string,
 *       input: Record<string, unknown>,
 *     ) => Promise<Record<string, unknown>>,
 *   },
 * }} options
 * @returns {Promise<{ statusCode: number, body: Record<string, unknown> } | null>}
 *   返回 null 表示本路由不接管该请求，交由调用方继续匹配。
 */
export async function routeExpertManagerControl({ method, pathname, input, host }) {
  if (method !== "POST" || !pathname?.startsWith("/expert-manager/")) return null;
  const body = inputObject(input);
  const sessionId = typeof body.sessionId === "string" ? body.sessionId.trim() : "";
  try {
    if (pathname === "/expert-manager/resolve") {
      if (!sessionId) return sessionIdRequired();
      return { statusCode: 200, body: await host.resolve(sessionId) };
    }
    if (pathname === "/expert-manager/read-source") {
      if (!sessionId) return sessionIdRequired();
      return { statusCode: 200, body: await host.readSource(sessionId) };
    }
    if (pathname === "/expert-manager/propose") {
      if (!sessionId) return sessionIdRequired();
      return {
        statusCode: 200,
        body: await host.propose(sessionId, {
          expectedRevision: body.expectedRevision,
          manifest: body.manifest,
          resourceUpdates: body.resourceUpdates,
        }),
      };
    }
    return {
      statusCode: 404,
      body: {
        ok: false,
        causeCode: "expert_manager_action_not_found",
        message: "未找到专家管理操作。",
      },
    };
  } catch (error) {
    return {
      statusCode: 500,
      body: {
        ok: false,
        causeCode: "expert_manager_control_failed",
        message: error instanceof Error ? error.message : "专家管理桥暂时无法处理该请求。",
      },
    };
  }
}

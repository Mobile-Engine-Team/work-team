/**
 * 知识中心已下线：保留路由注册函数供 `server.ts` import，注册表为空——
 * 不再挂载任何 `/knowledge/*` 端点。
 *
 * 下线前的完整实现见 Git 历史；恢复知识中心时按需还原。
 */

import type { ServerConfig } from "./types.js";

/** 知识路由上下文：与 server.ts 的 RequestContext 结构对齐（取其子集）。 */
export type KnowledgeRouteContext = {
  request: Request;
  url: URL;
  params: Record<string, string>;
  config: ServerConfig;
};

/** 路由鉴权模式：取值与 server.ts 的 AuthMode 保持一致。 */
export type KnowledgeRouteAuth = "none" | "client" | "host" | "host-token";

export type KnowledgeRouteDefinition = {
  method: string;
  path: string;
  auth: KnowledgeRouteAuth;
  handler: (ctx: KnowledgeRouteContext) => unknown | Promise<unknown>;
};

/**
 * 知识中心已下线：不注册任何路由。
 *
 * 入参保留，使 `server.ts` 的挂载代码无需改动即可编译；回调不会被调用。
 */
export function registerKnowledgeRoutes(
  _register: (route: KnowledgeRouteDefinition) => void,
): void {}

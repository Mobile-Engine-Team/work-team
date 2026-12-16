/**
 * 打包渲染层的文档与静态资源协议（`mobilework-shell://app/…`）。
 *
 * 壳文档（`index.html`）和随包文档（`overlay.html` 等）都从本协议加载：Electron 只在
 * http(s) 或注册了 `codeCache: true` 的 standard 协议上写 V8 code cache，file:// 默认
 * 不写（实测 Code Cache 目录只有索引、没有条目）。文档加载地址必须与
 * `MENU_OVERLAY_DOCUMENT_URL` 这类「信任的文档 URL」同源同路径，否则会被壳文档
 * 导航守卫判定越权（历史问题：覆盖层用 loadFile 拼 file:// 路径）。
 *
 * 安全边界：只读 app-dist、GET/HEAD、固定 host、逐段路径校验 + 前缀二次校验、
 * 拒绝符号链接与目录；响应沿用 shared 的 MIME/Range 处理。
 *
 * 文档 origin 从 file:// 迁到本协议后，旧 origin 的 localStorage 由主进程隐藏页
 * 读取并迁移（见 main.mjs 的壳文档 origin 迁移）。
 */
import path from "node:path";
import { lstat } from "node:fs/promises";

import {
  MOBILEWORK_SHELL_HOST,
  MOBILEWORK_SHELL_SCHEME,
} from "@openwork/mobilework-paths/constants";

import {
  buildResourceResponse,
  isPortablePathSegment,
} from "./resource-protocol-shared.mjs";
import { applyShellCspReportOnly } from "../security/shell-csp.mjs";

export const SHELL_PRIVILEGES = Object.freeze({
  standard: true,
  secure: true,
  supportFetchAPI: true,
  corsEnabled: true,
  stream: true,
  codeCache: true,
});

/**
 * 解析请求路径为 app-dist 下的相对段。非法（跨源 host、凭据、端口、编码分隔符、
 * 点段、空段、控制字符）一律返回 null。
 *
 * @param {string} rawUrl
 * @returns {string[] | null}
 */
export function parseShellPath(rawUrl) {
  let parsed;
  try {
    parsed = new URL(String(rawUrl ?? ""));
  } catch {
    return null;
  }
  if (parsed.protocol !== `${MOBILEWORK_SHELL_SCHEME}:`) return null;
  if (
    parsed.hostname !== MOBILEWORK_SHELL_HOST ||
    parsed.username ||
    parsed.password ||
    parsed.port
  ) {
    return null;
  }

  // 编码后的分隔符在 decode 后会变成路径段边界，必须在 decode 前拒绝。
  if (/%(?:00|2f|5c)/i.test(parsed.pathname)) return null;
  let decoded;
  try {
    decoded = decodeURIComponent(parsed.pathname);
  } catch {
    return null;
  }
  if (!decoded.startsWith("/") || decoded.includes("\0") || decoded.includes("\\")) {
    return null;
  }
  const segments = decoded.slice(1).split("/");
  if (segments.length === 0 || segments.some((segment) => !isPortablePathSegment(segment))) {
    return null;
  }
  return segments;
}

/**
 * 定位 app-dist 内的普通文件。
 *
 * @param {string} rootDir
 * @param {string} rawUrl
 * @returns {Promise<{ target: string, size: number } | null>}
 */
export async function resolveShellTarget(rootDir, rawUrl) {
  const root = path.resolve(rootDir);
  const segments = parseShellPath(rawUrl);
  if (!segments) return null;

  const target = path.resolve(root, ...segments);
  const prefix = `${root}${path.sep}`;
  if (!target.startsWith(prefix)) return null;

  const info = await lstat(target).catch(() => null);
  if (!info?.isFile() || info.isSymbolicLink()) return null;
  return { target, size: info.size };
}

/**
 * 协议请求处理；单独导出便于不依赖 Electron 的单测。
 *
 * @param {string} rootDir
 * @param {{ method?: string, url?: string, headers?: { get?: (name: string) => string | null } }} request
 */
export async function handleShellRequest(rootDir, request) {
  const method = String(request?.method || "GET").toUpperCase();
  if (method !== "GET" && method !== "HEAD") {
    return new Response(null, { status: 405, headers: { Allow: "GET, HEAD" } });
  }

  const resource = await resolveShellTarget(rootDir, request?.url);
  if (!resource) return new Response(null, { status: 404 });

  // 壳文档（index.html / overlay.html 等）带 CSP-Report-Only：先只观测违反项，
  // 不拦截（见 security/shell-csp.mjs 的策略说明与后续收紧前提）。
  return applyShellCspReportOnly(buildResourceResponse(resource, request), resource.target);
}

/**
 * @param {{ handle: (scheme: string, handler: (request: unknown) => Promise<Response>) => void }} protocol
 * @param {string} rootDir
 */
export function installShellProtocol(protocol, rootDir) {
  const root = path.resolve(rootDir);
  protocol.handle(MOBILEWORK_SHELL_SCHEME, (request) => handleShellRequest(root, request));
}

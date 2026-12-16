/**
 * 工作区 HTML 预览的 loopback HTTP server 池。
 *
 * 为什么用 HTTP 而不是自定义协议：srcDoc + 自定义协议下预览文档是 **opaque origin**
 * （`sandbox="allow-scripts"` 不给 `allow-same-origin`），代价是 `localStorage`
 * 直接抛 SecurityError —— AI 生成的页面写「记录最高分」极常见，一碰就整段脚本中断，
 * 页面 UI 若由 JS 构建就是纯白。改由 `http://127.0.0.1:<port>/` 提供后预览页拿到真实
 * origin，storage / 同源 fetch / cssRules / History 全部恢复。
 *
 * 为什么可以给 `allow-same-origin`：`ebca73eec` 去掉它的前提是「Electron 里 file://
 * 与 App 外壳同源」。预览改由独立 loopback origin 提供后该前提不成立 —— 与外壳
 * （打包 file://、dev http://localhost:5173）跨源，Electron 35 实机验证 window.parent /
 * top / parent.document 一律 SecurityError。仍然不加 allow-top-navigation / allow-popups。
 *
 * **每个预览一个独立 server（一个端口）**，这是选定的隔离粒度：预览之间 storage
 * 互不可见。单端口共享会让两个 AI 页面用同一个 localStorage key 互相覆盖（`snake-high-score`
 * 这类 key 高度趋同），也让彼此能读到对方的数据。详见
 * docs/designs/html-preview-http-server.md §3。
 *
 * handle 仍留在路径里，尽管端口本身已是能力凭据 —— 纵深防御：本机进程扫到端口，
 * 没有 handle 依然读不到任何东西。
 */
import { createServer } from "node:http";
import { Readable } from "node:stream";

import {
  PREVIEW_HANDLE_PATTERN,
  cleanupPreviewDirectories,
  listPreviewHandles,
  registerPreviewDirectory as registerDirectory,
  resolvePreviewResource,
  revokePreviewDirectory as revokeDirectory,
  safePreviewPathname,
} from "./preview-directory-registry.mjs";
import { buildResourceResponse } from "./resource-protocol-shared.mjs";

const LOOPBACK_HOST = "127.0.0.1";

/**
 * 并发预览 server 上限。渲染层切换预览本来就会 revoke，这个上限只是**泄漏兜底**
 * ——渲染层崩溃 / revoke 失败时不至于把端口耗光。命中即淘汰最早登记的那个，并 log。
 */
export const MAX_CONCURRENT_PREVIEW_SERVERS = 8;

/** handle → { server, port }。与注册表的 handle 一一对应。 */
const servers = new Map();

/** 可注入的日志器；主进程传 fileLog，测试传假的。 */
/** @type {{ log: (message: string) => void }} */
let logger = { log: () => {} };

/** @param {{ log: (message: string) => void }} next */
export function setPreviewServerLogger(next) {
  logger = next && typeof next.log === "function" ? next : { log: () => {} };
}

/**
 * 解析 `/<handle>/<相对路径>`。
 *
 * handle 必须是首段且形状合法；其余部分交给 safePreviewPathname 做字面量前置检查与
 * 分段校验。查询串与 hash 不参与文件定位（预览页可能自带 `?tag=`）。
 * @param {string} rawUrl 形如 `/<handle>/index.html?x=1`
 */
export function parsePreviewHttpPath(rawUrl) {
  const raw = String(rawUrl || "");
  // 只取 pathname；用固定 base 解析相对 URL，避免 rawUrl 带 host 时被当绝对地址。
  let pathname;
  try {
    pathname = new URL(raw, "http://preview.invalid").pathname;
  } catch {
    return null;
  }
  const match = /^\/([^/]+)(\/.*)?$/.exec(pathname);
  if (!match) return null;
  const handle = match[1];
  if (!PREVIEW_HANDLE_PATTERN.test(handle)) return null;
  // 目录根（`/<handle>` 或 `/<handle>/`）按 index.html 处理，与常规静态服务一致。
  const rest = match[2] && match[2] !== "/" ? match[2] : "/index.html";
  const relativePath = safePreviewPathname(rest);
  if (!relativePath) return null;
  return { handle, relativePath };
}

/**
 * 处理一次预览请求，返回 Web 标准 Response。单独导出以便脱离 http server 测试语义。
 *
 * `ownHandle` 是该 server 绑定的 handle：**跨 handle 访问一律 404**。虽然每个 server
 * 只服务一个目录、端口本身已是边界，这道检查保证即便将来端口被复用也不会串。
 * @param {{ method?: string, url?: string, headers?: { get?: (name: string) => string | null } }} request
 * @param {string} ownHandle
 */
export async function handlePreviewHttpRequest(request, ownHandle) {
  const method = String(request?.method || "GET").toUpperCase();
  if (method !== "GET" && method !== "HEAD") {
    return new Response(null, { status: 405, headers: { Allow: "GET, HEAD" } });
  }

  const ref = parsePreviewHttpPath(request?.url);
  if (!ref || ref.handle !== ownHandle) return new Response(null, { status: 404 });

  const resource = await resolvePreviewResource(ref.handle, ref.relativePath);
  if (!resource) return new Response(null, { status: 404 });

  return buildResourceResponse(resource, request);
}

/** node http 的 IncomingMessage → 供 handler 消费的最小请求形状（headers.get）。 */
function toHandlerRequest(req) {
  return {
    method: req.method,
    url: req.url,
    headers: { get: (name) => req.headers[String(name).toLowerCase()] ?? null },
  };
}

/** Web Response → node ServerResponse。 */
async function writeResponse(res, response) {
  const headers = {};
  response.headers.forEach((value, key) => {
    headers[key] = value;
  });
  res.writeHead(response.status, headers);
  if (!response.body) {
    res.end();
    return;
  }
  Readable.fromWeb(response.body).pipe(res);
}

/**
 * 登记目录并为它起一个独立的 loopback server。
 *
 * 返回 `{ handle, resourceBaseUrl }`，resourceBaseUrl 形如
 * `http://127.0.0.1:<port>/<handle>/`，渲染层据此拼出 iframe 的 src。
 *
 * listen 失败不吞：抛错，渲染层 catch 后退化为不预览相对资源。
 * @param {string} absoluteDir
 */
export async function registerPreviewDirectory(absoluteDir) {
  await evictOverflowingServers();

  const { handle } = await registerDirectory(absoluteDir);
  try {
    const server = createServer((req, res) => {
      void handlePreviewHttpRequest(toHandlerRequest(req), handle)
        .then((response) => writeResponse(res, response))
        .catch(() => {
          if (!res.headersSent) res.writeHead(500);
          res.end();
        });
    });
    const port = await listenOnLoopback(server);
    servers.set(handle, { server, port });
    return { handle, resourceBaseUrl: `http://${LOOPBACK_HOST}:${port}/${handle}/` };
  } catch (error) {
    // 起不来就别把 handle 留在注册表里，否则会累积成幽灵条目。
    revokeDirectory(handle);
    throw error;
  }
}

/** @param {import("node:http").Server} server */
function listenOnLoopback(server) {
  return new Promise((resolve, reject) => {
    const onError = (error) => {
      server.removeListener("listening", onListening);
      reject(error);
    };
    const onListening = () => {
      server.removeListener("error", onError);
      const address = server.address();
      if (!address || typeof address === "string") {
        reject(new Error("预览服务未能获取端口"));
        return;
      }
      resolve(address.port);
    };
    server.once("error", onError);
    server.once("listening", onListening);
    // exclusive 防止同机多实例抢同一端口（与 browser-automation-gateway 同口径）。
    server.listen({ host: LOOPBACK_HOST, port: 0, exclusive: true });
  });
}

/** 超出并发上限时淘汰最早登记的预览。不做静默截断——每次淘汰都 log。 */
async function evictOverflowingServers() {
  while (servers.size >= MAX_CONCURRENT_PREVIEW_SERVERS) {
    const ordered = listPreviewHandles().filter((handle) => servers.has(handle));
    const victim = ordered[0] ?? servers.keys().next().value;
    if (!victim) return;
    logger.log(
      `[preview-server] 并发上限 ${MAX_CONCURRENT_PREVIEW_SERVERS} 已满，淘汰最早的预览 handle=${victim.slice(0, 8)}…`,
    );
    await revokePreviewDirectory(victim);
  }
}

/**
 * 作废 handle 并关闭其 server。切换预览文件 / 组件卸载时由渲染层调用。
 * 未知 handle 视为已作废，返回 false 而非抛错。
 * @param {string} handle
 */
export async function revokePreviewDirectory(handle) {
  const key = String(handle || "").trim();
  const entry = servers.get(key);
  if (entry) {
    servers.delete(key);
    await closeServer(entry.server);
  }
  return revokeDirectory(key);
}

/** 清空全部登记并关闭所有 server（进程退出时调用）。 */
export async function cleanupPreviewResources() {
  const entries = [...servers.values()];
  servers.clear();
  cleanupPreviewDirectories();
  await Promise.all(entries.map((entry) => closeServer(entry.server)));
}

/** @param {import("node:http").Server} server */
function closeServer(server) {
  return new Promise((resolve) => {
    // closeAllConnections 让 keep-alive 连接不拖住 close（Node 18.2+）。
    server.closeAllConnections?.();
    server.close(() => resolve());
  });
}

/** 测试用：读回某 handle 的端口，断言起停生效。 */
export function _previewServerPort(handle) {
  return servers.get(String(handle || "").trim())?.port ?? null;
}

/** 测试用：当前活跃 server 数。 */
export function _previewServerCount() {
  return servers.size;
}

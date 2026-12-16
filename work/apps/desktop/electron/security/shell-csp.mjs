/**
 * 壳文档的 CSP（现阶段只报告、不拦截）。
 *
 * 背景（安全整改 #60）：渲染层此前完全没有 CSP。直接上强制策略会打断既有能力——
 * 代码高亮依赖内联 style 属性、AI 文档/组件 pages 走 srcdoc 且会继承父文档 CSP、
 * dev 态 Vite 还会注入内联 preamble。因此第一步只做两件事：
 *  1. 把 index.html / overlay.html 的内联主题脚本外置（script-src 'self' 的前提）；
 *  2. 给壳文档响应加 Content-Security-Policy-Report-Only，用来观测真实违反项。
 *
 * 指令刻意保留现状所需的能力（inline style、loopback/远端 connect、blob/data/media、
 * frame 承载），**不作强制**；等 srcdoc 承载改为独立 origin 后再评估 enforce。
 *
 * 本模块不依赖 electron：策略与挂载判定可单测（shell-protocol.mjs 负责实际接线）。
 */

/**
 * 报告模式的策略（打包态 / 静态壳文档）。
 *
 * 说明：
 * - `connect-src` 放开 http(s)/ws(s)：渲染层直连 loopback openwork-server、用户自填的
 *   远程工作区与 dev HMR 都在既有契约内；报告项用于后续收窄。
 * - `style-src 'unsafe-inline'`：shiki 高亮产物是内联 style 属性，AI 生成 HTML 预览也
 *   依赖内联样式；这是现状，强行禁用会破坏代码高亮与预览。
 * - `script-src 'self'`：内联主题脚本已外置；srcdoc 内联脚本仍会报违反（已知且本轮接受，
 *   后续把 AI 页面/组件承载迁到独立 origin 后才能收紧）。
 * - `frame-src` 覆盖 preview 的 blob/data/loopback/远端网页与案例资源。
 */
export const SHELL_CSP_REPORT_ONLY = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob: https: http: mobilework-case:",
  "media-src 'self' blob: https: http:",
  "font-src 'self' data:",
  "connect-src 'self' http: https: ws: wss:",
  "frame-src 'self' blob: data: https: http: mobilework-case:",
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'none'",
].join("; ");

/** 只有 HTML 文档响应需要 CSP；静态 JS/CSS/图片不挂（也避免无意义报告）。 */
export function shouldApplyShellCsp(targetPath) {
  // targetPath 在协议层恒为字符串；这里对非字符串也不抛（测试/防御性调用直接返回 false）。
  return typeof targetPath === "string" && /\.html?$/i.test(targetPath.trim());
}

/**
 * 给 HTML 文档响应加 CSP-Report-Only 头（返回新的 Response，不修改入参）。
 *
 * @param {Response} response
 * @param {string} targetPath 磁盘目标路径（用于判定是否 HTML 文档）
 * @returns {Response}
 */
export function applyShellCspReportOnly(response, targetPath) {
  if (!shouldApplyShellCsp(targetPath)) return response;
  const headers = new Headers(response.headers);
  headers.set("Content-Security-Policy-Report-Only", SHELL_CSP_REPORT_ONLY);
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}

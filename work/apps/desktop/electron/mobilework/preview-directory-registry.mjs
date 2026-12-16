/**
 * 工作区 HTML 预览的**传输无关**目录注册表。
 *
 * 只做一件事：把「一个绝对目录」换成一个 32hex handle，并在给定 handle + 相对路径时
 * 安全地定位到磁盘上的文件。**不关心**这个 handle 最终以什么形式暴露给 iframe ——
 * 承载层是 {@link ./preview-http-server.mjs}（loopback HTTP，每预览一个端口）。
 * 本模块与承载解耦，将来换承载不必动校验逻辑。
 *
 * 本模块服务的是用户的活工作目录，
 * 只登记 `handle → 绝对目录` 的映射，绝不搬运、绝不改权限。
 *
 * 安全取舍：handle 是「可读该目录」的凭据，被预览的内容不可信（AI 生成的 HTML），
 * 它能读到同目录下的任意文件。这是「base 指向一个目录」语义的固有代价。缓解手段是
 * **只登记被预览文件所在的目录，绝不登记工作区根**（调用方职责，见 server 侧
 * files/preview-base 端点返回 dirname）。
 */
import { lstat } from "node:fs/promises";
import path from "node:path";
import { randomBytes } from "node:crypto";

import { isPortablePathSegment } from "./resource-protocol-shared.mjs";

/** handle（32 hex） → 该 handle 授权可读的绝对目录。 */
const previewDirectories = new Map();

/** handle 的合法形状；解析方在取 registry 之前应先过这一关。 */
export const PREVIEW_HANDLE_PATTERN = /^[a-f0-9]{32}$/;

/**
 * 校验并归一化 URL pathname（不含 handle 段）。
 *
 * 先按字面量拒掉编码过的 NUL / 斜杠 / 反斜杠（`%00` `%2f` `%5c`）——它们解码后会绕过
 * 分段校验。再逐段过 isPortablePathSegment，`.` 与 `..` 在那里被挡掉，所以拼出来的
 * 路径不可能逃出根目录；`resolvePreviewResource` 的前缀校验是第二道防线。
 *
 * 与 case 协议不同：这里**不要求**固定的首段前缀（case 强制 `result_file/`），因为
 * 预览目录下的资源布局完全由用户/模型决定（`assets/css/x.css` 等任意层级）。
 * @param {string} value
 * @returns {string | null} 归一化后的相对路径，非法时 null
 */
export function safePreviewPathname(value) {
  if (/%(?:00|2f|5c)/i.test(value)) return null;
  let decoded;
  try {
    decoded = decodeURIComponent(value);
  } catch {
    return null;
  }
  if (!decoded.startsWith("/") || decoded.includes("\0") || decoded.includes("\\")) return null;
  const segments = decoded.slice(1).split("/");
  if (!segments.length) return null;
  if (segments.some((segment) => !isPortablePathSegment(segment))) return null;
  return segments.join("/");
}

/**
 * 登记一个绝对目录，换取一次性 handle。
 *
 * 不搬运、不 chmod——这是用户的活目录。仅校验它当下是真目录且非符号链接。
 * @param {string} absoluteDir 必须是绝对路径
 * @returns {Promise<{ handle: string, directory: string }>}
 */
export async function registerPreviewDirectory(absoluteDir) {
  const dir = String(absoluteDir || "").trim();
  if (!dir || !path.isAbsolute(dir)) {
    throw new Error("预览资源目录无效");
  }
  const info = await lstat(dir).catch(() => null);
  if (!info?.isDirectory() || info.isSymbolicLink()) {
    throw new Error("预览资源目录无效");
  }

  let handle;
  do {
    handle = randomBytes(16).toString("hex");
  } while (previewDirectories.has(handle));

  const directory = path.resolve(dir);
  previewDirectories.set(handle, directory);
  return { handle, directory };
}

/**
 * 作废一个 handle。切换预览文件时由渲染层调用，避免 handle（及其目录读权限）
 * 无限累积到进程退出。未知 handle 视为已作废，返回 false 而非抛错。
 * @param {string} handle
 */
export function revokePreviewDirectory(handle) {
  return previewDirectories.delete(String(handle || "").trim());
}

/** 清空全部登记（进程退出时调用）。 */
export function cleanupPreviewDirectories() {
  previewDirectories.clear();
}

/** 已登记的 handle 列表，按登记先后（Map 保序）。承载层据此做并发上限淘汰。 */
export function listPreviewHandles() {
  return [...previewDirectories.keys()];
}

/** 某 handle 当前绑定的绝对目录；未登记返回 null。 */
export function previewDirectoryFor(handle) {
  return previewDirectories.get(String(handle || "").trim()) ?? null;
}

/**
 * 定位实际文件。三重校验：分段校验（由调用方先过 safePreviewPathname）→ 前缀校验
 * （防 resolve 后逃出根）→ lstat 拒符号链接与非文件（防用软链把目录外的文件"借"进来）。
 * @param {string} handle
 * @param {string} relativePath 已过 safePreviewPathname 的相对路径
 * @returns {Promise<{ target: string, size: number } | null>}
 */
export async function resolvePreviewResource(handle, relativePath) {
  const root = previewDirectoryFor(handle);
  if (!root) return null;
  if (typeof relativePath !== "string" || !relativePath) return null;

  const target = path.resolve(root, ...relativePath.split("/"));
  const prefix = `${path.resolve(root)}${path.sep}`;
  if (!target.startsWith(prefix)) return null;
  const targetInfo = await lstat(target).catch(() => null);
  if (!targetInfo?.isFile() || targetInfo.isSymbolicLink()) return null;
  return { target, size: targetInfo.size };
}

/** 测试用：读回当前登记数，断言 revoke / cleanup 生效。 */
export function _previewDirectoryCount() {
  return previewDirectories.size;
}

import { OpenworkServerError, type OpenworkServerClient } from "@/app/lib/openwork-server";
import {
  fetchAuthorizedAssetBytes,
  needsAuthorizedAssetFetch,
} from "@/react-app/domains/shared/assets-api";
import { decodeTextWithEncoding } from "./text-encoding";

/**
 * 统一取数原语（Phase 1，见 `apps/app/pr/preview-panels-merge.md`）。
 *
 * 两套预览面板此前各自取数:工作台 WorkbenchPanel 的远端预览走 `fetch(url)`,
 * 产物 tab ArtifactPanel 走 server client 读工作区文件。这里把「按来源取字节 /
 * 文本」收敛成一个与 React 无关、可单测的纯函数 `loadArtifactContent`,两面板在
 * 各自的 `useQuery` 里调用它——统一取数的同时保留各自的 query key / 门控 /
 * 保存语义。渲染注册表合并(Phase 3)时再共用同一取数层。
 */

/** 远端下载进度:已下载字节 + 总字节（Content-Length 不可得时为 null）。 */
export interface DownloadProgress {
  loaded: number;
  total: number | null;
}

/**
 * 流式 `fetch` 一个远端交付物,边下边回报进度,返回完整字节。读取
 * `response.body` 的 reader 累积分块,并按 `Content-Length` 估算总量;跨域时
 * 若拿不到 Content-Length,则以 null 退化为不定量进度（仍回报已下载字节）。
 * 资产平台需鉴权地址走主进程 `assets:fetch`，不直接裸 fetch。
 */
export async function fetchWithProgress(url: string, onProgress: (progress: DownloadProgress) => void): Promise<ArrayBuffer> {
  if (needsAuthorizedAssetFetch(url)) {
    return fetchAuthorizedAssetBytes(url, (loaded, total) => onProgress({ loaded, total }));
  }
  const response = await fetch(url);
  if (!response.ok) {
    throw new Error(`无法加载文件（${response.status}）`);
  }
  const header = response.headers.get("Content-Length");
  const total = header ? Number(header) : null;
  if (!response.body) {
    const buffer = await response.arrayBuffer();
    onProgress({ loaded: buffer.byteLength, total: total ?? buffer.byteLength });
    return buffer;
  }
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let loaded = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    if (!value) continue;
    chunks.push(value);
    loaded += value.byteLength;
    onProgress({ loaded, total });
  }
  const merged = new ArrayBuffer(loaded);
  const view = new Uint8Array(merged);
  let offset = 0;
  for (const chunk of chunks) {
    view.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return merged;
}

/**
 * 交付物来源。`url` = 远端直链（对象存储等 HTTP 资源,前端直接
 * fetch）;`workspace` = 工作区相对路径（经 server client 读,本地/远程工作区皆可）。
 */
export type ArtifactSource =
  | { kind: "url"; url: string }
  | { kind: "workspace"; client: OpenworkServerClient; workspaceId: string; localWorkspaceId?: string; path: string; sessionId?: string };

/**
 * 由来源派生一个稳定的字符串 key,供渲染层的 `useQuery` queryKey 复用（取代原先直接
 * 以 URL 作 key）。url 源用直链、workspace 源用 `workspaceId:path`——同一交付物无论
 * 来自远端还是工作区都能被 TanStack Query 独立缓存,不与其它来源串味。
 */
export function artifactSourceKey(source: ArtifactSource): string {
  return source.kind === "url"
    ? `url:${source.url}`
    : `workspace:${source.localWorkspaceId ?? source.workspaceId}:${source.sessionId ?? ""}:${source.path}`;
}

/** 取数结果的判别联合:文本 or 二进制,附内容类型与更新时间（可得时）。
 * 文本的 `encoding` 是探测到的原始编码（工作区路径由服务端探测，其余路径本地探测），
 * 保存时回传给服务端按原编码写回；null 表示编码未知（按 UTF-8 写回）。 */
export type ArtifactContent =
  | { kind: "text"; data: string; encoding: string | null; contentType: string | null; updatedAt: number | null }
  | { kind: "binary"; data: ArrayBuffer; contentType: string | null; updatedAt: number | null };

const noopProgress = () => {};

/**
 * 按 `source` 取一个交付物的内容,`mode` 决定解成文本还是二进制。远端 URL 走
 * `fetchWithProgress`(可回报进度);工作区路径走 client。这是两面板共用的取数层,
 * 不含任何门控/缓存策略——门控（exists、url 不入此路）与缓存留在各面板的 useQuery。
 *
 * 注:workspace 二进制的 `updatedAt` 下载响应未必带,统一返回 null,由调用方（如
 * ArtifactPanel 用 target.updatedAt）按需回填,以不改动其乐观并发保存语义。
 */
export async function loadArtifactContent(
  source: ArtifactSource,
  mode: "text",
  onProgress?: (progress: DownloadProgress) => void,
): Promise<Extract<ArtifactContent, { kind: "text" }>>;
export async function loadArtifactContent(
  source: ArtifactSource,
  mode: "binary",
  onProgress?: (progress: DownloadProgress) => void,
): Promise<Extract<ArtifactContent, { kind: "binary" }>>;
export async function loadArtifactContent(
  source: ArtifactSource,
  mode: "text" | "binary",
  onProgress: (progress: DownloadProgress) => void = noopProgress,
): Promise<ArtifactContent> {
  if (source.kind === "url") {
    const buffer = await fetchWithProgress(source.url, onProgress);
    if (mode === "text") {
      const decoded = decodeTextWithEncoding(buffer);
      return { kind: "text", data: decoded.text, encoding: decoded.encoding, contentType: null, updatedAt: null };
    }
    return { kind: "binary", data: buffer, contentType: null, updatedAt: null };
  }

  if (mode === "text") {
    // 服务端 /files/content 文本接口的扩展名白名单不含 .markmap（isSupportedWorkspaceTextFilePath），
    // 直接走会以 MW209110040 拒绝。改走 /files/raw 二进制接口再解码成文本。
    if (/\.markmap$/i.test(source.path)) {
      const binary = await source.client.downloadWorkspaceFile(source.workspaceId, source.path, source.sessionId);
      const decoded = decodeTextWithEncoding(binary.data);
      return { kind: "text", data: decoded.text, encoding: decoded.encoding, contentType: null, updatedAt: null };
    }
    try {
      const result = await source.client.readWorkspaceFile(source.workspaceId, source.path, source.sessionId);
      return { kind: "text", data: result.content, encoding: result.encoding ?? null, contentType: null, updatedAt: result.updatedAt ?? null };
    } catch (error) {
      // 服务端 /files/content 对超过 FILE_SESSION_MAX_FILE_BYTES(5MB) 的文件返回
      // 413 file_too_large（MW100050064）。大体积文本产物（如 40-report.html）在此
      // 受阻，改走 /files/raw 流式管道接口（无大小限制）下载后解码成文本——与
      // 上方 .markmap 分支同一模式，避免修改服务端限制。
      if (error instanceof OpenworkServerError && error.causeCode === "file_too_large") {
        const binary = await source.client.downloadWorkspaceFile(source.workspaceId, source.path, source.sessionId);
        const decoded = decodeTextWithEncoding(binary.data);
        return { kind: "text", data: decoded.text, encoding: decoded.encoding, contentType: binary.contentType ?? null, updatedAt: null };
      }
      throw error;
    }
  }

  const result = await source.client.downloadWorkspaceFile(source.workspaceId, source.path, source.sessionId);
  return { kind: "binary", data: result.data, contentType: result.contentType ?? null, updatedAt: null };
}

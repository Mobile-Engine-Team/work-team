/** 工作区预览资源的 MIME、路径校验和 Range 响应工具。 */
import fs from "node:fs";
import path from "node:path";

/**
 * 扩展名 → Content-Type。
 *
 * 未命中一律 `application/octet-stream`，配合响应头里的 `X-Content-Type-Options: nosniff`
 * ——宁可让浏览器拒绝渲染，也不让它去猜类型（猜错等于把任意文件当脚本执行）。
 */
export const MIME_TYPES = new Map([
  [".avif", "image/avif"],
  [".aac", "audio/aac"],
  [".bmp", "image/bmp"],
  [".css", "text/css; charset=utf-8"],
  [".csv", "text/csv; charset=utf-8"],
  [".doc", "application/msword"],
  [".docm", "application/vnd.ms-word.document.macroenabled.12"],
  [".docx", "application/vnd.openxmlformats-officedocument.wordprocessingml.document"],
  [".gif", "image/gif"],
  [".htm", "text/html; charset=utf-8"],
  [".html", "text/html; charset=utf-8"],
  [".ico", "image/x-icon"],
  [".jpeg", "image/jpeg"],
  [".jpg", "image/jpeg"],
  [".js", "text/javascript; charset=utf-8"],
  [".mjs", "text/javascript; charset=utf-8"],
  [".json", "application/json; charset=utf-8"],
  [".m4a", "audio/mp4"],
  [".m4v", "video/mp4"],
  [".md", "text/markdown; charset=utf-8"],
  [".markdown", "text/markdown; charset=utf-8"],
  [".mdx", "text/markdown; charset=utf-8"],
  [".mov", "video/quicktime"],
  [".mp3", "audio/mpeg"],
  [".mp4", "video/mp4"],
  [".ogg", "audio/ogg"],
  [".oga", "audio/ogg"],
  [".ogv", "video/ogg"],
  [".pdf", "application/pdf"],
  [".png", "image/png"],
  [".ppt", "application/vnd.ms-powerpoint"],
  [".pptm", "application/vnd.ms-powerpoint.presentation.macroenabled.12"],
  [".pptx", "application/vnd.openxmlformats-officedocument.presentationml.presentation"],
  [".svg", "image/svg+xml"],
  [".srt", "application/x-subrip; charset=utf-8"],
  [".toml", "application/toml; charset=utf-8"],
  [".ttf", "font/ttf"],
  [".otf", "font/otf"],
  [".wasm", "application/wasm"],
  [".txt", "text/plain; charset=utf-8"],
  [".tsv", "text/tab-separated-values; charset=utf-8"],
  [".wav", "audio/wav"],
  [".flac", "audio/flac"],
  [".webm", "video/webm"],
  [".webp", "image/webp"],
  [".woff", "font/woff"],
  [".woff2", "font/woff2"],
  [".vtt", "text/vtt; charset=utf-8"],
  [".xls", "application/vnd.ms-excel"],
  [".xlsm", "application/vnd.ms-excel.sheet.macroenabled.12"],
  [".xlsx", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"],
  [".xml", "application/xml; charset=utf-8"],
  [".yaml", "application/yaml; charset=utf-8"],
  [".yml", "application/yaml; charset=utf-8"],
  [".zip", "application/zip"],
]);

/**
 * 单个路径段是否可移植（拒穿越、控制字符、Windows 保留名）。
 *
 * `.` / `..` 在这里就被挡掉，所以调用方拿到的段拼起来不可能逃出根目录；前缀校验是
 * 第二道防线。Windows 保留名（CON/PRN/COM1…）会被系统特殊对待，一并拒掉。
 * @param {string} segment
 */
export function isPortablePathSegment(segment) {
  if (!segment || segment === "." || segment === "..") return false;
  if (/[\0-\x1f<>:"|?*]/.test(segment) || /[. ]$/.test(segment)) return false;
  const stem = segment.split(".", 1)[0].replace(/[ .]+$/, "").toUpperCase();
  return !/^(?:CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])$/.test(stem);
}

/**
 * 解析单区间 Range 头。
 *
 * 返回 `null` 表示没有 Range（整体响应 200），`false` 表示 Range 非法或不受支持
 * （调用方应答 416）。多区间（含逗号）一律按不支持处理——预览场景没有需求，实现
 * multipart/byteranges 只是徒增攻击面。
 * @param {string | null | undefined} headerValue
 * @param {number} size
 */
export function parseSingleRange(headerValue, size) {
  if (!headerValue) return null;
  const value = String(headerValue).trim();
  if (value.includes(",")) return false;
  const match = /^bytes=(\d*)-(\d*)$/i.exec(value);
  if (!match || (!match[1] && !match[2]) || size <= 0) return false;

  let start;
  let end;
  if (!match[1]) {
    const suffixLength = Number(match[2]);
    if (!Number.isSafeInteger(suffixLength) || suffixLength <= 0) return false;
    start = Math.max(0, size - suffixLength);
    end = size - 1;
  } else {
    start = Number(match[1]);
    end = match[2] ? Number(match[2]) : size - 1;
    if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end)) return false;
    if (start >= size || end < start) return false;
    end = Math.min(end, size - 1);
  }
  return { start, end };
}

/**
 * 资源响应头。`Content-Length` 传的是**本次响应的字节数**（Range 场景是区间长度，
 * 不是文件总大小）。
 * @param {string} target 用于取扩展名判定 MIME 的路径
 * @param {number} size 本次响应体字节数
 */
export function resourceResponseHeaders(target, size) {
  return new Headers({
    "Accept-Ranges": "bytes",
    "Access-Control-Allow-Origin": "*",
    "Content-Type": MIME_TYPES.get(path.extname(target).toLowerCase()) || "application/octet-stream",
    "Content-Length": String(size),
    "X-Content-Type-Options": "nosniff",
  });
}

/**
 * 把文件区间包成 Web ReadableStream。用异步迭代器逐块 pull，`cancel` 时销毁底层
 * 流，避免请求被中断后 fd 泄漏。
 * @param {string} target
 * @param {number} start
 * @param {number} end
 */
export function createFileReadableStream(target, start, end) {
  const fileStream = fs.createReadStream(target, { start, end });
  const iterator = fileStream[Symbol.asyncIterator]();
  return new ReadableStream({
    async pull(controller) {
      try {
        const next = await iterator.next();
        if (next.done) {
          controller.close();
          return;
        }
        const chunk = next.value;
        controller.enqueue(new Uint8Array(chunk.buffer, chunk.byteOffset, chunk.byteLength));
      } catch (error) {
        controller.error(error);
      }
    },
    cancel() {
      fileStream.destroy();
    },
  });
}

/**
 * 已定位资源 → Range 感知的响应。由预览资源服务复用。
 * @param {{ target: string, size: number }} resource
 * @param {{ method?: string, headers?: { get?: (name: string) => string | null } }} request
 */
export function buildResourceResponse(resource, request) {
  const method = String(request?.method || "GET").toUpperCase();
  const requestedRange = request?.headers?.get?.("range") || "";
  const range = parseSingleRange(requestedRange, resource.size);
  if (range === false) {
    return new Response(null, {
      status: 416,
      headers: {
        "Accept-Ranges": "bytes",
        "Content-Range": `bytes */${resource.size}`,
      },
    });
  }

  const start = range?.start ?? 0;
  const end = range?.end ?? Math.max(0, resource.size - 1);
  const length = resource.size === 0 ? 0 : end - start + 1;
  const headers = resourceResponseHeaders(resource.target, length);
  if (range) headers.set("Content-Range", `bytes ${start}-${end}/${resource.size}`);
  if (method === "HEAD" || resource.size === 0) {
    return new Response(null, { status: range ? 206 : 200, headers });
  }

  return new Response(createFileReadableStream(resource.target, start, end), {
    status: range ? 206 : 200,
    headers,
  });
}

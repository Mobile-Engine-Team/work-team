// 全量包断点续传下载器。
//
// 职责边界：只负责把安装包字节可靠地落到 `<targetDir>/package.part`，并守住
// `expectedSize`（超出即失败）。MD5 / 签名 / 包身份校验是 verifier 的职责，不在
// 本模块。
//
// 断点续传协议（方案 §5）：
//   - 已有 `.part` 时按实际字节数 N 发 `Range: bytes=N-`；
//   - `206` 且 `Content-Range` 起点为 N → 追加写；
//   - `200`（服务器忽略 Range）→ 清空 `.part` 从 0 重下；
//   - `206` 但起点 ≠ N 或缺失 `Content-Range` → 清空重下（不可恢复，不猜）；
//   - `416` 且已收字节 == expectedSize → 视为已完成；
//   - 有限退避（1/2/4/8s，最多 5 次尝试），超次抛带清晰上下文的 Error；
//   - 大小不一致（超/不足）是确定性错误（非瞬时），删 `.part` 立即失败、不重试。
//
// 可测试性：`fetchImpl` / `sleep` / `backoffDelays` 均可注入，不依赖 Electron。

import { createWriteStream } from "node:fs";
import { mkdir, rm, stat } from "node:fs/promises";
import path from "node:path";
import { UPDATE_PRIVATE_DIR_MODE } from "./recovery-paths.mjs";

const PART_FILE = "package.part";

const DEFAULT_BACKOFF_DELAYS = Object.freeze([1000, 2000, 4000, 8000]);

function defaultSleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** 确定性错误（非瞬时网络错误），不参与退避重试。 */
function permanentError(message) {
  const err = /** @type {Error & { permanent?: boolean }} */ (new Error(message));
  err.permanent = true;
  return err;
}

/** 读文件字节数；不存在返回 0。 */
async function fileSizeOrZero(filePath) {
  try {
    const s = await stat(filePath);
    return s.size;
  } catch {
    return 0;
  }
}

async function removeIfExists(filePath) {
  try {
    await rm(filePath, { force: true });
  } catch {
    /* 删除失败不致命，后续写入会覆盖 */
  }
}

/**
 * 解析 Content-Range：`bytes N-M/SIZE`（total 可为 *）。
 * @returns {{ start: number, end: number, total: number | null } | null}
 */
function parseContentRange(value) {
  if (typeof value !== "string") return null;
  const match = value.match(/^bytes\s+(\d+)-(\d+)\/(\d+|\*)$/i);
  if (!match) return null;
  return {
    start: Number(match[1]),
    end: Number(match[2]),
    total: match[3] === "*" ? null : Number(match[3]),
  };
}

/**
 * 把 web ReadableStream 逐块写入 Node 写流，同时守住 expectedSize。
 * @returns {Promise<number>} 写完后 `.part` 的总字节数
 */
async function pumpWebStream(body, writeStream, { expectedSize, offset, onProgress, signal }) {
  if (!body || typeof body.getReader !== "function") {
    throw permanentError("download failed: response body is not a stream");
  }
  const reader = body.getReader();
  let received = offset;
  try {
    for (;;) {
      if (signal?.aborted) throw new Error("download aborted");
      const { done, value } = await reader.read();
      if (done) break;
      const chunk = Buffer.from(value);
      received += chunk.length;
      if (received > expectedSize) {
        throw permanentError(
          `download failed: received ${received} bytes exceeds expected ${expectedSize}`,
        );
      }
      await new Promise((resolve, reject) => {
        writeStream.write(chunk, (err) => {
          if (!err) resolve();
          // 磁盘写满重试也不会好转;抛永久错误让上层删掉 .part 释放空间。
          else reject(err.code === "ENOSPC" ? permanentError(`download failed: ${err.message}`) : err);
        });
      });
      onProgress?.({ received, total: expectedSize });
    }
  } finally {
    try {
      reader.releaseLock();
    } catch {
      /* releaseLock 可能因流已关闭而抛，忽略 */
    }
  }
  return received;
}

/**
 * 单次下载尝试。处理 200/206/416 与错误起点的重下逻辑（内层最多再请求一次）。
 * @returns {Promise<{ filePath: string, size: number, resumedFrom: number }>}
 */
async function attemptDownload({
  url,
  targetDir,
  partPath,
  expectedSize,
  fetchImpl,
  onProgress,
  signal,
  createWriteStreamImpl,
}) {
  let offset = await fileSizeOrZero(partPath);
  let resumedFrom = 0;

  // 内层循环：错误起点 / 200 清空后需要重新发起请求，最多一次。
  for (let round = 0; round < 2; round += 1) {
    if (signal?.aborted) throw new Error("download aborted");
    const headers = offset > 0 ? { Range: `bytes=${offset}-` } : {};

    let response;
    try {
      response = await fetchImpl(url, { headers, signal });
    } catch (err) {
      const cause = err instanceof Error ? err.message : String(err);
      throw new Error(
        `download failed: cannot reach ${url} (${cause}); received ${offset} bytes`,
      );
    }

    if (response.status === 416) {
      if (offset === expectedSize) {
        return { filePath: partPath, size: offset, resumedFrom };
      }
      throw new Error(
        `download failed: HTTP 416 range not satisfiable for ${url}; received ${offset}`,
      );
    }

    if (!response.ok) {
      // 协议 V1.0：403 = 版本无效 / 无权限（确定性错误，删 .part 立即失败、不重试）；
      // 429 = 下载人数已满（瞬时，参与下方有限退避重试）。
      if (response.status === 403) {
        throw permanentError(
          `download failed: HTTP 403 ${response.statusText} for ${url} (version invalid or forbidden)`,
        );
      }
      throw new Error(
        `download failed: HTTP ${response.status} ${response.statusText} for ${url}; received ${offset} bytes`,
      );
    }

    const contentRange = response.headers.get("content-range");
    const range = response.status === 206 ? parseContentRange(contentRange) : null;

    let flags = "a";
    if (response.status === 200) {
      // 服务器忽略 Range：清空从 0 重下
      await removeIfExists(partPath);
      offset = 0;
      resumedFrom = 0;
      flags = "w";
    } else if (response.status === 206) {
      if (!range || range.start !== offset) {
        // 起点不符 / 缺失 Content-Range：不可恢复，清空重下（下一轮重新请求）
        await removeIfExists(partPath);
        offset = 0;
        resumedFrom = 0;
        continue;
      }
      resumedFrom = offset;
      flags = "a";
    }

    const writeStream = createWriteStreamImpl(partPath, { flags });
    // 错误由 write 回调和下面的 catch 处理;不挂监听器时流的 error 事件会变成主进程未捕获异常。
    writeStream.on("error", () => {});
    try {
      const received = await pumpWebStream(response.body, writeStream, {
        expectedSize,
        offset,
        onProgress,
        signal,
      });
      await new Promise((resolve, reject) => {
        writeStream.end((err) => (err ? reject(err) : resolve()));
      });
      if (received !== expectedSize) {
        // 带上 HTTP 状态与 Content-Type：downloadUrl 被网关兜底成网页（如
        // SPA 登录页）时可以从日志一眼看出「收到的是 text/html 而非安装包」。
        const contentType = response.headers.get("content-type");
        throw permanentError(
          `download failed: received ${received} bytes, expected ${expectedSize}` +
            ` (HTTP ${response.status}${contentType ? `, ${contentType}` : ""})`,
        );
      }
      return { filePath: partPath, size: received, resumedFrom };
    } catch (err) {
      writeStream.destroy();
      if (err && err.permanent) {
        await removeIfExists(partPath);
      }
      throw err;
    }
  }

  throw new Error(`download failed: unrecoverable range response for ${url}`);
}

/**
 * 断点续传下载全量包。
 * @param {{
 *   url: string,
 *   targetDir: string,
 *   expectedSize: number,
 *   fetchImpl?: typeof fetch,
 *   sleep?: (ms: number) => Promise<void>,
 *   backoffDelays?: number[],
 *   onProgress?: (info: { received: number, total: number }) => void,
 *   createWriteStreamImpl?: (file: string, options?: { flags?: string }) => import("node:fs").WriteStream,
 *   signal?: AbortSignal,
 *   log?: (message: string) => void,
 * }} options
 * @returns {Promise<{ filePath: string, size: number, resumedFrom: number }>}
 */
export async function downloadArtifact(options) {
  const {
    url,
    targetDir,
    expectedSize,
    fetchImpl = globalThis.fetch,
    sleep = defaultSleep,
    backoffDelays = DEFAULT_BACKOFF_DELAYS,
    onProgress,
    signal,
    log = () => {},
    createWriteStreamImpl = createWriteStream,
  } = options;

  if (typeof url !== "string" || url.length === 0) {
    throw new Error("download failed: url is required");
  }
  if (typeof expectedSize !== "number" || !Number.isFinite(expectedSize) || expectedSize <= 0) {
    throw new Error("download failed: expectedSize must be a positive number");
  }

  await mkdir(targetDir, { recursive: true, mode: UPDATE_PRIVATE_DIR_MODE });
  const partPath = path.join(targetDir, PART_FILE);

  const attempts = 1 + backoffDelays.length;
  let lastError;
  for (let attempt = 0; attempt < attempts; attempt += 1) {
    if (attempt > 0) {
      log(`[retry] update-download attempt ${attempt + 1}/${attempts} in ${backoffDelays[attempt - 1]}ms`);
      await sleep(backoffDelays[attempt - 1]);
    }
    try {
      return await attemptDownload({
        url,
        targetDir,
        partPath,
        expectedSize,
        fetchImpl,
        onProgress,
        signal,
        createWriteStreamImpl,
      });
    } catch (err) {
      lastError = err instanceof Error ? err : new Error(String(err));
      const permanent = Boolean(err && typeof err === "object" && "permanent" in err && err.permanent);
      log(
        `[retry] update-download attempt ${attempt + 1}/${attempts} failed${permanent ? " (permanent)" : ""}: ${lastError.message}`,
      );
      if (signal?.aborted || permanent) break;
    }
  }
  throw new Error(
    `download failed after ${attempts} attempts: ${lastError?.message ?? "unknown error"}`,
  );
}

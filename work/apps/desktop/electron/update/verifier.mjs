// 全量包校验器（下载手动安装链路）。
//
// 校验链（顺序固定，逐条门禁）：
//   1. size  实际字节数必须等于 expectedSize
//   2. md5   整包 MD5 从第 0 字节全量重算（不得只校验分段 / ETag）
//
// 云端协议只提供 packageMd5/packageSize，客户端不自动安装，因此校验链收敛为
// size + MD5 两项。

import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { stat } from "node:fs/promises";

/** 流式计算文件哈希（不整包读入内存）。 */
async function hashFile(filePath, algorithm) {
  const hash = createHash(algorithm);
  await new Promise((resolve, reject) => {
    const stream = createReadStream(filePath);
    stream.on("data", (chunk) => {
      hash.update(chunk);
    });
    stream.on("end", () => resolve());
    stream.on("error", (err) => reject(err));
  });
  return hash.digest("hex");
}

/** @returns {Promise<string>} 整包 MD5（hex） */
export function computeMd5(filePath) {
  return hashFile(filePath, "md5");
}

/**
 * 校验链（纯函数，无重试）。
 * @param {{
 *   filePath: string,
 *   expectedSize?: number,
 *   expectedMd5: string,
 * }} options
 * @returns {Promise<{ ok: boolean, failReason?: string, detail?: string, size?: number, md5?: string }>}
 */
export async function verifyArtifact({ filePath, expectedSize, expectedMd5 }) {
  const size = (await stat(filePath)).size;
  if (typeof expectedSize === "number" && size !== expectedSize) {
    return { ok: false, failReason: "size-mismatch", size, detail: `size ${size} != expected ${expectedSize}` };
  }

  const md5 = await computeMd5(filePath);
  if (md5.toLowerCase() !== String(expectedMd5).toLowerCase()) {
    return { ok: false, failReason: "md5-mismatch", size, md5, detail: `md5 ${md5} != expected ${expectedMd5}` };
  }

  return { ok: true, size, md5 };
}

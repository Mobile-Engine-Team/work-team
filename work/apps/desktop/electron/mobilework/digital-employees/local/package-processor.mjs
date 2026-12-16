// 数智员工资源包的处理模块。
// 负责从远程 URL 下载资源包，并按格式解压到目标目录。

import { createWriteStream } from "node:fs";
import { mkdir, readFile } from "node:fs/promises";
import { createGunzip } from "node:zlib";
import path from "node:path";
import { createReadStream } from "node:fs";
import { digitalEmployeeLogger } from "../logger.mjs";
import { DigitalEmployeeError } from "../errors.mjs";
import { extractZipToDirectory } from "../../zip-extract.mjs";

/**
 * 解压 tar.gz 格式的压缩包。
 * @param {string} archivePath
 * @param {string} destDir
 */
async function extractTarGz(archivePath, destDir) {
  const gunzip = createGunzip();
  const readStream = createReadStream(archivePath);
  const tarStream = readStream.pipe(gunzip);

  await mkdir(destDir, { recursive: true });

  let headerBuffer = Buffer.alloc(0);
  let fileEntry = null;
  let fileBytesWritten = 0;
  let fileWriteStream = null;

  return new Promise((resolve, reject) => {
    tarStream.on("data", async (chunk) => {
      headerBuffer = Buffer.concat([headerBuffer, chunk]);

      while (headerBuffer.length >= 512) {
        // 读取 tar header
        const header = headerBuffer.subarray(0, 512);
        const fileName = header.toString("utf-8", 0, 100).replace(/\0/g, "").trim();

        if (fileName.length === 0) {
          // 连续两个零块表示结束
          const nextBlock = headerBuffer.subarray(512, 1024);
          if (nextBlock.every((b) => b === 0)) {
            tarStream.destroy();
            resolve();
            return;
          }
          // 填充块，跳过
          headerBuffer = headerBuffer.subarray(512);
          continue;
        }

        // 读取文件大小（八进制）
        const sizeStr = header.toString("utf-8", 124, 136).replace(/\0/g, "").trim();
        const fileSize = sizeStr ? parseInt(sizeStr, 8) : 0;

        const typeFlag = header[156];
        headerBuffer = headerBuffer.subarray(512);

        if (typeFlag === 0x35) {
          // 目录
          const dirPath = path.join(destDir, fileName);
          await mkdir(dirPath, { recursive: true });
          continue;
        }

        if (typeFlag === 0x00 || typeFlag === 0x30) {
          // 普通文件
          const filePath = path.join(destDir, fileName);
          await mkdir(path.dirname(filePath), { recursive: true });

          fileEntry = { path: filePath, size: fileSize };
          fileBytesWritten = 0;
          fileWriteStream = createWriteStream(filePath);

          // 从 headerBuffer 中写入文件数据
          const availableData = headerBuffer.length;
          const toWrite = Math.min(availableData, fileSize);
          if (toWrite > 0) {
            fileWriteStream.write(headerBuffer.subarray(0, toWrite));
            fileBytesWritten = toWrite;
            headerBuffer = headerBuffer.subarray(toWrite);
          }

          if (fileBytesWritten >= fileSize) {
            // 文件已写完
            fileWriteStream.end();
            fileWriteStream = null;
            fileEntry = null;
            // 跳过填充
            const padding = (512 - (fileSize % 512)) % 512;
            if (headerBuffer.length >= padding) {
              headerBuffer = headerBuffer.subarray(padding);
            }
          }

          continue;
        }

        // 其他类型，跳过数据块
        const skipBytes = fileSize + ((512 - (fileSize % 512)) % 512);
        if (headerBuffer.length >= skipBytes) {
          headerBuffer = headerBuffer.subarray(skipBytes);
        }
      }
    });

    tarStream.on("error", reject);
    tarStream.on("end", resolve);
  });
}

/**
 * 解压 zip 格式的压缩包（跨平台）。
 * @param {string} archivePath
 * @param {string} destDir
 */
async function extractZip(archivePath, destDir) {
  await extractZipToDirectory(await readFile(archivePath), destDir);
}

/**
 * 解压资源包到目标目录。
 * 支持 .zip、.tar.gz / .tgz 格式。
 * @param {string} archivePath 压缩包路径
 * @param {string} destDir 解压目标目录
 * @returns {Promise<string>} 解压后的目录路径
 */
export async function extractPackage(archivePath, destDir) {
  digitalEmployeeLogger.info(`开始解压资源包，文件: ${archivePath}，目标: ${destDir}`);

  const lower = path.basename(archivePath).toLowerCase();

  if (lower.endsWith(".tar.gz") || lower.endsWith(".tgz")) {
    await extractTarGz(archivePath, destDir);
  } else if (lower.endsWith(".zip")) {
    await extractZip(archivePath, destDir);
  } else {
    throw new DigitalEmployeeError(
      `不支持的资源包格式: ${path.extname(archivePath)}`,
    );
  }

  digitalEmployeeLogger.info(`资源包解压完成，目录: ${destDir}`);
  return destDir;
}

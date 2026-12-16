import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import zlib from "node:zlib";

const ZIP_LOCAL_FILE_HEADER = 0x04034b50;
const ZIP_CENTRAL_DIRECTORY_HEADER = 0x02014b50;
const ZIP_END_OF_CENTRAL_DIRECTORY = 0x06054b50;

function normalizeZipPath(filePath) {
  return String(filePath ?? "").replace(/\\/g, "/");
}

function findEndOfCentralDirectory(buffer) {
  const start = Math.max(0, buffer.length - 0xffff - 22);
  for (let offset = buffer.length - 22; offset >= start; offset -= 1) {
    if (buffer.readUInt32LE(offset) === ZIP_END_OF_CENTRAL_DIRECTORY) return offset;
  }
  throw new Error("zip 包格式无效");
}

export function listZipEntries(buffer) {
  const eocd = findEndOfCentralDirectory(buffer);
  const count = buffer.readUInt16LE(eocd + 10);
  const centralOffset = buffer.readUInt32LE(eocd + 16);
  const entries = [];
  let cursor = centralOffset;
  for (let i = 0; i < count; i += 1) {
    if (buffer.readUInt32LE(cursor) !== ZIP_CENTRAL_DIRECTORY_HEADER) {
      throw new Error("zip 中央目录无效");
    }
    const method = buffer.readUInt16LE(cursor + 10);
    const compressedSize = buffer.readUInt32LE(cursor + 20);
    const uncompressedSize = buffer.readUInt32LE(cursor + 24);
    const nameLength = buffer.readUInt16LE(cursor + 28);
    const extraLength = buffer.readUInt16LE(cursor + 30);
    const commentLength = buffer.readUInt16LE(cursor + 32);
    const localOffset = buffer.readUInt32LE(cursor + 42);
    const name = buffer.toString("utf8", cursor + 46, cursor + 46 + nameLength);
    entries.push({ name, method, compressedSize, uncompressedSize, localOffset });
    cursor += 46 + nameLength + extraLength + commentLength;
  }
  return entries;
}

export function readZipEntryData(buffer, entry) {
  const cursor = entry.localOffset;
  if (buffer.readUInt32LE(cursor) !== ZIP_LOCAL_FILE_HEADER) {
    throw new Error(`zip 本地头无效：${entry.name}`);
  }
  const nameLength = buffer.readUInt16LE(cursor + 26);
  const extraLength = buffer.readUInt16LE(cursor + 28);
  const dataStart = cursor + 30 + nameLength + extraLength;
  const compressed = buffer.subarray(dataStart, dataStart + entry.compressedSize);
  if (entry.method === 0) return compressed;
  if (entry.method === 8) {
    return zlib.inflateRawSync(compressed, { finishFlush: zlib.constants.Z_SYNC_FLUSH });
  }
  throw new Error(`不支持的 zip 压缩方式（${entry.method}）：${entry.name}`);
}

function isSafeArchivePath(name) {
  if (!name || name.startsWith("/") || /^[A-Za-z]:/.test(name)) return false;
  const normalized = normalizeZipPath(name);
  return !normalized.split("/").some((part) => part === ".." || part === "");
}

/** Extract a zip buffer into targetDir. Skips directory entries. */
export async function extractZipToDirectory(zipBytes, targetDir) {
  const buffer = Buffer.isBuffer(zipBytes) ? zipBytes : Buffer.from(zipBytes);
  if (buffer.length < 4 || buffer.readUInt32LE(0) !== ZIP_LOCAL_FILE_HEADER) {
    throw new Error("zip 包格式无效");
  }
  await mkdir(targetDir, { recursive: true });
  // 在解压前确定唯一目标，避免大小写不敏感的磁盘先覆盖掉冲突证据。
  const files = listZipEntries(buffer).filter(entry => !entry.name.endsWith("/"));
  const targets = files.map(entry => {
    const name = normalizeZipPath(entry.name);
    const parts = name.split("/");
    if (parts.at(-1)?.toLowerCase() === "skill.md") parts[parts.length - 1] = "SKILL.md";
    return { entry, name: parts.join("/") };
  });
  const identities = targets.map(({ name }) => name.toLowerCase());
  if (new Set(identities).size !== identities.length) throw new Error("zip 包含重复或仅大小写不同的文件路径");
  for (const { entry, name } of targets) {
    if (!name || name.endsWith("/")) continue;
    if (!isSafeArchivePath(name)) throw new Error(`zip 包含不安全路径：${entry.name}`);
    const outPath = path.join(targetDir, ...name.split("/"));
    await mkdir(path.dirname(outPath), { recursive: true });
    await writeFile(outPath, readZipEntryData(buffer, entry));
  }
}

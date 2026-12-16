import iconv from "iconv-lite";

/**
 * 工作区文本文件的字符编码。`utf-8-bom` 与 `utf-8` 区分开：CSV 等文件常被
 * Excel 消费，BOM 的有无直接决定 Excel 打开是否乱码，读写往返必须保真。
 */
export type WorkspaceTextEncoding = "utf-8" | "utf-8-bom" | "gb18030" | "utf-16le" | "utf-16be";

export const WORKSPACE_TEXT_ENCODINGS: readonly WorkspaceTextEncoding[] = [
  "utf-8",
  "utf-8-bom",
  "gb18030",
  "utf-16le",
  "utf-16be",
];

const UTF8_BOM = [0xef, 0xbb, 0xbf];
const UTF16LE_BOM = [0xff, 0xfe];
const UTF16BE_BOM = [0xfe, 0xff];

/** 解析写入侧请求里的 encoding 字段：缺省（undefined/null）为 utf-8，非法值返回 null。 */
export function parseWorkspaceTextEncoding(value: unknown): WorkspaceTextEncoding | null {
  if (value === undefined || value === null) return "utf-8";
  if (typeof value !== "string") return null;
  return WORKSPACE_TEXT_ENCODINGS.find((encoding) => encoding === value) ?? null;
}

function startsWithBytes(bytes: Uint8Array, prefix: number[]) {
  return prefix.every((value, index) => bytes[index] === value);
}

function isStrictUtf8(bytes: Uint8Array) {
  try {
    new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    return true;
  } catch {
    return false;
  }
}

/**
 * 探测文本字节编码：BOM 优先（UTF-8/UTF-16LE/UTF-16BE），其次严格 UTF-8 校验，
 * 最后回退 GB18030（GBK 的超集，解码不会失败，覆盖中文 Windows 遗产编码）。
 */
export function detectWorkspaceTextEncoding(bytes: Uint8Array): WorkspaceTextEncoding {
  if (startsWithBytes(bytes, UTF8_BOM)) return "utf-8-bom";
  if (startsWithBytes(bytes, UTF16LE_BOM)) return "utf-16le";
  if (startsWithBytes(bytes, UTF16BE_BOM)) return "utf-16be";
  return isStrictUtf8(bytes) ? "utf-8" : "gb18030";
}

/** 按探测结果解码；TextDecoder 默认剥离 BOM，返回的是纯文本。 */
export function decodeWorkspaceText(bytes: Uint8Array): { content: string; encoding: WorkspaceTextEncoding } {
  const encoding = detectWorkspaceTextEncoding(bytes);
  const label = encoding === "utf-8-bom" ? "utf-8" : encoding;
  return { content: new TextDecoder(label).decode(bytes), encoding };
}

/**
 * 把文本按指定编码编码回字节，恢复 BOM。Bun 与 Node 的 `TextEncoder` 都只支持
 * UTF-8（label 被静默忽略），GB18030 / UTF-16 走 iconv-lite（纯 JS，两个运行时
 * 与 Electron 内嵌 Node 均可用）。UTF-16 探测自 BOM，故编码时补回 BOM 才是往返保真。
 */
export function encodeWorkspaceText(content: string, encoding: WorkspaceTextEncoding): Buffer {
  switch (encoding) {
    case "utf-8":
      return Buffer.from(content, "utf8");
    case "utf-8-bom":
      return Buffer.concat([Buffer.from(UTF8_BOM), Buffer.from(content, "utf8")]);
    case "gb18030":
      return iconv.encode(content, "gb18030");
    case "utf-16le":
      return Buffer.concat([Buffer.from(UTF16LE_BOM), iconv.encode(content, "utf16-le")]);
    case "utf-16be":
      return Buffer.concat([Buffer.from(UTF16BE_BOM), iconv.encode(content, "utf16-be")]);
  }
}

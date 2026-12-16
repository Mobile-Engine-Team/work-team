/**
 * 文本字节 → 字符串的编码探测解码（渲染层）。与服务端 `apps/server/src/text-encoding.ts`
 * 是同一套探测顺序（BOM → 严格 UTF-8 → GB18030 回退），用于不经服务端
 * `/files/content` 的取数路径（远端 URL、.markmap / 大文件走 /files/raw 的兜底），
 * 避免 GBK 等非 UTF-8 文本被默认 UTF-8 解码成乱码。渲染进程是 Chromium，
 * `TextDecoder` 原生支持 gb18030 / utf-16，无需额外依赖。
 */
export type DecodedText = { text: string; encoding: string };

function isStrictUtf8(bytes: Uint8Array) {
  try {
    new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    return true;
  } catch {
    return false;
  }
}

export function decodeTextWithEncoding(buffer: ArrayBuffer): DecodedText {
  const bytes = new Uint8Array(buffer);
  let encoding = "utf-8";
  if (bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) {
    encoding = "utf-8-bom";
  } else if (bytes[0] === 0xff && bytes[1] === 0xfe) {
    encoding = "utf-16le";
  } else if (bytes[0] === 0xfe && bytes[1] === 0xff) {
    encoding = "utf-16be";
  } else if (!isStrictUtf8(bytes)) {
    encoding = "gb18030";
  }
  const label = encoding === "utf-8-bom" ? "utf-8" : encoding;
  return { text: new TextDecoder(label).decode(bytes), encoding };
}

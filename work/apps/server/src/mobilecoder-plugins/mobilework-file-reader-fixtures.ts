import { readFileSync } from "node:fs";

// ── 最小 .doc fixture（base64 内嵌的 Word 97 真实样本） ──
// 来源：word-extractor 上游测试语料 test05.doc（19KB），
// 正文为 "This is a simple file created with Word 97-SR2."。
// 二进制 OLE2 结构无法低成本手造，采用内嵌避免 CI 外网依赖。

export const legacyDocFixture = (): Buffer =>
  Buffer.from(
    readFileSync(new URL("./fixtures/minimal-legacy-doc.doc.b64", import.meta.url), "utf8"),
    "base64",
  );

// ── 中文 PDF fixture（base64 内嵌） ──
// 用系统 fpdf + 国标宋体生成的两页中文 PDF，用于验证 read_document 对中文内容
// 和中文路径的解析能力。

export const chinesePdfFixture = (): Buffer =>
  Buffer.from(
    readFileSync(new URL("./fixtures/chinese-test.pdf.b64", import.meta.url), "utf8"),
    "base64",
  );

// ── 最小 .ppt 生成（合成 MS-PPT 记录流 + cfb 容器） ──

/**
 * 构造一个覆盖 parsePpt 完整关联路径的最小 PowerPoint 97-2003 文件：
 * Document 容器 → SlideListWithText（SlidePersistAtom + TextCharsAtom/TextBytesAtom）、
 * 顶层 Slide 容器（形状文本）、PersistPtrIncrementalBlock（persist ID → 流偏移）。
 */
export function minimalPptBuffer(): Buffer {
  // MS-PPT record header: verInstance(2B LE) + type(2B LE) + len(4B LE)
  const record = (ver: number, type: number, payload: Uint8Array): Uint8Array => {
    const out = new Uint8Array(8 + payload.byteLength);
    const view = new DataView(out.buffer);
    view.setUint16(0, ver, true);
    view.setUint16(2, type, true);
    view.setUint32(4, payload.byteLength, true);
    out.set(payload, 8);
    return out;
  };
  const container = (type: number, ...children: Uint8Array[]): Uint8Array =>
    record(0x0f, type, concatBytes(children));
  const concatBytes = (parts: Uint8Array[]): Uint8Array => {
    const out = new Uint8Array(parts.reduce((n, p) => n + p.byteLength, 0));
    let off = 0;
    for (const part of parts) {
      out.set(part, off);
      off += part.byteLength;
    }
    return out;
  };
  const u32 = (value: number): Uint8Array => {
    const out = new Uint8Array(4);
    new DataView(out.buffer).setUint32(0, value, true);
    return out;
  };
  const textChars = (s: string): Uint8Array =>
    record(0x00, 0x0fba, new Uint8Array(Buffer.from(s, "utf16le")));
  const textBytes = (s: string): Uint8Array =>
    record(0x00, 0x0fa8, new Uint8Array(Buffer.from(s, "latin1")));
  // SlidePersistAtom: psidRef(4B) + 其余保留字段
  const slidePersistAtom = (psidRef: number): Uint8Array =>
    record(0x00, 0x03f3, concatBytes([u32(psidRef), u32(0), u32(1), u32(1), u32(0), u32(0)]));
  // PersistPtrIncrementalBlock: header(4B: count<<20 | startPid) + offset(4B)
  const persistEntry = (pid: number, offset: number): Uint8Array => {
    const out = new Uint8Array(8);
    new DataView(out.buffer).setUint32(0, (1 << 20) | pid, true);
    new DataView(out.buffer).setUint32(4, offset, true);
    return out;
  };

  // 流布局：Document 容器（master SLWT + slides SLWT + PersistPtr）+ 两个 Slide 容器。
  // PersistPtr 需要引用 Slide 容器偏移，而偏移又取决于 PersistPtr 长度——
  // 用等长占位先定长，再回填真实偏移（payload 等长，偏移不变）。
  const masterSlwt = container(0x0ff0, slidePersistAtom(2));
  const slidesSlwt = container(
    0x0ff0,
    slidePersistAtom(3),
    textChars("幻灯片标题一"),
    textChars("幻灯片一正文\r第二行"),
    slidePersistAtom(4),
    textChars("幻灯片标题二"),
    textBytes("Shape text"),
  );
  const slide3 = container(0x03ee, textBytes("TextBox content"));
  const slide4 = container(0x03ee, textChars("自选图形文本"));

  const persistPtrPayloadLen = 3 * 8; // 3 条 persist entry
  const placeholder = record(0x00, 0x1772, new Uint8Array(persistPtrPayloadLen));
  const documentWithPlaceholder = container(0x03e0, masterSlwt, slidesSlwt, placeholder);
  // persistOffset 指向 Slide 容器 record 起点（byteLength 已含 8B record 头）
  const slide3Offset = documentWithPlaceholder.byteLength;
  const slide4Offset = slide3Offset + slide3.byteLength;

  const persistPtr = record(
    0x00,
    0x1772,
    concatBytes([persistEntry(3, slide3Offset), persistEntry(4, slide4Offset), persistEntry(2, 0)]),
  );
  const document = container(0x03e0, masterSlwt, slidesSlwt, persistPtr);
  const stream = concatBytes([document, slide3, slide4]);

  const cfbModule: typeof import("cfb") = require("cfb");
  const cfbFile = cfbModule.utils.cfb_new();
  cfbModule.utils.cfb_add(cfbFile, "PowerPoint Document", stream);
  return Buffer.from(cfbModule.write(cfbFile, { type: "buffer" }) as ArrayBuffer);
}


/**
 * 问题报告使用的无依赖 ZIP 打包器。
 *
 * Produces a standard ZIP `Blob` with no third-party library: entries are
 * deflated via the platform's native `CompressionStream("deflate-raw")` when
 * available (Chromium/Electron renderer, Node 18+, Bun), falling back to STORE
 * (no compression) otherwise or when compression doesn't shrink the data.
 *
 * Filenames are written UTF-8 with general-purpose bit 11 set, so Chinese
 * paths (e.g. `assets/附件1-客户决策地图.docx`) survive round-trip.
 */

/** One file in the archive. `path` may contain `/` to nest directories. */
export interface ZipEntry {
  path: string;
  data: string | Uint8Array;
}

const FLAG_UTF8 = 0x0800;
const DOS_DATE_1980 = 0x21; // 1980-01-01, the ZIP epoch (time left 0).

let crcTable: Uint32Array | null = null;
function getCrcTable(): Uint32Array {
  if (crcTable) return crcTable;
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  crcTable = table;
  return table;
}

function crc32(data: Uint8Array): number {
  const table = getCrcTable();
  let c = 0xffffffff;
  for (let i = 0; i < data.length; i += 1) c = table[(c ^ data[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

/** Deflate `data`, or return it unchanged (STORE) when that's smaller/unavailable. */
async function deflate(data: Uint8Array): Promise<{ method: number; body: Uint8Array }> {
  if (data.length === 0 || typeof CompressionStream === "undefined") {
    return { method: 0, body: data };
  }
  try {
    const input = new Uint8Array(data); // fresh ArrayBuffer-backed copy for BlobPart
    const stream = new Blob([input]).stream().pipeThrough(new CompressionStream("deflate-raw"));
    const body = new Uint8Array(await new Response(stream).arrayBuffer());
    return body.length < data.length ? { method: 8, body } : { method: 0, body: data };
  } catch {
    return { method: 0, body: data };
  }
}

function localHeader(nameLen: number, crc: number, comp: number, uncomp: number, method: number): Uint8Array {
  const header = new Uint8Array(30);
  const view = new DataView(header.buffer);
  view.setUint32(0, 0x04034b50, true);
  view.setUint16(4, 20, true); // version needed
  view.setUint16(6, FLAG_UTF8, true);
  view.setUint16(8, method, true);
  view.setUint16(10, 0, true); // mod time
  view.setUint16(12, DOS_DATE_1980, true);
  view.setUint32(14, crc, true);
  view.setUint32(18, comp, true);
  view.setUint32(22, uncomp, true);
  view.setUint16(26, nameLen, true);
  view.setUint16(28, 0, true); // extra len
  return header;
}

function centralHeader(
  nameLen: number,
  crc: number,
  comp: number,
  uncomp: number,
  method: number,
  offset: number,
): Uint8Array {
  const header = new Uint8Array(46);
  const view = new DataView(header.buffer);
  view.setUint32(0, 0x02014b50, true);
  view.setUint16(4, 20, true); // version made by
  view.setUint16(6, 20, true); // version needed
  view.setUint16(8, FLAG_UTF8, true);
  view.setUint16(10, method, true);
  view.setUint16(12, 0, true); // mod time
  view.setUint16(14, DOS_DATE_1980, true);
  view.setUint32(16, crc, true);
  view.setUint32(20, comp, true);
  view.setUint32(24, uncomp, true);
  view.setUint16(28, nameLen, true);
  view.setUint16(30, 0, true); // extra len
  view.setUint16(32, 0, true); // comment len
  view.setUint16(34, 0, true); // disk start
  view.setUint16(36, 0, true); // internal attrs
  view.setUint32(38, 0, true); // external attrs
  view.setUint32(42, offset, true);
  return header;
}

function endOfCentralDirectory(count: number, size: number, offset: number): Uint8Array {
  const eocd = new Uint8Array(22);
  const view = new DataView(eocd.buffer);
  view.setUint32(0, 0x06054b50, true);
  view.setUint16(4, 0, true); // this disk
  view.setUint16(6, 0, true); // disk with central dir
  view.setUint16(8, count, true);
  view.setUint16(10, count, true);
  view.setUint32(12, size, true);
  view.setUint32(16, offset, true);
  view.setUint16(20, 0, true); // comment len
  return eocd;
}

/** Pack `entries` into a standard ZIP archive. */
export async function zipBundle(entries: ZipEntry[]): Promise<Blob> {
  const encoder = new TextEncoder();
  const localChunks: Uint8Array[] = [];
  const centralChunks: Uint8Array[] = [];
  let offset = 0;

  for (const entry of entries) {
    const nameBytes = encoder.encode(entry.path);
    const data = typeof entry.data === "string" ? encoder.encode(entry.data) : entry.data;
    const crc = crc32(data);
    const { method, body } = await deflate(data);

    localChunks.push(localHeader(nameBytes.length, crc, body.length, data.length, method), nameBytes, body);
    centralChunks.push(centralHeader(nameBytes.length, crc, body.length, data.length, method, offset), nameBytes);
    offset += 30 + nameBytes.length + body.length;
  }

  const centralSize = centralChunks.reduce((sum, chunk) => sum + chunk.length, 0);
  const eocd = endOfCentralDirectory(entries.length, centralSize, offset);

  // Concatenate into one freshly-allocated (ArrayBuffer-backed) buffer so the
  // result is a clean BlobPart regardless of each chunk's backing buffer type.
  const all = [...localChunks, ...centralChunks, eocd];
  const total = all.reduce((sum, chunk) => sum + chunk.length, 0);
  const out = new Uint8Array(total);
  let cursor = 0;
  for (const chunk of all) {
    out.set(chunk, cursor);
    cursor += chunk.length;
  }

  return new Blob([out], { type: "application/zip" });
}

/**
 * exceljs 的 `writeBuffer()` 声明返回 Node 的 `Buffer`，但在浏览器 / bun 运行时
 * 也可能直接给 `ArrayBuffer`；而 `parseSpreadsheet(buffer: ArrayBuffer)` 只收后者。
 * 这里统一收口，避免每个用到 xlsx 夹具的测试各写一遍分流。
 *
 * 不用 `value instanceof ArrayBuffer` 分流：新版 lib 下 else 支会被窄化成 never，
 * 取 `.buffer` / `.byteOffset` 反而报错。`ArrayBuffer.isView` 是 TS 内置的
 * `ArrayBufferView` 类型守卫，语义也更准确。
 *
 * 走拷贝而非 `value.buffer.slice(...)`：后者返回 `ArrayBufferLike`（可能是
 * `SharedArrayBuffer`），赋不回 `ArrayBuffer`。测试夹具的数据量下拷贝成本可忽略。
 */
export function toArrayBuffer(value: ArrayBuffer | Uint8Array): ArrayBuffer {
  if (!ArrayBuffer.isView(value)) return value;
  const copy = new Uint8Array(value.byteLength);
  copy.set(value);
  return copy.buffer;
}

import { Readable } from "node:stream";

/**
 * WHATWG ReadableStream（fetch/undici 的 `response.body`）转 Node 可读流。
 *
 * 两侧的 `ReadableStream` 泛型参数在 @types/node 与 undici 之间不兼容
 * （`Uint8Array<ArrayBufferLike>` vs `any`），转换只能在边界处收口；
 * 集中到这一个入口，避免每个消费点各写一次强制转换。
 *
 * @param {ReadableStream<Uint8Array>} stream
 * @returns {Readable}
 */
export function nodeReadableFromWeb(stream) {
  return Readable.fromWeb(/** @type {import("node:stream/web").ReadableStream} */ (stream));
}

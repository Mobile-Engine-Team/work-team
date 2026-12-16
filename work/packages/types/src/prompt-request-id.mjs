const BASE62 = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz";
const RANDOM_LENGTH = 14;
const TIMESTAMP_BYTES = 6;

let lastTimestamp = 0;
let counter = 0;

function randomBase62(length) {
  const bytes = new Uint8Array(length);
  globalThis.crypto.getRandomValues(bytes);
  let value = "";
  for (const byte of bytes) value += BASE62[byte % BASE62.length];
  return value;
}

function encodeTimestamp(timestamp) {
  if (timestamp !== lastTimestamp) {
    lastTimestamp = timestamp;
    counter = 0;
  }
  counter += 1;

  const encodedValue = BigInt(timestamp) * 0x1000n + BigInt(counter);
  let encoded = "";
  for (let index = 0; index < TIMESTAMP_BYTES; index += 1) {
    const shift = BigInt(40 - index * 8);
    encoded += Number((encodedValue >> shift) & 0xffn).toString(16).padStart(2, "0");
  }
  return encoded;
}

export function createPromptMessageId(now = Date.now()) {
  return `msg_${encodeTimestamp(now)}${randomBase62(RANDOM_LENGTH)}`;
}

export function createPromptPartId(now = Date.now()) {
  return `prt_${encodeTimestamp(now)}${randomBase62(RANDOM_LENGTH)}`;
}

export function withStablePromptIds(parts, messageId) {
  const now = Date.now();
  return {
    messageID: messageId?.trim() || createPromptMessageId(now),
    parts: parts.map((part) => ({ ...part, id: createPromptPartId(now) })),
  };
}

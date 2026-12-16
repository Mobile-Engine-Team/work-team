import { createDecipheriv, hkdfSync } from "node:crypto";

import { MobileworkAuthError } from "./errors.mjs";

export const CONFIG_CRYPTO_INFO = "mobilework/client-config/response/v1";
export const MAX_CONFIG_PLAINTEXT_BYTES = 2 * 1024 * 1024;

/** @param {unknown} value @returns {value is Record<string, unknown>} */
function record(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

/** @param {unknown} value @param {number} [length] @returns {Buffer} */
function decode(value, length) {
  if (typeof value !== "string" || !/^[A-Za-z0-9_-]+$/.test(value)) throw new Error();
  const bytes = Buffer.from(value, "base64url");
  if (bytes.toString("base64url") !== value || (length !== undefined && bytes.length !== length)) {
    throw new Error();
  }
  return bytes;
}

/**
 * The request's original token and locally retained ID are the protocol inputs.
 * @param {string} token
 * @param {string} requestId
 * @param {unknown} data
 * @returns {Record<string, unknown>}
 */
export function decryptConfig(token, requestId, data) {
  /** @type {Buffer | undefined} */
  let key;
  /** @type {Buffer | undefined} */
  let partial;
  /** @type {Buffer | undefined} */
  let plaintext;
  const ikm = Buffer.from(token, "utf8");
  try {
    if (!token || /\s/.test(token) || !/^[A-Za-z0-9_-]{1,128}$/.test(requestId)) throw new Error();
    if (!record(data) || data.requestId !== requestId) throw new Error();
    const encrypted = data.encryptedConfig;
    if (!record(encrypted) || encrypted.version !== 1 || encrypted.algorithm !== "AES-256-GCM"
      || encrypted.keyDerivation !== "HKDF-SHA256") throw new Error();
    const salt = decode(encrypted.salt, 32);
    const iv = decode(encrypted.iv, 12);
    const tag = decode(encrypted.tag, 16);
    // Bound allocation before Base64URL decoding, including direct callers.
    if (typeof encrypted.ciphertext !== "string"
      || encrypted.ciphertext.length > Math.ceil(MAX_CONFIG_PLAINTEXT_BYTES * 4 / 3)) throw new Error();
    const ciphertext = decode(encrypted.ciphertext);
    if (ciphertext.length > MAX_CONFIG_PLAINTEXT_BYTES) throw new Error();
    key = Buffer.from(hkdfSync("sha256", ikm, salt, Buffer.from(CONFIG_CRYPTO_INFO, "utf8"), 32));
    const decipher = createDecipheriv("aes-256-gcm", key, iv, { authTagLength: 16 });
    decipher.setAAD(Buffer.from(`${CONFIG_CRYPTO_INFO}\n${requestId}`, "utf8"));
    decipher.setAuthTag(tag);
    partial = decipher.update(ciphertext);
    // Authenticate before decoding or parsing any plaintext.
    plaintext = Buffer.concat([partial, decipher.final()]);
    const config = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(plaintext));
    if (!record(config)) throw new Error();
    return config;
  } catch {
    throw new MobileworkAuthError("CONFIG_DECRYPT_FAILED", "配置响应解密或完整性校验失败");
  } finally {
    ikm.fill(0);
    if (key) key.fill(0);
    if (partial) partial.fill(0);
    if (plaintext) plaintext.fill(0);
  }
}

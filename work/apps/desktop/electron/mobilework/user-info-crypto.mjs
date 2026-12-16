// Pure crypto helpers for the encrypted user-info endpoint
// (`POST /gm/user/mw/info`). No Electron dependencies — safe to import
// under plain `node:test`.
//
// Wire protocol (server side, Java-style JCE):
//   - client generates an RSA-2048 keypair, sends base64(SPKI DER) publicKey
//   - server AES-GCM encrypts the user data:  base64(iv[12] + ciphertext + tag[16])
//   - server RSA-encrypts the AES key with RSA/ECB/PKCS1Padding: base64 blob
//
// `decryptUserPayload` recovers the AES key via the private key, auto-detects
// the AES key length (16B → aes-128-gcm, 24B → aes-192-gcm, 32B → aes-256-gcm),
// splits the 12-byte IV / 16-byte GCM tag off the ciphertext, and JSON-parses
// the result.

import {
  constants,
  createDecipheriv,
  generateKeyPairSync,
  privateDecrypt,
} from "node:crypto";

const IV_LENGTH = 12;
const GCM_TAG_LENGTH = 16;

/**
 * Generate a one-shot RSA-2048 key pair for the encrypted user-info exchange.
 * The key pair lives only in the main process for the duration of the login
 * and is discarded afterwards.
 *
 * @returns {{ publicKeyB64: string, privateKeyPem: string }}
 */
export function generateEncryptionKeyPair() {
  const { publicKey, privateKey } = generateKeyPairSync("rsa", {
    modulusLength: 2048,
    publicKeyEncoding: { type: "spki", format: "der" },
    privateKeyEncoding: { type: "pkcs8", format: "pem" },
  });
  return {
    publicKeyB64: publicKey.toString("base64"),
    privateKeyPem: privateKey,
  };
}

/**
 * Decrypt the encrypted user-info payload.
 *
 * Returns null on any failure. The failure is not swallowed silently: an
 * optional `onError` callback receives the failing stage
 * (`input-invalid` / `rsa-decrypt` / `unsupported-key-length` /
 * `malformed-ciphertext` / `aes-decrypt` / `invalid-json`) so callers can log
 * the actual root cause (guideline §2.8 — 异常语义化与不静默).
 *
 * @param {{ data?: string, key?: string } | null} payload — `{data, key}` from
 *   the endpoint's ResponseResult envelope (both base64).
 * @param {string} privateKeyPem — PEM PKCS#8 RSA private key from
 *   `generateEncryptionKeyPair`.
 * @param {Function} [onError] invoked with the failing stage
 *   when decryption fails.
 * @returns {object|null} the decrypted user object, or null on any failure
 *   (malformed input, tampered ciphertext/tag, unsupported AES key length,
 *   invalid JSON).
 */
export function decryptUserPayload(payload, privateKeyPem, onError) {
  const fail = (reason) => {
    if (typeof onError === "function") onError(reason);
    return null;
  };
  let stage = "input-invalid";
  try {
    if (!payload || typeof payload.data !== "string" || typeof payload.key !== "string") {
      return fail(stage);
    }
    const wrappedKey = Buffer.from(payload.key, "base64");
    if (wrappedKey.length === 0) return fail(stage);

    stage = "rsa-decrypt";
    // Recover the AES key. RSA/ECB/PKCS1Padding → PKCS#1 v1.5 padding.
    const aesKey = privateDecrypt(
      { key: privateKeyPem, padding: constants.RSA_PKCS1_PADDING },
      wrappedKey,
    );

    stage = "unsupported-key-length";
    /** @type {"aes-128-gcm" | "aes-192-gcm" | "aes-256-gcm"} */
    let cipherName;
    if (aesKey.length === 16) cipherName = "aes-128-gcm";
    else if (aesKey.length === 24) cipherName = "aes-192-gcm";
    else if (aesKey.length === 32) cipherName = "aes-256-gcm";
    else return fail(stage);

    stage = "malformed-ciphertext";
    const blob = Buffer.from(payload.data, "base64");
    if (blob.length < IV_LENGTH + GCM_TAG_LENGTH) return fail(stage);
    const iv = blob.subarray(0, IV_LENGTH);
    const tag = blob.subarray(blob.length - GCM_TAG_LENGTH);
    const ciphertext = blob.subarray(IV_LENGTH, blob.length - GCM_TAG_LENGTH);

    stage = "aes-decrypt";
    const decipher = createDecipheriv(cipherName, aesKey, iv);
    decipher.setAuthTag(tag);
    const plain = Buffer.concat([decipher.update(ciphertext), decipher.final()]);

    stage = "invalid-json";
    const user = JSON.parse(plain.toString("utf8"));
    if (typeof user !== "object" || user === null || Array.isArray(user)) {
      return fail(stage);
    }
    return user;
  } catch {
    return fail(stage);
  }
}
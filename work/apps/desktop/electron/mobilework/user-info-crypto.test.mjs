// Unit tests for user-info-crypto.mjs — decrypts the encrypted user-info
// payload returned by `POST /gm/user/mw/info`.
//
// The "server" side is simulated with node:crypto: RSA-encrypt an AES key with
// the client's public key (PKCS#1 v1.5), AES-GCM encrypt the user JSON with a
// 12-byte IV and append the 16-byte tag.

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { constants, createCipheriv, createPublicKey, publicEncrypt, randomBytes } from "node:crypto";

import {
  generateEncryptionKeyPair,
  decryptUserPayload,
} from "./user-info-crypto.mjs";

const SAMPLE_USER = {
  id: 10086,
  realName: "张三",
  orgName: "广州分公司",
  digitalEmployeeDid: "did:example:123",
  phoneNumber: "13800000000",
  email: "zhangsan@example.com",
  roleNames: "mobilework管理员,普通用户",
  oaAccount: "zhangsan.oa",
  staffCode: "S10086",
};

/**
 * Build a server-style encrypted payload for the given key pair.
 * @param {ReturnType<typeof generateEncryptionKeyPair>} keyPair
 * @param {{ aesKeyLength?: number, plain?: unknown }} [options]
 */
function buildPayload(keyPair, { aesKeyLength = 32, plain = SAMPLE_USER } = {}) {
  const aesKey = randomBytes(aesKeyLength);
  const iv = randomBytes(12);
  /** @type {"aes-128-gcm" | "aes-192-gcm" | "aes-256-gcm"} */
  const algorithm =
    aesKeyLength === 32 ? "aes-256-gcm" : aesKeyLength === 24 ? "aes-192-gcm" : "aes-128-gcm";
  const cipher = createCipheriv(algorithm, aesKey, iv);
  const ciphertext = Buffer.concat([cipher.update(JSON.stringify(plain), "utf8"), cipher.final()]);
  const data = Buffer.concat([iv, ciphertext, cipher.getAuthTag()]);

  const publicKeyPem = createPublicKey({
    key: Buffer.from(keyPair.publicKeyB64, "base64"),
    format: "der",
    type: "spki",
  }).export({ type: "spki", format: "pem" });
  const wrappedKey = publicEncrypt(
    { key: publicKeyPem, padding: constants.RSA_PKCS1_PADDING },
    aesKey,
  );

  return {
    data: data.toString("base64"),
    key: wrappedKey.toString("base64"),
  };
}

describe("generateEncryptionKeyPair", () => {
  it("produces a base64 SPKI DER public key and a PEM PKCS#8 private key", () => {
    const keyPair = generateEncryptionKeyPair();
    assert.equal(typeof keyPair.publicKeyB64, "string");
    assert.match(keyPair.publicKeyB64, /^[A-Za-z0-9+/=]+$/);
    assert.match(keyPair.privateKeyPem, /-----BEGIN PRIVATE KEY-----/);

    // The base64 public key must be a valid RSA SPKI DER document.
    const publicKey = createPublicKey({
      key: Buffer.from(keyPair.publicKeyB64, "base64"),
      format: "der",
      type: "spki",
    });
    assert.equal(publicKey.asymmetricKeyType, "rsa");
    assert.equal(publicKey.asymmetricKeyDetails?.modulusLength, 2048);
  });
});

describe("decryptUserPayload", () => {
  it("recovers the user object with a 256-bit AES key (server round-trip)", () => {
    const keyPair = generateEncryptionKeyPair();
    const payload = buildPayload(keyPair, { aesKeyLength: 32 });

    const user = decryptUserPayload(payload, keyPair.privateKeyPem);
    assert.deepEqual(user, SAMPLE_USER);
  });

  it("recovers the user object with a 128-bit AES key", () => {
    const keyPair = generateEncryptionKeyPair();
    const payload = buildPayload(keyPair, { aesKeyLength: 16 });

    const user = decryptUserPayload(payload, keyPair.privateKeyPem);
    assert.deepEqual(user, SAMPLE_USER);
  });

  it("recovers the user object with a 192-bit AES key", () => {
    const keyPair = generateEncryptionKeyPair();
    const payload = buildPayload(keyPair, { aesKeyLength: 24 });

    const user = decryptUserPayload(payload, keyPair.privateKeyPem);
    assert.deepEqual(user, SAMPLE_USER);
  });

  it("returns null for an unsupported AES key length (e.g. 40 bytes)", () => {
    const keyPair = generateEncryptionKeyPair();
    // Build a payload whose wrapped key RSA-decrypts to a 40-byte blob. The
    // ciphertext is garbage — decrypt rejects on the key length before the
    // AES step, so a valid AES payload is not required here.
    const wrappedKey = publicEncrypt(
      { key: createPublicKey({ key: Buffer.from(keyPair.publicKeyB64, "base64"), format: "der", type: "spki" }), padding: constants.RSA_PKCS1_PADDING },
      randomBytes(40),
    );
    const payload = {
      data: Buffer.from(randomBytes(64)).toString("base64"),
      key: wrappedKey.toString("base64"),
    };

    const user = decryptUserPayload(payload, keyPair.privateKeyPem);
    assert.equal(user, null);
  });

  it("returns null when the ciphertext is tampered (GCM auth tag mismatch)", () => {
    const keyPair = generateEncryptionKeyPair();
    const payload = buildPayload(keyPair);
    const blob = Buffer.from(payload.data, "base64");
    blob[blob.length - 1] ^= 0xff;

    const user = decryptUserPayload(
      { data: blob.toString("base64"), key: payload.key },
      keyPair.privateKeyPem,
    );
    assert.equal(user, null);
  });

  it("returns null when the wrapped AES key is corrupt", () => {
    const keyPair = generateEncryptionKeyPair();
    const payload = buildPayload(keyPair);

    const user = decryptUserPayload(
      { data: payload.data, key: Buffer.from("bm90LWEta2V5").toString("base64") },
      keyPair.privateKeyPem,
    );
    assert.equal(user, null);
  });

  it("returns null on missing/malformed fields", () => {
    const keyPair = generateEncryptionKeyPair();
    assert.equal(decryptUserPayload(null, keyPair.privateKeyPem), null);
    assert.equal(decryptUserPayload({}, keyPair.privateKeyPem), null);
    assert.equal(
      decryptUserPayload({ data: "AAAA", key: "AAAA" }, keyPair.privateKeyPem),
      null,
    );
  });

  it("reports the failing stage via the onError callback", () => {
    const keyPair = generateEncryptionKeyPair();
    const reasons = [];
    const payload = buildPayload(keyPair);
    const blob = Buffer.from(payload.data, "base64");
    blob[blob.length - 1] ^= 0xff;

    const user = decryptUserPayload(
      { data: blob.toString("base64"), key: payload.key },
      keyPair.privateKeyPem,
      (reason) => reasons.push(reason),
    );
    assert.equal(user, null);
    assert.deepEqual(reasons, ["aes-decrypt"]);
  });

  it("returns null for a JSON array payload (not a user object)", () => {
    const keyPair = generateEncryptionKeyPair();
    const payload = buildPayload(keyPair, { plain: [{ a: 1 }] });

    const user = decryptUserPayload(payload, keyPair.privateKeyPem);
    assert.equal(user, null);
  });
});
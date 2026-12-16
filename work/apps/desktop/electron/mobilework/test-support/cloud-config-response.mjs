import { createCipheriv, hkdfSync, randomBytes } from "node:crypto";
import { CONFIG_CRYPTO_INFO } from "@openwork/mobilework-auth/config-crypto";

export function encrypted(token, requestId, config) {
  const salt = randomBytes(32), iv = randomBytes(12);
  const key = Buffer.from(hkdfSync("sha256", token, salt, CONFIG_CRYPTO_INFO, 32));
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  cipher.setAAD(Buffer.from(`${CONFIG_CRYPTO_INFO}\n${requestId}`));
  const ciphertext = Buffer.concat([cipher.update(JSON.stringify(config)), cipher.final()]);
  return { requestId, encryptedConfig: {
    version: 1, algorithm: "AES-256-GCM", keyDerivation: "HKDF-SHA256",
    salt: salt.toString("base64url"), iv: iv.toString("base64url"),
    tag: cipher.getAuthTag().toString("base64url"), ciphertext: ciphertext.toString("base64url"),
  } };
}

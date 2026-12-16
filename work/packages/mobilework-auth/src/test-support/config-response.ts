import { createCipheriv, hkdfSync, randomBytes } from "node:crypto";

// Test server only. The literal and official vector provide an independent protocol oracle.
export function encryptedData(token: string, requestId: string, config: unknown, raw?: Uint8Array) {
  const info = "mobilework/client-config/response/v1";
  const salt = randomBytes(32);
  const iv = randomBytes(12);
  const key = Buffer.from(hkdfSync("sha256", Buffer.from(token), salt, Buffer.from(info), 32));
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  cipher.setAAD(Buffer.from(`${info}\n${requestId}`));
  const ciphertext = Buffer.concat([cipher.update(raw ?? Buffer.from(JSON.stringify(config))), cipher.final()]);
  key.fill(0);
  return { requestId, encryptedConfig: {
    version: 1, algorithm: "AES-256-GCM", keyDerivation: "HKDF-SHA256",
    salt: salt.toString("base64url"), iv: iv.toString("base64url"),
    ciphertext: ciphertext.toString("base64url"), tag: cipher.getAuthTag().toString("base64url"),
  } };
}

export function configRequest(init?: RequestInit): {
  token: string; requestId: string; configKey: string[]; configType: string; moduleName: string;
} {
  if (typeof init?.body !== "string") throw new Error("Missing fixture request body");
  return JSON.parse(init.body);
}

export function configResponse(init?: RequestInit, values?: Record<string, unknown>): Response {
  const request = configRequest(init);
  const config = values ?? Object.fromEntries(request.configKey.map((key) => [key, `fixture-${key}`]));
  return Response.json({ code: 200, message: "ok", data: encryptedData(request.token, request.requestId, config) });
}

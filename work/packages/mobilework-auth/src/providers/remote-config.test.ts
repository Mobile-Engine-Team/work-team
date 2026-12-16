import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { parseEnv } from "node:util";

import { decryptConfig } from "../config-crypto";
import { resolveMobileworkEnvironment, type MobileworkEnvironmentName } from "../environment";
import vector from "../test-support/config-crypto-vector.json";
import { configRequest, configResponse, encryptedData } from "../test-support/config-response";
import { configEndpoint, MAX_CONFIG_RESPONSE_BYTES, resolveRemoteConfig } from "./remote-config";

const base = {
  environment: { name: "uat", gatewayBase: "https://gateway.example.test" },
  token: "protected..iv.complete-token.tag", skillId: "example-skill",
  variables: ["MKT_RCMD_TOKEN"], signal: new AbortController().signal,
} as const;

describe("cloud config protocol", () => {
  test("decrypts the supplied independent vector, including Chinese UTF-8", () => {
    expect(decryptConfig(vector.token, vector.requestId, vector.data)).toEqual(JSON.parse(vector.plaintextUtf8));
  });

  test.each(["token", "requestId", "salt", "iv", "tag", "ciphertext", "version", "algorithm", "keyDerivation"])(
    "rejects mismatched or tampered %s", (field) => {
      const data = structuredClone(vector.data);
      if (field === "requestId") data.requestId = "another-request";
      else if (field === "version") data.encryptedConfig.version = 2;
      else if (field !== "token") Reflect.set(data.encryptedConfig, field, "invalid");
      expect(() => decryptConfig(field === "token" ? "other-token" : vector.token, vector.requestId, data))
        .toThrow("配置响应解密或完整性校验失败");
    },
  );

  test("rejects padded and noncanonical Base64URL and invalid UTF-8 even with a valid tag", () => {
    const data = structuredClone(vector.data);
    data.encryptedConfig.salt += "=";
    expect(() => decryptConfig(vector.token, vector.requestId, data)).toThrow();
    const invalidUtf8 = encryptedData(base.token, "request-1", {}, new Uint8Array([0xff]));
    expect(() => decryptConfig(base.token, "request-1", invalidUtf8)).toThrow();
  });

  test.each([
    ["uat", "http://172.21.159.16:9070"],
    ["prod", "http://36.137.202.167:8081"],
    ["uat", "https://gateway.example.test"],
  ])("uses the %s gateway %s and mounted route to fetch only requested values", async (name, gateway) => {
    const environment = resolveMobileworkEnvironment({
      MOBILEWORK_ENV_NAME: name, CMCC_BASE: `${gateway}/`, OIDC_BASE_URL: `${gateway}/mw2yunxi/api/rbacmgr/api`,
    });
    let calls = 0;
    const result = await resolveRemoteConfig({ ...base, environment, fetch: async (url, init) => {
      calls += 1;
      expect(String(url)).toBe(`${gateway}/ota/management/api/v1/api/mobilework/client-config/v1/resolve`);
      expect(init).toMatchObject({ method: "POST", redirect: "error", credentials: "omit", cache: "no-store" });
      const request = configRequest(init);
      expect(request).toEqual({ token: base.token, requestId: expect.any(String), configType: "skill",
        moduleName: base.skillId, configKey: ["MKT_RCMD_TOKEN"] });
      expect(request.requestId).toMatch(/^[0-9a-f-]{36}$/);
      return configResponse(init);
    } });
    expect(calls).toBe(1);
    expect(result).toEqual({ values: { MKT_RCMD_TOKEN: "fixture-MKT_RCMD_TOKEN" } });
  });

  test.each([
    ["uat", "http://172.21.159.16:9070/ota/management/api/v1/api/mobilework/client-config/v1/resolve"],
    ["prod", "http://36.137.202.167:8081/ota/management/api/v1/api/mobilework/client-config/v1/resolve"],
  ] satisfies [MobileworkEnvironmentName, string][])("uses the repository %s configuration for the actual authorization request", async (name, expectedUrl) => {
    const env = parseEnv(readFileSync(new URL(`../../../../apps/desktop/.env.${name}`, import.meta.url), "utf8"));
    const environment = resolveMobileworkEnvironment(env);
    expect(environment.name).toBe(name);
    let calls = 0;
    const result = await resolveRemoteConfig({ ...base, environment, fetch: async (url, init) => {
      calls += 1;
      expect(String(url)).toBe(expectedUrl);
      return configResponse(init);
    } });
    expect(calls).toBe(1);
    expect(result.values.MKT_RCMD_TOKEN).toBe("fixture-MKT_RCMD_TOKEN");
  });

  test.each([
    "ftp://gateway.example.test", "https://user:password@gateway.example.test",
    "http://user:password@gateway.example.test", "https://gateway.example.test/path",
    "http://gateway.example.test/path", "http://gateway.example.test?redirect=other",
    "http://gateway.example.test#other", "bad-url",
  ])(
    "rejects an untrusted endpoint %s", (gatewayBase) => {
      expect(() => configEndpoint({ name: "uat", gatewayBase })).toThrow();
    },
  );

  test.each([
    [401, "TOKEN_EXPIRED"], [403, "CONFIG_FORBIDDEN"], [404, "CONFIG_NOT_CONFIGURED"],
    [400, "CONFIG_REQUEST_INVALID"], [422, "CONFIG_REQUEST_INVALID"], [429, "CONFIG_RATE_LIMITED"],
    [503, "CONFIG_SERVICE_UNAVAILABLE"], [302, "CONFIG_RESPONSE_INVALID"],
  ] as const)("maps HTTP or business status %s without reflecting response text", async (status, code) => {
    for (const http of [true, false]) {
      let calls = 0;
      await expect(resolveRemoteConfig({ ...base, fetch: async () => {
        calls += 1;
        return Response.json({ code: status, message: "SECRET-CANARY" }, { status: http ? status : 200 });
      } })).rejects.toMatchObject({ code });
      expect(calls).toBe(1);
    }
  });

  test.each([
    {}, { MKT_RCMD_TOKEN: "ok", JWT: "extra" }, { MKT_RCMD_TOKEN: 123 },
    { MKT_RCMD_TOKEN: "" }, { MKT_RCMD_TOKEN: " whitespace " }, { MKT_RCMD_TOKEN: "nul\0value" },
    { MKT_RCMD_TOKEN: "中".repeat(22_000) },
  ])("rejects missing, extra, invalid or oversized plaintext values", async (values) => {
    await expect(resolveRemoteConfig({ ...base, fetch: async (_url, init) => configResponse(init, values) }))
      .rejects.toMatchObject({ code: "CONFIG_RESPONSE_INVALID" });
  });

  test("bounds streaming bodies even without Content-Length", async () => {
    let cancelled = false;
    const body = new ReadableStream<Uint8Array>({
      pull(controller) { controller.enqueue(new Uint8Array(1024 * 1024)); },
      cancel() { cancelled = true; },
    });
    await expect(resolveRemoteConfig({ ...base, fetch: async () => new Response(body) }))
      .rejects.toMatchObject({ code: "CONFIG_RESPONSE_INVALID" });
    expect(cancelled).toBe(true);
    await expect(resolveRemoteConfig({ ...base, fetch: async () => new Response("{}", {
      headers: { "Content-Length": String(MAX_CONFIG_RESPONSE_BYTES + 1) },
    }) })).rejects.toMatchObject({ code: "CONFIG_RESPONSE_INVALID" });
  });

  test("cancels a stalled response body and releases the request", async () => {
    const controller = new AbortController();
    let cancelled = false;
    const promise = resolveRemoteConfig({ ...base, signal: controller.signal, fetch: async () => {
      queueMicrotask(() => controller.abort());
      return new Response(new ReadableStream({ cancel() { cancelled = true; } }));
    } });
    await expect(promise).rejects.toMatchObject({ code: "AUTH_REQUEST_SUPERSEDED" });
    expect(controller.signal.aborted).toBe(true);
    expect(cancelled).toBe(true);
  });

  test("times out while reading a body, not only while waiting for headers", async () => {
    let cancelled = false;
    await expect(resolveRemoteConfig({ ...base, fetch: async () => new Response(new ReadableStream({
      cancel() { cancelled = true; },
    })) })).rejects.toMatchObject({ code: "CONFIG_REQUEST_TIMEOUT" });
    expect(cancelled).toBe(true);
  }, 15_000);

});

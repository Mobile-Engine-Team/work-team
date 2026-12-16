import { describe, expect, test } from "bun:test";

import { resolveMobileworkEnvironment } from "./environment";
import type { MobileworkEnvironmentName } from "./environment";

describe("MobileWork environment", () => {
  test("prefers the host-managed gateway over ambient service configuration", () => {
    expect(resolveMobileworkEnvironment({
      MOBILEWORK_ENV_NAME: "uat",
      MOBILEWORK_GATEWAY_BASE: "https://trusted.example.test/root",
      CMCC_BASE: "https://ambient.example.test/wrong",
    })).toEqual({
      name: "uat",
      gatewayBase: "https://trusted.example.test",
    });
  });

  test("fails closed when the host-managed gateway is invalid", () => {
    expect(() => resolveMobileworkEnvironment({
      MOBILEWORK_ENV_NAME: "uat",
      MOBILEWORK_GATEWAY_BASE: "not-a-url",
      CMCC_BASE: "http://172.21.159.16:9070",
    })).toThrow();
  });

  test("prefers the explicit environment name and normalizes the gateway origin", () => {
    expect(resolveMobileworkEnvironment({
      MOBILEWORK_ENV_NAME: "PROD",
      CMCC_BASE: "http://172.16.251.159:9070/some/path",
    })).toEqual({
      name: "prod",
      gatewayBase: "http://172.16.251.159:9070",
    });
  });

  test("fails closed when the explicit environment conflicts with a known gateway", () => {
    expect(() => resolveMobileworkEnvironment({
      MOBILEWORK_ENV_NAME: "prod",
      CMCC_BASE: "http://172.21.159.16:9070",
    })).toThrow();
    try {
      resolveMobileworkEnvironment({
        MOBILEWORK_ENV_NAME: "prod",
        CMCC_BASE: "http://172.21.159.16:9070",
      });
    } catch (error) {
      expect(error).toMatchObject({ code: "ENV_UNRESOLVED" });
    }
  });

  test("fails closed when an explicit environment name is invalid", () => {
    expect(() => resolveMobileworkEnvironment({
      MOBILEWORK_ENV_NAME: "staging",
      CMCC_BASE: "http://172.21.159.16:9070",
    })).toThrow();
    try {
      resolveMobileworkEnvironment({
        MOBILEWORK_ENV_NAME: "staging",
        CMCC_BASE: "http://172.21.159.16:9070",
      });
    } catch (error) {
      expect(error).toMatchObject({ code: "ENV_UNRESOLVED" });
    }
  });

  test.each<[string, MobileworkEnvironmentName]>([
    ["http://172.21.159.16:9070", "uat"],
    ["http://36.137.202.167:8081", "prod"],
    ["http://172.16.251.159:9070", "prod"],
  ])("maps known gateway %s to %s", (gateway, expected) => {
    expect(resolveMobileworkEnvironment({ CMCC_BASE: gateway }).name).toBe(expected);
  });

  test("falls back to the OIDC origin when CMCC_BASE is invalid", () => {
    expect(resolveMobileworkEnvironment({
      CMCC_BASE: "not-a-url",
      OIDC_BASE_URL: "http://172.21.159.16:9070/api/v1/userInfo/",
    })).toEqual({
      name: "uat",
      gatewayBase: "http://172.21.159.16:9070",
    });
  });

  test.each([
    [{}, "gateway"],
    [{ CMCC_BASE: "https://example.test" }, "environment"],
  ])("fails closed when %s cannot be resolved", (env, _label) => {
    expect(() => resolveMobileworkEnvironment(env)).toThrow();
    try {
      resolveMobileworkEnvironment(env);
    } catch (error) {
      expect(error).toMatchObject({ code: "ENV_UNRESOLVED" });
    }
  });
});

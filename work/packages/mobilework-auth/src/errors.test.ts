import { describe, expect, test } from "bun:test";

import {
  isMobileworkAuthError as isNativeMobileworkAuthError,
  MobileworkAuthError as NativeMobileworkAuthError,
} from "@openwork/mobilework-auth/errors";
import { readCurrentIdentity } from "@openwork/mobilework-auth/identity";

import {
  isMobileworkAuthError,
  MobileworkAuthError,
  type MobileworkAuthErrorCode,
} from "./errors";

describe("MobileworkAuthError", () => {
  test("carries the code, message, and stable error name", () => {
    const error = new MobileworkAuthError("IDENTITY_UNAVAILABLE", "身份不可用");

    expect(error).toBeInstanceOf(Error);
    expect(error).toBeInstanceOf(MobileworkAuthError);
    expect(error.name).toBe("MobileworkAuthError");
    expect(error.code).toBe("IDENTITY_UNAVAILABLE");
    expect(error.message).toBe("身份不可用");
  });

  test.each([
    "SKILL_AUTH_NOT_DECLARED",
    "SKILL_DISABLED",
    "SKILL_PACKAGE_CHANGED",
    "SKILL_AUTH_RECONCILE_FAILED",
    "CATALOG_UNAVAILABLE",
    "CATALOG_INVALID",
    "SKILL_AUTH_DECLARATION_INVALID",
    "ENV_NOT_REGISTERED",
    "ENV_NAME_RETIRED",
    "ENV_PROVIDER_DISABLED",
    "IDENTITY_UNAVAILABLE",
    "IDENTITY_FIELD_MISSING",
    "EXCHANGE_NOT_CONFIGURED",
    "EXCHANGE_FAILED",
  ] satisfies MobileworkAuthErrorCode[])("accepts the %s code", (code) => {
    expect(new MobileworkAuthError(code, "message").code).toBe(code);
  });

  test("isMobileworkAuthError narrows only mobilework auth errors", () => {
    expect(isMobileworkAuthError(new MobileworkAuthError("UNKNOWN_SKILL", "未登记"))).toBeTrue();
    expect(isMobileworkAuthError(new Error("UNKNOWN_SKILL"))).toBeFalse();
    expect(isMobileworkAuthError({ code: "UNKNOWN_SKILL" })).toBeFalse();
    expect(isMobileworkAuthError(null)).toBeFalse();
  });

  test("native and TypeScript entries share one error constructor and predicate", () => {
    expect(NativeMobileworkAuthError).toBe(MobileworkAuthError);
    expect(isNativeMobileworkAuthError).toBe(isMobileworkAuthError);
    expect(isNativeMobileworkAuthError(new MobileworkAuthError("TOKEN_EXPIRED", "message"))).toBeTrue();
    expect(isMobileworkAuthError(new NativeMobileworkAuthError("TOKEN_EXPIRED", "message"))).toBeTrue();
  });

  test("native reader failures preserve the TypeScript consumer's instanceof check", async () => {
    await expect(readCurrentIdentity({
      paths: { reportTokenPath: "relative-token", currentAccountPath: "relative-account" },
    })).rejects.toBeInstanceOf(MobileworkAuthError);
  });
});

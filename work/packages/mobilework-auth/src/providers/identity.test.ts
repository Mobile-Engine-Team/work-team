import { describe, expect, test } from "bun:test";

import type { CurrentIdentity } from "../identity";
import {
  IDENTITY_VARIABLE_NAMES,
  MOBILEWORK_AUTH_IDENTITY_GENERATION_KEY,
  isIdentityVariableName,
  readIdentityVariableValues,
  requireIdentityVariable,
} from "./identity";

const AUTH_SESSION_ID = "a".repeat(32);
const ACCOUNT_ID = "account-a";

function currentIdentity(overrides: Partial<CurrentIdentity> = {}): CurrentIdentity {
  return {
    token: "token",
    subject: "user-a",
    authSessionId: AUTH_SESSION_ID,
    accountId: ACCOUNT_ID,
    displayName: "User A",
    ...overrides,
  };
}

function identityEnv(overrides: Record<string, string | undefined> = {}): NodeJS.ProcessEnv {
  return {
    [MOBILEWORK_AUTH_IDENTITY_GENERATION_KEY]: AUTH_SESSION_ID,
    MOBILEWORK_DEPUTY_NUMBER: "oa-account",
    MOBILEWORK_STAFF_CODE: "staff-code",
    MOBILEWORK_LOGIN_EMAIL: "user@example.test",
    MOBILEWORK_PHONE_NUMBER: "13800000000",
    MOBILEWORK_DIGITAL_EMPLOYEE_DID: "did:example:123",
    ...overrides,
  };
}

describe("identity variable provider", () => {
  test("maps the five identity values from the engine environment", async () => {
    await expect(readIdentityVariableValues({
      env: identityEnv(),
      currentIdentity: currentIdentity(),
    })).resolves.toEqual({
      MOBILEWORK_DEPUTY_NUMBER: "oa-account",
      MOBILEWORK_STAFF_CODE: "staff-code",
      MOBILEWORK_LOGIN_EMAIL: "user@example.test",
      MOBILEWORK_PHONE_NUMBER: "13800000000",
      MOBILEWORK_DIGITAL_EMPLOYEE_DID: "did:example:123",
    });
  });

  test.each([
    ["missing generation marker", identityEnv({ [MOBILEWORK_AUTH_IDENTITY_GENERATION_KEY]: undefined })],
    ["malformed generation marker", identityEnv({ [MOBILEWORK_AUTH_IDENTITY_GENERATION_KEY]: "not-a-session-id" })],
    ["stale login generation", identityEnv({ [MOBILEWORK_AUTH_IDENTITY_GENERATION_KEY]: "b".repeat(32) })],
  ])("fails closed for %s", async (_label, env) => {
    await expect(readIdentityVariableValues({
      env,
      currentIdentity: currentIdentity(),
    })).rejects.toMatchObject({ code: "IDENTITY_UNAVAILABLE" });
  });

  test("fails closed when the current login generation moved past the env snapshot", async () => {
    await expect(readIdentityVariableValues({
      env: identityEnv(),
      currentIdentity: currentIdentity({ authSessionId: "c".repeat(32) }),
    })).rejects.toMatchObject({ code: "IDENTITY_UNAVAILABLE" });
  });

  test("omits absent or unsafe fields so required resolution fails atomically", async () => {
    await expect(readIdentityVariableValues({
      env: identityEnv({
        MOBILEWORK_STAFF_CODE: "line-one\nline-two",
        MOBILEWORK_LOGIN_EMAIL: "",
        MOBILEWORK_PHONE_NUMBER: undefined,
        MOBILEWORK_DIGITAL_EMPLOYEE_DID: "did:example\ninvalid",
      }),
      currentIdentity: currentIdentity(),
    })).resolves.toEqual({ MOBILEWORK_DEPUTY_NUMBER: "oa-account" });
  });

  test("trims surrounding whitespace but rejects interior newlines", async () => {
    await expect(readIdentityVariableValues({
      env: identityEnv({ MOBILEWORK_DEPUTY_NUMBER: "  oa-account  " }),
      currentIdentity: currentIdentity(),
    })).resolves.toEqual({
      MOBILEWORK_DEPUTY_NUMBER: "oa-account",
      MOBILEWORK_STAFF_CODE: "staff-code",
      MOBILEWORK_LOGIN_EMAIL: "user@example.test",
      MOBILEWORK_PHONE_NUMBER: "13800000000",
      MOBILEWORK_DIGITAL_EMPLOYEE_DID: "did:example:123",
    });
  });

  test("classifies exactly the five identity variable names", () => {
    expect(IDENTITY_VARIABLE_NAMES).toHaveLength(5);
    for (const name of IDENTITY_VARIABLE_NAMES) {
      expect(isIdentityVariableName(name)).toBeTrue();
    }
    expect(isIdentityVariableName("JWT")).toBeFalse();
    expect(isIdentityVariableName("CALL_ASSISTANT_PID")).toBeFalse();
    expect(isIdentityVariableName("MOBILEWORK_TODO_APP_TOKEN")).toBeFalse();
  });

  test("requireIdentityVariable returns present values and fails closed on gaps", () => {
    expect(requireIdentityVariable(
      { MOBILEWORK_DEPUTY_NUMBER: "oa-account" },
      "MOBILEWORK_DEPUTY_NUMBER",
    )).toBe("oa-account");
    try {
      requireIdentityVariable({}, "MOBILEWORK_STAFF_CODE");
      throw new Error("expected MobileworkAuthError");
    } catch (error) {
      expect(error).toMatchObject({ code: "IDENTITY_FIELD_MISSING" });
    }
  });
});

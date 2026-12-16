import { describe, expect, test } from "bun:test";

import { MobileworkAuthError, type MobileworkAuthErrorCode } from "./errors";
import { resolveRequestedVariables, resolveVariableValues } from "./resolve";
import type { SkillAuthDeclaration } from "./skill-declaration";

interface DeclarationContract {
  requiredAll?: readonly string[];
  requiredAny?: readonly (readonly string[])[];
  optional?: readonly string[];
}

function declaration(contract: DeclarationContract): SkillAuthDeclaration {
  const requiredAll = contract.requiredAll ?? [];
  const requiredAny = contract.requiredAny ?? [];
  const optional = contract.optional ?? [];
  return {
    authSkillId: "external-travel",
    skillName: "external-travel",
    requiredAll,
    requiredAny,
    optional,
    requiresEnv: [...new Set([...requiredAll, ...requiredAny.flat(), ...optional])],
    exchangeVariables: [],
    endpointVariables: [],
    source: "mobilework",
    filePath: "/skills/external-travel/SKILL.md",
  };
}

function expectCode(run: () => unknown, code: MobileworkAuthErrorCode): void {
  try {
    run();
    throw new Error("expected MobileworkAuthError");
  } catch (error) {
    expect(error).toMatchObject({ code });
  }
}

describe("auth variable resolution", () => {
  test("places requested JWT before the default context pair", () => {
    expect(resolveRequestedVariables(declaration({ requiredAll: ["JWT"] }))).toEqual([
      "JWT",
      "MOBILEWORK_ENV_NAME",
      "MOBILEWORK_GATEWAY_BASE",
    ]);
  });

  test("explicit env overrides installed defaults and permits new cloud keys", () => {
    expect(resolveRequestedVariables(declaration({ requiredAll: ["JWT"] }), ["NEW_BIZ_API_KEY"]))
      .toEqual(["MOBILEWORK_ENV_NAME", "MOBILEWORK_GATEWAY_BASE", "NEW_BIZ_API_KEY"]);
    expect(resolveRequestedVariables(null, ["NEW_BIZ_API_KEY"]))
      .toEqual(["MOBILEWORK_ENV_NAME", "MOBILEWORK_GATEWAY_BASE", "NEW_BIZ_API_KEY"]);
  });

  test("requiredAny chooses according to current identity availability", () => {
    expect(resolveRequestedVariables(
      declaration({ requiredAny: [["MOBILEWORK_DEPUTY_NUMBER", "JWT"]] }), undefined,
      { MOBILEWORK_DEPUTY_NUMBER: new MobileworkAuthError("IDENTITY_FIELD_MISSING", "missing OA") },
    )).toEqual(["JWT", "MOBILEWORK_ENV_NAME", "MOBILEWORK_GATEWAY_BASE"]);
  });

  test("does not guess cloud availability or expand business key groups", () => {
    expect(resolveRequestedVariables(declaration({
      requiredAll: ["JUZHI_API_URL", "NEW_BIZ_API_KEY"],
      requiredAny: [["BOCHA_API_KEY", "LXRB_API_KEY"]],
    }))).toEqual(["MOBILEWORK_ENV_NAME", "MOBILEWORK_GATEWAY_BASE", "JUZHI_API_URL", "NEW_BIZ_API_KEY", "BOCHA_API_KEY"]);
  });

  test("supports optional dynamic keys when explicitly requested", () => {
    expect(resolveRequestedVariables(declaration({ optional: ["NEW_BIZ_API_KEY"] })))
      .toEqual(["MOBILEWORK_ENV_NAME", "MOBILEWORK_GATEWAY_BASE"]);
    expect(resolveRequestedVariables(declaration({ optional: ["NEW_BIZ_API_KEY"] }), ["NEW_BIZ_API_KEY"]))
      .toContain("NEW_BIZ_API_KEY");
  });

  test("only the actual identity provider can mark an identity value unavailable", () => {
    expectCode(() => resolveRequestedVariables(null, ["MOBILEWORK_STAFF_CODE"], {
      MOBILEWORK_STAFF_CODE: new MobileworkAuthError("IDENTITY_FIELD_MISSING", "missing"),
    }), "IDENTITY_FIELD_MISSING");
    expect(resolveRequestedVariables(null, ["MOBILEWORK_TODO_APP_TOKEN"])).toContain("MOBILEWORK_TODO_APP_TOKEN");
  });

  test("rejects malformed, protected, retired and case-colliding requests", () => {
    for (const name of ["PATH", "BAD-NAME", "__proto__", "MOBILEWORK_AUTH_IDENTITY_GENERATION"]) {
      expectCode(() => resolveRequestedVariables(null, [name]), "ENV_NOT_ALLOWED");
    }
    for (const name of ["MOBILEWORK_STAFF_UID", "CALL_ASSISTANT_PID"]) {
      expectCode(() => resolveRequestedVariables(null, [name]), "ENV_NAME_RETIRED");
    }
    expectCode(() => resolveRequestedVariables(null, ["NEW_KEY", "new_key"]), "ENV_NOT_ALLOWED");
  });

  test("rejects missing default declarations and empty alternative groups", () => {
    expectCode(() => resolveRequestedVariables(null), "SKILL_AUTH_NOT_DECLARED");
    expectCode(() => resolveRequestedVariables(declaration({ requiredAny: [[]] })), "SKILL_AUTH_DECLARATION_INVALID");
  });

  test("resolves only the selected enabled values", () => {
    expect(resolveVariableValues(
      ["MOBILEWORK_ENV_NAME", "MOBILEWORK_GATEWAY_BASE"],
      {
        token: "secret-token",
        subject: "user",
        authSessionId: "a".repeat(32),
        accountId: "account",
        displayName: "User",
      },
      { name: "uat", gatewayBase: "https://gateway.test" },
    )).toEqual({
      MOBILEWORK_ENV_NAME: "uat",
      MOBILEWORK_GATEWAY_BASE: "https://gateway.test",
    });
  });

  test("resolves identity values only when every requested field is present", () => {
    const identity = {
      token: "secret-token",
      subject: "user",
      authSessionId: "a".repeat(32),
      accountId: "account",
      displayName: "User",
    };
    const environment = { name: "uat", gatewayBase: "https://gateway.test" } as const;

    expect(resolveVariableValues(
      ["MOBILEWORK_DEPUTY_NUMBER", "MOBILEWORK_STAFF_CODE"],
      identity,
      environment,
      {
        MOBILEWORK_DEPUTY_NUMBER: "oa-account",
        MOBILEWORK_STAFF_CODE: "staff-code",
      },
    )).toEqual({
      MOBILEWORK_DEPUTY_NUMBER: "oa-account",
      MOBILEWORK_STAFF_CODE: "staff-code",
    });
    expectCode(
      () => resolveVariableValues(
        ["MOBILEWORK_DEPUTY_NUMBER", "MOBILEWORK_STAFF_CODE"],
        identity,
        environment,
        { MOBILEWORK_DEPUTY_NUMBER: "oa-account" },
      ),
      "IDENTITY_FIELD_MISSING",
    );
  });

  test("passes cloud provider values through and fails closed on unresolved grants", () => {
    const identity = {
      token: "secret-token",
      subject: "user",
      authSessionId: "a".repeat(32),
      accountId: "account",
      displayName: "User",
    };
    const environment = { name: "uat", gatewayBase: "https://gateway.test" } as const;

    expect(resolveVariableValues(
      ["CMCC_API_URL"],
      identity,
      environment,
      { CMCC_API_URL: "https://cmcc.example.test" },
    )).toEqual({ CMCC_API_URL: "https://cmcc.example.test" });
    expectCode(
      () => resolveVariableValues(["CMCC_API_URL"], identity, environment),
      "ENV_UNRESOLVED",
    );
  });
});

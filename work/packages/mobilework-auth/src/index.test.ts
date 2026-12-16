import { describe, expect, test } from "bun:test";

import * as barrel from "./index";
import { readCurrentIdentity as readNativeIdentity } from "@openwork/mobilework-auth/identity";
import { MobileworkAuthError as NativeMobileworkAuthError } from "@openwork/mobilework-auth/errors";

describe("mobilework-auth public barrel", () => {
  test("re-exports the constants, environment, and error surfaces", () => {
    expect(typeof barrel.builtinAuthVariable).toBe("function");
    expect(barrel.BUILTIN_AUTH_VARIABLES.length).toBeGreaterThan(0);
    expect(typeof barrel.resolveMobileworkEnvironment).toBe("function");
    expect(typeof barrel.MobileworkAuthError).toBe("function");
    expect(typeof barrel.isMobileworkAuthError).toBe("function");
  });

  test("re-exports the identity, inject, plugin, and resolve surfaces", () => {
    expect(typeof barrel.readCurrentIdentity).toBe("function");
    expect(typeof barrel.injectShellEnvironment).toBe("function");
    expect(typeof barrel.createMobileworkAuthPlugin).toBe("function");
    expect(typeof barrel.resolveRequestedVariables).toBe("function");
    expect(typeof barrel.resolveVariableValues).toBe("function");
    expect(typeof barrel.parseSkillAuthDeclaration).toBe("function");
    expect(barrel.readCurrentIdentity).toBe(readNativeIdentity);
    expect(barrel.MobileworkAuthError).toBe(NativeMobileworkAuthError);
  });

  test("re-exports the variable providers", () => {
    expect(typeof barrel.readIdentityVariableValues).toBe("function");
    expect(typeof barrel.requireIdentityVariable).toBe("function");
    expect(barrel.IDENTITY_VARIABLE_NAMES).toEqual([
      "MOBILEWORK_DEPUTY_NUMBER",
      "MOBILEWORK_STAFF_CODE",
      "MOBILEWORK_LOGIN_EMAIL",
      "MOBILEWORK_PHONE_NUMBER",
      "MOBILEWORK_DIGITAL_EMPLOYEE_DID",
    ]);
    expect(typeof barrel.resolveRemoteConfig).toBe("function");
    expect(barrel.isRemoteConfigVariableName("NEW_BIZ_API_KEY")).toBeTrue();
    expect(typeof barrel.exchangeOaTickets).toBe("function");
    expect(barrel.OA_TICKET_TARGETS.MOBILEWORK_SEARCH_TICKET).toBe("uni_468_ISO");
  });
});

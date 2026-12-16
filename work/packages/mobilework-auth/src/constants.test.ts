import { describe, expect, test } from "bun:test";
import { BUILTIN_AUTH_VARIABLES, builtinAuthVariable, skillAuthEnvNameError } from "./constants";
import { isRemoteConfigVariableName } from "./providers/remote-config";

describe("dynamic auth variables", () => {
  test("new business names and previously disabled variables are cloud requests", () => {
    for (const name of ["NEW_BIZ_API_KEY", "MOBILEWORK_TODO_APP_TOKEN", "CALL_ASSISTANT_USERID"]) {
      expect(skillAuthEnvNameError(name)).toBeNull();
      expect(builtinAuthVariable(name)).toBeUndefined();
      expect(isRemoteConfigVariableName(name)).toBeTrue();
    }
  });
  test("local handlers have unique names and cannot be overwritten by cloud values", () => {
    const names = BUILTIN_AUTH_VARIABLES.map(({ name }) => name);
    expect(new Set(names).size).toBe(names.length);
    for (const name of names) expect(isRemoteConfigVariableName(name)).toBeFalse();
    expect(builtinAuthVariable("MOBILEWORK_STAFF_CODE")?.provider).toBe("identity");
    expect(builtinAuthVariable("MOBILEWORK_DIGITAL_EMPLOYEE_DID")?.provider).toBe("identity");
    expect(builtinAuthVariable("MOBILEWORK_DIGITAL_EMPLOYEE_DID")?.sensitivity).toBe("identity");
    expect(builtinAuthVariable("MOBILEWORK_MAIL_TICKET")?.provider).toBe("exchange");
  });
  test.each([
    "PATH", "Path", "NODE_OPTIONS", "LD_PRELOAD", "DYLD_INSERT_LIBRARIES", "PYTHONPATH",
    "MOBILEWORK_AUTH_IDENTITY_GENERATION", "MOBILEWORK_CURRENT_ACCOUNT_PATH",
    "MOBILEWORK_CALL_ASSISTANT_PID_AES_KEY_HEX", "__proto__", "constructor", "prototype",
    "MOBILEWORK_HOST_TOKEN", "MOBILE_CODER_CONFIG_CONTENT", "jwt", "INVALID-NAME", "A=B", "A\0B",
  ])("rejects protected or malformed name %s", (name) => {
    expect(skillAuthEnvNameError(name)).toBe("ENV_NOT_ALLOWED");
    expect(isRemoteConfigVariableName(name)).toBeFalse();
  });
  test("keeps retired identity variables unavailable and out of cloud requests", () => {
    for (const name of ["MOBILEWORK_STAFF_UID", "CALL_ASSISTANT_PID"]) {
      expect(skillAuthEnvNameError(name)).toBe("ENV_NAME_RETIRED");
      expect(builtinAuthVariable(name)).toBeUndefined();
      expect(isRemoteConfigVariableName(name)).toBeFalse();
    }
  });
});

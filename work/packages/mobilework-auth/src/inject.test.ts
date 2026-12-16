import { describe, expect, test } from "bun:test";

import {
  clearManagedShellEnvironment,
  createSessionGrantRegistry,
  injectShellEnvironment,
  suppressInheritedShellEnvironment,
} from "./inject";

const AUTH_SESSION_A = "a".repeat(32);
const AUTH_SESSION_B = "b".repeat(32);
const BASE_BINDING = {
  skillId: "travel",
  gatewayBase: "https://gateway.example.test",
} as const;

describe("session environment grants", () => {
  test("阻止在 hook 之后重新继承内部和未授权变量，并保留当前授权", () => {
    const inherited = {
      EXISTING: "kept",
      JWT: "ambient-token",
      MAIL139_AES_KEY: "ambient-mail-key",
      MOBILEWORK_SKILL_CLOUD_CONFIG_ENABLED: "1",
      mobilework_call_assistant_pid_aes_key_hex: "internal-key",
      MOBILEWORK_PACKAGED_DEFAULTS_PAYLOAD_PATH: "private-path",
    };
    const output: NodeJS.ProcessEnv = { MAIL139_AES_KEY: "authorized-mail-key" };
    suppressInheritedShellEnvironment(output, inherited);
    const merged = { ...inherited, ...output };
    expect(merged.EXISTING).toBe("kept");
    expect(merged.MAIL139_AES_KEY).toBe("authorized-mail-key");
    expect(merged.JWT).toBeUndefined();
    expect(merged.MOBILEWORK_SKILL_CLOUD_CONFIG_ENABLED).toBeUndefined();
    expect(merged.mobilework_call_assistant_pid_aes_key_hex).toBeUndefined();
    expect(merged.MOBILEWORK_PACKAGED_DEFAULTS_PAYLOAD_PATH).toBeUndefined();
    expect(inherited.JWT).toBe("ambient-token");
    expect(inherited.MOBILEWORK_SKILL_CLOUD_CONFIG_ENABLED).toBe("1");
  });

  test("Windows 继承的大小写别名与本次授权一致", () => {
    const platform = Object.getOwnPropertyDescriptor(process, "platform");
    Object.defineProperty(process, "platform", { value: "win32", configurable: true });
    try {
      const inherited = { jwt: "ambient-token", MobileWork_Env_Name: "prod", MOBILEWORK_SKILL_CLOUD_CONFIG_ENABLED: "1" };
      const output: NodeJS.ProcessEnv = { JWT: "authorized-token", MOBILEWORK_ENV_NAME: "uat" };
      suppressInheritedShellEnvironment(output, inherited);
      expect(output.jwt).toBe("authorized-token");
      expect(output.MobileWork_Env_Name).toBe("uat");
      expect(output.MOBILEWORK_SKILL_CLOUD_CONFIG_ENABLED).toBeUndefined();
    } finally {
      if (platform) Object.defineProperty(process, "platform", platform);
    }
  });

  test("isolates grants by session and clears all grants on account switch", () => {
    const grants = createSessionGrantRegistry();
    grants.authorize("session-a", {
      subject: "user-a",
      authSessionId: AUTH_SESSION_A,
      accountId: "account-a",
      environment: "uat",
      ...BASE_BINDING,
      variables: ["JWT"],
    });
    grants.authorize("session-b", {
      subject: "user-a",
      authSessionId: AUTH_SESSION_A,
      accountId: "account-a",
      environment: "uat",
      ...BASE_BINDING,
      variables: ["MOBILEWORK_ENV_NAME", "MOBILEWORK_GATEWAY_BASE"],
    });
    expect(grants.get("session-a")?.variables).toEqual(["JWT"]);
    expect(grants.size()).toBe(2);

    grants.authorize("session-c", {
      subject: "user-b",
      authSessionId: AUTH_SESSION_B,
      accountId: "account-b",
      environment: "uat",
      ...BASE_BINDING,
      variables: ["JWT"],
    });
    expect(grants.get("session-a")).toBeNull();
    expect(grants.get("session-b")).toBeNull();
    expect(grants.get("session-c")?.subject).toBe("user-b");
  });

  test("revokes only the requested session", () => {
    const grants = createSessionGrantRegistry();
    grants.authorize("session-a", {
      subject: "user",
      authSessionId: AUTH_SESSION_A,
      accountId: "account",
      environment: "uat",
      ...BASE_BINDING,
      variables: ["JWT"],
    });
    grants.authorize("session-b", {
      subject: "user",
      authSessionId: AUTH_SESSION_A,
      accountId: "account",
      environment: "uat",
      ...BASE_BINDING,
      variables: ["JWT"],
    });
    grants.revokeSession("session-a");
    expect(grants.get("session-a")).toBeNull();
    expect(grants.get("session-b")).not.toBeNull();
  });

  test("clears grants when the same subject starts a new auth session", () => {
    const grants = createSessionGrantRegistry();
    grants.authorize("session-a", {
      subject: "user",
      authSessionId: AUTH_SESSION_A,
      accountId: "account",
      environment: "uat",
      ...BASE_BINDING,
      variables: ["JWT"],
    });
    grants.authorize("session-b", {
      subject: "user",
      authSessionId: AUTH_SESSION_B,
      accountId: "account",
      environment: "uat",
      ...BASE_BINDING,
      variables: ["JWT"],
    });

    expect(grants.get("session-a")).toBeNull();
    expect(grants.get("session-b")?.authSessionId).toBe(AUTH_SESSION_B);
  });

  test("clears grants when the same login identity changes environment", () => {
    const grants = createSessionGrantRegistry();
    grants.authorize("session-uat", {
      subject: "user",
      authSessionId: AUTH_SESSION_A,
      accountId: "account",
      environment: "uat",
      ...BASE_BINDING,
      variables: ["JWT"],
    });
    grants.authorize("session-prod", {
      subject: "user",
      authSessionId: AUTH_SESSION_A,
      accountId: "account",
      environment: "prod",
      ...BASE_BINDING,
      variables: ["JWT"],
    });

    expect(grants.get("session-uat")).toBeNull();
    expect(grants.get("session-prod")?.environment).toBe("prod");
  });

  test("clears grants when the gateway origin changes inside one environment", () => {
    const grants = createSessionGrantRegistry();
    grants.authorize("session-old", {
      subject: "user",
      authSessionId: AUTH_SESSION_A,
      accountId: "account",
      environment: "uat",
      ...BASE_BINDING,
      variables: ["JWT"],
    });
    grants.authorize("session-new", {
      subject: "user",
      authSessionId: AUTH_SESSION_A,
      accountId: "account",
      environment: "uat",
      ...BASE_BINDING,
      gatewayBase: "https://new-gateway.example.test",
      variables: ["JWT"],
    });

    expect(grants.get("session-old")).toBeNull();
    expect(grants.get("session-new")?.gatewayBase).toBe("https://new-gateway.example.test");
  });

  test("keeps grants with different per-Skill package bindings", () => {
    const grants = createSessionGrantRegistry();
    grants.authorize("session-old", {
      subject: "user",
      authSessionId: AUTH_SESSION_A,
      accountId: "account",
      environment: "uat",
      ...BASE_BINDING,
      variables: ["JWT"],
    });
    grants.authorize("session-new", {
      subject: "user",
      authSessionId: AUTH_SESSION_A,
      accountId: "account",
      environment: "uat",
      ...BASE_BINDING,
      skillId: "orders",


      variables: ["JWT"],
    });

    expect(grants.get("session-old")).not.toBeNull();
    expect(grants.get("session-new")?.skillId).toBe("orders");
  });

  test("keeps cloud snapshots isolated by skill and session", () => {
    const grants = createSessionGrantRegistry();
    grants.authorize("session-jwt", {
      subject: "user",
      authSessionId: AUTH_SESSION_A,
      accountId: "account",
      environment: "uat",
      ...BASE_BINDING,
      variables: ["JWT"],
    });
    grants.authorize("session-default", {
      subject: "user",
      authSessionId: AUTH_SESSION_A,
      accountId: "account",
      environment: "uat",
      ...BASE_BINDING,
      skillId: "default-skill",
      remoteValues: { CMCC_API_URL: "cloud-url" },
      variables: ["CMCC_API_URL"],
    });

    expect(grants.get("session-jwt")).not.toBeNull();
    expect(grants.get("session-default")?.remoteValues).toEqual({ CMCC_API_URL: "cloud-url" });
  });

  test("does not retain an accidentally supplied raw token in a grant", () => {
    const grants = createSessionGrantRegistry();
    const source = {
      ...BASE_BINDING,
      subject: "user", authSessionId: AUTH_SESSION_A, accountId: "account",
      environment: "uat" as const, variables: ["JWT"] as const,
      token: "synthetic-token-must-not-be-cached",
    };
    grants.authorize("session", source);
    expect(JSON.stringify(grants.get("session"))).not.toContain(source.token);
  });

  test("copies exchange values and isolates them by session", () => {
    const grants = createSessionGrantRegistry();
    const exchangeValues = { MOBILEWORK_ZX_TICKET: "ticket-a" };
    grants.authorize("session-a", {
      subject: "user",
      authSessionId: AUTH_SESSION_A,
      accountId: "account",
      environment: "uat",
      ...BASE_BINDING,
      exchangeValues,
      variables: ["MOBILEWORK_ZX_TICKET"],
    });
    exchangeValues.MOBILEWORK_ZX_TICKET = "mutated-after-authorize";

    grants.authorize("session-b", {
      subject: "user",
      authSessionId: AUTH_SESSION_A,
      accountId: "account",
      environment: "uat",
      ...BASE_BINDING,
      skillId: "mail",
      exchangeValues: { MOBILEWORK_MAIL_TICKET: "ticket-b" },
      variables: ["MOBILEWORK_MAIL_TICKET"],
    });

    expect(grants.get("session-a")?.exchangeValues).toEqual({
      MOBILEWORK_ZX_TICKET: "ticket-a",
    });
    expect(grants.get("session-b")?.exchangeValues).toEqual({
      MOBILEWORK_MAIL_TICKET: "ticket-b",
    });
  });

  test("merges only provided platform variables into shell output", () => {
    const output: Record<string, string> = {
      EXISTING: "kept",
      JWT: "ambient-token",
      MOBILEWORK_STAFF_UID: "retired-value",
      MKT_RCMD_TOKEN: "ambient-default",
    };
    expect(injectShellEnvironment(output, {
      JWT: "token",
      MOBILEWORK_ENV_NAME: "uat",
    })).toEqual(["JWT", "MOBILEWORK_ENV_NAME"]);
    expect(output).toEqual({
      EXISTING: "kept",
      JWT: "token",
      MOBILEWORK_ENV_NAME: "uat",
    });
  });

  test("clears every canonical and retired ambient name without a grant", () => {
    const output: Record<string, string> = {
      EXISTING: "kept",
      JWT: "ambient-token",
      MOBILEWORK_STAFF_UID: "retired-value",
      MOBILEWORK_TODO_APP_TOKEN: "ambient-todo-token",
      TEXT_TRANS_API_KEY: "ambient-translation-key",
    };
    clearManagedShellEnvironment(output);
    expect(output).toEqual({ EXISTING: "kept" });
  });

  test("uses platform casing rules while clearing ambient names", () => {
    const output: Record<string, string> = {
      jwt: "ambient-token",
      MobileWork_Staff_Uid: "ambient-retired-value",
    };
    clearManagedShellEnvironment(output);
    expect(output).toEqual(process.platform === "win32" ? {} : {
      jwt: "ambient-token",
      MobileWork_Staff_Uid: "ambient-retired-value",
    });
  });

  test("fails atomically when a required variable has no resolved value", () => {
    const output: Record<string, string> = { JWT: "ambient-token" };
    expect(() => injectShellEnvironment(output, {}, ["JWT"])).toThrow(
      "Missing resolved MobileWork environment value: JWT",
    );
    expect(output).toEqual({});

    const resolved: Record<string, string> = {};
    expect(injectShellEnvironment(resolved, { JWT: "token" }, ["JWT"])).toEqual(["JWT"]);
    expect(resolved).toEqual({ JWT: "token" });
  });

  test("clears ambient names case-insensitively on win32", () => {
    const platform = Object.getOwnPropertyDescriptor(process, "platform");
    Object.defineProperty(process, "platform", { value: "win32", configurable: true });
    try {
      const output: Record<string, string> = {
        EXISTING: "kept",
        jwt: "ambient-token",
        MobileWork_Staff_Uid: "ambient-retired-value",
      };
      clearManagedShellEnvironment(output);
      expect(output).toEqual({ EXISTING: "kept" });
    } finally {
      if (platform) Object.defineProperty(process, "platform", platform);
    }
  });
});

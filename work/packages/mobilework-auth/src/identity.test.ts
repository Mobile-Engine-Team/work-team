import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { readCurrentIdentity, resolveCurrentAccountPath, resolveReportTokenPath } from "./identity";

const NOW = 2_000_000_000_000;
const AUTH_SESSION_ID = "a".repeat(32);

function jwt(payload: Record<string, unknown>): string {
  const encoded = Buffer.from(JSON.stringify(payload)).toString("base64url");
  return `header.${encoded}.signature`;
}

function jwe(): string {
  return "protected..iv.ciphertext.tag";
}

function accountIdForSubject(subject: string): string {
  return createHash("sha1").update(subject.toLowerCase()).digest("hex").slice(0, 12);
}

function tokenSnapshot(
  token: string,
  authSessionId = AUTH_SESSION_ID,
  metadata: Record<string, unknown> = {},
): string {
  return JSON.stringify({ token, authSessionId, ...metadata });
}

describe("current identity", () => {
  let root = "";
  let tokenPath = "";
  let accountPath = "";
  let env: NodeJS.ProcessEnv;

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), "mobilework-auth-identity-"));
    tokenPath = join(root, "report-token.json");
    accountPath = join(root, "current-account.json");
    env = {
      MOBILEWORK_REPORT_TOKEN_PATH: tokenPath,
      MOBILEWORK_CURRENT_ACCOUNT_PATH: accountPath,
    };
  });

  afterEach(async () => {
    await rm(root, { recursive: true, force: true });
  });

  test("uses explicit paths and reads the current account snapshot", async () => {
    const token = jwt({ sub: "oidc-sub", exp: NOW / 1000 + 60 });
    await writeFile(tokenPath, tokenSnapshot(token), "utf8");
    await writeFile(
      accountPath,
      JSON.stringify({
        authSessionId: AUTH_SESSION_ID,
        account: {
          id: accountIdForSubject("oidc-sub"),
          authType: "oidc",
          username: "zhangsan",
          displayName: "张三",
          reportUserId: "cmcc-user-id",
          reportUserName: "张 三",
          email: "zhangsan@example.test",
          phoneNumber: "13800000000",
        },
      }),
      "utf8",
    );

    expect(resolveReportTokenPath(env)).toBe(tokenPath);
    expect(resolveCurrentAccountPath(env)).toBe(accountPath);
    await expect(readCurrentIdentity({ env, now: () => NOW })).resolves.toEqual({
      token,
      subject: "oidc-sub",
      authSessionId: AUTH_SESSION_ID,
      accountId: accountIdForSubject("oidc-sub"),
      displayName: "张 三",
    });
  });

  test("uses the JWT subject when optional account metadata is absent", async () => {
    const token = jwt({ sub: "oidc-sub", exp: NOW / 1000 + 60 });
    await writeFile(tokenPath, tokenSnapshot(token), "utf8");
    await writeFile(
      accountPath,
      JSON.stringify({
        authSessionId: AUTH_SESSION_ID,
        account: { id: accountIdForSubject("oidc-sub"), authType: "oidc" },
      }),
      "utf8",
    );

    const identity = await readCurrentIdentity({ env, now: () => NOW });
    expect(identity.subject).toBe("oidc-sub");
    expect(identity.displayName).toBe("当前用户");
  });

  test("requires persisted identity metadata when legacy JWT compatibility is disabled", async () => {
    const token = jwt({ sub: "oidc-sub", exp: NOW / 1000 + 60 });
    await writeFile(tokenPath, tokenSnapshot(token), "utf8");
    await writeFile(
      accountPath,
      JSON.stringify({
        authSessionId: AUTH_SESSION_ID,
        account: { id: accountIdForSubject("oidc-sub"), authType: "oidc" },
      }),
      "utf8",
    );

    await expect(readCurrentIdentity({ env, now: () => NOW, allowLegacyJwt: false })).rejects.toMatchObject({
      code: "TOKEN_EXPIRED",
    });
  });

  test("reads host paths without consulting the environment", async () => {
    const token = "opaque-recording-canary";
    await writeFile(
      tokenPath,
      tokenSnapshot(token, AUTH_SESSION_ID, { subject: "oidc-sub", accessTokenExpiresAt: NOW + 1 }),
      "utf8",
    );
    await writeFile(
      accountPath,
      JSON.stringify({
        authSessionId: AUTH_SESSION_ID,
        account: { id: accountIdForSubject("oidc-sub"), authType: "oidc" },
      }),
      "utf8",
    );

    const identity = await readCurrentIdentity({
      paths: { reportTokenPath: tokenPath, currentAccountPath: accountPath },
      get env(): NodeJS.ProcessEnv {
        throw new Error("Host identity must not consult the environment");
      },
      now: () => NOW,
      allowLegacyJwt: false,
    });
    expect(identity).toEqual({
      token,
      subject: "oidc-sub",
      authSessionId: AUTH_SESSION_ID,
      accountId: accountIdForSubject("oidc-sub"),
      displayName: "当前用户",
    });
  });

  test("accepts a compact JWE as an opaque token when trusted identity metadata is present", async () => {
    const token = jwe();
    await writeFile(
      tokenPath,
      tokenSnapshot(token, AUTH_SESSION_ID, {
        subject: "oidc-sub",
        accessTokenExpiresAt: NOW + 60_000,
      }),
      "utf8",
    );
    await writeFile(
      accountPath,
      JSON.stringify({
        authSessionId: AUTH_SESSION_ID,
        account: {
          id: accountIdForSubject("oidc-sub"),
          authType: "oidc",
          displayName: "JWE User",
        },
      }),
      "utf8",
    );

    await expect(readCurrentIdentity({ env, now: () => NOW })).resolves.toEqual({
      token,
      subject: "oidc-sub",
      authSessionId: AUTH_SESSION_ID,
      accountId: accountIdForSubject("oidc-sub"),
      displayName: "JWE User",
    });
  });

  test.each([
    ["subject only", { subject: "oidc-sub" }],
    ["expiry only", { accessTokenExpiresAt: NOW + 60_000 }],
    ["string expiry", { subject: "oidc-sub", accessTokenExpiresAt: String(NOW + 60_000) }],
    ["zero expiry", { subject: "oidc-sub", accessTokenExpiresAt: 0 }],
  ])("rejects incomplete or invalid opaque-token metadata: %s", async (_label, metadata) => {
    await writeFile(tokenPath, tokenSnapshot(jwe(), AUTH_SESSION_ID, metadata), "utf8");
    await writeFile(
      accountPath,
      JSON.stringify({
        authSessionId: AUTH_SESSION_ID,
        account: { id: accountIdForSubject("oidc-sub"), authType: "oidc" },
      }),
      "utf8",
    );

    await expect(readCurrentIdentity({ env, now: () => NOW })).rejects.toMatchObject({
      code: "TOKEN_EXPIRED",
    });
  });

  test.each([NOW - 1, NOW])(
    "rejects opaque-token metadata expired at %p",
    async (accessTokenExpiresAt) => {
      await writeFile(
        tokenPath,
        tokenSnapshot(jwe(), AUTH_SESSION_ID, { subject: "oidc-sub", accessTokenExpiresAt }),
        "utf8",
      );
      await writeFile(
        accountPath,
        JSON.stringify({
          authSessionId: AUTH_SESSION_ID,
          account: { id: accountIdForSubject("oidc-sub"), authType: "oidc" },
        }),
        "utf8",
      );

      await expect(readCurrentIdentity({ env, now: () => NOW })).rejects.toMatchObject({
        code: "TOKEN_EXPIRED",
      });
    },
  );

  test("treats accessTokenExpiresAt as epoch milliseconds, not seconds", async () => {
    await writeFile(
      tokenPath,
      tokenSnapshot(jwe(), AUTH_SESSION_ID, {
        subject: "oidc-sub",
        accessTokenExpiresAt: Math.floor(NOW / 1000) + 60,
      }),
      "utf8",
    );
    await writeFile(
      accountPath,
      JSON.stringify({
        authSessionId: AUTH_SESSION_ID,
        account: { id: accountIdForSubject("oidc-sub"), authType: "oidc" },
      }),
      "utf8",
    );

    await expect(readCurrentIdentity({ env, now: () => NOW })).rejects.toMatchObject({
      code: "TOKEN_EXPIRED",
    });
  });

  test.each([
    ["missing account file", null],
    ["malformed account file", "{not-json"],
  ])("rejects a token when the current account is %s", async (_label, content) => {
    const token = jwt({ sub: "oidc-sub", exp: NOW / 1000 + 60 });
    await writeFile(tokenPath, tokenSnapshot(token), "utf8");
    if (content !== null) await writeFile(accountPath, content, "utf8");

    await expect(readCurrentIdentity({ env, now: () => NOW })).rejects.toMatchObject({
      code: "TOKEN_EXPIRED",
    });
  });

  test.each([
    ["another OIDC account", { id: accountIdForSubject("other-sub"), authType: "oidc" }],
    ["a password account", { id: accountIdForSubject("oidc-sub"), authType: "password" }],
  ])("rejects an A token paired with %s", async (_label, account) => {
    const token = jwt({ sub: "oidc-sub", exp: NOW / 1000 + 60 });
    await writeFile(tokenPath, tokenSnapshot(token), "utf8");
    await writeFile(
      accountPath,
      JSON.stringify({ account, authSessionId: AUTH_SESSION_ID }),
      "utf8",
    );

    await expect(readCurrentIdentity({ env, now: () => NOW })).rejects.toMatchObject({
      code: "TOKEN_EXPIRED",
    });
  });

  test.each([null, "not-a-session-id"])(
    "rejects an OIDC account with authSessionId %p",
    async (authSessionId) => {
      const token = jwt({ sub: "oidc-sub", exp: NOW / 1000 + 60 });
      await writeFile(tokenPath, tokenSnapshot(token), "utf8");
      await writeFile(
        accountPath,
        JSON.stringify({
          ...(authSessionId ? { authSessionId } : {}),
          account: {
            id: accountIdForSubject("oidc-sub"),
            authType: "oidc",
          },
        }),
        "utf8",
      );

      await expect(readCurrentIdentity({ env, now: () => NOW })).rejects.toMatchObject({
        code: "TOKEN_EXPIRED",
      });
    },
  );

  test.each([null, "not-a-session-id", "b".repeat(32)])(
    "rejects report-token authSessionId %p when the account snapshot uses another login",
    async (authSessionId) => {
      const token = jwt({ sub: "oidc-sub", exp: NOW / 1000 + 60 });
      await writeFile(
        tokenPath,
        authSessionId === null ? JSON.stringify({ token }) : tokenSnapshot(token, authSessionId),
        "utf8",
      );
      await writeFile(
        accountPath,
        JSON.stringify({
          authSessionId: AUTH_SESSION_ID,
          account: { id: accountIdForSubject("oidc-sub"), authType: "oidc" },
        }),
        "utf8",
      );

      await expect(readCurrentIdentity({ env, now: () => NOW })).rejects.toMatchObject({
        code: "TOKEN_EXPIRED",
      });
    },
  );

  test.each([
    ["missing file", null],
    ["malformed JSON", "{not-json"],
    ["empty token", JSON.stringify({ token: "" })],
  ])("maps %s to NOT_LOGGED_IN", async (_label, content) => {
    if (content !== null) await writeFile(tokenPath, content, "utf8");
    await expect(readCurrentIdentity({ env, now: () => NOW })).rejects.toMatchObject({
      code: "NOT_LOGGED_IN",
    });
  });

  test.each([
    ["expired", jwt({ sub: "user", exp: NOW / 1000 })],
    ["missing exp", jwt({ sub: "user" })],
    ["non-numeric exp", jwt({ sub: "user", exp: "later" })],
    ["missing sub", jwt({ exp: NOW / 1000 + 60 })],
    ["malformed JWT", "not-a-jwt"],
  ])("maps %s to TOKEN_EXPIRED", async (_label, token) => {
    await writeFile(tokenPath, tokenSnapshot(token), "utf8");
    await expect(readCurrentIdentity({ env, now: () => NOW })).rejects.toMatchObject({
      code: "TOKEN_EXPIRED",
    });
  });
});

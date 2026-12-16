// Unit tests for OIDC pure helpers (PKCE, URL detection, session building).
// These helpers have no Electron dependencies and run under plain `node:test`.

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";

import {
  base64Url,
  randomBase64Url,
  sha256Base64Url,
  suppressUnhandledRejection,
  isOidcCallbackUrl,
  isTokenExpiredPayload,
  buildSession,
  normalizeSmsTokenToOidc,
  jwtTtlSeconds,
  oidcSessionToAccount,
  withAccessToken,
} from "./oidc-pure.mjs";

/** 手造一个未签名的 JWT（三段式），仅用于载荷解析测试。 */
function makeJwt(payload) {
  const header = Buffer.from(JSON.stringify({ alg: "HS256", typ: "JWT" })).toString("base64url");
  const body = Buffer.from(JSON.stringify(payload)).toString("base64url");
  return `${header}.${body}.signature`;
}

// ---------------------------------------------------------------------------
// PKCE helpers
// ---------------------------------------------------------------------------

describe("PKCE helpers", () => {
  it("base64Url produces URL-safe encoding without padding", () => {
    // Known input → known output
    const encoded = base64Url(Buffer.from("test"));
    // Should not contain '+' or '/' or trailing '='
    assert.ok(!encoded.includes("+"));
    assert.ok(!encoded.includes("/"));
    assert.ok(!encoded.endsWith("="));

    // Round-trip via standard base64
    const standard = encoded.replace(/-/g, "+").replace(/_/g, "/") + "==";
    const decoded = Buffer.from(standard, "base64").toString();
    assert.equal(decoded, "test");
  });

  it("base64Url handles binary data", () => {
    const buf = Buffer.from([0x00, 0xFF, 0x7F, 0x80]);
    const encoded = base64Url(buf);
    assert.ok(encoded.length > 0);
    assert.ok(!encoded.includes("+"));
    assert.ok(!encoded.includes("/"));
    assert.ok(!encoded.includes("="));
  });

  it("randomBase64Url produces expected length", () => {
    // 32 bytes → 43 URL-safe base64 chars (ceil(32*8/6) = 43)
    const r1 = randomBase64Url(32);
    assert.equal(r1.length, 43);
    assert.ok(!r1.includes("+"));
    assert.ok(!r1.includes("/"));

    // 64 bytes → 86 chars
    const r2 = randomBase64Url(64);
    assert.equal(r2.length, 86);

    // Each call produces different output (cryptographic randomness)
    const a = randomBase64Url(32);
    const b = randomBase64Url(32);
    assert.notEqual(a, b);
  });

  it("sha256Base64Url produces deterministic S256 challenge", () => {
    const challenge = sha256Base64Url("hello");
    // Should be 43 chars (SHA-256 digest = 32 bytes → 43 URL-safe base64)
    assert.equal(challenge.length, 43);
    assert.ok(!challenge.includes("+"));
    assert.ok(!challenge.includes("/"));

    // Deterministic: same input → same output
    assert.equal(sha256Base64Url("hello"), challenge);

    // Different input → different output
    assert.notEqual(sha256Base64Url("hello"), sha256Base64Url("world"));
  });

  it("PKCE verifier → challenge is consistent", () => {
    const verifier = randomBase64Url(64);
    const challenge = sha256Base64Url(verifier);

    // Verify it is indeed SHA-256 of the verifier
    const expected = createHash("sha256").update(verifier).digest("base64")
      .replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
    assert.equal(challenge, expected);
  });

  it("suppresses unhandledRejection until the real consumer attaches", async () => {
    const events = [];
    const onUnhandledRejection = (reason) => {
      events.push(reason instanceof Error ? reason.message : String(reason));
    };

    process.once("unhandledRejection", onUnhandledRejection);

    try {
      /** @type {(reason?: unknown) => void} */
      let rejectPromise = () => {};
      const promise = suppressUnhandledRejection(
        new Promise((_, reject) => {
          rejectPromise = reject;
        }),
      );

      rejectPromise(new Error("early failure"));
      await Promise.resolve();
      await Promise.resolve();

      await assert.rejects(promise, /early failure/);
      assert.deepEqual(events, []);
    } finally {
      process.removeListener("unhandledRejection", onUnhandledRejection);
    }
  });
});

// ---------------------------------------------------------------------------
// OIDC callback URL detection
// ---------------------------------------------------------------------------

describe("isOidcCallbackUrl", () => {
  const defaultRedirectUri = "openwork://oidc/callback";

  it("matches the exact redirect URI", () => {
    assert.equal(isOidcCallbackUrl("openwork://oidc/callback", defaultRedirectUri), true);
  });

  it("matches redirect URI with query parameters", () => {
    assert.equal(
      isOidcCallbackUrl("openwork://oidc/callback?code=abc&state=xyz", defaultRedirectUri),
      true,
    );
  });

  it("matches redirect URI with hash fragment", () => {
    assert.equal(isOidcCallbackUrl("openwork://oidc/callback#fragment", defaultRedirectUri), true);
  });

  it("rejects different protocol", () => {
    assert.equal(isOidcCallbackUrl("http://oidc/callback", defaultRedirectUri), false);
    assert.equal(isOidcCallbackUrl("https://oidc/callback", defaultRedirectUri), false);
  });

  it("rejects different host", () => {
    assert.equal(isOidcCallbackUrl("openwork://other/callback", defaultRedirectUri), false);
    assert.equal(isOidcCallbackUrl("openwork://oidc2/callback", defaultRedirectUri), false);
  });

  it("rejects different path", () => {
    assert.equal(isOidcCallbackUrl("openwork://oidc/other", defaultRedirectUri), false);
    assert.equal(isOidcCallbackUrl("openwork://oidc/", defaultRedirectUri), false);
    assert.equal(isOidcCallbackUrl("openwork://oidc/callback/extra", defaultRedirectUri), false);
  });

  it("rejects malformed input", () => {
    assert.equal(isOidcCallbackUrl("", defaultRedirectUri), false);
    assert.equal(isOidcCallbackUrl("not-a-url", defaultRedirectUri), false);
    assert.equal(isOidcCallbackUrl(null, defaultRedirectUri), false);
    assert.equal(isOidcCallbackUrl(undefined, defaultRedirectUri), false);
  });

  it("supports custom redirect URI via env override", () => {
    assert.equal(isOidcCallbackUrl("custom-scheme://auth/done?code=1", "custom-scheme://auth/done"), true);
    assert.equal(isOidcCallbackUrl("custom-scheme://auth/done/extra", "custom-scheme://auth/done"), false);
  });

  it("does not match general deep-links with the same scheme", () => {
    assert.equal(isOidcCallbackUrl("openwork://other/path", defaultRedirectUri), false);
  });
});

// ---------------------------------------------------------------------------
// Session building
// ---------------------------------------------------------------------------

describe("buildSession", () => {
  const FIXED_TOKEN = {
    access_token: "at-123",
    refresh_token: "rt-456",
    id_token: "id-789",
    expires_in: 3600,
  };

  const FIXED_USERINFO = {
    id: 10086,
    realName: "Test User",
    orgName: "广州分公司",
    digitalEmployeeDid: "did:example:123",
  };

  it("builds correct session structure", () => {
    const before = Date.now();
    const session = buildSession(FIXED_TOKEN, FIXED_USERINFO);
    const after = Date.now();

    assert.equal(session.type, "oidc");
    assert.equal(session.accessToken, "at-123");
    assert.equal(session.refreshToken, null);
    assert.equal(session.idToken, "id-789");
    assert.ok(typeof session.accessTokenExpiresAt === "number");

    // expiresAt should be roughly now + 3600s
    assert.ok(session.accessTokenExpiresAt >= before + 3600 * 1000 - 1000);
    assert.ok(session.accessTokenExpiresAt <= after + 3600 * 1000 + 1000);

    assert.equal(session.claims.sub, "10086");
    assert.equal(session.claims.username, "Test User");
    assert.equal(session.claims.displayName, "Test User");
    assert.equal(session.claims.email, null);
    assert.equal(session.claims.phoneNumber, null);
    assert.equal(session.claims.mobile, null);
    assert.equal(session.claims.enterpriseId, null);
    assert.equal(session.claims.deputyAccountNumber, null);

    assert.ok(typeof session.updatedAt === "number");
    assert.ok(session.updatedAt >= before);
    assert.ok(session.updatedAt <= after);
  });

  it("handles missing optional token fields", () => {
    const partialToken = {
      access_token: "at-only",
      // no refresh_token, id_token, expires_in
    };
    const session = buildSession(partialToken, { id: 1, realName: "用户一" });
    assert.equal(session.accessToken, "at-only");
    assert.equal(session.refreshToken, null);
    assert.equal(session.idToken, null);
    // expires_in defaults to 0 → expiresAt === now
    assert.ok(session.accessTokenExpiresAt <= Date.now() + 1000);
  });

  it("handles missing optional userinfo fields", () => {
    const session = buildSession(FIXED_TOKEN, { id: 42, realName: "" });
    assert.equal(session.claims.sub, "42");
    assert.equal(session.claims.username, "42");
    assert.equal(session.claims.displayName, "42");
    assert.equal(session.claims.email, null);
    assert.equal(session.claims.phoneNumber, null);
    assert.equal(session.claims.mobile, null);
    assert.equal(session.claims.enterpriseId, null);
    assert.equal(session.claims.deputyAccountNumber, null);
  });

  it("uses realName for username and displayName", () => {
    const session = buildSession(FIXED_TOKEN, { id: 10086, realName: "张三" });
    assert.equal(session.claims.sub, "10086");
    assert.equal(session.claims.username, "张三");
    assert.equal(session.claims.displayName, "张三");
  });

  it("falls back to id when realName is empty", () => {
    const s1 = buildSession(FIXED_TOKEN, { id: 999, realName: "" });
    assert.equal(s1.claims.sub, "999");
    assert.equal(s1.claims.username, "999");
    assert.equal(s1.claims.displayName, "999");

    const s2 = buildSession(FIXED_TOKEN, { id: "", realName: "刘备" });
    assert.equal(s2.claims.sub, "刘备");
    assert.equal(s2.claims.username, "刘备");
    assert.equal(s2.claims.displayName, "刘备");
  });
});

// ---------------------------------------------------------------------------
// withAccessToken (browser handoff URL)
// ---------------------------------------------------------------------------

describe("withAccessToken", () => {
  it("appends the token inside the hash query for hash-router portals", () => {
    assert.equal(
      withAccessToken("http://127.0.0.1:9070/#/p/admin", "tok-123"),
      "http://127.0.0.1:9070/#/p/admin?access_token=tok-123",
    );
  });

  it("uses & when the hash route already has a query", () => {
    assert.equal(
      withAccessToken("http://127.0.0.1:9070/#/p/admin?tab=usage", "tok-123"),
      "http://127.0.0.1:9070/#/p/admin?tab=usage&access_token=tok-123",
    );
  });

  it("appends to the plain query string when there is no hash", () => {
    assert.equal(
      withAccessToken("http://127.0.0.1:9070/admin", "tok-123"),
      "http://127.0.0.1:9070/admin?access_token=tok-123",
    );
    assert.equal(
      withAccessToken("http://127.0.0.1:9070/admin?from=app", "tok-123"),
      "http://127.0.0.1:9070/admin?from=app&access_token=tok-123",
    );
  });

  it("encodes special characters in the token", () => {
    assert.equal(
      withAccessToken("http://h/#/p", "a+b/c="),
      "http://h/#/p?access_token=a%2Bb%2Fc%3D",
    );
  });

  it("returns the URL unchanged when the token is empty", () => {
    const url = "http://127.0.0.1:9070/#/p/admin";
    assert.equal(withAccessToken(url, ""), url);
    assert.equal(withAccessToken(url, "   "), url);
    assert.equal(withAccessToken(url, null), url);
    assert.equal(withAccessToken(url, undefined), url);
  });
});

// ---------------------------------------------------------------------------
// jwtTtlSeconds (JWT exp 解析，不验签)
// ---------------------------------------------------------------------------

describe("jwtTtlSeconds", () => {
  it("returns the remaining lifetime from exp with injected now", () => {
    const token = makeJwt({ exp: 1_007_200 });
    assert.equal(jwtTtlSeconds(token, 1_000_000), 7200);
  });

  it("returns a negative value when the token is expired", () => {
    const token = makeJwt({ exp: 999_999 });
    assert.equal(jwtTtlSeconds(token, 1_000_000), -1);
  });

  it("returns null when exp is missing or non-numeric", () => {
    assert.equal(jwtTtlSeconds(makeJwt({ sub: "x" }), 1_000_000), null);
    assert.equal(jwtTtlSeconds(makeJwt({ exp: "soon" }), 1_000_000), null);
  });

  it("returns null for non-JWT / corrupted payload / empty input", () => {
    assert.equal(jwtTtlSeconds("opaque-token", 1_000_000), null);
    assert.equal(jwtTtlSeconds("a.b", 1_000_000), null);
    assert.equal(jwtTtlSeconds("a.@@@.c", 1_000_000), null);
    assert.equal(jwtTtlSeconds("", 1_000_000), null);
  });
});

// ---------------------------------------------------------------------------
// normalizeSmsTokenToOidc (SMS login response → OIDC token shape)
// ---------------------------------------------------------------------------

describe("normalizeSmsTokenToOidc", () => {
  it("strips the Bearer prefix and maps to the OIDC token shape", () => {
    assert.deepEqual(normalizeSmsTokenToOidc({ token: "Bearer abc.def", tokenHead: "Bearer ", user: { id: 1 } }), {
      access_token: "abc.def",
      id_token: null,
      expires_in: 3600,
    });
  });

  it("accepts a token without the Bearer prefix", () => {
    assert.deepEqual(normalizeSmsTokenToOidc({ token: "abc.def" }), {
      access_token: "abc.def",
      id_token: null,
      expires_in: 3600,
    });
  });

  it("derives expires_in from the JWT exp claim", () => {
    const token = makeJwt({ exp: Math.floor(Date.now() / 1000) + 7200 });
    const result = normalizeSmsTokenToOidc({ token: `Bearer ${token}` });
    assert.equal(result.access_token, token);
    assert.equal(result.id_token, null);
    // 断言放宽 1s，避免用例执行跨秒边界。
    assert.ok(result.expires_in >= 7199 && result.expires_in <= 7200, `expires_in=${result.expires_in}`);
  });

  it("falls back when the JWT is already expired", () => {
    const token = makeJwt({ exp: 900_000 });
    assert.equal(normalizeSmsTokenToOidc({ token }).expires_in, 3600);
  });

  it("prefers a positive backend expires_in over the JWT claim", () => {
    const token = makeJwt({ exp: 1_007_200 });
    assert.equal(normalizeSmsTokenToOidc({ token, expires_in: 120 }).expires_in, 120);
  });

  it("ignores a non-positive backend expires_in and uses the JWT claim", () => {
    const token = makeJwt({ exp: Math.floor(Date.now() / 1000) + 7200 });
    const ttl = normalizeSmsTokenToOidc({ token, expires_in: 0 }).expires_in;
    assert.ok(ttl >= 7199 && ttl <= 7200, `expires_in=${ttl}`);
  });

  it("is case-insensitive on the Bearer prefix and tolerates extra whitespace", () => {
    assert.equal(normalizeSmsTokenToOidc({ token: "  BEARER   tok " }).access_token, "tok");
  });

  it("returns null for empty / missing / non-string tokens", () => {
    assert.equal(normalizeSmsTokenToOidc({ token: "" }), null);
    assert.equal(normalizeSmsTokenToOidc({ token: "   " }), null);
    assert.equal(normalizeSmsTokenToOidc({}), null);
    assert.equal(normalizeSmsTokenToOidc(null), null);
    assert.equal(normalizeSmsTokenToOidc(undefined), null);
    // 故意传非对象：归一化入口本身要能吞掉任意输入。
    // @ts-expect-error 非对象输入用于验证归一化兜底
    assert.equal(normalizeSmsTokenToOidc("Bearer x"), null);
  });

  it("does not strip when no whitespace separates the prefix from the token", () => {
    assert.equal(normalizeSmsTokenToOidc({ token: "Bearertok" }).access_token, "Bearertok");
  });
});

// ---------------------------------------------------------------------------
// isTokenExpiredPayload (失效信封判定 — 探活与资产网关共用的单一口径)
// ---------------------------------------------------------------------------

describe("isTokenExpiredPayload", () => {
  it("returns true for the observed Yunxi invalid envelope (code:401)", () => {
    assert.equal(
      isTokenExpiredPayload({
        code: 401,
        message: "暂未登录或token已经过期",
        transId: "2dd0ab3f4afc4628a3c66469d53c259c",
      }),
      true,
    );
  });

  it("returns true when code hits 2 or 401 regardless of message", () => {
    assert.equal(isTokenExpiredPayload({ code: 2, message: "其它" }), true);
    assert.equal(isTokenExpiredPayload({ code: 401, message: "任意文案" }), true);
    assert.equal(isTokenExpiredPayload({ code: 401 }), true);
    assert.equal(isTokenExpiredPayload({ code: 2 }), true);
  });

  it("falls back to the message regex for other codes", () => {
    assert.equal(isTokenExpiredPayload({ code: 1, message: "暂未登录或token已经过期" }), true);
    assert.equal(isTokenExpiredPayload({ code: 500, msg: "用户未登录" }), true);
    assert.equal(isTokenExpiredPayload({ code: 500, message: "Token Expired" }), true);
    assert.equal(isTokenExpiredPayload({ code: 500, message: "服务器内部错误" }), false);
  });

  it("returns false for success and non-expiry payloads", () => {
    assert.equal(isTokenExpiredPayload({ code: 200 }), false);
    assert.equal(isTokenExpiredPayload({ code: 0 }), false);
  });

  it("returns false for null / non-object / non-number code", () => {
    assert.equal(isTokenExpiredPayload(null), false);
    assert.equal(isTokenExpiredPayload(undefined), false);
    assert.equal(isTokenExpiredPayload("code:401"), false);
    assert.equal(isTokenExpiredPayload(42), false);
    assert.equal(isTokenExpiredPayload({ code: "401" }), false);
  });
});

// ---------------------------------------------------------------------------
// oidcSessionToAccount (renderer-safe conversion - no token exposure)
// ---------------------------------------------------------------------------

describe("oidcSessionToAccount", () => {
  const SESSION = {
    type: "oidc",
    accessToken: "secret-at",
    refreshToken: "secret-rt",
    idToken: "secret-id",
    accessTokenExpiresAt: Date.now() + 3600_000,
    claims: {
      sub: "user-sub-001",
      username: "testuser",
      displayName: "Test User",
      email: "test@example.com",
      phoneNumber: "+86-10086",
    },
    updatedAt: Date.now(),
  };

  it("produces renderer-safe account (no tokens)", () => {
    const account = oidcSessionToAccount(SESSION);
    // Account must NOT carry tokens
    assert.equal("accessToken" in account, false);
    assert.equal("refreshToken" in account, false);
    assert.equal("idToken" in account, false);
    assert.equal("accessToken" in account, false);
    assert.equal("token" in account, false);
  });

  it("includes correct identity fields", () => {
    const account = oidcSessionToAccount(SESSION);
    assert.equal(account.username, "testuser");
    assert.equal(account.displayName, "Test User");
    assert.equal(account.email, "test@example.com");
    assert.equal(account.phoneNumber, "+86-10086");
    assert.equal(account.authType, "oidc");
    assert.equal(account.role, "user");
  });

  it("lowercases the username", () => {
    const session = {
      ...SESSION,
      claims: { ...SESSION.claims, username: "UPPERCASE-User" },
    };
    const account = oidcSessionToAccount(session);
    assert.equal(account.username, "uppercase-user");
  });

  it("produces stable id from sub", () => {
    const a1 = oidcSessionToAccount(SESSION);
    const a2 = oidcSessionToAccount(SESSION);
    // Same sub → same id
    assert.equal(a1.id, a2.id);
    assert.equal(typeof a1.id, "string");
    assert.equal(a1.id.length, 12);
  });

  it("does not collide when two identities share the same username", () => {
    const base = { ...SESSION, claims: { ...SESSION.claims, username: "sameuser" } };
    const a1 = oidcSessionToAccount({ ...base, claims: { ...base.claims, sub: "sub-tenant-a" } });
    const a2 = oidcSessionToAccount({ ...base, claims: { ...base.claims, sub: "sub-tenant-b" } });
    assert.notEqual(a1.id, a2.id);
    assert.equal(a1.username, "sameuser");
    assert.equal(a2.username, "sameuser");
  });

  it("falls back to sub when no username or displayName", () => {
    const session = {
      ...SESSION,
      claims: { sub: "only-sub-123" },
    };
    const account = oidcSessionToAccount(session);
    assert.equal(account.username, "only-sub-123");
    assert.equal(account.displayName, "only-sub-123");
  });

  it("handles null/undefined claims gracefully", () => {
    // Empty claims object
    const a1 = oidcSessionToAccount({ claims: {} });
    assert.equal(a1.username, "");
    assert.equal(a1.displayName, "");
    assert.equal(a1.email, undefined);

    // No claims at all
    const a2 = oidcSessionToAccount({});
    assert.equal(a2.username, "");
    assert.equal(a2.displayName, "");
    assert.equal(a2.email, undefined);
  });

  it("does not include email when undefined", () => {
    const session = {
      ...SESSION,
      claims: { sub: "sub", username: "u", displayName: "d" },
    };
    const account = oidcSessionToAccount(session);
    assert.equal(account.email, undefined);
  });

  it("falls back to mobile when phoneNumber is absent", () => {
    const session = {
      ...SESSION,
      claims: { ...SESSION.claims, phoneNumber: null, mobile: "+86-10010" },
    };
    const account = oidcSessionToAccount(session);
    assert.equal(account.phoneNumber, "+86-10010");
  });

  it("does not include phoneNumber when neither phoneNumber nor mobile is present", () => {
    const session = {
      ...SESSION,
      claims: { sub: "sub", username: "u", displayName: "d" },
    };
    const account = oidcSessionToAccount(session);
    assert.equal(account.phoneNumber, undefined);
  });
});

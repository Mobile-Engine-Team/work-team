import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import { readCurrentIdentity } from "@openwork/mobilework-auth/identity";
import { isMobileworkAuthError, MobileworkAuthError } from "@openwork/mobilework-auth/errors";

const NOW = 2_000_000_000_000;
const SUBJECT = "native-reader-subject";
const AUTH_SESSION_ID = "a".repeat(32);
const ACCOUNT_ID = createHash("sha1").update(SUBJECT).digest("hex").slice(0, 12);
const CANARY = "opaque-native-reader-canary";

/** @param {import('node:test').TestContext} t */
async function fixture(t) {
  const root = await mkdtemp(join(tmpdir(), "mobilework-auth-native-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const paths = {
    reportTokenPath: join(root, "report-token.json"),
    currentAccountPath: join(root, "current-account.json"),
  };
  const report = {
    token: CANARY,
    subject: SUBJECT,
    authSessionId: AUTH_SESSION_ID,
    accessTokenExpiresAt: NOW + 1,
  };
  const account = {
    authSessionId: AUTH_SESSION_ID,
    account: { id: ACCOUNT_ID, authType: "oidc", displayName: "Native User" },
  };
  await writeFile(paths.reportTokenPath, JSON.stringify(report));
  await writeFile(paths.currentAccountPath, JSON.stringify(account));
  return { root, paths, report, account };
}

test("native package entry reads exactly five fields without environment access or writes", async (t) => {
  const { root, paths } = await fixture(t);
  const before = await Promise.all(Object.values(paths).map((path) => readFile(path, "utf8")));
  const identity = await readCurrentIdentity({
    paths,
    /** @returns {NodeJS.ProcessEnv} */
    get env() {
      throw new Error("The native host path must not resolve ambient identity");
    },
    allowLegacyJwt: false,
    now: () => NOW,
  });
  assert.deepEqual(identity, {
    token: CANARY,
    subject: SUBJECT,
    authSessionId: AUTH_SESSION_ID,
    accountId: ACCOUNT_ID,
    displayName: "Native User",
  });
  assert.deepEqual(await readdir(root), ["current-account.json", "report-token.json"]);
  assert.deepEqual(await Promise.all(Object.values(paths).map((path) => readFile(path, "utf8"))), before);
});

test("invalid explicit paths fail without falling back to a valid environment identity", async (t) => {
  const { paths } = await fixture(t);
  const env = {
    MOBILEWORK_REPORT_TOKEN_PATH: paths.reportTokenPath,
    MOBILEWORK_CURRENT_ACCOUNT_PATH: paths.currentAccountPath,
  };
  for (const invalidPaths of [
    {},
    { reportTokenPath: paths.reportTokenPath },
    { currentAccountPath: paths.currentAccountPath },
    { ...paths, reportTokenPath: "relative-token.json" },
    { ...paths, currentAccountPath: "relative-account.json" },
    { ...paths, reportTokenPath: "" },
    { ...paths, currentAccountPath: null },
    null,
  ]) {
    await assert.rejects(
      () => Reflect.apply(readCurrentIdentity, undefined, [{ paths: invalidPaths, env, now: () => NOW }]),
      { code: "IDENTITY_UNAVAILABLE" },
    );
  }
});

test("missing explicit files cannot fall back to a valid environment identity", async (t) => {
  const { root, paths } = await fixture(t);
  const env = {
    MOBILEWORK_REPORT_TOKEN_PATH: paths.reportTokenPath,
    MOBILEWORK_CURRENT_ACCOUNT_PATH: paths.currentAccountPath,
  };
  await assert.rejects(
    readCurrentIdentity({
      paths: { ...paths, reportTokenPath: join(root, "missing-token.json") },
      env,
      allowLegacyJwt: false,
      now: () => NOW,
    }),
    { code: "NOT_LOGGED_IN" },
  );
  await assert.rejects(
    readCurrentIdentity({
      paths: { ...paths, currentAccountPath: join(root, "missing-account.json") },
      env,
      allowLegacyJwt: false,
      now: () => NOW,
    }),
    { code: "TOKEN_EXPIRED" },
  );
});

test("strict mode never derives identity or expiry from a valid legacy JWT", async (t) => {
  const { paths } = await fixture(t);
  const payload = Buffer.from(JSON.stringify({ sub: SUBJECT, exp: NOW / 1000 + 60 })).toString("base64url");
  const token = `header.${payload}.signature`;
  await writeFile(paths.reportTokenPath, JSON.stringify({ token, authSessionId: AUTH_SESSION_ID }));
  await assert.rejects(
    readCurrentIdentity({ paths, allowLegacyJwt: false, now: () => NOW }),
    { code: "TOKEN_EXPIRED" },
  );
  assert.equal((await readCurrentIdentity({ paths, now: () => NOW })).token, token);
});

test("strict mode uses metadata instead of contradictory JWT claims", async (t) => {
  const { paths, report } = await fixture(t);
  const payload = Buffer.from(JSON.stringify({ sub: "other-subject", exp: 1 })).toString("base64url");
  const token = `header.${payload}.signature`;
  await writeFile(paths.reportTokenPath, JSON.stringify({ ...report, token }));
  const identity = await readCurrentIdentity({ paths, allowLegacyJwt: false, now: () => NOW });
  assert.equal(identity.token, token);
  assert.equal(identity.subject, SUBJECT);
});

test("strict metadata expiry rejects the exact expiry instant", async (t) => {
  const { paths, report } = await fixture(t);
  for (const accessTokenExpiresAt of [NOW - 1, NOW]) {
    await writeFile(paths.reportTokenPath, JSON.stringify({ ...report, accessTokenExpiresAt }));
    await assert.rejects(
      readCurrentIdentity({ paths, allowLegacyJwt: false, now: () => NOW }),
      { code: "TOKEN_EXPIRED" },
    );
  }
});

test("online expiry policy reads consistent identity without trusting local expiry or JWT claims", async (t) => {
  const { paths, report } = await fixture(t);
  for (const accessTokenExpiresAt of [NOW - 1, NOW, 0, undefined, null, "invalid", NaN]) {
    await writeFile(paths.reportTokenPath, JSON.stringify({ ...report, accessTokenExpiresAt }));
    const identity = await readCurrentIdentity({ paths, allowLegacyJwt: false, expiryValidation: "online", now: () => NOW });
    assert.equal(identity.token, CANARY);
    assert.equal(identity.subject, SUBJECT);
    await assert.rejects(readCurrentIdentity({ paths, allowLegacyJwt: false, now: () => NOW }), { code: "TOKEN_EXPIRED" });
  }
});

test("online expiry policy still rejects absent subject, mismatched account and login session", async (t) => {
  const { paths, report } = await fixture(t);
  const payload = Buffer.from(JSON.stringify({ sub: SUBJECT, exp: NOW / 1000 + 60 })).toString("base64url");
  for (const change of [{ subject: undefined, token: `header.${payload}.signature` },
    { subject: "different" }, { authSessionId: "b".repeat(32) }]) {
    await writeFile(paths.reportTokenPath, JSON.stringify({ ...report, ...change }));
    await assert.rejects(readCurrentIdentity({ paths, expiryValidation: "online", now: () => NOW }), { code: "TOKEN_EXPIRED" });
  }
});

test("strict identity rejects a different or absent login session", async (t) => {
  const { paths, account } = await fixture(t);
  for (const authSessionId of [null, "b".repeat(32)]) {
    await writeFile(paths.currentAccountPath, JSON.stringify({ ...account, authSessionId }));
    await assert.rejects(
      readCurrentIdentity({ paths, allowLegacyJwt: false, now: () => NOW }),
      { code: "TOKEN_EXPIRED" },
    );
  }
});

test("native reader errors retain the exported error class and omit private input", async (t) => {
  const { paths, report } = await fixture(t);
  await writeFile(paths.reportTokenPath, JSON.stringify({ ...report, accessTokenExpiresAt: 0 }));
  await assert.rejects(
    readCurrentIdentity({ paths, allowLegacyJwt: false, now: () => NOW }),
    (error) => {
      assert.ok(error instanceof MobileworkAuthError);
      assert.ok(isMobileworkAuthError(error));
      assert.equal(error.code, "TOKEN_EXPIRED");
      assert.ok(!String(error).includes(CANARY));
      assert.ok(!String(error).includes(paths.reportTokenPath));
      return true;
    },
  );
});

import { afterEach, expect, spyOn, test } from "bun:test";
import { acceptIdentitySnapshot, getIdentitySnapshot } from "./execution-identity";
import { createClient } from "./opencode";
import { deferred } from "../../test/helpers/deferred";

function login(authSessionId: string) {
  const identity = { accountId: "sdk-body", authSessionId, identityGeneration: getIdentitySnapshot().snapshotVersion + 2 };
  acceptIdentitySnapshot({ snapshotVersion: getIdentitySnapshot().snapshotVersion + 1, identity, phase: "idle", operationId: null, error: null });
  return identity;
}
afterEach(() => {
  acceptIdentitySnapshot({ snapshotVersion: getIdentitySnapshot().snapshotVersion + 1, identity: null, phase: "idle", operationId: null, error: null });
});

test("真实 SDK 已收到响应头但正文尚未读完时换身份，旧结果不能成功返回", async () => {
  const identity = login("first");
  const bodyStarted = deferred<void>();
  const body = deferred<string>();
  const fetch = spyOn(globalThis, "fetch").mockImplementation(async () => {
    const response = new Response("{}", { headers: { "Content-Type": "application/json" } });
    response.text = async () => { bodyStarted.resolve(); return body.promise; };
    return response;
  });
  try {
    const client = createClient("https://sdk-identity.test", undefined, undefined, { expectedIdentity: identity });
    const pending = client.session.status().then((value) => ({ value }), (error: unknown) => ({ error }));
    await bodyStarted.promise;
    login("second");
    body.resolve('{"old-session":{"type":"idle"}}');
    expect(await pending).toMatchObject({ error: { causeCode: "execution_identity_stale" } });
  } finally { fetch.mockRestore(); }
});

test("身份未改变时 SDK 的正常解析结果保持不变", async () => {
  const identity = login("stable");
  const fetch = spyOn(globalThis, "fetch").mockImplementation(async () => Response.json({ session: { type: "idle" } }));
  try {
    const client = createClient("https://sdk-identity.test", undefined, undefined, { expectedIdentity: identity });
    expect((await client.session.status()).data).toEqual({ session: { type: "idle" } });
  } finally { fetch.mockRestore(); }
});

import assert from "node:assert/strict";
import test from "node:test";

import { endOidcSession } from "./oidc.mjs";
import { setIntranetFetchForTest } from "./intranet-fetch.mjs";

// 登录链路的内网请求必须经统一入口 intranet-fetch(省侧「仅系统代理可达」
// 工单的回归防线):请求可观测,不再各走各的裸 fetch。
test("oidc intranet requests go through the unified intranet-fetch entry", async (t) => {
  const previousBase = process.env.OIDC_BASE_URL;
  t.after(() => {
    if (previousBase === undefined) delete process.env.OIDC_BASE_URL;
    else process.env.OIDC_BASE_URL = previousBase;
    setIntranetFetchForTest(undefined);
  });
  process.env.OIDC_BASE_URL = "http://10.1.2.3:9070/mw2yunxi/api/rbacmgr/api";

  const calls = [];
  setIntranetFetchForTest(async (url, init) => {
    calls.push({ url, init });
    return new Response(null, { status: 200 });
  });

  await endOidcSession("token-1");

  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, "http://10.1.2.3:9070/mw2yunxi/api/rbacmgr/api/gm/user/logout?access_token=token-1");
  assert.equal(calls[0].init?.method, "GET");
});

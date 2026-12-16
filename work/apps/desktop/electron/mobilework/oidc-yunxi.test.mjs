// Unit tests for the yunxi (云犀统一认证 rbacmgr) login/link semantics.
//
// Ported from the source repo's oidc-yunxi.test.mjs (OIDC_PROVIDER=yunxi profile)
// and adapted to this repo's implementation, which is yunxi-only by design:
// - no OIDC_PROVIDER switch — OIDC_BASE_URL already carries the rbacmgr API
//   prefix (e.g. http://<gateway>/mw2yunxi/api/rbacmgr/api), so no YUNXI_API_PREFIX
//   derivation here (that prefix only exists for the embedded server env, see
//   runtime.mjs resolveYunxiServerEnv);
// - userinfo = fetchMwUserInfo (merged userinfo + reportIdentity);
// - encrypted identity (oaAccount/staffCode) = fetchEncryptedUserInfo, attached
//   as session.userInfo and stripped again before session.json encryption —
//   it reaches the server via report-token.json extras (store.saveReportToken)
//   and the engine via the SM4-encrypted skillIdentityEncrypted envelope;
// - admin role derives from claims.roleNames in oidc-pure.oidcSessionToAccount;
// - logout is GET /gm/user/logout?access_token=… (gateway contract);
// - token validation goes through validateSessionOrLogout (refresh flow was
//   abolished — invalid means logout, network-unknown keeps the session).
//
// Mocks globalThis.fetch and uses a temp config dir + mock vault, mirroring
// oidc-userinfo.test.mjs setup.

import { afterEach, beforeEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {
  createCipheriv,
  createPublicKey,
  publicEncrypt,
  randomBytes,
  constants as cryptoConstants,
} from "node:crypto";

import * as oidc from "./oidc.mjs";
import * as store from "./store.mjs";
import { setVaultKeyAdapter, _resetVaultKeyAdapter } from "./secret-vault.mjs";

// Deterministic 16-byte DEK for OIDC encryption round-trip (mirrors
// secret-vault.test.mjs / store.test.mjs); sm-crypto does the real SM4 work.
const FAKE_DEK = Buffer.from("0123456789abcdef0123456789abcdef", "hex");

const GATEWAY_ORIGIN = "http://test-yunxi.example.com:9070";
const API_PREFIX = "/mw2yunxi/api/rbacmgr/api";

const TEST_CONFIG = {
  // 本仓库的登录 base 直接带 rbacmgr 前缀（无 OIDC_PROVIDER / YUNXI_API_PREFIX 派生）。
  OIDC_BASE_URL: `${GATEWAY_ORIGIN}${API_PREFIX}`,
  OIDC_CLIENT_ID: "1270491160187502592",
  OIDC_REDIRECT_URI: "http://127.0.0.1:1456/callback",
  OIDC_SCOPE: "openid profile email phone",
};

// 安装包合法性校验（fail-closed）需要打包态更新身份：用临时 resources 目录注入
// build-info.json，不依赖真实构建产物；版本列表接口经环境变量固定指向 mock 网关。
const TEST_PRODUCT_VERSION = "JZA-MW-2026.02.01";
const VERSIONS_URL = `${GATEWAY_ORIGIN}/ota/management/api/v1/webversion/available`;
const TEST_BUILD_INFO = {
  appCode: "MobileWork",
  productVersion: TEST_PRODUCT_VERSION,
  versionCode: 20260201,
  os: "win32",
  arch: "x64",
  buildEnv: "uat",
};

function makeJsonResponse(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

// 版本可见列表包含当前打包版本 → 安装包合法性校验放行。
function makeVersionsResponse() {
  return makeJsonResponse({ code: 0, data: [{ versionName: TEST_PRODUCT_VERSION }] });
}

// OTel 激活时 injectTraceContext（traced-fetch.mjs）会把 headers 包成 Headers
// 实例，括号取键会拿到 undefined；断言统一经 Headers 规范化再读，兼容两种表示。
function headerValue(headers, name) {
  return new Headers(headers ?? {}).get(name);
}

let _tempDir = "";
let _savedEnv = {};
let _savedFetch = null;
let _fetchCalls = [];
let _savedResourcesPath = null;
let _hadResourcesPath = false;

beforeEach(async () => {
  _tempDir = await mkdtemp(path.join(os.tmpdir(), "mw-oidc-yunxi-test-"));
  store._setConfigDir(_tempDir);
  setVaultKeyAdapter({ getDek: () => FAKE_DEK });
  oidc.resetOidcProbeCacheForTest();

  // 打包态更新身份：process.resourcesPath 指向临时目录，写入 build-info.json。
  _hadResourcesPath = "resourcesPath" in process;
  _savedResourcesPath = process.resourcesPath;
  const resourcesDir = path.join(_tempDir, "resources");
  await mkdir(resourcesDir, { recursive: true });
  await writeFile(path.join(resourcesDir, "build-info.json"), JSON.stringify(TEST_BUILD_INFO));
  setResourcesPath(resourcesDir);

  _savedEnv = {};
  for (const [k, v] of Object.entries(TEST_CONFIG)) {
    _savedEnv[k] = process.env[k];
    process.env[k] = v;
  }
  // 用例各自显式设置；缺省确保不泄漏。
  _savedEnv.OIDC_CLIENT_SECRET = process.env.OIDC_CLIENT_SECRET;
  delete process.env.OIDC_CLIENT_SECRET;
  // 版本可见列表接口指向 mock 网关，避免读到真实环境配置文件里的网关地址。
  _savedEnv.MOBILEWORK_UPDATE_AVAILABLE_VERSIONS_URL = process.env.MOBILEWORK_UPDATE_AVAILABLE_VERSIONS_URL;
  process.env.MOBILEWORK_UPDATE_AVAILABLE_VERSIONS_URL = VERSIONS_URL;

  _savedFetch = globalThis.fetch;
  _fetchCalls = [];
});

afterEach(async () => {
  globalThis.fetch = _savedFetch;
  for (const [k, v] of Object.entries(_savedEnv)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  store._resetConfigDir();
  _resetVaultKeyAdapter();
  if (_hadResourcesPath) setResourcesPath(_savedResourcesPath);
  else deleteResourcesPath();
  if (_tempDir) await rm(_tempDir, { recursive: true, force: true });
});

function mockFetch(handler) {
  globalThis.fetch = async (url, init) => {
    _fetchCalls.push({ url: String(url), init });
    return handler(url, init);
  };
}

// ---------------------------------------------------------------------------
// exchangeCodeForToken — ResponseResult unwrap
// ---------------------------------------------------------------------------

/**
 * @param {string} value
 * @returns {void}
 */
function setResourcesPath(value) {
  Object.defineProperty(process, "resourcesPath", { value, configurable: true, writable: true });
}

/** @returns {void} */
function deleteResourcesPath() {
  delete /** @type {{ resourcesPath?: string }} */ (process).resourcesPath;
}

describe("exchangeCodeForToken (yunxi)", () => {
  it("posts to the yunxi token endpoint and unwraps ResponseResult data", async () => {
    mockFetch(() =>
      makeJsonResponse({
        code: 200,
        message: "操作成功",
        data: {
          access_token: "yx-at",
          refresh_token: "yx-rt",
          token_type: "Bearer",
          expires_in: 3600,
          scope: "openid profile email phone",
        },
      }),
    );

    const result = await oidc.exchangeCodeForToken({
      code: "auth-code",
      codeVerifier: "verifier-xyz",
      redirectUri: "http://127.0.0.1:1456/callback",
    });

    assert.equal(result.ok, true);
    assert.equal(result.token.access_token, "yx-at");
    const call = _fetchCalls[0];
    assert.equal(call.url, `${GATEWAY_ORIGIN}${API_PREFIX}/mw/auth/oauth2/token`);
    const params = new URLSearchParams(call.init.body);
    assert.equal(params.get("grant_type"), "authorization_code");
    assert.equal(params.get("client_id"), TEST_CONFIG.OIDC_CLIENT_ID);
    assert.equal(params.get("code"), "auth-code");
    assert.equal(params.get("redirect_uri"), "http://127.0.0.1:1456/callback");
    assert.equal(params.get("code_verifier"), "verifier-xyz");
    assert.equal(params.get("client_secret"), null);
    // 本仓库特有：token 交换携带客户端版本头（main.mjs 注入，测试进程缺省 unknown）。
    assert.equal(headerValue(call.init.headers, "X-MW-Version"), "unknown");
  });

  it("includes client_secret when OIDC_CLIENT_SECRET is set", async () => {
    process.env.OIDC_CLIENT_SECRET = "secret-1";
    mockFetch(() =>
      makeJsonResponse({ code: 200, data: { access_token: "at", expires_in: 3600 } }),
    );

    await oidc.exchangeCodeForToken({
      code: "c",
      codeVerifier: "v",
      redirectUri: "http://127.0.0.1:1456/callback",
    });

    const params = new URLSearchParams(_fetchCalls[0].init.body);
    assert.equal(params.get("client_secret"), "secret-1");
  });

  it("surfaces message when code !== 200", async () => {
    mockFetch(() => makeJsonResponse({ code: 4001, message: "授权码已过期", data: null }));

    const result = await oidc.exchangeCodeForToken({
      code: "bad",
      codeVerifier: "v",
      redirectUri: "http://127.0.0.1:1456/callback",
    });

    assert.equal(result.ok, false);
    assert.equal(result.errorId, oidc.OIDC_ERROR_ID.tokenExchange);
    assert.match(result.error, /授权码已过期/);
  });
});

// ---------------------------------------------------------------------------
// finalizeOidcLogin — full yunxi flow (token + mw/info + encrypted identity)
// ---------------------------------------------------------------------------

/**
 * Simulate the server side of the encrypted-identity handshake: read the
 * client RSA public key from the POST body, RSA/ECB/PKCS1Padding-encrypt a
 * fresh AES-256 key with it, and AES-256-GCM-encrypt the user JSON as
 * base64(12-byte IV + ciphertext + 16-byte authTag).
 */
function makeEncryptedIdentityResponse(postBody, userJson) {
  const { publicKey } = JSON.parse(postBody);
  const keyObject = createPublicKey({ key: Buffer.from(publicKey, "base64"), format: "der", type: "spki" });
  const aesKey = randomBytes(32);
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", aesKey, iv);
  const ciphertext = Buffer.concat([cipher.update(JSON.stringify(userJson), "utf8"), cipher.final()]);
  const authTag = cipher.getAuthTag();
  return {
    code: 200,
    message: "处理成功",
    data: {
      data: Buffer.concat([iv, ciphertext, authTag]).toString("base64"),
      key: publicEncrypt({ key: keyObject, padding: cryptoConstants.RSA_PKCS1_PADDING }, aesKey).toString("base64"),
    },
  };
}

function stubYunxiAll({ encryptedIdentityOk = true } = {}) {
  const tokenUrl = `${GATEWAY_ORIGIN}${API_PREFIX}/mw/auth/oauth2/token`;
  const mwInfoUrl = `${GATEWAY_ORIGIN}${API_PREFIX}/gm/user/mw/info`;
  mockFetch((url, init) => {
    const u = String(url);
    if (u === tokenUrl) {
      return makeJsonResponse({
        code: 200,
        data: { access_token: "yx-at", refresh_token: "yx-rt", token_type: "Bearer", expires_in: 3600 },
      });
    }
    if (u === mwInfoUrl && init?.method === "POST") {
      if (!encryptedIdentityOk) return makeJsonResponse({ code: 500, message: "boom" }, 500);
      return makeJsonResponse(
        makeEncryptedIdentityResponse(init.body, {
          id: 10086,
          realName: "张三",
          oaAccount: "OA001",
          staffCode: "HW12345",
        }),
      );
    }
    if (u === mwInfoUrl) {
      return makeJsonResponse({
        code: 200,
        data: {
          id: 10086,
          realName: "张三",
          userName: "zhangsan",
          email: "188***@139.com",
          phoneNumber: "188***8888",
          orgName: "研发创新中心",
          roleNames: "一线客服,mobilework管理员",
        },
      });
    }
    if (u === VERSIONS_URL) {
      return makeVersionsResponse();
    }
    return makeJsonResponse({}, 404);
  });
}

describe("finalizeOidcLogin (yunxi)", () => {
  it("builds a full session: claims, admin role, reportIdentity, encrypted userInfo", async () => {
    stubYunxiAll({});

    const result = await oidc.finalizeOidcLogin({
      code: "auth-code",
      codeVerifier: "verifier-xyz",
      redirectUri: "http://127.0.0.1:1456/callback",
    });

    assert.equal(result.ok, true);
    const session = result.session;
    assert.equal(session.accessToken, "yx-at");
    // 浏览器 OIDC 登录记录本次使用的 client_id，供 /gm/oauth/code 回带。
    assert.equal(session.authClientId, TEST_CONFIG.OIDC_CLIENT_ID);
    assert.equal(session.claims.sub, "10086");
    assert.equal(session.claims.displayName, "张三");
    // 上报身份由 mw/info 的 id 派生（不调独立的 userInfo/user/current）。
    assert.deepEqual(session.reportIdentity, { userId: "10086", username: "张三", phone: "188***8888" });
    // 加密身份信息（业务系统单点用）挂在 session.userInfo，不落 session.json。
    assert.equal(session.userInfo.oaAccount, "OA001");
    assert.equal(session.userInfo.staffCode, "HW12345");
    // account 视角：roleNames 含「mobilework管理员」→ admin 透出。
    const account = oidc.oidcSessionToAccount(session);
    assert.equal(account.role, "admin");
    assert.equal(account.displayName, "张三");
  });

  it("maps non-admin roleNames to user", async () => {
    stubYunxiAll({});
    // 覆盖 mw/info 的 roleNames：无管理员角色。
    const tokenUrl = `${GATEWAY_ORIGIN}${API_PREFIX}/mw/auth/oauth2/token`;
    const mwInfoUrl = `${GATEWAY_ORIGIN}${API_PREFIX}/gm/user/mw/info`;
    mockFetch((url, init) => {
      const u = String(url);
      if (u === tokenUrl) {
        return makeJsonResponse({ code: 200, data: { access_token: "yx-at", expires_in: 3600 } });
      }
      if (u === mwInfoUrl && init?.method === "POST") {
        return makeJsonResponse(
          makeEncryptedIdentityResponse(init.body, { id: 10086, realName: "李四" }),
        );
      }
      if (u === mwInfoUrl) {
        return makeJsonResponse({
          code: 200,
          data: { id: 10086, realName: "李四", userName: "lisi", roleNames: "一线客服,二级运维人员" },
        });
      }
      if (u === VERSIONS_URL) {
        return makeVersionsResponse();
      }
      return makeJsonResponse({}, 404);
    });

    const result = await oidc.finalizeOidcLogin({
      code: "c",
      codeVerifier: "v",
      redirectUri: "http://127.0.0.1:1456/callback",
    });

    assert.equal(result.ok, true);
    assert.equal(oidc.oidcSessionToAccount(result.session).role, "user");
  });

  it("does not block login when the encrypted-identity call fails", async () => {
    stubYunxiAll({ encryptedIdentityOk: false });

    const result = await oidc.finalizeOidcLogin({
      code: "auth-code",
      codeVerifier: "verifier-xyz",
      redirectUri: "http://127.0.0.1:1456/callback",
    });

    assert.equal(result.ok, true);
    assert.equal(result.session.userInfo, undefined);
    assert.deepEqual(result.session.reportIdentity, { userId: "10086", username: "张三", phone: "188***8888" });
  });

  it("fails login when mw/info rejects the token", async () => {
    const tokenUrl = `${GATEWAY_ORIGIN}${API_PREFIX}/mw/auth/oauth2/token`;
    mockFetch((url) => {
      if (String(url) === tokenUrl) {
        return makeJsonResponse({ code: 200, data: { access_token: "yx-at", expires_in: 3600 } });
      }
      return makeJsonResponse({ code: 401, message: "未登录", data: null });
    });

    const result = await oidc.finalizeOidcLogin({
      code: "auth-code",
      codeVerifier: "verifier-xyz",
      redirectUri: "http://127.0.0.1:1456/callback",
    });

    assert.equal(result.ok, false);
    assert.equal(result.errorId, oidc.OIDC_ERROR_ID.userInfo);
    assert.equal(result.error, "未登录");
  });
});

// ---------------------------------------------------------------------------
// openOidcWebLogin — client_id 跟随登录方式（短信/SIM vs 浏览器 OIDC）
// ---------------------------------------------------------------------------

describe("openOidcWebLogin (yunxi)", () => {
  const SMS_CLIENT_ID = "858499690438881280";
  const webCodeUrl = `${GATEWAY_ORIGIN}${API_PREFIX}/gm/oauth/code`;

  /** 用最终登录收尾 + 落盘构造一份「已登录」会话；clientId 为空表示浏览器 OIDC 登录。 */
  async function persistSession(clientId) {
    stubYunxiAll({});
    const finalized = await oidc.finalizeWithAccessToken(
      { access_token: "yx-at", expires_in: 3600 },
      { clientId },
    );
    assert.equal(finalized.ok, true);
    await store.saveOidcSession(oidc.oidcSessionToAccount(finalized.session), finalized.session);
  }

  function mockWebCode() {
    mockFetch((url) =>
      String(url) === webCodeUrl
        ? makeJsonResponse({ code: 200, data: { code: "web-code", grant_type: "authorization_code" } })
        : makeJsonResponse({}, 404),
    );
  }

  it("短信/SIM 会话按登录 client_id 请求 /gm/oauth/code", async () => {
    await persistSession(SMS_CLIENT_ID);
    mockWebCode();

    const result = await oidc.openOidcWebLogin("yx-at");

    assert.equal(result.ok, true);
    assert.equal(result.code, "web-code");
    const call = _fetchCalls.find((item) => item.url === webCodeUrl);
    const payload = JSON.parse(call.init.body);
    assert.equal(payload.client_id, SMS_CLIENT_ID);
    assert.equal(payload.target, "WEB");
  });

  it("会话无 client_id 记录时回退 OIDC_CLIENT_ID", async () => {
    await persistSession("");
    mockWebCode();

    const result = await oidc.openOidcWebLogin("yx-at");

    assert.equal(result.ok, true);
    const call = _fetchCalls.find((item) => item.url === webCodeUrl);
    assert.equal(JSON.parse(call.init.body).client_id, TEST_CONFIG.OIDC_CLIENT_ID);
  });
});

// ---------------------------------------------------------------------------
// saveOidcSession → report-token.json extras
// ---------------------------------------------------------------------------

describe("saveOidcSession report-token extras (yunxi)", () => {
  it("writes token + userId/realName/oaAccount/staffCode to report-token.json", async () => {
    stubYunxiAll({});
    const result = await oidc.finalizeOidcLogin({
      code: "auth-code",
      codeVerifier: "verifier-xyz",
      redirectUri: "http://127.0.0.1:1456/callback",
    });
    assert.equal(result.ok, true);

    const account = oidc.oidcSessionToAccount(result.session);
    await store.saveOidcSession(account, result.session);

    const raw = await readFile(path.join(_tempDir, "report-token.json"), "utf8");
    const payload = JSON.parse(raw);
    // 原字段保持兼容（apps/server token-resolver 只读 token；auth 插件读
    // authSessionId/subject/accessTokenExpiresAt）。
    assert.equal(payload.token, "yx-at");
    assert.match(payload.authSessionId, /^[a-f0-9]{32}$/);
    assert.equal(payload.subject, "10086");
    // 连接器内核（apps/server/src/yunxi/session.ts）消费的业务身份。
    assert.equal(payload.userId, "10086");
    assert.equal(payload.realName, "张三");
    assert.equal(payload.oaAccount, "OA001");
    assert.equal(payload.staffCode, "HW12345");

    // 加密用户信息不进 session.json 的 account/oidc blob（以独立加密信封
    // skillIdentityEncrypted 随 session.json 落盘，只经 report-token.json 与
    // 引擎身份 env 透出）。
    const persisted = JSON.parse(await readFile(path.join(_tempDir, "session.json"), "utf8"));
    assert.equal(persisted.account.oaAccount, undefined);
    assert.equal("userInfo" in persisted, false);
    assert.notEqual(persisted.skillIdentityEncrypted, undefined);
    const session = await store.currentSession();
    assert.equal(session.oidc.userInfo, undefined);
    assert.equal("skillIdentityEncrypted" in session, false);
    assert.equal(session.oidc.accessToken, "yx-at");
  });
});

// ---------------------------------------------------------------------------
// endOidcSession — GET {base}/gm/user/logout?access_token=…
// ---------------------------------------------------------------------------

describe("endOidcSession (yunxi)", () => {
  it("calls the yunxi logout endpoint with GET + access_token query", async () => {
    mockFetch(() => makeJsonResponse({ code: 200, message: "操作成功", data: "登出成功" }));

    await oidc.endOidcSession("yx-at");

    assert.equal(_fetchCalls.length, 1);
    const call = _fetchCalls[0];
    const url = new URL(call.url);
    assert.equal(`${url.origin}${url.pathname}`, `${GATEWAY_ORIGIN}${API_PREFIX}/gm/user/logout`);
    assert.equal(url.searchParams.get("access_token"), "yx-at");
    assert.equal((call.init.method || "GET").toUpperCase(), "GET");
  });

  it("swallows network errors (best-effort)", async () => {
    mockFetch(() => Promise.reject(new Error("ECONNREFUSED")));
    await oidc.endOidcSession("yx-at");
  });
});

// ---------------------------------------------------------------------------
// token 校验走 /gm/client/ping 心跳（refresh 已废弃：invalid 即登出，unknown 从宽保留会话）
// ---------------------------------------------------------------------------

describe("token validation (yunxi)", () => {
  const MOCK_ACCOUNT = {
    id: store.accountId("10086"),
    username: "zhangsan",
    displayName: "张三",
    role: "admin",
    authType: "oidc",
  };

  function makeYunxiSession(overrides = {}) {
    return {
      type: "oidc",
      accessToken: "yx-at",
      refreshToken: "yx-rt",
      idToken: null,
      accessTokenExpiresAt: Date.now() + 3_600_000,
      claims: {
        sub: "10086",
        username: "张三",
        displayName: "张三",
        roleNames: "mobilework管理员",
      },
      updatedAt: Date.now(),
      ...overrides,
    };
  }

  it("keeps the session when the heartbeat returns code=200", async () => {
    await store.saveOidcSession(MOCK_ACCOUNT, makeYunxiSession());
    mockFetch(() => makeJsonResponse({ code: 200 }));

    await oidc.validateSessionOrLogout();

    const session = await store.currentSession();
    assert.ok(session.account, "session should survive a valid token");
  });

  it("logs out when the heartbeat says 未登录 (no refresh attempt — refresh is abolished)", async () => {
    await store.saveOidcSession(MOCK_ACCOUNT, makeYunxiSession());
    mockFetch(() => makeJsonResponse({ code: 401, message: "未登录或token已过期" }));

    await oidc.validateSessionOrLogout();

    const session = await store.currentSession();
    assert.equal(session.account, null);
  });

  it("keeps the session on network error (unknown, fail-open for transient failures)", async () => {
    await store.saveOidcSession(MOCK_ACCOUNT, makeYunxiSession());
    mockFetch(() => Promise.reject(new Error("ETIMEDOUT")));

    await oidc.validateSessionOrLogout();

    const session = await store.currentSession();
    assert.ok(session.account);
  });
});

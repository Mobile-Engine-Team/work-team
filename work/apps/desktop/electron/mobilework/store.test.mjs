// Unit tests for account and OIDC session persistence in store.mjs.
// Uses a temp config directory to isolate from the real ~/.mobilework/.

import { afterEach, beforeEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { chmod, mkdir, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {
  AUTO_MODEL_ID,
  AUTO_PROVIDER_ID,
  AUTO_TARGET_MODEL_ID,
  AUTO_TARGET_PROVIDER_ID,
  OFFICIAL_PROVIDERS_FILE,
  OFFICIAL_PROVIDERS_SCHEMA,
} from "@openwork/mobilework-paths/constants";
import { MOBILEWORK_MODEL_ERROR_DEFINITIONS } from "@openwork/types/model-errors";
import { mobileworkConfigPath } from "@openwork/mobilework-paths";

// Dynamic imports so we can set the config dir before store.mjs initialises.
// We pre-create the temp dir, set its path via _setConfigDir, and then import
// store so its module-level CONFIG_DIR is pinned to the temp location.

let _tempDir = "";

async function setupTempStore() {
  _tempDir = await mkdtemp(path.join(os.tmpdir(), "mobilework-store-test-"));
  // Dynamic import after setting config dir — store reads _configDir at call time
  // (now using let _configDir + accessor functions).
}

async function teardownTempStore() {
  if (_tempDir && existsSync(_tempDir)) {
    await rm(_tempDir, { recursive: true, force: true });
  }
}

// We import store statically then override its config dir with _setConfigDir.
import * as store from "./store.mjs";
import { officialModelsFixture } from './official-models-fixture.mjs';
/** @param {unknown[]} [data] Raw catalog responses include deliberately invalid entries. */
async function loadRemoteFixture(data = officialModelsFixture, isVip = false, redFlag = false) {
  // 投影走 beforeEach 设置的 tempDir providers 路径。此前这里把 providersPath 置
  // null「隔离」，实际让投影兜底到真实 ~/.mobilework/config/（dev 与安装版共用），
  // 每跑一次 store 测试就写穿一次真实配置，还会让随后首次目录刷新因文件被改动
  // 而触发一次不必要的引擎 reload（2026-09-11 实证）。
  const previousFetch = globalThis.fetch;
  try {
    globalThis.fetch = async () => Response.json({code: 0, data});
    store.setOfficialModelAuthResolver(async () => ({accessToken: 'test-token', isVip, redFlag}));
    return await store.refreshOfficialModels();
  } finally {
    globalThis.fetch = previousFetch;
  }
}
import {
  setVaultKeyAdapter,
  _resetVaultKeyAdapter,
  _setSafeStorageForTests,
  _resetSafeStorageForTests,
  _setUnwrapRetryDelaysForTests,
} from "./secret-vault.mjs";
import * as runtime from "../runtime.mjs";
import { startModelProxy, stopModelProxy } from "./model-proxy.mjs";

// Deterministic 16-byte DEK so OIDC encryption round-trips without a real
// OS keychain (mirrors secret-vault.test.mjs). sm-crypto still performs the
// real SM4-CBC + HMAC-SM3 transforms.
const FAKE_DEK = Buffer.from("0123456789abcdef0123456789abcdef", "hex");
const FAKE_CALL_ASSISTANT_PID_AES_KEY = "000102030405060708090a0b0c0d0e0f";

beforeEach(async () => {
  await setupTempStore();
  store._setConfigDir(_tempDir);
  await mkdir(path.join(_tempDir, "signed-out"), { recursive: true });
  runtime.setGlobalProvidersPath(path.join(_tempDir, "providers.jsonc"));
  setVaultKeyAdapter({ getDek: () => FAKE_DEK });
});

afterEach(async () => {
  store._resetConfigDir();
  runtime.setGlobalProvidersPath(null);
  store._resetLegacyOidcDecryptForTests();
  _resetVaultKeyAdapter();
  _resetSafeStorageForTests();
  _setUnwrapRetryDelaysForTests(undefined);
  await teardownTempStore();
});

describe("scoped Skill settings upgrade", () => {
  it("migrates retired auth choices through the store and respects subsequent user edits", async () => {
    const accountId = "0123456789ab";
    const directory = path.join(_tempDir, "data", accountId, "skills");
    await mkdir(directory, { recursive: true });
    await writeFile(path.join(directory, "auth-catalog.json"), JSON.stringify({
      schemaVersion: 1, accountId, skills: { "external-skill": { enabled: false } },
    }));
    assert.deepEqual(await store.readScoped(accountId, "skills/registry.json", {}, true), {
      "external-skill": { enabled: false },
    });
    await store.writeScoped(accountId, "skills/registry.json", { "external-skill": { enabled: true } });
    assert.deepEqual(await store.readScoped(accountId, "skills/registry.json", {}), {
      "external-skill": { enabled: true },
    });
    assert.equal(existsSync(path.join(directory, "auth-catalog.json")), false);
  });
});

describe("local accounts without demo seeds", () => {
  it("initializes an empty account list", async () => {
    assert.deepEqual(await store.listAccounts(), []);
    assert.deepEqual(JSON.parse(await readFile(path.join(_tempDir, "accounts.json"), "utf8")), {
      accounts: [],
    });
  });

  it("rejects a former demo credential on a fresh store", async () => {
    assert.deepEqual(await store.login("admin", "admin123"), {
      ok: false,
      error: "账号不存在",
    });
    assert.deepEqual(await store.listAccounts(), []);
  });

  it("registers only the requested account and allows subsequent login", async () => {
    const result = await store.register("custom-user", "custom-password", "Custom User");
    assert.equal(result.ok, true);
    assert.deepEqual(await store.listAccounts(), [result.account]);
    assert.deepEqual(await store.login("custom-user", "custom-password"), result);
  });

  it("preserves existing accounts and upgrades their plain-text password on login", async () => {
    const file = path.join(_tempDir, "accounts.json");
    await writeFile(file, JSON.stringify({
      accounts: [{ username: "existing", password: "existing-password", role: "user" }],
    }));
    const result = await store.login("existing", "existing-password");
    assert.equal(result.ok, true);
    assert.deepEqual(await store.listAccounts(), [result.account]);
    const data = JSON.parse(await readFile(file, "utf8"));
    assert.match(data.accounts[0].password, /^scrypt\$/);
  });

  it("returns no accounts for malformed persisted account data", async () => {
    const file = path.join(_tempDir, "accounts.json");
    for (const content of ["invalid json", JSON.stringify({ accounts: null })]) {
      await writeFile(file, content);
      assert.deepEqual(await store.listAccounts(), []);
    }
  });
});

const MOCK_ACCOUNT = {
  id: "479ae35402e1",
  username: "testuser",
  displayName: "Test User",
  role: "user",
  email: "test@example.com",
  authType: "oidc",
};

const MOCK_OIDC_SESSION = {
  type: "oidc",
  accessToken: "at-secret-123",
  refreshToken: "rt-secret-456",
  idToken: "id-secret-789",
  accessTokenExpiresAt: Date.now() + 3600_000,
  claims: {
    sub: "user-sub-001",
    username: "testuser",
    displayName: "Test User",
    email: "test@example.com",
  },
  updatedAt: Date.now(),
};

// ---------------------------------------------------------------------------
// saveOidcSession / currentSession round-trip
// ---------------------------------------------------------------------------

describe("saveOidcSession", () => {
  it("writes an encrypted OIDC session to session.json", async () => {
    await store.saveOidcSession(MOCK_ACCOUNT, MOCK_OIDC_SESSION);
    await chmod(path.join(_tempDir, "session.json"), 0o644);

    const session = await store.currentSession();
    assert.ok(session.account);
    assert.equal(session.account.username, "testuser");
    assert.equal(session.account.authType, "oidc");
    assert.equal(session.account.email, "test@example.com");

    assert.ok(session.oidc);
    assert.equal(session.oidc.type, "oidc");
    assert.equal(session.oidc.accessToken, "at-secret-123");
    assert.equal(session.oidc.refreshToken, "rt-secret-456");
    assert.equal(session.oidc.idToken, "id-secret-789");
    assert.ok(typeof session.oidc.accessTokenExpiresAt === "number");
    assert.ok(typeof session.oidc.updatedAt === "number");
    assert.equal(session.oidc.claims.sub, "user-sub-001");
    if (process.platform !== "win32") {
      assert.equal((await stat(path.join(_tempDir, "session.json"))).mode & 0o777, 0o600);
    }
  });

  it("fails closed when secure storage is unavailable", async () => {
    setVaultKeyAdapter({ getDek: () => null });

    await assert.rejects(
      store.saveOidcSession(MOCK_ACCOUNT, MOCK_OIDC_SESSION),
      /当前环境不支持安全保存登录态/,
    );

    assert.equal(existsSync(path.join(_tempDir, "session.json")), false);
  });

  // The vault's DEK file is wrapped by the OS keychain. These two tests drive
  // the real getDek() (no DEK adapter) with a safeStorage double so the login
  // boundary can be checked for the locked-keychain case a user can fix.
  describe("locked OS keychain", () => {
    const vaultKeyFile = () => path.join(_tempDir, "vault-key-sm4");

    function keychainDouble({ isUnlocked }) {
      const dek = FAKE_DEK.toString("base64");
      return {
        isAvailable: () => isUnlocked(),
        wrap: () => null,
        unwrap: () => (isUnlocked() ? dek : null),
        unwrapDetailed: () => ({
          plaintext: isUnlocked() ? dek : null,
          available: isUnlocked(),
          error: isUnlocked() ? null : "decryption failed",
          backend: "gnome_libsecret",
        }),
      };
    }

    beforeEach(async () => {
      _resetVaultKeyAdapter(); // exercise the real key-file path
      await writeFile(vaultKeyFile(), "mw1:sealed-by-the-keyring\n");
      _setUnwrapRetryDelaysForTests([]); // first failure spends the budget
    });

    it("rejects the login with vaultReason=keychain-locked, without touching the key file", async () => {
      _setSafeStorageForTests(keychainDouble({ isUnlocked: () => false }));

      await assert.rejects(
        store.saveOidcSession(MOCK_ACCOUNT, MOCK_OIDC_SESSION),
        { vaultReason: "keychain-locked" },
      );
      assert.equal(await readFile(vaultKeyFile(), "utf8"), "mw1:sealed-by-the-keyring\n");
      assert.equal(existsSync(path.join(_tempDir, "session.json")), false);
    });

    it("saves the login on retry once the keychain is unlocked — no restart required", async () => {
      let unlocked = false;
      _setSafeStorageForTests(keychainDouble({ isUnlocked: () => unlocked }));

      await assert.rejects(
        store.saveOidcSession(MOCK_ACCOUNT, MOCK_OIDC_SESSION),
        { vaultReason: "keychain-locked" },
      );

      unlocked = true;
      await store.saveOidcSession(MOCK_ACCOUNT, MOCK_OIDC_SESSION);

      const session = await store.currentSession();
      assert.equal(session.account.username, "testuser");
      assert.equal(session.oidc.accessToken, "at-secret-123");
    });
  });

  it("overwrites previous OIDC session on re-login", async () => {
    await store.saveOidcSession(MOCK_ACCOUNT, MOCK_OIDC_SESSION);

    const newAccount = { ...MOCK_ACCOUNT, username: "newuser" };
    const newSession = { ...MOCK_OIDC_SESSION, accessToken: "at-new" };
    await store.saveOidcSession(newAccount, newSession);

    const session = await store.currentSession();
    assert.equal(session.account.username, "newuser");
    assert.equal(session.oidc.accessToken, "at-new");
  });

  it("does not return a same-account snapshot superseded before its read starts", async () => {
    await store.saveOidcSession(MOCK_ACCOUNT, MOCK_OIDC_SESSION);
    const replacement = { ...MOCK_OIDC_SESSION, accessToken: "at-replacement" };

    const read = store.currentSession();
    const write = store.saveOidcSession(MOCK_ACCOUNT, replacement);
    const [session] = await Promise.all([read, write]);

    assert.equal(session.oidc.accessToken, "at-replacement");
  });
});

// ---------------------------------------------------------------------------
// saveOidcSession — decrypted userInfo → session.json envelope + identity env
// ---------------------------------------------------------------------------

describe("saveOidcSession with decrypted userInfo", () => {
  const IDENTITY_ACCOUNT = { ...MOCK_ACCOUNT, id: "7205db181158" };
  const USER_INFO = {
    id: 10086,
    realName: "张三",
    orgName: "广州分公司",
    digitalEmployeeDid: "did:example:123",
    did: "did:user:cached-only",
    phoneNumber: "13800000000",
    email: "zhangsan@example.com",
    roleNames: "mobilework管理员,普通用户",
    oaAccount: "zhangsan.oa",
    staffCode: "S10086",
  };

  // 与 demo-env.mjs 的 MOBILEWORK_SKILL_IDENTITY_ENV_KEYS 保持一致的测试镜像。
  const IDENTITY_ENV_KEYS = [
    "MOBILEWORK_DEPUTY_NUMBER",
    "MOBILEWORK_STAFF_CODE",
    "MOBILEWORK_LOGIN_EMAIL",
    "MOBILEWORK_PHONE_NUMBER",
    "MOBILEWORK_DIGITAL_EMPLOYEE_DID",
    "MOBILEWORK_AUTH_IDENTITY_GENERATION",
  ];

  let _savedEnv = {};
  beforeEach(() => {
    _savedEnv = Object.fromEntries(IDENTITY_ENV_KEYS.map((key) => [key, process.env[key]]));
  });
  afterEach(() => {
    for (const [key, value] of Object.entries(_savedEnv)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });

  function assertIdentityEnvCleared() {
    for (const key of IDENTITY_ENV_KEYS) {
      assert.equal(process.env[key], undefined, `${key} must be cleared`);
    }
  }

  function withUserInfo() {
    return {
      ...MOCK_OIDC_SESSION,
      claims: { ...MOCK_OIDC_SESSION.claims, sub: String(USER_INFO.id) },
      reportIdentity: { userId: String(USER_INFO.id), username: USER_INFO.realName },
      userInfo: USER_INFO,
    };
  }

  it("stores a login-bound minimal identity envelope in session.json and refreshes the identity env", async () => {
    await store.saveOidcSession(IDENTITY_ACCOUNT, withUserInfo());

    const envelope = await store.readSkillIdentityEnvelope();
    assert.equal(envelope.schemaVersion, 1);
    assert.match(envelope.authSessionId, /^[a-f0-9]{32}$/);
    assert.equal(envelope.accountId, IDENTITY_ACCOUNT.id);
    assert.equal(envelope.environment, "uat");
    assert.equal(typeof envelope.fetchedAt, "number");
    assert.match(envelope.userIdHash, /^sha256:[a-f0-9]{64}$/);
    assert.deepEqual(envelope.identity, {
      oaAccount: USER_INFO.oaAccount,
      staffCode: USER_INFO.staffCode,
      email: USER_INFO.email,
      phoneNumber: USER_INFO.phoneNumber,
      digitalEmployeeDid: USER_INFO.digitalEmployeeDid,
      did: USER_INFO.did,
    });
    assert.equal(envelope.identity.realName, undefined);
    assert.equal(envelope.identity.orgName, undefined);
    assert.equal(envelope.identity.roleNames, undefined);
    assert.equal(envelope.identity.callAssistantPid, undefined);

    // 身份值与代次标记写入主进程 process.env（引擎 spawn 时经 trusted 回填取用）。
    assert.equal(process.env.MOBILEWORK_DEPUTY_NUMBER, USER_INFO.oaAccount);
    assert.equal(process.env.MOBILEWORK_STAFF_CODE, USER_INFO.staffCode);
    assert.equal(process.env.MOBILEWORK_LOGIN_EMAIL, USER_INFO.email);
    assert.equal(process.env.MOBILEWORK_PHONE_NUMBER, USER_INFO.phoneNumber);
    assert.equal(process.env.MOBILEWORK_DIGITAL_EMPLOYEE_DID, USER_INFO.digitalEmployeeDid);
    // did 只进信封缓存，不注入技能 env、不叠到账号。
    assert.equal(process.env.MOBILEWORK_DID, undefined);
    assert.equal(process.env.MOBILEWORK_AUTH_IDENTITY_GENERATION, envelope.authSessionId);
  });

  it("preserves the phone variable but omits CallAssistant PID when its key is unavailable", async () => {
    await store.saveOidcSession(IDENTITY_ACCOUNT, withUserInfo());

    const envelope = await store.readSkillIdentityEnvelope();
    assert.equal(envelope.identity.phoneNumber, USER_INFO.phoneNumber);
    assert.equal(envelope.identity.callAssistantPid, undefined);
    assert.equal(process.env.MOBILEWORK_PHONE_NUMBER, USER_INFO.phoneNumber);
  });

  it("旧开关关闭且本地密钥存在时仍不生成或持久化 PID", async () => {
    const previous = process.env.MOBILEWORK_SKILL_CLOUD_CONFIG_ENABLED;
    const previousKey = process.env.MOBILEWORK_CALL_ASSISTANT_PID_AES_KEY_HEX;
    process.env.MOBILEWORK_SKILL_CLOUD_CONFIG_ENABLED = "0";
    process.env.MOBILEWORK_CALL_ASSISTANT_PID_AES_KEY_HEX = FAKE_CALL_ASSISTANT_PID_AES_KEY;
    try {
      await store.saveOidcSession(IDENTITY_ACCOUNT, withUserInfo());
      const envelope = await store.readSkillIdentityEnvelope();
      assert.ok(envelope.identity.phoneNumber);
      assert.equal(envelope.identity.callAssistantPid, undefined);
    } finally {
      if (previous === undefined) delete process.env.MOBILEWORK_SKILL_CLOUD_CONFIG_ENABLED;
      else process.env.MOBILEWORK_SKILL_CLOUD_CONFIG_ENABLED = previous;
      if (previousKey === undefined) delete process.env.MOBILEWORK_CALL_ASSISTANT_PID_AES_KEY_HEX;
      else process.env.MOBILEWORK_CALL_ASSISTANT_PID_AES_KEY_HEX = previousKey;
    }
  });

  it("stores a DID-only identity envelope when other business fields are absent", async () => {
    await store.saveOidcSession(IDENTITY_ACCOUNT, {
      ...withUserInfo(),
      userInfo: { id: USER_INFO.id, digitalEmployeeDid: USER_INFO.digitalEmployeeDid },
    });

    const envelope = await store.readSkillIdentityEnvelope();
    assert.deepEqual(envelope.identity, { digitalEmployeeDid: USER_INFO.digitalEmployeeDid });
    // 只有 DID、没有其他四个身份字段：DID 与标记写入，其他身份值为空。
    assert.match(process.env.MOBILEWORK_AUTH_IDENTITY_GENERATION, /^[a-f0-9]{32}$/);
    assert.equal(process.env.MOBILEWORK_DIGITAL_EMPLOYEE_DID, USER_INFO.digitalEmployeeDid);
    assert.equal(process.env.MOBILEWORK_DEPUTY_NUMBER, undefined);
  });

  it("overlays digitalEmployeeDid for the renderer without persisting it on the account", async () => {
    await store.saveOidcSession(IDENTITY_ACCOUNT, withUserInfo());

    const session = await store.currentSession();
    assert.equal(session.account.digitalEmployeeDid, undefined);
    assert.equal(session.account.did, undefined);
    const overlay = await store.accountWithSkillDigitalEmployeeDid(session.account);
    assert.equal(overlay.digitalEmployeeDid, USER_INFO.digitalEmployeeDid);
    assert.equal(overlay.did, undefined);
    assert.equal(session.account.digitalEmployeeDid, undefined);

    const otherAccount = await store.accountWithSkillDigitalEmployeeDid({
      ...IDENTITY_ACCOUNT,
      id: "other-account",
    });
    assert.equal(otherAccount.digitalEmployeeDid, undefined);
  });

  it("caches mw/info did in the envelope without env or account overlay", async () => {
    await store.saveOidcSession(IDENTITY_ACCOUNT, {
      ...withUserInfo(),
      userInfo: { id: USER_INFO.id, did: USER_INFO.did },
    });

    const envelope = await store.readSkillIdentityEnvelope();
    assert.deepEqual(envelope.identity, { did: USER_INFO.did });
    assert.equal(process.env.MOBILEWORK_DID, undefined);
    assert.equal(process.env.MOBILEWORK_DIGITAL_EMPLOYEE_DID, undefined);

    const session = await store.currentSession();
    assert.equal(session.account.did, undefined);
    const overlay = await store.accountWithSkillDigitalEmployeeDid(session.account);
    assert.equal(overlay.did, undefined);
  });

  it("keeps the userInfo OUT of session.json's account/oidc and out of current-account.json", async () => {
    await store.saveOidcSession(IDENTITY_ACCOUNT, withUserInfo());

    const raw = await readFile(path.join(_tempDir, "session.json"), "utf8");
    const sessionData = JSON.parse(raw);
    assert.equal("userInfo" in sessionData, false);
    assert.equal("skillIdentityEncrypted" in sessionData, true);
    // No business fields merged into the account.
    assert.equal(sessionData.account.oaAccount, undefined);
    assert.equal(sessionData.account.roleNames, undefined);
    assert.equal(sessionData.account.staffCode, undefined);
    assert.equal(sessionData.account.orgName, undefined);
    assert.equal(sessionData.account.digitalEmployeeDid, undefined);
    assert.equal(sessionData.account.did, undefined);
    assert.equal(sessionData.account.phoneNumber, undefined);
    // The account keeps its own email, not the userInfo one.
    assert.equal(sessionData.account.email, "test@example.com");
    // 信封以密文形态随 session.json 落盘，明文身份值不出现在磁盘上。
    assert.ok(!raw.includes(USER_INFO.oaAccount), "oaAccount must not be stored in plaintext");
    assert.ok(!raw.includes(USER_INFO.staffCode), "staffCode must not be stored in plaintext");
    assert.ok(!raw.includes(USER_INFO.email), "email must not be stored in plaintext");
    assert.ok(!raw.includes(USER_INFO.phoneNumber), "phoneNumber must not be stored in plaintext");
    assert.ok(!raw.includes(USER_INFO.did), "did must not be stored in plaintext");

    const snapshot = JSON.parse(await readFile(path.join(_tempDir, "current-account.json"), "utf8"));
    assert.equal(snapshot.account.oaAccount, undefined);
    assert.equal(snapshot.account.roleNames, undefined);
    assert.equal(snapshot.account.staffCode, undefined);
  });

  it("stores no envelope and clears the identity env when the session has no userInfo", async () => {
    await store.saveOidcSession(MOCK_ACCOUNT, MOCK_OIDC_SESSION);

    assert.equal(await store.readSkillIdentityEnvelope(), null);
    const sessionData = JSON.parse(await readFile(path.join(_tempDir, "session.json"), "utf8"));
    assert.equal("skillIdentityEncrypted" in sessionData, false);
    assertIdentityEnvCleared();
  });

  it("overwrites the envelope and identity env on re-login", async () => {
    await store.saveOidcSession(IDENTITY_ACCOUNT, withUserInfo());
    const nextUser = { ...USER_INFO, staffCode: "S20000" };
    await store.saveOidcSession(IDENTITY_ACCOUNT, { ...withUserInfo(), userInfo: nextUser });

    const envelope = await store.readSkillIdentityEnvelope();
    assert.equal(envelope.identity.staffCode, "S20000");
    assert.equal(process.env.MOBILEWORK_STAFF_CODE, "S20000");
  });

  it("keeps the active identity when replacement OIDC metadata is invalid", async () => {
    await store.saveOidcSession(IDENTITY_ACCOUNT, withUserInfo());
    const envelopeBefore = await store.readSkillIdentityEnvelope();
    const sessionBefore = await readFile(path.join(_tempDir, "session.json"), "utf8");
    const tokenFile = path.join(_tempDir, "report-token.json");
    const tokenBefore = await readFile(tokenFile, "utf8");

    await assert.rejects(
      store.saveOidcSession(IDENTITY_ACCOUNT, {
        ...withUserInfo(),
        accessToken: "invalid-replacement",
        accessTokenExpiresAt: 0,
      }),
      /OIDC identity metadata is invalid/,
    );

    assert.deepEqual(await store.readSkillIdentityEnvelope(), envelopeBefore);
    assert.equal(await readFile(path.join(_tempDir, "session.json"), "utf8"), sessionBefore);
    assert.equal(await readFile(tokenFile, "utf8"), tokenBefore);
    assert.equal(process.env.MOBILEWORK_STAFF_CODE, USER_INFO.staffCode);
  });

  it("does not write identity when plaintext and encrypted user ids differ", async () => {
    const session = withUserInfo();
    session.reportIdentity = { userId: "different-user", username: "Other" };
    await store.saveOidcSession(IDENTITY_ACCOUNT, session);

    assert.equal(await store.readSkillIdentityEnvelope(), null);
    assertIdentityEnvCleared();
  });

  it("clears an OIDC identity when a password session takes over", async () => {
    await store.saveOidcSession(IDENTITY_ACCOUNT, withUserInfo());
    assert.equal((await store.readSkillIdentityEnvelope())?.identity.staffCode, USER_INFO.staffCode);

    await store.saveSession({ ...IDENTITY_ACCOUNT, authType: "password" }, true);
    assert.equal(await store.readSkillIdentityEnvelope(), null);
    assertIdentityEnvCleared();
  });

  it("clears the envelope and identity env on logout", async () => {
    await store.saveOidcSession(IDENTITY_ACCOUNT, withUserInfo());
    assert.ok(await store.readSkillIdentityEnvelope());

    await store.logout();
    assert.equal(await store.readSkillIdentityEnvelope(), null);
    assertIdentityEnvCleared();
    const sessionData = JSON.parse(await readFile(path.join(_tempDir, "session.json"), "utf8"));
    assert.equal("skillIdentityEncrypted" in sessionData, false);
  });

  it("keeps userInfo out of the currentSession return value (main-side only)", async () => {
    await store.saveOidcSession(IDENTITY_ACCOUNT, withUserInfo());

    const session = await store.currentSession();
    assert.deepEqual(Object.keys(session).sort(), ["account", "oidc"]);
    // P0 regression: userInfo must be stripped before encryption so it is not
    // re-exposed to the renderer via auth:current (session.oidc.userInfo).
    assert.equal(session.oidc.userInfo, undefined);
    assert.equal("userInfo" in session.oidc, false);
    // 信封是 oidc blob 的平级字段，同样不进 currentSession 返回值。
    assert.equal("skillIdentityEncrypted" in session, false);
    // The rest of the session round-trips intact.
    assert.equal(session.oidc.accessToken, "at-secret-123");
  });

  it("rejects array userInfo (no envelope, not persisted)", async () => {
    await store.saveOidcSession(MOCK_ACCOUNT, { ...MOCK_OIDC_SESSION, userInfo: [] });

    assert.equal(await store.readSkillIdentityEnvelope(), null);
    assertIdentityEnvCleared();
    const session = await store.currentSession();
    assert.equal("userInfo" in session.oidc, false);
  });

  it("re-applies the persisted envelope to the identity env (boot funnel)", async () => {
    await store.saveOidcSession(IDENTITY_ACCOUNT, withUserInfo());
    const envelope = await store.readSkillIdentityEnvelope();
    // 模拟进程重启：env 从零开始，信封已在 session.json 里。
    for (const key of IDENTITY_ENV_KEYS) delete process.env[key];

    const applied = await store.applySkillIdentityEnv();
    assert.equal(applied, true);
    assert.equal(process.env.MOBILEWORK_DEPUTY_NUMBER, USER_INFO.oaAccount);
    assert.equal(process.env.MOBILEWORK_STAFF_CODE, USER_INFO.staffCode);
    assert.equal(process.env.MOBILEWORK_LOGIN_EMAIL, USER_INFO.email);
    assert.equal(process.env.MOBILEWORK_PHONE_NUMBER, USER_INFO.phoneNumber);
    assert.equal(process.env.MOBILEWORK_DIGITAL_EMPLOYEE_DID, USER_INFO.digitalEmployeeDid);
    assert.equal(process.env.MOBILEWORK_AUTH_IDENTITY_GENERATION, envelope.authSessionId);
  });

  it("不读取或迁移旧版明文技能身份信封", async () => {
    await store.saveOidcSession(IDENTITY_ACCOUNT, withUserInfo());
    const envelope = await store.readSkillIdentityEnvelope();
    const sessionPath = path.join(_tempDir, "session.json");
    const data = JSON.parse(await readFile(sessionPath, "utf8"));
    delete data.skillIdentityEncrypted;
    await writeFile(sessionPath, JSON.stringify(data));
    const legacyPath = path.join(_tempDir, "skill-userInfo.json");
    await writeFile(legacyPath, JSON.stringify(envelope));
    for (const key of IDENTITY_ENV_KEYS) delete process.env[key];
    await store.currentSession();
    assert.equal(await store.readSkillIdentityEnvelope(), null);
    assert.equal(await store.applySkillIdentityEnv(), false);
    assertIdentityEnvCleared();
    assert.equal(JSON.parse(await readFile(sessionPath, "utf8")).skillIdentityEncrypted, undefined);
    assert.deepEqual(JSON.parse(await readFile(legacyPath, "utf8")), envelope);
  });

  it("不同代次的旧版技能信封不能获得当前登录资格", async () => {
    await store.saveOidcSession(IDENTITY_ACCOUNT, withUserInfo());
    const stale = { ...(await store.readSkillIdentityEnvelope()), authSessionId: "b".repeat(32) };
    const sessionPath = path.join(_tempDir, "session.json");
    const data = JSON.parse(await readFile(sessionPath, "utf8"));
    delete data.skillIdentityEncrypted;
    await writeFile(sessionPath, JSON.stringify(data));
    await writeFile(path.join(_tempDir, "skill-userInfo.json"), JSON.stringify(stale));
    await store.currentSession();
    assert.equal(await store.readSkillIdentityEnvelope(), null);
    assert.equal(await store.applySkillIdentityEnv(), false);
  });
});

// ---------------------------------------------------------------------------
// saveOidcSession encrypted at rest (SM4 vault)
// ---------------------------------------------------------------------------

describe("saveOidcSession encrypted at rest", () => {
  it("encrypts OIDC tokens so they do not appear verbatim on disk", async () => {
    await store.saveOidcSession(MOCK_ACCOUNT, MOCK_OIDC_SESSION);

    const sessionPath = path.join(_tempDir, "session.json");
    const raw = await readFile(sessionPath, "utf8");

    assert.ok(!raw.includes("at-secret-123"), "accessToken must not be stored in plaintext");
    assert.ok(!raw.includes("rt-secret-456"), "refreshToken must not be stored in plaintext");
    assert.ok(!raw.includes("id-secret-789"), "idToken must not be stored in plaintext");

    const data = JSON.parse(raw);
    assert.ok(data.oidcEncrypted, "expected encrypted OIDC session");
    assert.ok(
      typeof data.oidcEncrypted === "string" && data.oidcEncrypted.startsWith("mw-sm4:"),
      "oidcEncrypted uses the SM4 vault marker",
    );
    assert.ok(!data.oidc, "legacy plaintext oidc field should not be present");
    assert.ok(data.account);
    assert.equal(data.account.username, "testuser");
  });

  it("round-trips an encrypted OIDC session through currentSession", async () => {
    await store.saveOidcSession(MOCK_ACCOUNT, MOCK_OIDC_SESSION);

    const session = await store.currentSession();
    assert.ok(session.account);
    assert.equal(session.account.username, "testuser");
    assert.ok(session.oidc);
    assert.equal(session.oidc.accessToken, "at-secret-123");
    assert.equal(session.oidc.refreshToken, "rt-secret-456");
    assert.equal(session.oidc.idToken, "id-secret-789");
    assert.equal(session.oidc.type, "oidc");
    assert.equal(session.oidc.claims.sub, "user-sub-001");
  });
});

// ---------------------------------------------------------------------------
// currentSession compatibility with password sessions
// ---------------------------------------------------------------------------

describe("currentSession (OIDC compatibility)", () => {
  it("returns oidc: null for password-only sessions", async () => {
    // Simulate a password-login session (no oidc field).
    const pwAccount = {
      id: "abc123",
      username: "pwuser",
      displayName: "PW User",
      role: "admin",
    };
    await store.saveSession(pwAccount, true);

    const session = await store.currentSession();
    assert.ok(session.account);
    assert.equal(session.account.username, "pwuser");
    assert.equal(session.account.role, "admin");
    assert.equal(session.oidc, null);
  });

  it("returns { account: null } when no session exists", async () => {
    const session = await store.currentSession();
    assert.equal(session.account, null);
  });

  it("handles empty session.json gracefully", async () => {
    await store.saveSession(null, false); // writes {}
    const session = await store.currentSession();
    assert.equal(session.account, null);
  });

  it("retains account when both password and OIDC fields exist", async () => {
    await store.saveOidcSession(MOCK_ACCOUNT, MOCK_OIDC_SESSION);
    const session = await store.currentSession();
    assert.ok(session.account);
    assert.ok(session.oidc);
    assert.equal(session.account.username, "testuser");
    assert.equal(session.oidc.type, "oidc");
  });

  it("不恢复旧版明文 OIDC 会话", async () => {
    const file = path.join(_tempDir, "session.json");
    await writeFile(file, JSON.stringify({ account: MOCK_ACCOUNT, oidc: MOCK_OIDC_SESSION, savedAt: Date.now() }));
    const session = await store.currentSession();
    assert.equal(session.account, null);
    assert.equal(store.identitySnapshot().identity, null);
    assert.deepEqual(JSON.parse(await readFile(file, "utf8")), {});
  });

  it("即使保险箱可用也不为旧版会话补造本版执行身份", async () => {
    const file = path.join(_tempDir, "session.json");
    await writeFile(file, JSON.stringify({ account: MOCK_ACCOUNT, oidc: MOCK_OIDC_SESSION, savedAt: Date.now() }));
    await store.currentSession();
    assert.throws(() => store.captureExecutionIdentity(), /登录状态已变化/);
    assert.deepEqual(JSON.parse(await readFile(file, "utf8")), {});
    assert.equal(existsSync(path.join(_tempDir, "report-token.json")), false);
  });

  it("keeps the persisted session when the vault key is only transiently unreadable", async () => {
    const sessionPath = path.join(_tempDir, "session.json");
    // A `mw1:` vault key that safeStorage cannot read YET (OSCrypt / keychain
    // still locked right after an installer restart) plus an SM4 session blob
    // that needs exactly that key.
    await writeFile(path.join(_tempDir, "vault-key-sm4"), "mw1:locked-at-boot\n");
    await writeFile(
      sessionPath,
      JSON.stringify(
        { account: MOCK_ACCOUNT, oidcEncrypted: "mw-sm4:unreadable-for-now", savedAt: Date.now() },
        null,
        2,
      ),
    );
    _resetVaultKeyAdapter(); // exercise the real getDek() path
    _setUnwrapRetryDelaysForTests([0, 0]); // retryable: one read does not spend the budget
    _setSafeStorageForTests({ isAvailable: () => true, wrap: () => null, unwrap: () => null });

    const session = await store.currentSession();
    assert.equal(session.account, null, "no tokens can be produced for this read");
    const data = JSON.parse(await readFile(sessionPath, "utf8"));
    assert.equal(data.account.id, MOCK_ACCOUNT.id, "session.json survives a transient vault failure");
    assert.equal(data.oidcEncrypted, "mw-sm4:unreadable-for-now");
  });

  it("fails closed when the encrypted blob cannot be decrypted", async () => {
    const sessionPath = path.join(_tempDir, "session.json");
    const reportTokenPath = path.join(_tempDir, "report-token.json");
    const currentAccountPath = path.join(_tempDir, "current-account.json");
    const userInfoPath = path.join(_tempDir, "skill-userInfo.json");
    await writeFile(
      sessionPath,
      JSON.stringify(
        { account: MOCK_ACCOUNT, oidcEncrypted: "invalid:ciphertext", savedAt: Date.now() },
        null,
        2,
      ),
    );
    await writeFile(reportTokenPath, JSON.stringify({ token: "stale-token" }));
    await writeFile(currentAccountPath, JSON.stringify({ account: MOCK_ACCOUNT }));
    await writeFile(userInfoPath, JSON.stringify({ identity: { staffCode: "stale" } }));

    const session = await store.currentSession();
    assert.equal(session.account, null);

    const raw = await readFile(sessionPath, "utf8");
    assert.deepEqual(JSON.parse(raw), {});
    assert.equal(existsSync(reportTokenPath), false);
    assert.equal(existsSync(userInfoPath), false);
    assert.deepEqual(JSON.parse(await readFile(currentAccountPath, "utf8")), {});
  });

  it("fail-closed wipe and logout both fire the afterSessionCleared hook", async () => {
    const sessionPath = path.join(_tempDir, "session.json");
    let calls = 0;
    store.setAfterSessionCleared(() => {
      calls += 1;
    });
    try {
      await writeFile(
        sessionPath,
        JSON.stringify(
          { account: MOCK_ACCOUNT, oidcEncrypted: "invalid:ciphertext", savedAt: Date.now() },
          null,
          2,
        ),
      );
      const session = await store.currentSession();
      assert.equal(session.account, null);
      // The hook is fire-and-forget (microtask-deferred) so listeners never
      // block the clear path; flush before asserting.
      await new Promise((resolve) => setTimeout(resolve, 0));
      assert.equal(calls, 1, "fail-closed wipe notifies session-cleared listeners");

      await store.logout();
      await new Promise((resolve) => setTimeout(resolve, 0));
      assert.equal(calls, 2, "logout notifies session-cleared listeners");
    } finally {
      store.setAfterSessionCleared(null);
    }
  });

  it("旧版密文缺少本版登录提交元数据时拒绝恢复", async () => {
    const file = path.join(_tempDir, "session.json");
    store._setLegacyOidcDecryptForTests(() => JSON.stringify(MOCK_OIDC_SESSION));
    await writeFile(file, JSON.stringify({ account: MOCK_ACCOUNT, oidcEncrypted: "mw1:legacy-blob", savedAt: Date.now() }));
    assert.equal((await store.currentSession()).account, null);
    assert.equal(store.identitySnapshot().identity, null);
    assert.deepEqual(JSON.parse(await readFile(file, "utf8")), {});
  });

  it("fails closed when a legacy mw1: blob cannot be decrypted", async () => {
    const sessionPath = path.join(_tempDir, "session.json");
    // Legacy decryptor returns null (e.g. keychain reset / copied profile).
    store._setLegacyOidcDecryptForTests(() => null);
    await writeFile(
      sessionPath,
      JSON.stringify(
        { account: MOCK_ACCOUNT, oidcEncrypted: "mw1:unreadable", savedAt: Date.now() },
        null,
        2,
      ),
    );

    const session = await store.currentSession();
    assert.equal(session.account, null);

    const raw = await readFile(sessionPath, "utf8");
    assert.deepEqual(JSON.parse(raw), {}, "undecryptable mw1: blob wipes the session file");
  });
});

// ---------------------------------------------------------------------------
// logout clearing behavior
// ---------------------------------------------------------------------------

describe("logout", () => {
  it("clears the entire session file (both account and oidc)", async () => {
    await store.saveOidcSession(MOCK_ACCOUNT, MOCK_OIDC_SESSION);
    await store.logout();

    const session = await store.currentSession();
    assert.equal(session.account, null);
  });

  it("leaves no OIDC data after logout", async () => {
    await store.saveOidcSession(MOCK_ACCOUNT, MOCK_OIDC_SESSION);
    await store.logout();

    const sessionPath = path.join(_tempDir, "session.json");
    if (existsSync(sessionPath)) {
      const raw = await readFile(sessionPath, "utf8");
      const data = JSON.parse(raw);
      assert.ok(!data.account);
      assert.ok(!data.oidc);
      assert.ok(!data.oidcEncrypted);
    }
  });
});

// ---------------------------------------------------------------------------
// current-account.json snapshot — tracks the active account for server-side
// reporting identity independent of "remember me" (P0-3 regression coverage).
// ---------------------------------------------------------------------------

describe("current-account snapshot (reporting identity, remember=false)", () => {
  const PW_ACCOUNT = {
    id: "abc123",
    username: "pwuser",
    displayName: "PW User",
    role: "admin",
  };

  function readCurrentAccountFile() {
    return path.join(_tempDir, "current-account.json");
  }

  it("writes the account snapshot even when remember=false", async () => {
    await store.saveSession(PW_ACCOUNT, false);

    // session.json must stay empty (no auto-login on next launch)...
    const session = await store.currentSession();
    assert.equal(session.account, null);

    // ...but the reporting-identity snapshot must still reflect the account.
    const raw = await readFile(readCurrentAccountFile(), "utf8");
    const data = JSON.parse(raw);
    assert.ok(data.account);
    assert.equal(data.account.username, "pwuser");
  });

  it("writes the account snapshot when remember=true", async () => {
    await store.saveSession(PW_ACCOUNT, true);

    const raw = await readFile(readCurrentAccountFile(), "utf8");
    const data = JSON.parse(raw);
    assert.equal(data.account.username, "pwuser");
  });

  it("updates the snapshot to the new account when switching accounts", async () => {
    await store.saveSession(PW_ACCOUNT, false);
    const otherAccount = { ...PW_ACCOUNT, id: "def456", username: "otheruser" };
    await store.saveSession(otherAccount, false);

    const raw = await readFile(readCurrentAccountFile(), "utf8");
    const data = JSON.parse(raw);
    assert.equal(data.account.username, "otheruser");
  });

  it("clears the snapshot on logout", async () => {
    await store.saveSession(PW_ACCOUNT, false);
    await store.logout();

    const raw = await readFile(readCurrentAccountFile(), "utf8");
    const data = JSON.parse(raw);
    assert.ok(!data.account);
  });

  it("writes the snapshot for OIDC logins too", async () => {
    await store.saveOidcSession(MOCK_ACCOUNT, MOCK_OIDC_SESSION);

    const raw = await readFile(readCurrentAccountFile(), "utf8");
    const data = JSON.parse(raw);
    assert.equal(data.account.username, "testuser");
    assert.match(data.authSessionId, /^[a-f0-9]{32}$/);
    const reportToken = JSON.parse(
      await readFile(path.join(_tempDir, "report-token.json"), "utf8"),
    );
    assert.equal(reportToken.authSessionId, data.authSessionId);
    assert.equal(reportToken.subject, MOCK_OIDC_SESSION.claims.sub);
    assert.equal(reportToken.accessTokenExpiresAt, MOCK_OIDC_SESSION.accessTokenExpiresAt);
  });

  it("keeps authSessionId stable across reads and rotates it on re-login", async () => {
    await store.saveOidcSession(MOCK_ACCOUNT, MOCK_OIDC_SESSION);
    const first = JSON.parse(await readFile(readCurrentAccountFile(), "utf8"));

    await store.currentSession();
    const afterRead = JSON.parse(await readFile(readCurrentAccountFile(), "utf8"));
    assert.equal(afterRead.authSessionId, first.authSessionId);
    const readToken = JSON.parse(
      await readFile(path.join(_tempDir, "report-token.json"), "utf8"),
    );
    assert.equal(readToken.authSessionId, first.authSessionId);

    await store.saveOidcSession(MOCK_ACCOUNT, { ...MOCK_OIDC_SESSION, accessToken: "at-relogin" });
    const afterLogin = JSON.parse(await readFile(readCurrentAccountFile(), "utf8"));
    assert.notEqual(afterLogin.authSessionId, first.authSessionId);
    const afterLoginToken = JSON.parse(
      await readFile(path.join(_tempDir, "report-token.json"), "utf8"),
    );
    assert.equal(afterLoginToken.authSessionId, afterLogin.authSessionId);
  });

  it("报告文件缺少身份元数据时拒绝恢复，不自动修补", async () => {
    await store.saveOidcSession(MOCK_ACCOUNT, { ...MOCK_OIDC_SESSION, accessToken: "protected..iv.ciphertext.tag" });
    const current = JSON.parse(await readFile(readCurrentAccountFile(), "utf8"));
    const file = path.join(_tempDir, "report-token.json");
    await writeFile(file, JSON.stringify({ token: "protected..iv.ciphertext.tag", authSessionId: current.authSessionId, savedAt: Date.now() }));
    assert.equal((await store.currentSession()).account, null);
    assert.equal(store.identitySnapshot().identity, null);
    assert.equal(existsSync(file), false);
    assert.deepEqual(JSON.parse(await readFile(readCurrentAccountFile(), "utf8")), {});
  });

  it("报告文件缺失时撤销当前身份，不重建 token", async () => {
    await store.saveOidcSession(MOCK_ACCOUNT, MOCK_OIDC_SESSION);
    const file = path.join(_tempDir, "report-token.json");
    await rm(file);
    assert.equal((await store.currentSession()).account, null);
    assert.equal(existsSync(file), false);
    assert.deepEqual(JSON.parse(await readFile(readCurrentAccountFile(), "utf8")), {});
  });

  it("报告凭据或代次不一致时拒绝恢复并清除残留", async () => {
    for (const field of ["token", "authSessionId"]) {
      await store.saveOidcSession(MOCK_ACCOUNT, MOCK_OIDC_SESSION);
      const file = path.join(_tempDir, "report-token.json");
      const data = JSON.parse(await readFile(file, "utf8"));
      data[field] = "different";
      await writeFile(file, JSON.stringify(data));
      assert.equal((await store.currentSession()).account, null);
      assert.equal(store.identitySnapshot().identity, null);
      assert.equal(existsSync(file), false);
      assert.deepEqual(JSON.parse(await readFile(readCurrentAccountFile(), "utf8")), {});
    }
  });

  it("不为缺少登录代次的旧身份文件分配新代次", async () => {
    await store.saveOidcSession(MOCK_ACCOUNT, MOCK_OIDC_SESSION);
    await writeFile(readCurrentAccountFile(), JSON.stringify({ account: MOCK_ACCOUNT, savedAt: Date.now() }));
    const reportPath = path.join(_tempDir, "report-token.json");
    await writeFile(reportPath, JSON.stringify({ token: MOCK_OIDC_SESSION.accessToken, savedAt: Date.now() }));
    assert.equal((await store.currentSession()).account, null);
    assert.equal(store.identitySnapshot().identity, null);
    assert.deepEqual(JSON.parse(await readFile(readCurrentAccountFile(), "utf8")), {});
    assert.equal(existsSync(reportPath), false);
  });

  it("refuses to capture an OIDC identity after a password account takes over", async () => {
    await store.saveOidcSession(MOCK_ACCOUNT, MOCK_OIDC_SESSION);
    assert.ok(await store.captureOidcIdentity(MOCK_ACCOUNT.id));
    await store.saveSession(PW_ACCOUNT, true);

    assert.equal(await store.captureOidcIdentity(MOCK_ACCOUNT.id), null);
    assert.equal(existsSync(path.join(_tempDir, "report-token.json")), false);
    const current = JSON.parse(await readFile(readCurrentAccountFile(), "utf8"));
    assert.equal(current.account.id, PW_ACCOUNT.id);
    assert.equal(current.authSessionId, store.captureExecutionIdentity().authSessionId);
    assert.match(current.authSessionId, /^[a-f0-9]{32}$/);
  });

  it("does not let a stale automatic logout clear a newer login", async () => {
    await store.saveOidcSession(MOCK_ACCOUNT, MOCK_OIDC_SESSION);
    const staleGeneration = store.currentIdentityGeneration();
    await store.saveSession(PW_ACCOUNT, true);

    assert.equal(await store.logoutIfIdentityGeneration(staleGeneration), false);
    const session = await store.currentSession();
    assert.equal(session.account.id, PW_ACCOUNT.id);
  });
});

// ---------------------------------------------------------------------------
// OIDC session storage is expiry-agnostic: token validity is decided solely by
// the IdP probe (ensureValidOidcSession), never by a local timestamp check.
// ---------------------------------------------------------------------------

describe("OIDC session expiry", () => {
  it("persists and returns a past-expiry session untouched (no local short-circuit)", async () => {
    const expiredSession = {
      ...MOCK_OIDC_SESSION,
      accessTokenExpiresAt: Date.now() - 1000, // expired 1s ago
    };
    await store.saveOidcSession(MOCK_ACCOUNT, expiredSession);

    // 本地 accessTokenExpiresAt 不再是判定源：存储层原样返回过期会话，
    // 是否登出由 ensureValidOidcSession 的 /gm/client/ping 探活结论决定。
    const session = await store.currentSession();
    assert.ok(session.oidc);
    assert.ok(session.oidc.accessTokenExpiresAt < Date.now());
    assert.equal(session.account?.id, MOCK_ACCOUNT.id);

    // 登出仍能正常清理该会话。
    await store.logout();
    const cleared = await store.currentSession();
    assert.equal(cleared.account, null);
  });
});

// ---------------------------------------------------------------------------
// Account isolation (OIDC users are NOT written to accounts.json)
// ---------------------------------------------------------------------------

describe("OIDC user isolation", () => {
  it("does not write OIDC accounts to accounts.json", async () => {
    // Save an OIDC session
    await store.saveOidcSession(MOCK_ACCOUNT, MOCK_OIDC_SESSION);

    // accounts.json should NOT contain the OIDC user
    const accountsPath = path.join(_tempDir, "accounts.json");
    if (existsSync(accountsPath)) {
      const raw = await readFile(accountsPath, "utf8");
      const data = JSON.parse(raw);
      const found = (data.accounts || []).some(
        (a) => a.username === "testuser",
      );
      assert.equal(found, false, "OIDC user must not appear in accounts.json");
    }
    // If accounts.json doesn't exist at all, that's also fine — no OIDC account
    // should have been created there.
  });
});

// ---------------------------------------------------------------------------
// report-token.json — shared plaintext token for server-side reporting
// ---------------------------------------------------------------------------

describe("report-token file", () => {
  function tokenPath(dir = _tempDir) {
    return path.join(dir, "report-token.json");
  }

  it("saveReportToken round-trip writes token with 0600 permissions", async () => {
    await store.saveReportToken("at-secret-123");

    const filePath = tokenPath();
    assert.equal(existsSync(filePath), true);
    const raw = await readFile(filePath, "utf8");
    const data = JSON.parse(raw);
    assert.equal(data.token, "at-secret-123");
    assert.ok(typeof data.savedAt === "number");

    if (process.platform !== "win32") {
      const info = await stat(filePath);
      assert.equal(info.mode & 0o777, 0o600, "report-token.json must be 0600");
    }
  });

  it("saveReportToken performs an atomic write (no leftover .tmp file)", async () => {
    await store.saveReportToken("at-secret-123");

    assert.equal(existsSync(`${tokenPath()}.tmp`), false, "tmp file must be renamed away");
  });

  it("saveReportToken atomically replaces an existing token", async () => {
    await store.saveReportToken("at-user-a");
    await store.saveReportToken("at-user-b");

    const raw = await readFile(tokenPath(), "utf8");
    assert.equal(JSON.parse(raw).token, "at-user-b");
    assert.equal(existsSync(`${tokenPath()}.tmp`), false);
  });

  it("rejects explicitly supplied partial or invalid identity metadata", async () => {
    await assert.rejects(
      store.saveReportToken("at-secret-123", {
        subject: "",
        accessTokenExpiresAt: Date.now() + 60_000,
      }),
      /identity metadata must be complete/,
    );
    await assert.rejects(
      store.saveReportToken("at-secret-123", {
        subject: MOCK_OIDC_SESSION.claims.sub,
        accessTokenExpiresAt: Number.NaN,
      }),
      /identity metadata must be complete/,
    );
    assert.equal(existsSync(tokenPath()), false);
  });

  it("saveReportToken removes its temporary file when rename fails", async () => {
    const filePath = tokenPath();
    await mkdir(filePath);

    await assert.rejects(store.saveReportToken("at-secret-123"));
    assert.equal(existsSync(`${filePath}.tmp`), false, "failed writes must not leave a tmp file");
  });

  it("saveOidcSession persists the access token to report-token.json", async () => {
    await store.saveOidcSession(MOCK_ACCOUNT, MOCK_OIDC_SESSION);

    const filePath = tokenPath();
    assert.equal(existsSync(filePath), true);
    const raw = await readFile(filePath, "utf8");
    const data = JSON.parse(raw);
    assert.equal(data.token, "at-secret-123");
    assert.equal(data.subject, MOCK_OIDC_SESSION.claims.sub);
    assert.equal(data.accessTokenExpiresAt, MOCK_OIDC_SESSION.accessTokenExpiresAt);
    const current = JSON.parse(
      await readFile(path.join(_tempDir, "current-account.json"), "utf8"),
    );
    assert.equal(data.authSessionId, current.authSessionId);
  });

  it("persists a compact JWE unchanged with its trusted identity metadata", async () => {
    const opaqueToken = "protected..iv.ciphertext.tag";
    const oidcSession = { ...MOCK_OIDC_SESSION, accessToken: opaqueToken };

    await store.saveOidcSession(MOCK_ACCOUNT, oidcSession);

    const data = JSON.parse(await readFile(tokenPath(), "utf8"));
    assert.equal(data.token, opaqueToken);
    assert.equal(data.subject, oidcSession.claims.sub);
    assert.equal(data.accessTokenExpiresAt, oidcSession.accessTokenExpiresAt);
  });

  it("rejects an OIDC login whose account, subject, or expiry metadata is invalid", async () => {
    await assert.rejects(
      store.saveOidcSession(MOCK_ACCOUNT, {
        ...MOCK_OIDC_SESSION,
        claims: { ...MOCK_OIDC_SESSION.claims, sub: "another-subject" },
      }),
      /OIDC identity metadata is invalid/,
    );
    await assert.rejects(
      store.saveOidcSession(MOCK_ACCOUNT, {
        ...MOCK_OIDC_SESSION,
        accessTokenExpiresAt: 0,
      }),
      /OIDC identity metadata is invalid/,
    );
    assert.equal(existsSync(tokenPath()), false);
  });

  it("does not retain the previous user's token when a new token cannot be saved", async () => {
    await store.saveOidcSession(MOCK_ACCOUNT, MOCK_OIDC_SESSION);
    await mkdir(`${tokenPath()}.tmp`);

    const nextAccount = {
      ...MOCK_ACCOUNT,
      id: store.accountId("user-sub-002"),
      username: "nextuser",
      displayName: "Next User",
    };
    const nextSession = {
      ...MOCK_OIDC_SESSION,
      accessToken: "at-next-user",
      claims: { ...MOCK_OIDC_SESSION.claims, sub: "user-sub-002", username: "nextuser" },
    };

    await assert.rejects(store.saveOidcSession(nextAccount, nextSession));
    assert.equal(existsSync(tokenPath()), false, "the previous token must be removed first");

    const raw = await readFile(path.join(_tempDir, "current-account.json"), "utf8");
    assert.deepEqual(JSON.parse(raw), {}, "a failed identity transition cannot publish a partial account");
    const session = await store.currentSession();
    assert.equal(session.account, null);
  });

  it("removes an OIDC report token before publishing a password session", async () => {
    await store.saveOidcSession(MOCK_ACCOUNT, MOCK_OIDC_SESSION);
    await store.saveSession(
      { id: "password-user", username: "pwuser", displayName: "PW User", role: "user" },
      false,
    );

    assert.equal(existsSync(tokenPath()), false);
    const raw = await readFile(path.join(_tempDir, "current-account.json"), "utf8");
    assert.equal(JSON.parse(raw).account.username, "pwuser");
  });

  it("saveOidcSession merges reportIdentity into current-account.json", async () => {
    const sessionWithReport = {
      ...MOCK_OIDC_SESSION,
      reportIdentity: {
        userId: "c77019aa-f733-445f-a660-1b3daa4232f1",
        username: "刘惠民",
        phone: "13800005678",
      },
    };
    await store.saveOidcSession(MOCK_ACCOUNT, sessionWithReport);

    // current-account.json must carry the CMCC business identity
    const raw = await readFile(path.join(_tempDir, "current-account.json"), "utf8");
    const data = JSON.parse(raw);
    assert.equal(data.account.reportUserId, "c77019aa-f733-445f-a660-1b3daa4232f1");
    assert.equal(data.account.reportUserName, "刘惠民");
    assert.equal(data.account.reportPhone, "13800005678");
    // original account fields preserved
    assert.equal(data.account.username, "testuser");
    assert.equal(data.account.authType, "oidc");

    // session.json must also carry the merged account (so refresh round-trips)
    const sessionRaw = await readFile(path.join(_tempDir, "session.json"), "utf8");
    const sessionData = JSON.parse(sessionRaw);
    assert.equal(sessionData.account.reportUserId, "c77019aa-f733-445f-a660-1b3daa4232f1");
    assert.equal(sessionData.account.reportUserName, "刘惠民");
    assert.equal(sessionData.account.reportPhone, "13800005678");
  });

  it("saveOidcSession merges reportIdentity without phone (field omitted)", async () => {
    const sessionWithReport = {
      ...MOCK_OIDC_SESSION,
      reportIdentity: {
        userId: "c77019aa-f733-445f-a660-1b3daa4232f1",
        username: "刘惠民",
        phone: "",
      },
    };
    await store.saveOidcSession(MOCK_ACCOUNT, sessionWithReport);

    const raw = await readFile(path.join(_tempDir, "current-account.json"), "utf8");
    const data = JSON.parse(raw);
    assert.equal(data.account.reportUserId, "c77019aa-f733-445f-a660-1b3daa4232f1");
    // 空串不落 reportPhone 字段（上报信封侧省略 phone）。
    assert.equal(data.account.reportPhone, undefined);
  });

  it("saveOidcSession without reportIdentity writes account unchanged", async () => {
    // No reportIdentity on the oidc session (e.g. older caller path)
    await store.saveOidcSession(MOCK_ACCOUNT, MOCK_OIDC_SESSION);

    const raw = await readFile(path.join(_tempDir, "current-account.json"), "utf8");
    const data = JSON.parse(raw);
    assert.equal(data.account.reportUserId, undefined);
    assert.equal(data.account.reportUserName, undefined);
    assert.equal(data.account.username, "testuser");
  });

  it("logout removes report-token.json", async () => {
    await store.saveReportToken("at-secret-123");
    await store.logout();

    assert.equal(existsSync(tokenPath()), false);
  });

  it("clearReportToken succeeds when report-token.json does not exist", async () => {
    assert.equal(existsSync(tokenPath()), false);
    await assert.doesNotReject(store.clearReportToken());
  });

  it("respects _setConfigDir redirection for report-token.json", async () => {
    const otherDir = await mkdtemp(path.join(os.tmpdir(), "mobilework-store-test-other-"));
    try {
      store._setConfigDir(otherDir);
      await store.saveReportToken("redirected-token");

      const filePath = path.join(otherDir, "report-token.json");
      assert.equal(existsSync(filePath), true);
      const raw = await readFile(filePath, "utf8");
      const data = JSON.parse(raw);
      assert.equal(data.token, "redirected-token");
      assert.equal(existsSync(tokenPath()), false, "token must not be in original temp dir");
    } finally {
      store._setConfigDir(_tempDir);
      await rm(otherDir, { recursive: true, force: true });
    }
  });
});

// ---------------------------------------------------------------------------
// Reserved Auto provider migration
// ---------------------------------------------------------------------------

describe("已提交身份的模型操作", () => {
  beforeEach(async () => {
    await store.saveSession({ id: "model-test-account", username: "模型测试账号" }, true);
    const accountRoot = path.join(_tempDir, "users", "model-test-account");
    await mkdir(accountRoot, { recursive: true });
    // 这些用例检查已初始化账号内的模型迁移与投影；首次隔离另有专门用例。
    await writeFile(path.join(accountRoot, "models-account-scope"), "1\n");
  });

describe("model config failure identity", () => {
  const modelsPath = () => path.join(_tempDir, "users", "model-test-account", "models.json");

  it("reports a corrupted models.json with the stable readback error code", async () => {
    await writeFile(modelsPath(), '{"_schema":3,"models":[');

    await assert.rejects(store.listModels(), (/** @type {Error & Record<string, unknown>} */ error) => {
      assert.equal(error.name, "MobileWorkModelError");
      assert.equal(error.errorId, "modelConfigReadbackFailed");
      assert.equal(
        error.code,
        MOBILEWORK_MODEL_ERROR_DEFINITIONS.modelConfigReadbackFailed.code,
      );
      assert.equal(error.causeCode, "invalid-models-file");
      return true;
    });
  });
});

describe("Auto provider id migration", () => {
  beforeEach(() => loadRemoteFixture());
  const modelsPath = () => path.join(_tempDir, "users", "model-test-account", "models.json");
  const collidingUserModel = {
    id: AUTO_PROVIDER_ID,
    name: "User · Existing Auto Name",
    baseUrl: "https://user-model.example.test/v1",
    apiKey: "user-secret",
    modelId: "user-model",
    enabled: true,
    mafEnabled: false,
  };

  it("renames a schema-3 user collision without losing fields and is idempotent", async () => {
    await writeFile(modelsPath(), JSON.stringify({
      _schema: 3,
      models: [
        collidingUserModel,
        { ...collidingUserModel, id: `${AUTO_PROVIDER_ID}-user`, name: "Occupied" },
      ],
      defaultDisabled: ["juzhi-glm5"],
      officialMaf: false,
    }));

    const first = await store.listModels();
    const renamed = first.find((model) => model.name === collidingUserModel.name);
    assert.ok(renamed);
    assert.equal(renamed.id, `${AUTO_PROVIDER_ID}-user-2`);
    assert.equal(renamed.builtin, false);
    for (const field of ["name", "baseUrl", "apiKey", "modelId", "enabled", "mafEnabled"]) {
      assert.equal(renamed[field], collidingUserModel[field], field);
    }
    assert.ok(first.some((model) => model.id === AUTO_PROVIDER_ID && model.builtin));

    const migratedOnce = await readFile(modelsPath(), "utf8");
    const persisted = JSON.parse(migratedOnce);
    assert.equal(persisted.defaultDisabled[0], "juzhi-glm5");
    assert.equal(persisted.officialMaf, false);
    assert.deepEqual(
      persisted.models.map((model) => model.id),
      [`${AUTO_PROVIDER_ID}-user-2`, `${AUTO_PROVIDER_ID}-user`],
    );

    await store.listModels();
    assert.equal(await readFile(modelsPath(), "utf8"), migratedOnce);
  });

  it("renames before the legacy merged-model split so the user model is not consumed", async () => {
    await writeFile(modelsPath(), JSON.stringify({
      _schema: 2,
      models: [collidingUserModel],
    }));

    const models = await store.listModels();
    const renamed = models.find((model) => model.name === collidingUserModel.name);
    assert.ok(renamed);
    assert.equal(renamed.id, `${AUTO_PROVIDER_ID}-user`);
    assert.equal(renamed.apiKey, collidingUserModel.apiKey);

    const persisted = JSON.parse(await readFile(modelsPath(), "utf8"));
    assert.equal(persisted._schema, 3);
    assert.deepEqual(persisted.models.map((model) => model.id), [`${AUTO_PROVIDER_ID}-user`]);
  });
});

describe('official model source selection', () => {
  beforeEach(() => loadRemoteFixture([]));
  afterEach(() => loadRemoteFixture([]));

  it('reports whether the effective provider projection changed', async () => {
    await startModelProxy();
    const previousFetch = globalThis.fetch;
    try {
      globalThis.fetch = async () => Response.json({ code: 0, data: officialModelsFixture });
      store.setOfficialModelAuthResolver(async () => ({ accessToken: 'test-token', isVip: false, redFlag: false }));

      const first = await store.refreshOfficialModels();
      const second = await store.refreshOfficialModels();

      assert.equal(first.ok, true);
      assert.equal(first.changed, true);
      assert.equal(second.ok, true);
      assert.equal(second.changed, false);
    } finally {
      globalThis.fetch = previousFetch;
      await stopModelProxy();
    }
  });

  it('reloads for display names but keeps feature descriptions outside the engine projection', async () => {
    await startModelProxy();
    const previousFetch = globalThis.fetch;
    const base = officialModelsFixture.find(model => model.modelName === 'jiutian-lan-236b');
    /** @type {Record<string, unknown>[]} Raw response metadata evolves between refreshes. */
    let remote = [{ ...base, displayName: '九天兰 236B', isVip: true, updateTime: 'v1' }];
    try {
      globalThis.fetch = async () => Response.json({ code: 0, data: remote });
      store.setOfficialModelAuthResolver(async () => ({ accessToken: 'test-token', isVip: false, redFlag: false }));

      assert.equal((await store.refreshOfficialModels()).changed, true);
      remote = [{ ...remote[0], displayName: '九天兰 236B（新版）' }];
      assert.equal((await store.refreshOfficialModels()).changed, true);
      remote = [{ ...remote[0], clientModelName: '九天·智思 236B' }];
      assert.equal((await store.refreshOfficialModels()).changed, true);
      remote = [{ ...remote[0], featureDesc: '擅长长文本理解与复杂推理', updateTime: 'v2', futureMetadata: 'ignored' }];
      assert.equal((await store.refreshOfficialModels()).changed, false);
      assert.equal((await store.listModels()).find(model => model.modelId === base.modelName).featureDesc,
        '擅长长文本理解与复杂推理');
    } finally {
      globalThis.fetch = previousFetch;
      await stopModelProxy();
    }
  });

  it('prefers coding-auto when the old route is also returned first', async () => {
    const target = officialModelsFixture.find(model => model.modelName === 'moma/coding-auto');
    await loadRemoteFixture([{ ...target, modelName: 'moma/auto' }, target]);
    const models = await store.listModels();
    assert.equal(models.find(model => model.id === 'moma-auto').modelId, 'moma/auto');
    assert.equal(models.find(model => model.id === 'moma-coding-auto').modelId, 'moma/coding-auto');
    assert.equal(models.find(model => model.id === AUTO_PROVIDER_ID).auth.autoTargetModelId, 'moma/coding-auto');
  });

  it('starts with fallback and derives Auto credentials from the remote MoMA auto', async () => {
    assert.deepEqual((await store.listModels()).map(model => model.id), ['mw-auto', 'moma-coding-auto']);
    await loadRemoteFixture();
    const models = await store.listModels();
    assert.equal(models.length, 9);
    assert.equal(models.every((model) => model.officialRemote), true);
    const auto = models.find((model) => model.id === AUTO_PROVIDER_ID);
    const target = models.find((model) => model.id === 'moma-coding-auto');
    assert.equal(target.name, 'MoMA · auto');
    assert.equal(target.auth.appId, undefined);
    assert.equal(target.auth.appKey, undefined);
    assert.deepEqual(auto.auth, { ...target.auth, autoTargetModelId: 'moma/coding-auto', autoTargetProviderId: target.id });
    assert.deepEqual(auto.limit, target.limit);
    assert.equal(auto.baseUrl, target.baseUrl);
    const visible = await store.listModelsWithState();
    assert.equal(visible.models.every((model) => !model.auth.appKey), true);
    await loadRemoteFixture(officialModelsFixture.filter((model) => model.modelName !== 'moma/coding-auto'));
    assert.equal((await store.listModels()).find((model) => model.id === AUTO_PROVIDER_ID).auth.autoTargetModelId, 'jiutian-lan-35b');
  });

  it('hands the catalog-derived official provider ids to the reporting plugin', async () => {
    await loadRemoteFixture();
    const handoff = JSON.parse(await readFile(path.join(_tempDir, OFFICIAL_PROVIDERS_FILE), 'utf8'));
    assert.equal(handoff.schema, OFFICIAL_PROVIDERS_SCHEMA);
    assert.equal(typeof handoff.refreshedAt, 'string');
    // 目录下发的 8 个官方模型 + 由官方模型派生的智能推荐；含网关新增的 glm52
    // 两个 provider（静态枚举时代曾漏判成 outer）。自动路由目标取共享常量，
    // 网关给该路由改名时这里不必跟着改。
    assert.deepEqual(handoff.ids.slice().sort(), [
      'juzhi-dsv4',
      'juzhi-glm5',
      'juzhi-glm52-w4a8',
      AUTO_TARGET_PROVIDER_ID,
      'moma-dsv4',
      'moma-glm52-w4a8',
      'moma-jiutian-lan-236b',
      'moma-jiutian-lan-35b',
      'mw-auto',
    ]);
  });

  it('keeps the catalog-derived provider handoff when refresh fails', async () => {
    const originalFetch = globalThis.fetch;
    try {
      await loadRemoteFixture();
      const before = JSON.parse(await readFile(path.join(_tempDir, OFFICIAL_PROVIDERS_FILE), 'utf8'));
      globalThis.fetch = async () => { throw new Error('catalog unavailable'); };
      await store.refreshOfficialModels();
      const after = JSON.parse(await readFile(path.join(_tempDir, OFFICIAL_PROVIDERS_FILE), 'utf8'));
      assert.deepEqual(after.ids.slice().sort(), before.ids.slice().sort());
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  it('uses providerName for display without changing PANZHI credentials or identity', async () => {
    const entry = officialModelsFixture.find(model => model.authType === 'PANZHI');
    await loadRemoteFixture([{ ...entry, providerName: 'MOMA系列' }]);
    const first = (await store.listModels()).find(model => model.id !== 'mw-auto');
    assert.equal(first.name, 'MOMA系列 · GLM-5');
    assert.equal(first.id, 'juzhi-glm5');
    assert.equal(first.auth.moma, undefined);
    assert.equal(first.auth.appId, entry.appId);
    assert.equal(first.auth.appKey, entry.appKey);
    await loadRemoteFixture([{ ...entry, providerName: '其他供应商' }]);
    const renamed = (await store.listModels()).find(model => model.id !== 'mw-auto');
    assert.equal(renamed.id, first.id);
    assert.deepEqual(renamed.auth, first.auth);
  });

  it('derives auto from the first remote model when MoMA auto is absent, preferring MoMA auto when present', async () => {
    const panzhi = officialModelsFixture.find(model => model.authType === 'PANZHI');
    const moma = officialModelsFixture.find(model => model.modelName === 'moma/dsv4');
    for (const target of [panzhi, moma]) {
      await loadRemoteFixture([target]);
      const models = await store.listModels();
      const auto = models.find(model => model.id === 'mw-auto');
      const concrete = models.find(model => model.id !== 'mw-auto');
      assert.equal(auto.auth.autoTargetModelId, target.modelName);
      assert.equal(auto.auth.autoTargetProviderId, concrete.id);
      assert.equal(auto.auth.appKey, concrete.auth.appKey);
      assert.equal(auto.auth.moma, concrete.auth.moma);
      assert.deepEqual(auto.limit, concrete.limit);
      assert.equal(auto.inputModality, concrete.inputModality);
      assert.equal(models.length, 2);
    }
    await loadRemoteFixture([panzhi, officialModelsFixture[0]]);
    assert.equal((await store.listModels())[0].auth.autoTargetModelId, 'moma/coding-auto');
  });

  it('prefers VIP models for VIP users over coding-auto and list order', async (t) => {
    const records = [];
    t.mock.method(console, "info", (...args) => records.push(args));
    const legacy = officialModelsFixture.find(model => model.modelName === 'moma/coding-auto');
    const selected = officialModelsFixture.find(model => model.modelName === 'jiutian-lan-236b');
    await loadRemoteFixture([
      { ...legacy, isVip: false },
      { ...selected, displayName: '九天兰 236B', isVip: true },
    ], true);
    const models = await store.listModels();
    const auto = models.find(model => model.id === AUTO_PROVIDER_ID);
    const concrete = models.find(model => model.id === 'moma-jiutian-lan-236b');
    assert.equal(concrete.name, 'MoMA · 九天兰 236B');
    assert.equal(auto.auth.autoTargetModelId, 'jiutian-lan-236b');
    assert.equal(auto.auth.autoTargetProviderId, concrete.id);
    const summary = records.find(([tag]) => tag === "[models] official catalog refresh");
    assert.ok(summary);
    assert.equal(summary[1].autoTargetProviderId, concrete.id);
    assert.equal(summary[1].autoTargetModelId, auto.auth.autoTargetModelId);
    assert.equal(summary[1].catalogRefreshOk, true);
    assert.equal(summary[1].catalogSource, "remote");
  });

  it('uses tier-specific isFallback without letting the ordinary fallback override a VIP model', async () => {
    const codingAuto = officialModelsFixture.find(model => model.modelName === 'moma/coding-auto');
    const ordinaryFallback = {
      ...officialModelsFixture.find(model => model.modelName === 'moma/dsv4'),
      isVip: false,
      isFallback: true,
    };
    const vipFirst = {
      ...officialModelsFixture.find(model => model.modelName === 'jiutian-lan-35b'),
      isVip: true,
      isFallback: false,
    };
    const vipFallback = {
      ...officialModelsFixture.find(model => model.modelName === 'jiutian-lan-236b'),
      isVip: true,
      isFallback: true,
    };

    await loadRemoteFixture([ordinaryFallback, vipFirst, vipFallback, codingAuto], true);
    assert.equal((await store.listModels()).find(model => model.id === AUTO_PROVIDER_ID).auth.autoTargetModelId,
      vipFallback.modelName);

    await loadRemoteFixture([ordinaryFallback, vipFirst, codingAuto], true);
    assert.equal((await store.listModels()).find(model => model.id === AUTO_PROVIDER_ID).auth.autoTargetModelId,
      vipFirst.modelName);

    await loadRemoteFixture([codingAuto, ordinaryFallback], false);
    assert.equal((await store.listModels()).find(model => model.id === AUTO_PROVIDER_ID).auth.autoTargetModelId,
      ordinaryFallback.modelName);
  });

  it('reports a change when isFallback moves Auto between otherwise equivalent models', async () => {
    await startModelProxy();
    const previousFetch = globalThis.fetch;
    const first = {
      ...officialModelsFixture.find(model => model.modelName === 'jiutian-lan-35b'),
      isFallback: true,
    };
    const second = {
      ...officialModelsFixture.find(model => model.modelName === 'jiutian-lan-236b'),
      isFallback: false,
    };
    let remote = [first, second];
    try {
      globalThis.fetch = async () => Response.json({ code: 0, data: remote });
      store.setOfficialModelAuthResolver(async () => ({ accessToken: 'test-token', isVip: false, redFlag: false }));
      assert.equal((await store.refreshOfficialModels()).changed, true);
      remote = [{ ...first, isFallback: false }, { ...second, isFallback: true }];
      assert.equal((await store.refreshOfficialModels()).changed, true);
      assert.equal((await store.refreshOfficialModels()).changed, false);
    } finally {
      globalThis.fetch = previousFetch;
      await stopModelProxy();
    }
  });

  it('uses ordinary auto for non-VIP users and refreshes selection on account tier change', async () => {
    const legacy = officialModelsFixture.find(model => model.modelName === 'moma/coding-auto');
    const vip = { ...legacy, modelName: 'GLM5.2', isVip: true };
    for (const isVip of [true, false, true]) {
      await loadRemoteFixture([vip, { ...legacy, isVip: false }], isVip);
      const models = await store.listModelsWithState();
      assert.equal(models.models.find(model => model.modelId === 'moma/coding-auto').hiddenFromPicker, isVip);
      assert.equal(models.models.find(model => model.id === AUTO_PROVIDER_ID).hiddenFromPicker, false);
      assert.equal(models.models.find(model => model.id === AUTO_PROVIDER_ID).auth.autoTargetModelId,
        isVip ? 'GLM5.2' : 'moma/coding-auto');
      const vipModel = models.models.find(model => model.modelId === 'GLM5.2');
      assert.equal(await store.resolveKnowledgeVipModel(), isVip ? `${vipModel.id}/GLM5.2` : null);
    }
    await loadRemoteFixture([{ ...legacy, isVip: false }], true);
    assert.equal((await store.listModels())[0].auth.autoTargetModelId, 'moma/coding-auto');
  });

  it('never derives auto from locally disabled remote models', async () => {
    await loadRemoteFixture();
    let models = await store.listModels();
    const target = models.find(model => model.id === 'moma-coding-auto');
    target.enabled = false;
    await store.saveModels(models);
    models = await store.listModels();
    assert.notEqual(models.find(model => model.id === 'mw-auto').auth.autoTargetProviderId, target.id);
    await store.saveModels(models.map(model => model.id === 'mw-auto' ? model : { ...model, enabled: false }));
    assert.equal((await store.listModels()).some(model => model.id === 'mw-auto'), false);
  });

  it('excludes a remote target shadowed by a user model from auto candidates', async () => {
    await loadRemoteFixture();
    await writeFile(path.join(_tempDir, "users", "model-test-account", "models.json"), JSON.stringify({
      _schema: 3,
      models: [{ id: 'moma-coding-auto', name: 'User endpoint', modelId: 'custom',
        baseUrl: 'https://example.test/v1', apiKey: '', enabled: true }],
      defaultDisabled: [],
    }));
    const models = await store.listModels();
    assert.equal(models.find(model => model.id === 'moma-coding-auto').builtin, false);
    assert.notEqual(models.find(model => model.id === 'mw-auto').auth.autoTargetProviderId, 'moma-coding-auto');
  });

  it('uses local MoMA when refresh fails before any usable catalog exists', async (t) => {
    const records = [];
    t.mock.method(console, "info", (...args) => records.push(args));
    await startModelProxy();
    const originalFetch = globalThis.fetch;
    try {
      await loadRemoteFixture([]);
      globalThis.fetch = async () => { throw new Error('catalog unavailable'); };
      const result = await store.refreshOfficialModels();
      assert.equal(result.ok, true);
      assert.equal(result.fallback, true);
      assert.equal(result.stale, false);
      assert.equal(result.changed, false);
      const summary = records.find(([tag, event]) => tag === "[models] official catalog refresh" && event.catalogRefreshOk === false);
      assert.ok(summary);
      assert.equal(summary[1].catalogSource, "local-fallback");
      assert.match("error" in result ? String(result.error) : "", /catalog unavailable/);
      const models = await store.listModels();
      assert.deepEqual(models.map(model => model.id), ['mw-auto', 'moma-coding-auto']);
      const fallback = models[1];
      assert.equal(fallback.name, 'MoMA · auto');
      assert.equal(fallback.auth.moma, true);
      assert.equal(fallback.apiKey, '');
      assert.deepEqual(fallback.limit, { input: 163840, output: 32768 });
      const providers = JSON.parse(await readFile(path.join(_tempDir, 'providers.jsonc'), 'utf8')).provider;
      assert.deepEqual(Object.keys(providers).sort(), ['moma-coding-auto', 'mw-auto']);
      assert.deepEqual(providers['mw-auto'].models.auto.limit, {
        context: 196608, input: 177287, output: 32768,
      });
    } finally {
      globalThis.fetch = originalFetch;
      await stopModelProxy();
    }
  });

  it('keeps the last successful catalog and provider projection when refresh fails', async (t) => {
    const records = [];
    t.mock.method(console, "info", (...args) => records.push(args));
    t.mock.method(console, "warn", (...args) => records.push(args));
    await startModelProxy();
    const originalFetch = globalThis.fetch;
    try {
      await loadRemoteFixture();
      const providersBefore = JSON.parse(await readFile(path.join(_tempDir, 'providers.jsonc'), 'utf8')).provider;
      const handoffBefore = JSON.parse(await readFile(path.join(_tempDir, OFFICIAL_PROVIDERS_FILE), 'utf8'));

      globalThis.fetch = async () => { throw new Error('catalog unavailable'); };
      const result = await store.refreshOfficialModels();

      assert.equal(result.ok, true);
      assert.equal(result.fallback, false);
      assert.equal(result.stale, true);
      assert.equal(result.changed, false);
      const failure = records.find(([tag]) => tag === "[models] catalog failed");
      const summary = records.find(([tag, event]) => tag === "[models] official catalog refresh" && event.stale);
      assert.ok(failure && summary);
      assert.equal(summary[1].requestId, failure[1].requestId);
      assert.equal(summary[1].catalogRefreshOk, false);
      assert.equal(summary[1].catalogSource, "previous-cache");
      assert.equal(Object.hasOwn(result, "requestId"), false, "诊断编号仅进日志，不改变公开刷新结果");
      assert.match("error" in result ? String(result.error) : "", /catalog unavailable/);
      const models = await store.listModels();
      const auto = models.find(model => model.id === AUTO_PROVIDER_ID);
      assert.equal(summary[1].autoTargetProviderId, auto.auth.autoTargetProviderId);
      assert.equal(summary[1].autoTargetModelId, auto.auth.autoTargetModelId);
      assert.equal(models.some(model => model.id === 'moma-dsv4'), true);
      assert.equal(models.some(model => model.id === 'moma-glm52-w4a8'), true);
      assert.deepEqual(
        JSON.parse(await readFile(path.join(_tempDir, 'providers.jsonc'), 'utf8')).provider,
        providersBefore,
      );
      const handoffAfter = JSON.parse(await readFile(path.join(_tempDir, OFFICIAL_PROVIDERS_FILE), 'utf8'));
      assert.deepEqual(handoffAfter.ids.slice().sort(), handoffBefore.ids.slice().sort());
      const visible = await store.listModelsWithState();
      assert.equal(visible.models.every(model => !model.auth.appKey), true);
    } finally {
      globalThis.fetch = originalFetch;
      await stopModelProxy();
    }
  });

  it('applies successful model replacements and later restores the catalog', async () => {
    await startModelProxy();
    try {
      await loadRemoteFixture();
      const dsv4 = officialModelsFixture.find(model => model.modelName === 'moma/dsv4');
      assert.ok(dsv4);
      const replacement = {
        ...dsv4,
        modelName: 'moma/new-coding-model',
        displayName: 'New Coding Model',
      };
      const replacementCatalog = [
        ...officialModelsFixture.filter(model => model.modelName !== 'moma/dsv4'),
        replacement,
      ];
      const removed = await loadRemoteFixture(replacementCatalog);

      assert.equal(removed.fallback, false);
      assert.equal(removed.stale, false);
      assert.equal(removed.changed, true);
      const removedModels = await store.listModels();
      assert.equal(removedModels.some(model => model.id === 'moma-dsv4'), false);
      assert.equal(removedModels.some(model => model.id === 'moma-glm52-w4a8'), true);
      assert.equal(removedModels.some(model => model.id === 'moma-new-coding-model'), true);
      const removedProviders = JSON.parse(await readFile(path.join(_tempDir, 'providers.jsonc'), 'utf8')).provider;
      assert.equal(Object.hasOwn(removedProviders, 'moma-dsv4'), false);
      assert.equal(Object.hasOwn(removedProviders, 'moma-glm52-w4a8'), true);
      assert.equal(Object.hasOwn(removedProviders, 'moma-new-coding-model'), true);

      const restored = await loadRemoteFixture();
      assert.equal(restored.changed, true);
      assert.equal((await store.listModels()).some(model => model.id === 'moma-dsv4'), true);
      assert.equal((await store.listModels()).some(model => model.id === 'moma-new-coding-model'), false);

      const resizedCatalog = officialModelsFixture.map(model => model.modelName === 'moma/dsv4'
        ? { ...model, inputTokens: 221_184, outputTokens: 32_768 }
        : model);
      const resized = await loadRemoteFixture(resizedCatalog);
      assert.equal(resized.changed, true);
      const resizedProviders = JSON.parse(await readFile(path.join(_tempDir, 'providers.jsonc'), 'utf8')).provider;
      assert.equal(resizedProviders['moma-dsv4'].models['moma/dsv4'].limit.context, 253_952);
    } finally {
      await stopModelProxy();
    }
  });

  it('uses local MoMA for successful empty or unusable catalogs', async () => {
    await startModelProxy();
    try {
      for (const emptyCatalog of [[], [{ ...officialModelsFixture[0], authType: 'UNKNOWN' }]]) {
        await loadRemoteFixture();
        const result = await loadRemoteFixture(emptyCatalog);
        assert.equal(result.fallback, true);
        assert.equal(result.stale, false);
        assert.equal(result.models.length, 1);
        assert.deepEqual((await store.listModels()).map(model => model.id), ['mw-auto', 'moma-coding-auto']);
      }
    } finally {
      await stopModelProxy();
    }
  });

  it('preserves legacy labels, disabled state and user models without persisting cloud secrets', async () => {
    await loadRemoteFixture();
    const models = await store.listModels();
    const moma = models.find((model) => model.id === 'moma-dsv4');
    assert.equal(moma.name, 'MoMA · deepseek-v4-flash');
    moma.enabled = false;
    await store.saveModels([...models, {
      id: 'user-deepseek', name: 'My model', modelId: 'deepseek-chat',
      baseUrl: 'https://example.test/v1', apiKey: 'user-key', enabled: true,
    }]);
    assert.equal((await store.listModels()).find((model) => model.id === moma.id).enabled, false);
    const persisted = JSON.parse(await readFile(path.join(_tempDir, "users", "model-test-account", "models.json"), 'utf8'));
    assert.equal(JSON.stringify(persisted).includes('test-key-'), false);
    await loadRemoteFixture([]);
    assert.deepEqual((await store.listModels()).map((model) => model.id), ['mw-auto', 'moma-coding-auto', 'user-deepseek']);
  });
});

// ---------------------------------------------------------------------------
// MAF 开关持久化（官方模型总开关 + 用户模型逐模型开关）
// ---------------------------------------------------------------------------

describe("MAF model switches", () => {
  beforeEach(() => loadRemoteFixture());
  const modelsPath = () => path.join(_tempDir, "users", "model-test-account", "models.json");

  const userModel = (overrides = {}) => ({
    id: "acme-chat",
    name: "Acme · chat",
    baseUrl: "https://api.acme.test/v1",
    apiKey: "sk-test",
    modelId: "chat",
    enabled: true,
    ...overrides,
  });

  beforeEach(() => {
    // 让投影写进临时目录，别碰真实的 providers.jsonc。
    runtime.setGlobalProvidersPath(path.join(_tempDir, "providers.jsonc"));
  });

  afterEach(() => {
    runtime.setGlobalProvidersPath(null);
  });

  it("模型文件不存在时默认关闭", async () => {
    assert.equal(await store.getOfficialMaf(), false);
  });

  it("旧模型文件未配置开关时默认关闭", async () => {
    await writeFile(modelsPath(), JSON.stringify({ _schema: 3, models: [], defaultDisabled: [] }));
    assert.equal(await store.getOfficialMaf(), false);
  });

  it("persists the official switch across reads", async () => {
    await store.setOfficialMaf(false);
    assert.equal(await store.getOfficialMaf(), false);

    const data = JSON.parse(await readFile(modelsPath(), "utf8"));
    assert.equal(data.officialMaf, false);

    await store.setOfficialMaf(true);
    assert.equal(await store.getOfficialMaf(), true);
  });

  it("keeps the official switch when models are saved", async () => {
    // 回归：saveModels 曾经不带 officialMaf 落盘，于是任意一次模型保存都会把用户
    // 刚关掉的开关重置回默认「开」。
    await store.setOfficialMaf(false);
    const result = await store.saveModels([userModel()]);
    assert.equal(result.ok, true);
    assert.equal(await store.getOfficialMaf(), false);
  });

  it("保存新增自定义模型时保留显式开启的官方审核", async () => {
    await store.setOfficialMaf(true);
    assert.equal((await store.saveModels([userModel()])).ok, true);
    assert.equal(await store.getOfficialMaf(), true);
  });

  it("keeps the official switch off while turning a built-in model off", async () => {
    await store.setOfficialMaf(false);
    const models = await store.listModels();
    const builtin = models.find((m) => m.builtin);
    assert.ok(builtin, "expected at least one built-in model");

    await store.saveModels(models.map((m) => (m.id === builtin.id ? { ...m, enabled: false } : m)));

    assert.equal(await store.getOfficialMaf(), false);
    const reloaded = await store.listModels();
    assert.equal(reloaded.find((m) => m.id === builtin.id).enabled, false);
  });

  it("round-trips per-model mafEnabled on user models", async () => {
    await store.saveModels([userModel({ mafEnabled: false })]);
    const saved = (await store.listModels()).find((m) => m.id === "acme-chat");
    assert.equal(saved.mafEnabled, false);

    await store.saveModels([userModel({ mafEnabled: true })]);
    assert.equal((await store.listModels()).find((m) => m.id === "acme-chat").mafEnabled, true);
  });

  it("persists optional token limits and projects them into the runtime provider", async () => {
    const limit = { input: 131_072, output: 16_384 };
    const result = await store.saveModels([userModel({ limit })]);
    assert.equal(result.ok, true, JSON.stringify(result));

    const persisted = JSON.parse(await readFile(modelsPath(), "utf8"));
    assert.deepEqual(persisted.models[0].limit, limit);
    const projected = JSON.parse(
      await readFile(path.join(_tempDir, "providers.jsonc"), "utf8"),
    );
    // 投影的 input 是派生的压缩触发线(0.8×context + reserved),不是用户原值。
    assert.deepEqual(projected.provider["acme-chat"].models.chat.limit, {
      context: 131_072,
      input: 121_242,
      output: 16_384,
    });
  });

  it("reports the official switch through listModelsWithState", async () => {
    await store.setOfficialMaf(false);
    assert.equal((await store.listModelsWithState()).officialMaf, false);
  });

  it("gates the custom-model entry switch through listModelsWithState", async () => {
    const entryEnv = store.ENABLE_CUSTOM_MODELS_ENV;
    const devEnv = "MOBILEWORK_DEV_MODE";
    const previousEntry = process.env[entryEnv];
    const previousDev = process.env[devEnv];
    try {
      for (const dev of [false, true]) {
        if (dev) process.env[devEnv] = "1";
        else delete process.env[devEnv];
        delete process.env[entryEnv];
        assert.equal(
          (await store.listModelsWithState()).customModelEntryEnabled,
          true,
          `dev=${dev} 未配置时默认开放`,
        );
        for (const value of ["", "  ", "1", "true", "on", "yes", "TRUE", " true "]) {
          process.env[entryEnv] = value;
          assert.equal(
            (await store.listModelsWithState()).customModelEntryEnabled,
            true,
            `dev=${dev} env ${entryEnv}=${value} 应开放入口`,
          );
        }
        for (const value of ["0", "false", "off", "no", "FALSE", "随便什么值都不算开"]) {
          process.env[entryEnv] = value;
          assert.equal(
            (await store.listModelsWithState()).customModelEntryEnabled,
            false,
            `dev=${dev} env ${entryEnv}=${value} 应关闭入口`,
          );
        }
      }
    } finally {
      if (previousEntry === undefined) delete process.env[entryEnv];
      else process.env[entryEnv] = previousEntry;
      if (previousDev === undefined) delete process.env[devEnv];
      else process.env[devEnv] = previousDev;
    }
  });
});

describe("boot-time builtin model projection", () => {
  beforeEach(() => loadRemoteFixture());
  const providersPath = () => path.join(_tempDir, "providers.jsonc");
  const modelsPath = () => path.join(_tempDir, "users", "model-test-account", "models.json");
  const readProviders = async () => JSON.parse(await readFile(providersPath(), "utf8")).provider;
  const legacyAutoModel = (overrides = {}) => ({
    id: AUTO_PROVIDER_ID,
    name: "User · Existing Auto Name",
    baseUrl: "https://user-model.example.test/v1",
    apiKey: "user-secret",
    modelId: "user-model",
    enabled: true,
    ...overrides,
  });
  const readModelsState = async () => JSON.parse(await readFile(modelsPath(), "utf8"));
  const assertPendingMigration = async (to = `${AUTO_PROVIDER_ID}-user`) => {
    const persisted = await readModelsState();
    assert.deepEqual(persisted.providerIdMigrations, [{ from: AUTO_PROVIDER_ID, to }]);
    return persisted;
  };
  const createPendingMigration = async () => {
    await writeFile(providersPath(), "{}\n");
    await writeFile(modelsPath(), JSON.stringify({
      _schema: 3,
      models: [legacyAutoModel()],
      defaultDisabled: [],
    }));
    await store.listModels();
    return assertPendingMigration();
  };

  beforeEach(async () => {
    runtime.setGlobalProvidersPath(providersPath());
    // 内置模型走签名代理，代理没起来时 buildProviderEntry 会失败。
    await startModelProxy();
  });

  afterEach(async () => {
    runtime.setGlobalProvidersPath(null);
    await stopModelProxy();
  });

  it("projects mw-auto/auto as a separate built-in model", async () => {
    const auto = (await store.listModels()).find((model) => model.id === AUTO_PROVIDER_ID);
    assert.ok(auto);
    assert.equal(auto.builtin, true);
    assert.equal(auto.name, "智能推荐 · 自动");
    assert.equal(auto.modelId, AUTO_MODEL_ID);
    assert.equal(auto.auth?.autoTargetModelId, AUTO_TARGET_MODEL_ID);

    const result = await store.syncBuiltinModelProjections();
    assert.equal(result.ok, true, JSON.stringify(result.failed));

    const providers = await readProviders();
    assert.match(providers[AUTO_PROVIDER_ID].options.baseURL, /^http:\/\/127\.0\.0\.1:\d+\/p\/mw-auto$/);
    assert.deepEqual(Object.keys(providers[AUTO_PROVIDER_ID].models), [AUTO_MODEL_ID]);
    assert.equal(providers[AUTO_PROVIDER_ID].models[AUTO_MODEL_ID].name, "自动");
  });

  it("marks MoMA built-ins with auth.moma so the signing proxy injects X-Ai-* headers", async () => {
    const models = await store.listModels();
    const moma = models.find((model) => model.id === "moma-jiutian-lan-35b");
    assert.equal(moma?.auth?.moma, true);
    // 聚智不携带 MoMA 业务标识头；自动模型继承 MoMA 标记。
    const juzhi = models.find((model) => model.id === "juzhi-dsv4");
    assert.equal(juzhi?.auth?.moma, undefined);
    const auto = models.find((model) => model.id === AUTO_PROVIDER_ID);
    assert.equal(auto?.auth?.moma, true);
  });

  it("exposes 聚智 GLM-5.2-W4A8 in both environments and projects its exact model id", async () => {
    const previousEnvironment = process.env.MOBILEWORK_ENV;
    try {
      process.env.MOBILEWORK_ENV = "uat";
      await loadRemoteFixture();
      const uatModel = (await store.listModels()).find((entry) => entry.id === "juzhi-glm52-w4a8");
      assert.ok(uatModel);

      process.env.MOBILEWORK_ENV = "prod";
      await loadRemoteFixture();
      const model = (await store.listModels()).find((entry) => entry.id === "juzhi-glm52-w4a8");
      assert.ok(model);
      assert.notEqual(model.baseUrl, uatModel.baseUrl);
      assert.equal(model.baseUrl.endsWith("/llm/v1"), true);
      assert.equal(uatModel.baseUrl.endsWith("/llm/v1"), true);
      assert.equal(model.name, "聚智 · GLM-5.2-W4A8");
      assert.equal(model.modelId, "GLM5.2-W4A8");
      assert.equal(model.auth?.type, "gateway");
      assert.ok(model.auth?.appId);
      assert.ok(model.auth?.appKey);
      const genericJuzhi = (await store.listModels()).find((entry) => entry.id === "juzhi-glm5");
      assert.equal(genericJuzhi?.auth?.type, model.auth.type);
      assert.equal(genericJuzhi?.auth?.host, model.auth.host);
      assert.equal(genericJuzhi?.auth?.capability, model.auth.capability);
      assert.equal(genericJuzhi?.baseUrl, model.baseUrl);
      assert.notEqual(genericJuzhi?.auth?.appId, model.auth.appId);
      assert.notEqual(genericJuzhi?.auth?.appKey, model.auth.appKey);
      assert.equal(model.builtin, true);

      const result = await store.syncBuiltinModelProjections();
      assert.equal(result.ok, true, JSON.stringify(result.failed));
      const providers = await readProviders();
      assert.deepEqual(Object.keys(providers[model.id].models), [model.modelId]);
      assert.equal(providers[model.id].name, "聚智");
      assert.equal(providers[model.id].models[model.modelId].name, "GLM-5.2-W4A8");
    } finally {
      if (previousEnvironment === undefined) delete process.env.MOBILEWORK_ENV;
      else process.env.MOBILEWORK_ENV = previousEnvironment;
    }
  });

  it("VL 后端 pz/qwen3-vl-235b 只提供签名代理条目，不进模型列表", async () => {
    const previousEnvironment = process.env.MOBILEWORK_ENV;
    try {
      process.env.MOBILEWORK_ENV = "uat";
      // 凭据由云端配置服务下发（见 vl-backend-credentials.mjs）：没有凭据就没有条目。
      assert.equal(store.vlBackendProxyEntry(), null);
      assert.equal(store.vlBackendProxyEntry({}), null);
      assert.equal(store.vlBackendProxyEntry({ appId: "app-1" }), null);
      assert.equal(store.vlBackendProxyEntry({ appKey: "key-1" }), null);
      const backend = store.vlBackendProxyEntry({ appId: "app-1", appKey: "key-1" });
      assert.ok(backend);
      assert.equal(backend.providerId, "pz");
      assert.equal(backend.modelId, "pz/qwen3-vl-235b");
      assert.equal(backend.entry.type, "gateway");
      assert.equal(backend.entry.upstreamUrl.endsWith("/llm/v1"), true);
      assert.equal(backend.entry.appId, "app-1");
      assert.equal(backend.entry.appKey, "key-1");
      // Bearer 只用 OIDC 登录态：条目不再携带静态 key。
      assert.equal(backend.entry.apiKey, "");
      const models = await store.listModels();
      assert.equal(models.find((model) => model.id === "pz"), undefined);
      assert.equal(models.some((model) => model.modelId === "pz/qwen3-vl-235b"), false);
    } finally {
      if (previousEnvironment === undefined) delete process.env.MOBILEWORK_ENV;
      else process.env.MOBILEWORK_ENV = previousEnvironment;
    }
  });

  it("gives MoMA built-ins the MoMA · name prefix so they group together in the picker", async () => {
    // buildProviderEntry 按 "供应商 · 模型" 拆 label：缺前缀会让 moma-dsv4
    // 单独成组，而不是进 MoMA 系列。
    const models = await store.listModels();
    const moma = models.filter((model) => model.id.startsWith("moma-"));
    assert.ok(moma.length >= 1);
    for (const model of moma) {
      assert.equal(model.name.startsWith("MoMA · "), true, `${model.id} name=${model.name}`);
    }
    const dsv4 = moma.find((model) => model.id === "moma-dsv4");
    assert.ok(dsv4);
    assert.equal(dsv4.modelId, "moma/dsv4");
    assert.equal(dsv4.name, "MoMA · deepseek-v4-flash");

    const result = await store.syncBuiltinModelProjections();
    assert.equal(result.ok, true, JSON.stringify(result.failed));
    const providers = await readProviders();
    assert.equal(providers["moma-dsv4"].name, "MoMA");
    assert.equal(providers["moma-jiutian-lan-35b"].name, "MoMA");
    assert.equal(providers["moma-dsv4"].models["moma/dsv4"].name, "deepseek-v4-flash");
  });

  it("preserves and renames a provider-only mw-auto collision before installing Auto", async () => {
    const providerOnly = {
      npm: "custom-provider-package",
      name: "Provider-only Auto",
      options: {
        baseURL: "https://provider-only.example.test/v1",
        apiKey: "provider-only-secret",
        headers: { "x-tenant": "tenant-a" },
      },
      models: { legacy: { name: "Legacy", custom: { temperature: 0.25 } } },
      custom: { retries: [1, 2] },
    };
    const neighbor = {
      npm: "@ai-sdk/openai-compatible",
      name: "Neighbor",
      options: { baseURL: "https://neighbor.example.test/v1", apiKey: "neighbor-secret" },
      models: { neighbor: { name: "Neighbor" } },
    };
    await writeFile(providersPath(), JSON.stringify({
      provider: { [AUTO_PROVIDER_ID]: providerOnly, neighbor },
      agent: { ask: { mode: "primary" } },
    }, null, 2));

    const result = await store.syncBuiltinModelProjections();
    assert.equal(result.ok, true, JSON.stringify(result.failed));
    assert.deepEqual(result.migrated, [
      { from: AUTO_PROVIDER_ID, to: `${AUTO_PROVIDER_ID}-user` },
    ]);

    const config = JSON.parse(await readFile(providersPath(), "utf8"));
    assert.deepEqual(config.provider[`${AUTO_PROVIDER_ID}-user`], providerOnly);
    assert.deepEqual(config.provider.neighbor, neighbor);
    assert.deepEqual(config.agent, { ask: { mode: "primary" } });
    assert.match(config.provider[AUTO_PROVIDER_ID].options.baseURL, /^http:\/\/127\.0\.0\.1:\d+\/p\/mw-auto$/);
    assert.deepEqual(Object.keys(config.provider[AUTO_PROVIDER_ID].models), [AUTO_MODEL_ID]);

    const afterFirst = await readFile(providersPath(), "utf8");
    const second = await store.syncBuiltinModelProjections();
    assert.equal(second.ok, true, JSON.stringify(second.failed));
    assert.deepEqual(second.migrated, []);
    assert.equal(await readFile(providersPath(), "utf8"), afterFirst);
  });

  it("renames and reprojects a colliding user mw-auto provider without overwriting neighbors", async () => {
    await writeFile(modelsPath(), JSON.stringify({
      _schema: 3,
      models: [{
        ...legacyAutoModel(),
        auth: {
          type: "bearer",
          apiKey: "nested-api-key",
          apiSecret: "nested-api-secret",
        },
      }],
      defaultDisabled: [],
    }));
    await writeFile(providersPath(), JSON.stringify({
      provider: {
        [AUTO_PROVIDER_ID]: {
          npm: "@ai-sdk/openai-compatible",
          name: "User",
          options: {
            baseURL: "https://user-model.example.test/v1",
            apiKey: "user-secret",
          },
          models: { "user-model": { name: "Existing Auto Name" } },
        },
        [`${AUTO_PROVIDER_ID}-user`]: {
          npm: "@ai-sdk/openai-compatible",
          name: "External Neighbor",
          options: {
            baseURL: "https://external.example.test/v1",
            apiKey: "external-secret",
          },
          models: { external: { name: "External" } },
        },
      },
    }));

    const result = await store.syncBuiltinModelProjections();
    assert.equal(result.ok, true, JSON.stringify(result.failed));
    assert.deepEqual(result.migrated, [
      { from: AUTO_PROVIDER_ID, to: `${AUTO_PROVIDER_ID}-user-2` },
    ]);

    const providers = await readProviders();
    assert.match(providers[AUTO_PROVIDER_ID].options.baseURL, /^http:\/\/127\.0\.0\.1:\d+\/p\/mw-auto$/);
    assert.deepEqual(Object.keys(providers[AUTO_PROVIDER_ID].models), [AUTO_MODEL_ID]);
    assert.equal(
      providers[`${AUTO_PROVIDER_ID}-user`].options.baseURL,
      "https://external.example.test/v1",
    );
    assert.equal(
      providers[`${AUTO_PROVIDER_ID}-user-2`].options.baseURL,
      "https://user-model.example.test/v1",
    );
    assert.equal(providers[`${AUTO_PROVIDER_ID}-user-2`].options.apiKey, "user-secret");
    assert.deepEqual(
      Object.keys(providers[`${AUTO_PROVIDER_ID}-user-2`].models),
      ["user-model"],
    );

    const models = await store.listModels();
    const renamed = models.find((model) => model.name === "User · Existing Auto Name");
    assert.equal(renamed.id, `${AUTO_PROVIDER_ID}-user-2`);
    assert.equal(renamed.apiKey, "user-secret");
    assert.equal(renamed.auth.apiKey, "nested-api-key");
    assert.equal(renamed.auth.apiSecret, "nested-api-secret");
    const persisted = await readModelsState();
    assert.equal("providerIdMigrations" in persisted, false);
    const storedUser = persisted.models.find((model) => model.id === `${AUTO_PROVIDER_ID}-user-2`);
    assert.match(storedUser.apiKey, /^mw-sm4:/);
    assert.match(storedUser.auth.apiKey, /^mw-sm4:/);
    assert.match(storedUser.auth.apiSecret, /^mw-sm4:/);
    assert.doesNotMatch(JSON.stringify(storedUser), /user-secret|nested-api-key|nested-api-secret/);

    const modelsAfterFirstBoot = await readFile(modelsPath(), "utf8");
    const providersAfterFirstBoot = await readFile(providersPath(), "utf8");
    const second = await store.syncBuiltinModelProjections();
    assert.equal(second.ok, true, JSON.stringify(second.failed));
    assert.deepEqual(second.migrated, []);
    assert.equal(await readFile(modelsPath(), "utf8"), modelsAfterFirstBoot);
    assert.equal(await readFile(providersPath(), "utf8"), providersAfterFirstBoot);
  });

  it("keeps the migration marker when the target projection conflicts", async () => {
    await createPendingMigration();
    const foreign = {
      npm: "@ai-sdk/openai-compatible",
      name: "Foreign Owner",
      options: { baseURL: "https://foreign.example.test/v1", apiKey: "foreign-secret" },
      models: { foreign: { name: "Foreign" } },
    };
    const originalSource = {
      npm: "@ai-sdk/openai-compatible",
      name: "Original User Auto",
      options: { baseURL: "https://source.example.test/v1", apiKey: "source-secret" },
      models: { source: { name: "Source" } },
      custom: { mustRemain: true },
    };
    await writeFile(providersPath(), JSON.stringify({
      provider: {
        [AUTO_PROVIDER_ID]: originalSource,
        [`${AUTO_PROVIDER_ID}-user`]: foreign,
      },
    }));

    const result = await store.syncBuiltinModelProjections();
    assert.equal(result.ok, false);
    assert.ok(result.failed.some((failure) => (
      failure.id === `${AUTO_PROVIDER_ID}-user`
      && failure.stage === "provider-id-migration"
    )));
    await assertPendingMigration();
    const providers = await readProviders();
    assert.deepEqual(providers[`${AUTO_PROVIDER_ID}-user`], foreign);
    assert.deepEqual(providers[AUTO_PROVIDER_ID], originalSource);
  });

  it("preserves a pending marker through MAF, model-save, and reconciliation writes", async () => {
    await createPendingMigration();

    await store.setOfficialMaf(false);
    assert.equal((await assertPendingMigration()).officialMaf, false);

    const saved = await store.saveModels(await store.listModels());
    assert.equal(saved.ok, true);
    assert.equal(saved.projection.ok, true, saved.projection.error);
    await assertPendingMigration();

    const state = await store.listModelsWithState();
    assert.ok(state.models.some((model) => model.id === `${AUTO_PROVIDER_ID}-user`));
    await assertPendingMigration();
  });

  it("quarantines a malformed providers.jsonc and rebuilds it from models.json + built-ins", async () => {
    const malformed = '{"provider":{"mw-auto-user":{"name":"foreign"}';
    await writeFile(providersPath(), malformed);
    await writeFile(modelsPath(), JSON.stringify({
      _schema: 3,
      models: [legacyAutoModel()],
      defaultDisabled: [],
    }));

    const result = await store.syncBuiltinModelProjections();
    assert.equal(result.ok, true, JSON.stringify(result.failed));
    assert.equal(result.corruptionRecovery.ok, true);
    // 坏文件被隔离保留（现场可排查），原路径上是重建后的合法投影。
    const quarantined = result.corruptionRecovery.quarantinedPath;
    assert.ok(quarantined.startsWith(providersPath() + ".corrupt-"), quarantined);
    assert.equal(await readFile(quarantined, "utf8"), malformed);
    const providers = await readProviders();
    const builtinIds = (await store.listModels()).filter((m) => m.builtin).map((m) => m.id);
    for (const id of builtinIds) assert.ok(id in providers, `missing ${id}`);
    // 用户模型（迁移后的 mw-auto-user）也在重建的投影里。
    assert.ok(`${AUTO_PROVIDER_ID}-user` in providers, "user model missing after rebuild");
    assert.equal(providers[AUTO_PROVIDER_ID].options.baseURL.startsWith("http://127.0.0.1:"), true);
    assert.equal(
      providers[`${AUTO_PROVIDER_ID}-user`].options.baseURL,
      "https://user-model.example.test/v1",
    );
  });

  it("recovers a malformed providers.jsonc and completes a pending migration", async () => {
    await createPendingMigration();
    const malformed = '{"provider":{"mw-auto-user":{"name":"foreign"}';
    await writeFile(providersPath(), malformed);

    const result = await store.syncBuiltinModelProjections();
    assert.equal(result.ok, true, JSON.stringify(result.failed));
    assert.equal(result.corruptionRecovery.ok, true);
    assert.equal(await readFile(result.corruptionRecovery.quarantinedPath, "utf8"), malformed);
    assert.deepEqual(result.migrated, [{ from: AUTO_PROVIDER_ID, to: `${AUTO_PROVIDER_ID}-user` }]);
    assert.equal("providerIdMigrations" in await readModelsState(), false);
  });

  it("recovers the field-observed tail-truncated providers.jsonc shape", async () => {
    // 2026-08 用户现场形态：合法投影缺尾部两层闭合括号（CloseBraceExpected ×2），
    // 台账完好。自愈必须隔离 + 重建，且台账与重建产物保持一致。
    const valid = JSON.stringify({
      provider: {
        "moma-jiutian-lan-35b": {
          npm: "@ai-sdk/openai-compatible",
          name: "MoMA",
          options: { baseURL: "http://127.0.0.1:41921/p/moma-jiutian-lan-35b", apiKey: "proxy" },
          models: { "jiutian-lan-35b": { name: "jiutian-lan-35b" } },
        },
      },
    }, null, 2);
    const truncated = valid.split("\n").slice(0, -2).join("\n");
    assert.throws(() => JSON.parse(truncated), SyntaxError, "fixture must be malformed");
    await writeFile(providersPath(), truncated);

    const result = await store.syncBuiltinModelProjections();
    assert.equal(result.ok, true, JSON.stringify(result.failed));
    assert.equal(result.corruptionRecovery.ok, true);
    assert.equal(await readFile(result.corruptionRecovery.quarantinedPath, "utf8"), truncated);
    const providers = await readProviders();
    const builtinIds = (await store.listModels()).filter((m) => m.builtin).map((m) => m.id);
    for (const id of builtinIds) assert.ok(id in providers, `missing ${id}`);
  });

  it("does not trigger corruption recovery for transient read failures", async () => {
    // read-failed（权限/IO 瞬态）不是结构损坏：不得隔离路径，走原有失败路径。
    // 用同名目录触发跨平台 readFile 失败，避免 chmod 在 root/Windows 下失效。
    await rm(providersPath(), { force: true });
    await mkdir(providersPath());
    try {
      const result = await store.syncBuiltinModelProjections();
      assert.equal(result.ok, false);
      assert.equal(result.corruptionRecovery, undefined);
      assert.equal(result.failed[0].causeCode, "read-failed");
      assert.equal(result.failed[0].stage, "providers-parse");
    } finally {
      await rm(providersPath(), { recursive: true, force: true });
    }
  });

  it("purges retired built-ins and rewrites stale ones", async () => {
    // 老版本留下的投影：一个已下线的内置模型 + 一个仍存在但指向旧地址的内置模型。
    await writeFile(
      providersPath(),
      JSON.stringify({
        provider: {
          "moma-glm-5.1": {
            npm: "@ai-sdk/openai-compatible",
            name: "MoMA",
            options: { baseURL: "http://moma.hq.cmcc/largemodel/moma/api/v3", apiKey: "sk-old" },
            models: { "jiutian/glm-5.1": { name: "glm-5.1" } },
          },
          "moma-jiutian-lan-35b": {
            npm: "@ai-sdk/openai-compatible",
            name: "MoMA",
            options: { baseURL: "http://moma.hq.cmcc/largemodel/moma/api/v3", apiKey: "sk-old" },
            models: { "jiutian/jiutian-lan-35b": { name: "jiutian-lan-35b" } },
          },
        },
      }),
    );

    const result = await store.syncBuiltinModelProjections();
    assert.equal(result.ok, true, JSON.stringify(result.failed));

    const providers = await readProviders();
    // 下线的模型必须从 providers.jsonc 消失，否则模型选择器还会列出它。
    assert.equal("moma-glm-5.1" in providers, false);
    assert.ok(result.purged.includes("moma-glm-5.1"));
    // 仍在的内置模型被改写到当前定义（走本地签名代理 + 新 modelId）。
    const kept = providers["moma-jiutian-lan-35b"];
    assert.match(kept.options.baseURL, /^http:\/\/127\.0\.0\.1:\d+\/p\/moma-jiutian-lan-35b$/);
    assert.deepEqual(Object.keys(kept.models), ["jiutian-lan-35b"]);
    // 每个内置模型都投影到位。
    const builtinIds = (await store.listModels()).filter((m) => m.builtin).map((m) => m.id);
    for (const id of builtinIds) assert.ok(id in providers, `missing ${id}`);
  });

  it("renames a workspace mw-auto collision before cleaning legacy providers", async () => {
    const workspacePath = path.join(_tempDir, "workspace-auto-collision");
    const configPath = mobileworkConfigPath(workspacePath);
    await mkdir(path.dirname(configPath), { recursive: true });
    const workspaceAuto = {
      npm: "workspace-custom-provider",
      name: "Workspace Auto",
      options: {
        baseURL: "https://workspace-auto.example.test/v1",
        apiKey: "workspace-secret",
        headers: { "x-workspace": "alpha" },
      },
      models: { workspace: { name: "Workspace", custom: true } },
      arbitrary: { nested: ["kept"] },
    };
    const occupied = {
      npm: "@ai-sdk/openai-compatible",
      name: "Occupied",
      options: { baseURL: "https://occupied.example.test/v1", apiKey: "occupied-secret" },
      models: { occupied: { name: "Occupied" } },
    };
    await writeFile(configPath, JSON.stringify({
      provider: {
        [AUTO_PROVIDER_ID]: workspaceAuto,
        [`${AUTO_PROVIDER_ID}-user`]: occupied,
        "moma-glm-5.1": {
          npm: "@ai-sdk/openai-compatible",
          name: "Legacy",
          options: { baseURL: "https://legacy.example.test/v1", apiKey: "legacy-secret" },
          models: { legacy: { name: "Legacy" } },
        },
      },
      agent: { ask: { mode: "primary" } },
      skills: { paths: ["./skills"] },
    }, null, 2));

    const result = await store.syncBuiltinModelProjections({ workspacePaths: [workspacePath] });
    assert.equal(result.ok, true, JSON.stringify(result.workspaceCleanup));
    assert.deepEqual(result.workspaceCleanup[0].renamed, [
      { from: AUTO_PROVIDER_ID, to: `${AUTO_PROVIDER_ID}-user-2` },
    ]);
    assert.deepEqual(result.workspaceCleanup[0].removed, ["moma-glm-5.1"]);

    const workspaceConfig = JSON.parse(await readFile(configPath, "utf8"));
    assert.equal(AUTO_PROVIDER_ID in workspaceConfig.provider, false);
    assert.deepEqual(workspaceConfig.provider[`${AUTO_PROVIDER_ID}-user-2`], workspaceAuto);
    assert.deepEqual(workspaceConfig.provider[`${AUTO_PROVIDER_ID}-user`], occupied);
    assert.deepEqual(workspaceConfig.agent, { ask: { mode: "primary" } });
    assert.deepEqual(workspaceConfig.skills, { paths: ["./skills"] });

    const globalProviders = await readProviders();
    assert.match(globalProviders[AUTO_PROVIDER_ID].options.baseURL, /^http:\/\/127\.0\.0\.1:\d+\/p\/mw-auto$/);
    assert.deepEqual(Object.keys(globalProviders[AUTO_PROVIDER_ID].models), [AUTO_MODEL_ID]);
  });

  it("只清理当前工作区配置中的旧投影，不改其他同名配置", async () => {
    const workspacePath = path.join(_tempDir, "workspace");
    const configPath = mobileworkConfigPath(workspacePath);
    const alternateConfigPath = path.join(workspacePath, "mobilework.jsonc");
    await mkdir(path.dirname(configPath), { recursive: true });
    await writeFile(configPath, JSON.stringify({
      $schema: "https://opencode.ai/config.json",
      provider: {
        "moma-glm-5.1": {
          npm: "@ai-sdk/openai-compatible",
          name: "MoMA",
          options: { baseURL: "http://moma.hq.cmcc/largemodel/moma/api/v3", apiKey: "sk-old" },
          models: { "jiutian/glm-5.1": { name: "glm-5.1" } },
        },
        "juzhi-glm5": {
          npm: "@ai-sdk/openai-compatible",
          name: "聚智",
          options: { baseURL: "http://127.0.0.1:50436/p/juzhi-glm5", apiKey: "proxy" },
          models: { "glm-5_sort20260611163611771": { name: "GLM-5" } },
        },
      },
      agent: { ask: { mode: "primary" } },
    }, null, 2));
    await writeFile(alternateConfigPath, JSON.stringify({
      provider: {
        "moma-glm-5.1": {
          npm: "@ai-sdk/openai-compatible",
          name: "MoMA",
          options: { baseURL: "https://custom.test/v1", apiKey: "sk-user" },
          models: { "custom-model": { name: "Custom" } },
        },
      },
    }, null, 2));

    const result = await store.syncBuiltinModelProjections({ workspacePaths: [workspacePath] });
    assert.equal(result.ok, true, JSON.stringify(result.failed));
    assert.equal(result.workspaceCleanup.length, 1);
    assert.equal(result.workspaceCleanup[0].removedProviderBlock, true);

    const config = JSON.parse(await readFile(configPath, "utf8"));
    assert.equal(config.provider, undefined);
    assert.deepEqual(config.agent, { ask: { mode: "primary" } });
    const alternateConfig = JSON.parse(await readFile(alternateConfigPath, "utf8"));
    assert.ok("moma-glm-5.1" in alternateConfig.provider);
  });

  it("never adopts a retired built-in as a user model", async () => {
    // 回归：未登记的历史内置条目会被对账收养成「我的模型」，从此常驻模型选择器。
    await writeFile(
      providersPath(),
      JSON.stringify({
        provider: {
          "moma-glm-5.1": {
            npm: "@ai-sdk/openai-compatible",
            name: "MoMA",
            options: { baseURL: "http://moma.hq.cmcc/largemodel/moma/api/v3", apiKey: "sk-old" },
            models: { "jiutian/glm-5.1": { name: "glm-5.1" } },
          },
        },
      }),
    );

    const state = await store.listModelsWithState();
    assert.deepEqual(state.adopted, []);
    assert.equal(state.models.some((m) => m.id === "moma-glm-5.1"), false);
  });

  it("drops a retired built-in that an older build already adopted", async () => {
    await writeFile(
      modelsPath(),
      JSON.stringify({
        _schema: 3,
        models: [{
          id: "moma-glm-5.1",
          name: "MoMA · glm-5.1",
          baseUrl: "http://moma.hq.cmcc/largemodel/moma/api/v3",
          apiKey: "sk-old",
          modelId: "jiutian/glm-5.1",
          enabled: true,
        }],
        defaultDisabled: [],
      }),
    );

    await store.syncBuiltinModelProjections();
    assert.equal((await store.listModels()).some((m) => m.id === "moma-glm-5.1"), false);
  });

  it("projectCanonicalModelsForBoot writes user models to providers.jsonc", async () => {
    await store.syncBuiltinModelProjections();
    const userModel = {
      id: "boot-user-provider",
      name: "Boot User · Test",
      baseUrl: "https://boot-user.example.test/v1",
      apiKey: "boot-user-secret",
      modelId: "boot-model",
      enabled: true,
    };
    await store.saveModels([...(await store.listModels()), userModel]);

    const result = await store.projectCanonicalModelsForBoot();
    assert.equal(result.ok, true, JSON.stringify(result));

    const providers = await readProviders();
    assert.ok(providers["boot-user-provider"]);
    assert.deepEqual(Object.keys(providers["boot-user-provider"].models), ["boot-model"]);
  });

  // 端到端回归锁：模拟「关闭 → 重开」且签名代理换了端口。修复前每重启一次就克隆
  // 出一个指向死端口的 mw-auto-user[-N]，模型列表里堆满同名「智能推荐」。
  it("代理端口跨启动漂移时不克隆出僵尸 mw-auto", async () => {
    const first = await store.syncBuiltinModelProjections();
    assert.equal(first.ok, true, JSON.stringify(first.failed));
    const firstPort = (await readProviders())[AUTO_PROVIDER_ID].options.baseURL;

    // 第二次启动：代理拿到新端口（未持久化端口文件 → 必然是新的临时端口）。
    await stopModelProxy();
    await startModelProxy();

    const second = await store.syncBuiltinModelProjections();
    assert.equal(second.ok, true, JSON.stringify(second.failed));
    assert.deepEqual(second.migrated, [], "受管条目的端口漂移不是他人抢占");

    const providers = await readProviders();
    assert.notEqual(providers[AUTO_PROVIDER_ID].options.baseURL, firstPort, "auto 应指向新端口");
    assert.deepEqual(
      Object.keys(providers).filter((id) => id.startsWith(`${AUTO_PROVIDER_ID}-user`)),
      [],
    );
  });

  it("清理存量僵尸投影，但保留 models.json 登记的同名用户模型", async () => {
    await store.syncBuiltinModelProjections();
    const current = (await readProviders())[AUTO_PROVIDER_ID];

    // 手工植入两类条目：漂移克隆体（台账无登记）与真实用户模型（models.json 有登记）。
    const userOwned = {
      npm: "@ai-sdk/openai-compatible",
      name: "我的自动",
      options: { baseURL: "https://user-auto.example.test/v1", apiKey: "sk-user" },
      models: { auto: { name: "自动" } },
    };
    const config = JSON.parse(await readFile(providersPath(), "utf8"));
    config.provider[`${AUTO_PROVIDER_ID}-user`] = {
      ...current,
      options: { ...current.options, baseURL: "http://127.0.0.1:58392/p/mw-auto" },
    };
    config.provider[`${AUTO_PROVIDER_ID}-user-2`] = userOwned;
    await writeFile(providersPath(), JSON.stringify(config, null, 2));
    await store.saveModels([...(await store.listModels()), {
      id: `${AUTO_PROVIDER_ID}-user-2`,
      name: "我的自动",
      baseUrl: "https://user-auto.example.test/v1",
      apiKey: "sk-user",
      modelId: "auto",
      enabled: true,
    }]);

    const result = await store.syncBuiltinModelProjections();
    assert.equal(result.ok, true, JSON.stringify(result.failed));
    assert.deepEqual(result.orphanCleanup.removed, [`${AUTO_PROVIDER_ID}-user`]);

    const providers = await readProviders();
    assert.equal(`${AUTO_PROVIDER_ID}-user` in providers, false, "僵尸克隆体应被删除");
    assert.ok(providers[`${AUTO_PROVIDER_ID}-user-2`], "用户自己的模型必须保留");
  });
});


describe("账号模型隔离", () => {
  it("A → B → A 读写与删除独立，不收养无属主共享配置", async () => {
    const switchTo = async (id) => {
      await store.saveSession({ id, username: id }, true);
      runtime.setGlobalProvidersPath(path.join(_tempDir, "users", id, "config", "providers.jsonc"));
    };
    await writeFile(path.join(_tempDir, "models.json"), JSON.stringify({ _schema: 3, models: [
      { id: "legacy-shared", name: "旧共享模型", baseUrl: "https://legacy.test/v1", modelId: "legacy", enabled: true },
    ] }));
    await switchTo("account-a");
    assert.equal((await store.listModels()).some((m) => m.id === "legacy-shared"), false);
    assert.equal((await store.saveModels([{ id: "custom-a", name: "A 模型", baseUrl: "https://a.test/v1", apiKey: "a-secret", modelId: "a", enabled: true }])).ok, true);
    await store.setOfficialMaf(true);
    await switchTo("account-b");
    const bProjection = path.join(_tempDir, "users", "account-b", "config", "providers.jsonc");
    await mkdir(path.dirname(bProjection), { recursive: true });
    await writeFile(bProjection, JSON.stringify({ provider: { "mw-auto": {
      npm: "@ai-sdk/openai-compatible", name: "占用保留别名的旧自建模型",
      options: { baseURL: "https://old-auto.test/v1", apiKey: "old-auto-secret" }, models: { private: { name: "private" } },
    }, "deleted-legacy-ghost": {
      npm: "@ai-sdk/openai-compatible", name: "已从共享源删除的旧模型",
      options: { baseURL: "https://ghost.test/v1", apiKey: "ghost-secret" }, models: { ghost: { name: "ghost" } },
    }, "legacy-shared": {
      npm: "@ai-sdk/openai-compatible", name: "旧共享模型",
      options: { baseURL: "https://legacy.test/v1", apiKey: "legacy-key" },
      models: { legacy: { name: "legacy" } },
    } } }));
    const b = await store.listModelsWithState();
    assert.equal(b.models.some((m) => m.id === "legacy-shared"), false);
    assert.equal(b.models.some((m) => m.id === "deleted-legacy-ghost"), false);
    assert.equal(JSON.parse(await readFile(bProjection, "utf8")).provider["legacy-shared"], undefined);
    assert.equal((await readFile(bProjection, "utf8")).includes("old-auto-secret"), false);
    assert.equal(b.models.some((m) => m.id === "custom-a"), false);
    assert.equal(b.officialMaf, false);
    await store.saveModels([
      { id: "custom-b", name: "B 模型", baseUrl: "https://b.test/v1", apiKey: "b-secret", modelId: "b", enabled: true },
      { id: "legacy-shared", name: "B 显式新建的同名模型", baseUrl: "https://b-owned.test/v1", apiKey: "b-owned-secret", modelId: "b-owned", enabled: true },
    ]);
    await switchTo("account-a");
    const a = await store.listModelsWithState();
    assert.equal(a.models.find((m) => m.id === "custom-a").apiKey, "a-secret");
    assert.equal(a.models.some((m) => m.id === "custom-b"), false);
    assert.equal(a.officialMaf, true);
    await store.saveModels([]);
    await switchTo("account-b");
    assert.equal((await store.listModels()).find((m) => m.id === "custom-b").apiKey, "b-secret");
    const raw = await readFile(path.join(_tempDir, "users", "account-b", "models.json"), "utf8");
    assert.equal(raw.includes("b-secret"), false);
    const ownedProjection = JSON.parse(await readFile(bProjection, "utf8")).provider["legacy-shared"];
    assert.equal(ownedProjection.options.baseURL, "https://b-owned.test/v1");
    const externalProjection = JSON.parse(await readFile(bProjection, "utf8"));
    externalProjection.provider["external-after-migration"] = {
      npm: "@ai-sdk/openai-compatible", name: "B 后续添加的模型",
      options: { baseURL: "https://external-b.test/v1", apiKey: "external-b-key" },
      models: { external: { name: "external" } },
    };
    await writeFile(bProjection, JSON.stringify(externalProjection));
    await rm(path.join(_tempDir, "users", "account-b", "models.json"));
    const recovered = await store.listModelsWithState();
    assert.equal(recovered.models.find((m) => m.id === "external-after-migration").apiKey, "external-b-key");
    assert.ok(JSON.parse(await readFile(bProjection, "utf8")).provider["custom-b"]);
    assert.equal(recovered.models.some((m) => m.id === "deleted-legacy-ghost"), false);
    assert.equal(existsSync(path.join(_tempDir, "models.json")), true);
  });
});


it("登出丢弃在途模型刷新，不把旧账号结果返回给新登录", async () => {
  const previousFetch = globalThis.fetch;
  /** @type {(response: Response) => void} */
  let finish = () => { throw new Error("响应等待器尚未初始化"); };
  /** @type {() => void} */
  let started = () => { throw new Error("请求等待器尚未初始化"); };
  /** @type {Promise<Response>} */
  const pending = new Promise((resolve) => { finish = resolve; });
  /** @type {Promise<void>} */
  const entered = new Promise((resolve) => { started = resolve; });
  try {
    globalThis.fetch = async () => { started(); return pending; };
    store.setOfficialModelAuthResolver(async () => ({ accessToken: "test-token", isVip: false, redFlag: false }));
    const refresh = store.refreshOfficialModels();
    const rejected = assert.rejects(refresh, { causeCode: "execution_identity_stale" });
    await entered;
    await store.logout();
    finish(Response.json({ code: 0, data: officialModelsFixture }));
    await rejected;
  } finally { globalThis.fetch = previousFetch; }
});

});

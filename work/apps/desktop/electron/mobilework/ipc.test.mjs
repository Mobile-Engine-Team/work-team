import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";

import { mobileworkSkillsDir } from "@openwork/mobilework-paths";
import { isMobileWorkIpcErrorBody } from "@openwork/types/ipc-errors";

import { createRuntimeManager } from "../runtime.mjs";
import { readExpertCatalog } from "./expert-catalog.mjs";
import { syncExpertPackageToStore } from "./expert-global-publish.mjs";
import { ensureExpertManagerSkillFromIpc, inspectExpertManagerSkillFromIpc } from "./system-skill-ipc.mjs";
import { registerMobileWorkIpc } from "./ipc.mjs";
import { resetOidcProbeCacheForTest } from "./oidc.mjs";
import { RETIRED_EXPERT_IDS } from "./retired-experts.mjs";
import { _resetVaultKeyAdapter, setVaultKeyAdapter } from "./secret-vault.mjs";
import { _resetConfigDir, _setConfigDir, accountId, currentIdentityGeneration, currentSession, saveOidcSession } from "./store.mjs";
import { isManagedLocalWorkspacePath } from "./workspace-guard.mjs";

/**
 * @param {unknown} value
 * @returns {value is Record<string, unknown>}
 */
function isRecord(value) {
  return Boolean(value && typeof value === "object" && !Array.isArray(value));
}

/**
 * @param {Record<string, unknown>} [options]
 * @returns {(event: unknown, action: string, payload?: Record<string, unknown>) => Promise<unknown>}
 */
/**
 * IPC 分发是动态边界：每个 action 的返回结构都不同，测试里按通道各自断言，
 * 这里只能给到「任意返回」。
 * @param {Record<string, unknown>} [options]
 * @returns {(event: unknown, action: string, payload?: Record<string, unknown>) => Promise<any>}
 */
function captureMobileWorkInvoke(options = {}) {
  const state = {};
  registerMobileWorkIpc({
    handle(_channel, handler) {
      state.invoke = handler;
    },
  }, options);
  if (typeof state.invoke !== "function") throw new Error("IPC handler was not registered");
  return state.invoke;
}

test("已移除的案例 IPC 不再下载或打开资源", async () => {
  const invoke = captureMobileWorkInvoke();
  for (const action of ["assets:fetchCasePackage", "assets:openCaseResource"]) {
    const result = await invoke(null, action, {});
    assert.ok(isRecord(result));
    assert.equal(result.ok, false);
    assert.ok(isMobileWorkIpcErrorBody(result.error));
    assert.match(result.error.diagnosticMessage, new RegExp(`Unknown mobilework action: ${action}`));
  }
});

test("retired recording experts are hidden from every list without deleting personal files", async (t) => {
  const root = await mkdtemp(path.join(os.tmpdir(), "mobilework-recording-expert-visibility-"));
  const home = path.join(root, "home");
  const personalRoot = path.join(root, "personal");
  const previousHome = process.env.HOME;
  const previousUserProfile = process.env.USERPROFILE;
  const previousMyExperts = process.env.MOBILEWORK_MY_EXPERTS_DIR;
  process.env.HOME = home;
  process.env.USERPROFILE = home;
  process.env.MOBILEWORK_MY_EXPERTS_DIR = personalRoot;
  t.after(async () => {
    captureMobileWorkInvoke();
    if (previousHome === undefined) delete process.env.HOME;
    else process.env.HOME = previousHome;
    if (previousUserProfile === undefined) delete process.env.USERPROFILE;
    else process.env.USERPROFILE = previousUserProfile;
    if (previousMyExperts === undefined) delete process.env.MOBILEWORK_MY_EXPERTS_DIR;
    else process.env.MOBILEWORK_MY_EXPERTS_DIR = previousMyExperts;
    await rm(root, { recursive: true, force: true });
  });

  async function writeExpertPackage(packageDir, slug, agentId) {
    await mkdir(path.join(packageDir, ".opencode", "agents"), { recursive: true });
    await writeFile(path.join(packageDir, "expert.json"), `${JSON.stringify({
      slug,
      type: "expert",
      name: slug,
      agent: { id: agentId },
    })}\n`, "utf8");
    await writeFile(
      path.join(packageDir, ".opencode", "agents", `${agentId}.md`),
      `${agentId}\n`,
      "utf8",
    );
  }

  for (const identity of [
    ...RETIRED_EXPERT_IDS.map((slug) => ({ slug, agentId: slug })),
    { slug: "other-expert", agentId: "other-agent" },
  ]) {
    await writeExpertPackage(path.join(personalRoot, identity.slug), identity.slug, identity.agentId);
    await writeExpertPackage(
      path.join(home, ".mobilework", "experts", "installed", identity.slug),
      identity.slug,
      identity.agentId,
    );
  }

  const invoke = captureMobileWorkInvoke();
  const presets = await invoke(null, "presets:listExperts", {});
  const personal = await invoke(null, "myExperts:list", {});
  const catalog = await invoke(null, "experts:catalogList", {});
  assert.ok(isRecord(presets) && Array.isArray(presets.experts));
  assert.ok(isRecord(personal) && Array.isArray(personal.experts));
  assert.ok(isRecord(catalog) && Array.isArray(catalog.entries));
  for (const id of RETIRED_EXPERT_IDS) {
    assert.equal(presets.experts.some((entry) => entry.id === id), false);
    assert.equal(existsSync(path.join(personalRoot, id, "expert.json")), true);
  }
  assert.deepEqual(personal.experts.map((entry) => entry.id), ["other-expert"]);
  assert.deepEqual(catalog.entries.map((entry) => entry.slug), ["other-expert"]);
});

test("auth IPC clears identity before browser logout cleanup", async (t) => {
  const root = await mkdtemp(path.join(os.tmpdir(), "mobilework-ipc-auth-logout-"));
  _setConfigDir(root);
  t.after(async () => {
    captureMobileWorkInvoke();
    _resetConfigDir();
    await rm(root, { recursive: true, force: true });
  });

  const invoke = captureMobileWorkInvoke({
    async beforeAuthLogout() {
      const session = await currentSession();
      assert.equal(session.account, null);
    },
  });
  const registered = await invoke(null, "auth:register", {
    username: "logout-user",
    password: "logout-password",
    displayName: "Logout User",
  });
  assert.ok(isRecord(registered));
  assert.equal(registered.ok, true);

  const loggedIn = await invoke(null, "auth:login", {
    username: "logout-user",
    password: "logout-password",
    remember: true,
  });
  assert.ok(isRecord(loggedIn));
  assert.equal(loggedIn.ok, true);

  const loggedOut = await invoke(null, "auth:logout", {});
  assert.ok(isRecord(loggedOut));
  assert.equal(loggedOut.ok, true);
  assert.equal((await currentSession()).account, null);
});

test("manual logout revokes synchronously and a late IdP reply cannot clear a newer login", async (t) => {
  const root = await mkdtemp(path.join(os.tmpdir(), "mobilework-ipc-logout-race-"));
  _setConfigDir(root);
  setVaultKeyAdapter({ getDek: () => Buffer.from("0123456789abcdef0123456789abcdef", "hex") });
  const savedFetch = globalThis.fetch;
  const savedUrl = process.env.OIDC_BASE_URL;
  process.env.OIDC_BASE_URL = "https://idp.example.test/api";
  t.after(async () => {
    globalThis.fetch = savedFetch;
    if (savedUrl === undefined) delete process.env.OIDC_BASE_URL;
    else process.env.OIDC_BASE_URL = savedUrl;
    captureMobileWorkInvoke();
    _resetVaultKeyAdapter();
    _resetConfigDir();
    await rm(root, { recursive: true, force: true });
  });
  const account = { id: accountId("logout-race"), authType: "oidc", username: "logout-race" };
  const session = { type: "oidc", accessToken: "old-opaque-token", accessTokenExpiresAt: Date.now() + 3_600_000, claims: { sub: "logout-race" } };
  await saveOidcSession(account, session);
  let markRequested = () => {};
  /** @type {(response: Response) => void} */
  let releaseResponse = () => {};
  /** @type {Promise<void>} */
  const requested = new Promise((resolve) => { markRequested = resolve; });
  /** @type {Promise<Response>} */
  const response = new Promise((resolve) => { releaseResponse = resolve; });
  globalThis.fetch = async (url) => {
    assert.equal(new URL(String(url)).searchParams.get("access_token"), "old-opaque-token");
    assert.equal((await currentSession()).account, null, "local logout must finish before the IdP request");
    markRequested();
    return response;
  };
  const generation = currentIdentityGeneration();
  const invoke = captureMobileWorkInvoke();
  const loggingOut = invoke(null, "auth:logout", {});
  try {
    assert.equal(currentIdentityGeneration(), generation + 1, "the first async boundary must already revoke the old generation");
    await requested;
    await saveOidcSession(account, { ...session, accessToken: "new-opaque-token" });
  } finally {
    releaseResponse(Response.json({ code: 200 }));
    await loggingOut;
  }
  assert.equal((await currentSession()).oidc.accessToken, "new-opaque-token");
});

test("auth:current probes OIDC sessions: strips oidc, logs out on invalid, rides through unknown", async (t) => {
  const root = await mkdtemp(path.join(os.tmpdir(), "mobilework-ipc-auth-current-"));
  _setConfigDir(root);
  const savedFetch = globalThis.fetch;
  const savedBaseUrl = process.env.OIDC_BASE_URL;
  process.env.OIDC_BASE_URL = "http://test-idp.example.com/rbacmgr/api";
  setVaultKeyAdapter({ getDek: () => Buffer.from("0123456789abcdef0123456789abcdef", "hex") });
  t.after(async () => {
    globalThis.fetch = savedFetch;
    if (savedBaseUrl === undefined) delete process.env.OIDC_BASE_URL;
    else process.env.OIDC_BASE_URL = savedBaseUrl;
    _resetVaultKeyAdapter();
    captureMobileWorkInvoke();
    _resetConfigDir();
    await rm(root, { recursive: true, force: true });
  });

  const invoke = captureMobileWorkInvoke();
  const oidcSession = {
    type: "oidc",
    accessToken: "secret-at",
    refreshToken: null,
    idToken: null,
    accessTokenExpiresAt: Date.now() + 3_600_000,
    claims: { sub: "10086", username: "current-user", displayName: "Current User" },
    updatedAt: Date.now(),
  };
  const account = {
    id: "7205db181158",
    username: "current-user",
    displayName: "Current User",
    role: "user",
    authType: "oidc",
  };

  // valid → 账号放行，但响应绝不能携带含 accessToken 的 oidc 对象。
  globalThis.fetch = async () =>
    new Response(JSON.stringify({ code: 200, data: {} }), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  await saveOidcSession(account, oidcSession);
  /** @type {{ account?: { username?: string }, oidcValidation?: string }} */
  const valid = await invoke(null, "auth:current", {});
  assert.equal(isRecord(valid) && valid.account?.username, "current-user");
  assert.equal(isRecord(valid) && valid.oidcValidation, "valid");
  assert.equal(isRecord(valid) && "oidc" in valid, false, "oidc object must be stripped");
  assert.equal(
    isRecord(valid) && JSON.stringify(valid).includes("secret-at"),
    false,
    "access token must not leak to the renderer",
  );

  // 失效信封（云溪 code:401）→ 会话被清，返回 invalid。
  // 探活结果按 token 缓存 10s（oidc.mjs 的 PROBE_CACHE_TTL_MS）；同一 token 换 mock
  // 重新探活前必须清缓存，否则会命中上一次 valid 的复用结果（用例间隔离）。
  resetOidcProbeCacheForTest();
  await saveOidcSession(account, oidcSession);
  globalThis.fetch = async () =>
    new Response(
      JSON.stringify({
        code: 401,
        message: "暂未登录或token已经过期",
        transId: "2dd0ab3f4afc4628a3c66469d53c259c",
      }),
      { status: 200, headers: { "content-type": "application/json" } },
    );
  const invalid = await invoke(null, "auth:current", {});
  assert.deepEqual(invalid, { account: null, oidcValidation: "invalid" });
  assert.equal((await currentSession()).account, null);

  // unknown（网络不可达）→ 不登出：账号照常放行进应用，unknown 结论随响应
  // 透出（2026-08-26 决策），oidc 对象仍不下发。
  resetOidcProbeCacheForTest();
  await saveOidcSession(account, oidcSession);
  globalThis.fetch = async () => Promise.reject(new Error("ETIMEDOUT"));
  /** @type {{ account?: { username?: string }, oidcValidation?: string }} */
  const unknown = await invoke(null, "auth:current", {});
  assert.ok(isRecord(unknown) && unknown.account?.username === "current-user");
  assert.equal(isRecord(unknown) && unknown.oidcValidation, "unknown");
  assert.equal(isRecord(unknown) && "oidc" in unknown, false, "oidc object must stay stripped");
  const survivedSession = await currentSession();
  assert.equal(survivedSession.account?.username, "current-user");
  assert.ok(survivedSession.oidc, "persisted session must survive a probe network failure");
});

test("auth:current overlays digitalEmployeeDid from the skill envelope, not session.account", async (t) => {
  const root = await mkdtemp(path.join(os.tmpdir(), "mobilework-ipc-auth-did-"));
  _setConfigDir(root);
  const savedFetch = globalThis.fetch;
  const savedBaseUrl = process.env.OIDC_BASE_URL;
  process.env.OIDC_BASE_URL = "http://test-idp.example.com/rbacmgr/api";
  setVaultKeyAdapter({ getDek: () => Buffer.from("0123456789abcdef0123456789abcdef", "hex") });
  t.after(async () => {
    globalThis.fetch = savedFetch;
    if (savedBaseUrl === undefined) delete process.env.OIDC_BASE_URL;
    else process.env.OIDC_BASE_URL = savedBaseUrl;
    _resetVaultKeyAdapter();
    captureMobileWorkInvoke();
    _resetConfigDir();
    await rm(root, { recursive: true, force: true });
  });

  const invoke = captureMobileWorkInvoke();
  const account = {
    id: "7205db181158",
    username: "current-user",
    displayName: "Current User",
    role: "user",
    authType: "oidc",
  };
  await saveOidcSession(account, {
    type: "oidc",
    accessToken: "secret-at",
    refreshToken: null,
    idToken: null,
    accessTokenExpiresAt: Date.now() + 3_600_000,
    claims: { sub: "10086", username: "current-user", displayName: "Current User" },
    reportIdentity: { userId: "10086", username: "Current User" },
    userInfo: {
      id: 10086,
      digitalEmployeeDid: "did:cmt:main:rpa:0:84e3af033848e293c7f56b3a335f84d1",
      oaAccount: "oa.current",
      staffCode: "S10086",
      email: "current@example.com",
      phoneNumber: "13800000000",
    },
    updatedAt: Date.now(),
  });

  globalThis.fetch = async () =>
    new Response(JSON.stringify({ code: 200, data: {} }), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  /** @type {{ account?: { digitalEmployeeDid?: string } }} */
  const current = await invoke(null, "auth:current", {});
  assert.equal(
    isRecord(current) && current.account?.digitalEmployeeDid,
    "did:cmt:main:rpa:0:84e3af033848e293c7f56b3a335f84d1",
  );
  assert.equal(isRecord(current) && "oidc" in current, false, "oidc object must stay stripped");
  const persisted = await currentSession();
  assert.equal(persisted.account?.digitalEmployeeDid, undefined);
});

test("expert projection accepts only an exact registered local workspace root", () => {
  const roots = [path.join(os.tmpdir(), "workspace-a"), path.join(os.tmpdir(), "workspace-b")];
  assert.equal(isManagedLocalWorkspacePath(roots[0], roots), true);
  assert.equal(isManagedLocalWorkspacePath(path.join(roots[0], "nested"), roots), false);
  assert.equal(isManagedLocalWorkspacePath(path.join(os.tmpdir(), "unmanaged"), roots), false);
});

test("expert projection matches registry keys case-insensitively (mac/Linux uppercase paths)", () => {
  // 登记键经 runtime.mjs 的 normalizeWorkspaceKey 写入:全平台小写 + 正斜杠。
  // 目标是真实的大小写混合路径(~/Desktop、~/Documents 等极常见)。归一化对齐前,
  // 非 Windows 平台此断言会失败(目标不小写 → 与小写登记键永不相等)。
  const realPath = path.join(os.tmpdir(), "MobileWork", "My-Desktop-Proj");
  const registryKey = path.resolve(realPath).replace(/\\/g, "/").toLowerCase();
  assert.equal(isManagedLocalWorkspacePath(realPath, [registryKey]), true);
  assert.equal(isManagedLocalWorkspacePath(path.join(os.tmpdir(), "Other"), [registryKey]), false);
});

test("expert projection accepts a freshly server-registered local workspace before restart", async (t) => {
  const root = await mkdtemp(path.join(os.tmpdir(), "mobilework-ipc-fresh-workspace-"));
  const userDataDir = path.join(root, "user-data");
  const serverConfigPath = path.join(root, "config", "server.json");
  const runtimeWorkspace = path.join(root, "runtime-workspace");
  const freshWorkspace = path.join(root, "fresh-workspace");
  const legacyWorkspace = path.join(root, "legacy-workspace");
  const remoteWorkspace = path.join(root, "remote-workspace");
  const authorizedOnlyWorkspace = path.join(root, "authorized-only-workspace");
  const expertsRoot = path.join(root, "my-experts");
  const skillsRoot = path.join(root, "skills");
  const packageDir = path.join(expertsRoot, "fresh-workspace-expert");
  const previousEnv = {
    HOME: process.env.HOME,
    USERPROFILE: process.env.USERPROFILE,
    MOBILEWORK_MY_EXPERTS_DIR: process.env.MOBILEWORK_MY_EXPERTS_DIR,
    MOBILEWORK_SKILLS_DIR: process.env.MOBILEWORK_SKILLS_DIR,
    MOBILEWORK_SERVER_CONFIG: process.env.MOBILEWORK_SERVER_CONFIG,
  };
  // copy 发布模型的全局池/索引按 os.homedir() 解析：换 HOME 隔离，避免写真实用户目录。
  process.env.HOME = path.join(root, "home");
  process.env.USERPROFILE = path.join(root, "home");
  process.env.MOBILEWORK_MY_EXPERTS_DIR = expertsRoot;
  process.env.MOBILEWORK_SKILLS_DIR = skillsRoot;
  process.env.MOBILEWORK_SERVER_CONFIG = serverConfigPath;
  t.after(async () => {
    captureMobileWorkInvoke({ listLocalWorkspacePaths: async () => [] });
    for (const [key, value] of Object.entries(previousEnv)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    await rm(root, { recursive: true, force: true });
  });

  await mkdir(path.join(packageDir, ".opencode", "agents"), { recursive: true });
  await mkdir(freshWorkspace, { recursive: true });
  await mkdir(userDataDir, { recursive: true });
  await writeFile(path.join(packageDir, "expert.json"), `${JSON.stringify({
    slug: "fresh-workspace-expert",
    type: "expert",
    name: "Fresh workspace expert",
    agent: { id: "fresh-workspace-agent" },
  }, null, 2)}\n`, "utf8");
  await writeFile(path.join(packageDir, "opencode.json"), `${JSON.stringify({
    agent: { "fresh-workspace-agent": { mode: "primary" } },
  }, null, 2)}\n`, "utf8");
  await writeFile(
    path.join(packageDir, ".opencode", "agents", "fresh-workspace-agent.md"),
    "fresh workspace agent\n",
    "utf8",
  );
  await mkdir(path.dirname(serverConfigPath), { recursive: true });
  await writeFile(serverConfigPath, `${JSON.stringify({
    workspaces: [
      { id: "fresh", path: freshWorkspace, workspaceType: "local" },
      { id: "legacy", path: legacyWorkspace },
      { id: "remote", path: remoteWorkspace, workspaceType: "remote" },
    ],
    authorizedRoots: [freshWorkspace, authorizedOnlyWorkspace],
  }, null, 2)}\n`, "utf8");
  await writeFile(path.join(userDataDir, "openwork-server-state.json"), `${JSON.stringify({
    version: 3,
    workspacePorts: { [runtimeWorkspace]: 49_001 },
    preferredPort: 49_001,
  }, null, 2)}\n`, "utf8");

  const runtime = createRuntimeManager({
    app: {
      getPath(name) {
        if (name === "home") return path.join(root, "home");
        if (name === "userData") return userDataDir;
        if (name === "exe") return path.join(root, "MobileWork");
        throw new Error(`Unexpected app path: ${name}`);
      },
    },
    desktopRoot: path.join(root, "desktop"),
  });
  const invoke = captureMobileWorkInvoke({
    listLocalWorkspacePaths: () => runtime.listKnownWorkspacePaths(),
  });
  const manifest = await invoke(null, "myExperts:list", {});
  assert.ok(isRecord(manifest));
  assert.ok(Array.isArray(manifest.experts));
  const expert = manifest.experts.find((entry) => entry.id === "fresh-workspace-expert");
  assert.ok(isRecord(expert));
  assert.equal(typeof expert.packageRevision, "string");

  const installed = await invoke(null, "engine:syncMyExpertPackage", {
    projectDir: freshWorkspace,
    slug: "fresh-workspace-expert",
    expectedRevision: expert.packageRevision,
  });
  assert.ok(isRecord(installed));
  assert.notEqual(installed.errorCode, "invalid-workspace", JSON.stringify(installed));
  assert.equal(installed.ok, true);
  assert.equal(installed.action, "installed");
  // copy 发布模型：agent 进全局池（假 HOME 下），工作区零写入。
  assert.equal(
    existsSync(path.join(root, "home", ".mobilework", "skills-activated", "agents", "fresh-workspace-agent.md")),
    true,
  );
  assert.equal(existsSync(path.join(freshWorkspace, ".opencode")), false);

  const knownPaths = await runtime.listKnownWorkspacePaths();
  assert.equal(knownPaths.includes(runtimeWorkspace), true);
  assert.equal(knownPaths.includes(freshWorkspace), true);
  assert.equal(knownPaths.includes(legacyWorkspace), true);
  assert.equal(knownPaths.includes(remoteWorkspace), false);
  assert.equal(knownPaths.includes(authorizedOnlyWorkspace), false);

  for (const projectDir of [remoteWorkspace, authorizedOnlyWorkspace]) {
    const rejected = await invoke(null, "engine:syncMyExpertPackage", {
      projectDir,
      slug: "fresh-workspace-expert",
      expectedRevision: expert.packageRevision,
    });
    assert.ok(isRecord(rejected));
    assert.equal(rejected.ok, false);
    assert.equal(rejected.errorCode, "invalid-workspace");
  }

  await writeFile(serverConfigPath, "{ invalid json", "utf8");
  const malformedConfigPaths = await runtime.listKnownWorkspacePaths();
  assert.equal(malformedConfigPaths.includes(runtimeWorkspace), true);
  assert.equal(malformedConfigPaths.includes(freshWorkspace), false);
  await rm(serverConfigPath);
  const missingConfigPaths = await runtime.listKnownWorkspacePaths();
  assert.equal(missingConfigPaths.includes(runtimeWorkspace), true);
  assert.equal(missingConfigPaths.includes(freshWorkspace), false);
});

test("asset IPC rejects incomplete renderer payloads before proxying", async () => {
  const invoke = captureMobileWorkInvoke();

  const fetchResult = await invoke(null, "assets:fetch", {});
  assert.ok(isRecord(fetchResult) && isMobileWorkIpcErrorBody(fetchResult.error));
  assert.equal(fetchResult.error.code, "MW109000001");
  assert.equal(fetchResult.error.causeCode, "assets:fetch");
  assert.equal(fetchResult.error.diagnosticMessage, "资产请求路径为空");
});

test("asset IPC scopes download progress to the invoking renderer", async (t) => {
  const root = await mkdtemp(path.join(os.tmpdir(), "mobilework-ipc-assets-"));
  const previousFetch = globalThis.fetch;
  const previousToken = process.env.MOBILEWORK_ASSETS_API_TOKEN;
  const events = [];
  _setConfigDir(path.join(root, "store"));
  process.env.MOBILEWORK_ASSETS_API_TOKEN = "test-token";
  globalThis.fetch = async () => new Response(
    new Uint8Array([1, 2, 3]),
    {
      status: 200,
      headers: {
        "content-length": "3",
        "content-type": "application/octet-stream",
      },
    },
  );
  t.after(async () => {
    globalThis.fetch = previousFetch;
    if (previousToken === undefined) delete process.env.MOBILEWORK_ASSETS_API_TOKEN;
    else process.env.MOBILEWORK_ASSETS_API_TOKEN = previousToken;
    _resetConfigDir();
    await rm(root, { recursive: true, force: true });
  });

  const invoke = captureMobileWorkInvoke();
  const sender = {
    send(channel, payload) {
      events.push({ channel, payload });
    },
  };
  const result = await invoke(
    { sender },
    "assets:fetch",
    {
      path: "/asset/api/v1/admin/test-progress",
      downloadId: " download-a ",
    },
  );

  assert.equal(isRecord(result) && result.ok === true, true);
  assert.deepEqual(events.at(-1), {
    channel: "assets:download-progress",
    payload: { downloadId: "download-a", loaded: 3, total: 3 },
  });

  const withoutEvent = await invoke(
    null,
    "assets:fetch",
    {
      path: "/asset/api/v1/admin/test-without-event",
      downloadId: "download-b",
    },
  );
  assert.equal(isRecord(withoutEvent) && withoutEvent.ok === true, true);
  assert.equal(events.length, 1);
});

test("expert-manager IPC ignores caller ids and does not require a workspace", async () => {
  const previousHome = process.env.HOME;
  const previousUserProfile = process.env.USERPROFILE;
  const root = await mkdtemp(path.join(os.tmpdir(), "mobilework-ipc-"));
  const home = path.join(root, "home");
  process.env.HOME = home;
  process.env.USERPROFILE = home;
  try {
    const before = await inspectExpertManagerSkillFromIpc({ id: "tencent-docs" });
    const result = await ensureExpertManagerSkillFromIpc({
      id: "tencent-docs",
      projectDir: path.join(root, "workspace"),
    });
    const skillsDir = mobileworkSkillsDir(home);
    const after = await inspectExpertManagerSkillFromIpc({ projectDir: path.join(root, "elsewhere") });

    assert.ok("installed" in before && "healthy" in before);
    assert.deepEqual({ installed: before.installed, healthy: before.healthy }, { installed: false, healthy: false });
    assert.equal(result.ok, true);
    assert.equal(result.id, "mobilework-expert-manager");
    assert.equal(existsSync(path.join(skillsDir, "mobilework-expert-manager", "SKILL.md")), true);
    assert.equal(existsSync(path.join(skillsDir, "tencent-docs")), false);
    assert.ok("installed" in after && "healthy" in after);
    assert.deepEqual({ installed: after.installed, healthy: after.healthy }, { installed: true, healthy: true });
  } finally {
    if (previousHome === undefined) delete process.env.HOME;
    else process.env.HOME = previousHome;
    if (previousUserProfile === undefined) delete process.env.USERPROFILE;
    else process.env.USERPROFILE = previousUserProfile;
    await rm(root, { recursive: true, force: true });
  }
});

test("mobilework-skill-creator IPC migrates skill-manager and every account registry", async () => {
  const previousHome = process.env.HOME;
  const previousUserProfile = process.env.USERPROFILE;
  const root = await mkdtemp(path.join(os.tmpdir(), "mobilework-skill-creator-ipc-"));
  const home = path.join(root, "home");
  const workspace = path.join(root, "workspace");
  const configDir = path.join(root, "config");
  const registryFile = path.join(configDir, "data", "account-a", "skills", "registry.json");
  process.env.HOME = home;
  process.env.USERPROFILE = home;
  _setConfigDir(configDir);
  try {
    await mkdir(workspace, { recursive: true });
    await mkdir(path.dirname(registryFile), { recursive: true });
    await writeFile(registryFile, JSON.stringify({
      "skill-manager": {
        installed: true,
        enabled: false,
        custom: { id: "skill-manager", name: "skill-manager" },
      },
    }), "utf8");
    const invoke = captureMobileWorkInvoke();

    const installedLegacy = await invoke(null, "engine:installSkillPackage", {
      projectDir: workspace,
      id: "skill-manager",
    });
    assert.ok(isRecord(installedLegacy));
    assert.equal(installedLegacy.ok, true);
    const inspection = await invoke(null, "engine:inspectSkillManagerMigration", {});
    assert.ok(isRecord(inspection));
    assert.equal(inspection.state, "legacy-aligned");
    assert.equal(inspection.legacyId, "skill-manager");

    const migrated = await invoke(null, "engine:migrateLegacySkillManager", {
      mode: "bundled",
    });
    assert.ok(isRecord(migrated));
    assert.equal(migrated.ok, true);
    assert.ok(isRecord(migrated.registryMigration));
    assert.equal(migrated.registryMigration.migrated, 1);
    const registry = JSON.parse(await readFile(registryFile, "utf8"));
    assert.equal(registry["skill-manager"].enabled, false);
    assert.equal(registry["mobilework-skill-creator"].enabled, false);
    assert.equal(registry["mobilework-skill-creator"].custom.id, "mobilework-skill-creator");
    assert.equal(
      existsSync(path.join(mobileworkSkillsDir(home), "skill-manager", "SKILL.md")),
      true,
    );
    assert.equal(
      existsSync(path.join(mobileworkSkillsDir(home), "mobilework-skill-creator", "SKILL.md")),
      true,
    );
  } finally {
    _resetConfigDir();
    if (previousHome === undefined) delete process.env.HOME;
    else process.env.HOME = previousHome;
    if (previousUserProfile === undefined) delete process.env.USERPROFILE;
    else process.env.USERPROFILE = previousUserProfile;
    await rm(root, { recursive: true, force: true });
  }
});

test("my-experts delete IPC ignores renderer paths and removes only the trusted package", async () => {
  const previousRoot = process.env.MOBILEWORK_MY_EXPERTS_DIR;
  const previousHome = process.env.HOME;
  const previousUserProfile = process.env.USERPROFILE;
  const root = await mkdtemp(path.join(os.tmpdir(), "mobilework-delete-ipc-"));
  const home = path.join(root, "home");
  const expertsRoot = path.join(root, "my-experts");
  const packageDir = path.join(expertsRoot, "contract-review");
  const outsideFile = path.join(root, "outside.txt");
  process.env.HOME = home;
  process.env.USERPROFILE = home;
  process.env.MOBILEWORK_MY_EXPERTS_DIR = expertsRoot;
  try {
    await mkdir(path.join(packageDir, ".opencode", "agents"), { recursive: true });
    await writeFile(path.join(packageDir, "expert.json"), JSON.stringify({
      slug: "contract-review",
      type: "expert",
      name: "合同审查专家",
      agent: { id: "contract-reviewer" },
    }), "utf8");
    await writeFile(path.join(packageDir, ".opencode", "agents", "contract-reviewer.md"), "agent\n", "utf8");
    await writeFile(outsideFile, "keep\n", "utf8");

    // 先把包发布到全局池 + 索引，验证删除会联动回收。
    const synced = await syncExpertPackageToStore({ kind: "personal", slug: "contract-review", packageDir, homeDir: home });
    assert.equal(synced.ok, true);
    const poolFile = path.join(home, ".mobilework", "skills-activated", "agents", "contract-reviewer.md");
    assert.equal(existsSync(poolFile), true);

    const invoke = captureMobileWorkInvoke();
    const manifest = await invoke(null, "myExperts:list", {});
    assert.ok(isRecord(manifest));
    assert.ok(Array.isArray(manifest.experts));
    const expert = manifest.experts[0];
    assert.ok(isRecord(expert));
    assert.equal(typeof expert.packageRevision, "string");
    const result = await invoke(null, "myExperts:delete", {
      slug: "contract-review",
      expectedKind: "expert",
      expectedRevision: expert.packageRevision,
      packageDir: outsideFile,
    });

    assert.ok(isRecord(result));
    assert.deepEqual({ ok: result.ok, action: result.action }, { ok: true, action: "deleted" });
    assert.equal(existsSync(packageDir), false);
    assert.equal(existsSync(outsideFile), true);
    // 联动回收：池文件删除、索引条目移除。
    assert.equal(existsSync(poolFile), false);
    const catalog = await readExpertCatalog({ homeDir: home });
    assert.equal(catalog?.entries?.["personal:contract-review"], undefined);
  } finally {
    if (previousRoot === undefined) delete process.env.MOBILEWORK_MY_EXPERTS_DIR;
    else process.env.MOBILEWORK_MY_EXPERTS_DIR = previousRoot;
    if (previousHome === undefined) delete process.env.HOME;
    else process.env.HOME = previousHome;
    if (previousUserProfile === undefined) delete process.env.USERPROFILE;
    else process.env.USERPROFILE = previousUserProfile;
    await rm(root, { recursive: true, force: true });
  }
});

test("IPC dispatcher exercises local account, automation, engine, and preset routes", async () => {
  const previousHome = process.env.HOME;
  const previousUserProfile = process.env.USERPROFILE;
  const previousSkillsDir = process.env.MOBILEWORK_SKILLS_DIR;
  const previousExpertsDir = process.env.MOBILEWORK_MY_EXPERTS_DIR;
  const root = await mkdtemp(path.join(os.tmpdir(), "mobilework-ipc-dispatch-"));
  const home = path.join(root, "home");
  const configDir = path.join(root, "config");
  const workspace = path.join(root, "workspace");
  const skillsDir = path.join(root, "skills");
  const expertsDir = path.join(root, "my-experts");
  process.env.HOME = home;
  process.env.USERPROFILE = home;
  process.env.MOBILEWORK_SKILLS_DIR = skillsDir;
  process.env.MOBILEWORK_MY_EXPERTS_DIR = expertsDir;
  _setConfigDir(configDir);
  await mkdir(workspace, { recursive: true });

  let openedExternal = "";
  const invoke = captureMobileWorkInvoke({
    listLocalWorkspacePaths: async () => [workspace],
    shell: {
      async openPath() {
        return "";
      },
      async openExternal(url) {
        openedExternal = url;
      },
    },
  });

  try {
    const accountList = await invoke(null, "auth:list", {});
    assert.ok(isRecord(accountList));
    assert.ok(Array.isArray(accountList.accounts));
    assert.deepEqual(await invoke(null, "auth:oidc:cancel", {}), { ok: true });
    await invoke(null, "auth:current", {});
    const oidcToken = await invoke(null, "auth:oidc:token", {});
    assert.ok(isRecord(oidcToken));
    assert.equal(oidcToken.ok, false);
    assert.ok(oidcToken.error);
    await invoke(null, "auth:logout", {});
    // 序号 61：account:openExternal 会拼 access_token，必须先过主进程 SSOT origin
    // allowlist；渲染层传入的任意 origin 在拼 token 前就被拒绝。
    const untrustedExternal = await invoke(null, "account:openExternal", {
      url: "https://example.com/account",
    });
    assert.equal(isRecord(untrustedExternal) && untrustedExternal.ok, false);
    assert.ok(isRecord(untrustedExternal) && isMobileWorkIpcErrorBody(untrustedExternal.error));
    assert.equal(untrustedExternal.error.diagnosticMessage, "仅允许打开门户/账号相关地址");
    assert.equal(openedExternal, "");

    // 允许 origin（网关 SSOT 派生）保持既有“未登录”行为，不因收紧而误伤。
    const previousCmccBase = process.env.CMCC_BASE;
    process.env.CMCC_BASE = "http://gw.example.test:9070";
    try {
      const trustedExternal = await invoke(null, "account:openExternal", {
        url: "http://gw.example.test:9070/mw2yunxi/api/bbsweb/#/agentCenter/myUsage?platform=mobilework",
      });
      assert.equal(isRecord(trustedExternal) && trustedExternal.ok, false);
      assert.ok(isRecord(trustedExternal) && isMobileWorkIpcErrorBody(trustedExternal.error));
      assert.equal(trustedExternal.error.diagnosticMessage, "未登录或登录已过期");
      assert.equal(openedExternal, "");
    } finally {
      if (previousCmccBase === undefined) delete process.env.CMCC_BASE;
      else process.env.CMCC_BASE = previousCmccBase;
    }

    await invoke(null, "models:list", {});
    await invoke(null, "models:setOfficialMaf", { enabled: false });
    await invoke(null, "models:save", { models: [] });

    assert.deepEqual(
      await invoke(null, "store:write", {
        accountId: "coverage-account",
        path: "coverage/value.json",
        value: { value: 1 },
      }),
      { ok: true },
    );
    assert.deepEqual(
      await invoke(null, "store:read", {
        accountId: "coverage-account",
        path: "coverage/value.json",
        fallback: null,
      }),
      { value: { value: 1 } },
    );
    const directory = await invoke(null, "store:listDir", {
      accountId: "coverage-account",
      path: "coverage",
    });
    assert.ok(isRecord(directory));
    assert.ok(Array.isArray(directory.entries));

    const metric = {
      type: "task",
      name: "coverage",
      instanceId: "coverage-1",
      status: "completed",
      tokensInput: 1,
      tokensOutput: 2,
      durationMs: 3,
      ts: Date.now(),
    };
    assert.deepEqual(
      await invoke(null, "metrics:record", {
        accountId: "coverage-account",
        event: metric,
      }),
      { ok: true },
    );
    await invoke(null, "metrics:overview", { accountId: "coverage-account" });
    await invoke(null, "metrics:agents", { accountId: "coverage-account" });
    const csv = await invoke(null, "metrics:exportCsv", { accountId: "coverage-account" });
    assert.ok(isRecord(csv));
    assert.equal(typeof csv.csv, "string");

    const now = Date.now();
    const job = {
      id: "coverage-job",
      name: "Coverage job",
      cron: "* * * * *",
      enabled: true,
    };
    await invoke(null, "automation:save", { accountId: "coverage-account", job });
    await invoke(null, "automation:list", { accountId: "coverage-account" });
    await invoke(null, "automation:patch", {
      accountId: "coverage-account",
      jobId: job.id,
      patch: { lastRunAt: now },
    });
    await invoke(null, "automation:linkSession", {
      accountId: "coverage-account",
      jobId: job.id,
      link: { sessionId: "coverage-session", workspaceId: "coverage-workspace" },
    });
    await invoke(null, "automation:unlinkSession", {
      accountId: "coverage-account",
      jobId: job.id,
      sessionId: "coverage-session",
    });
    await invoke(null, "automation:setEnabled", {
      accountId: "coverage-account",
      jobId: job.id,
      enabled: false,
    });
    await invoke(null, "automation:recordRun", {
      accountId: "coverage-account",
      run: { jobId: job.id, jobName: job.name, status: "running", ts: now },
    });
    await invoke(null, "automation:updateRun", {
      accountId: "coverage-account",
      jobId: job.id,
      runTs: now,
      patch: { status: "completed" },
    });
    await invoke(null, "automation:runs", { accountId: "coverage-account" });
    await invoke(null, "automation:calendar", {
      accountId: "coverage-account",
      fromTs: now - 60_000,
      toTs: now + 60_000,
    });
    await invoke(null, "automation:next", {
      accountId: "coverage-account",
      jobId: job.id,
    });
    await invoke(null, "automation:deleteRun", {
      accountId: "coverage-account",
      jobId: job.id,
      runTs: now,
    });
    await invoke(null, "automation:deleteRunsForJob", {
      accountId: "coverage-account",
      jobId: job.id,
    });
    await invoke(null, "automation:delete", {
      accountId: "coverage-account",
      jobId: job.id,
    });

    await invoke(null, "engine:createSkill", {
      projectDir: workspace,
      skill: {
        id: "ipc-coverage",
        name: "IPC coverage",
        description: "Exercise the IPC dispatcher",
      },
    });
    await invoke(null, "engine:listSkills", { projectDir: workspace });
    await invoke(null, "engine:writeSkillFile", {
      projectDir: workspace,
      id: "ipc-coverage",
      content: "---\nname: ipc-coverage\ndescription: IPC coverage\n---\n",
      overwrite: true,
    });
    await invoke(null, "engine:inspectSkillPackage", {
      projectDir: workspace,
      id: "ipc-coverage",
    });
    await invoke(null, "engine:registerConnector", {
      projectDir: workspace,
      serverName: "coverage",
      server: { type: "remote", url: "https://example.com/mcp", enabled: true },
    });
    await invoke(null, "engine:removeConnector", {
      projectDir: workspace,
      serverName: "coverage",
    });
    await invoke(null, "engine:registerModelProvider", {
      projectDir: workspace,
      provider: {
        id: "coverage-provider",
        name: "Coverage provider",
        baseURL: "https://example.com/v1",
        apiKey: "test-only",
        model: "coverage-model",
      },
    });
    await invoke(null, "engine:installExpert", {
      projectDir: workspace,
      slug: "missing-expert",
    });
    await invoke(null, "engine:installTeam", {
      projectDir: workspace,
      slug: "missing-team",
    });
    await invoke(null, "engine:inspectMyExpert", { slug: "missing-expert" });
    await invoke(null, "expertManager:context", {
      slug: "missing-expert",
      expectedRevision: "missing",
    });
    await invoke(null, "expertManager:commit", { proposalId: "missing" });
    await invoke(null, "expertManager:cancel", { proposalId: "missing" });
    await invoke(null, "engine:syncMyExpertPackage", {
      projectDir: path.join(root, "unmanaged"),
      slug: "missing-expert",
      expectedRevision: "missing",
    });
    await invoke(null, "engine:installSkillPackage", {
      projectDir: workspace,
      id: "missing-skill",
    });
    await invoke(null, "engine:inspectMobileWorkSkillCreatorMigration", {});
    await invoke(null, "engine:installSkillZipPackage", {
      projectDir: workspace,
      zipBase64: "",
    });
    await invoke(null, "engine:installPresetZipPackage", {
      projectDir: workspace,
      zipBase64: "",
    });
    await invoke(null, "experts:inspect", {
      assetId: "missing",
      packageVersion: "1",
    });
    await invoke(null, "experts:finalize", {
      assetId: "missing",
      packageVersion: "1",
    });
    await invoke(null, "engine:inspectExpertManagerSkill", {});
    await invoke(null, "engine:installUserSkillPackage", {
      projectDir: workspace,
      id: "missing-skill",
    });
    await invoke(null, "engine:removeSkill", {
      projectDir: workspace,
      id: "ipc-coverage",
    });

    const presets = await invoke(null, "presets:list", {});
    assert.ok(isRecord(presets));
    await invoke(null, "presets:listTeams", {});
    await invoke(null, "presets:listExperts", {});
    await invoke(null, "presets:expertContent", { id: "missing-expert" });
    const assetMapping = await invoke(null, "presets:assetMapping", {});
    assert.ok(isRecord(assetMapping));
    assert.ok(isRecord(assetMapping.mapping));

    // preset-versions.json 读写（动态更新，PRD §3.3）：空读 → 非法入参 ok:false → 合法写回读。
    const emptyRecords = await invoke(null, "presets:readVersionRecords", {});
    assert.ok(isRecord(emptyRecords));
    assert.equal(emptyRecords.ok, true);
    assert.ok(isRecord(emptyRecords.records));
    const invalidWrite = await invoke(null, "presets:writeVersionRecord", {
      assetId: "  ",
      record: { version: "1.0.0", checkedAt: 1 },
    });
    assert.equal(isRecord(invalidWrite) && invalidWrite.ok, false);
    const validWrite = await invoke(null, "presets:writeVersionRecord", {
      assetId: "ipc-dispatch-asset",
      record: { version: "1.2.0", checkedAt: 123, failCount: 2 },
    });
    assert.equal(isRecord(validWrite) && validWrite.ok, true);
    const rereadRecords = await invoke(null, "presets:readVersionRecords", {});
    assert.ok(isRecord(rereadRecords));
    assert.ok(isRecord(rereadRecords.records));
    assert.deepEqual(rereadRecords.records["ipc-dispatch-asset"], {
      version: "1.2.0",
      checkedAt: 123,
      failCount: 2,
    });
    await invoke(null, "myExperts:list", {});
    await invoke(null, "maf:config", {});

    // 专家统一存储 IPC（PRD §12）：空索引幂等读、卸载参数校验、视图裁剪。
    const emptyCatalog = await invoke(null, "experts:catalogList", {});
    assert.ok(isRecord(emptyCatalog));
    assert.equal(emptyCatalog.ok, true);
    assert.deepEqual(emptyCatalog.entries, []);

    const badId = await invoke(null, "experts:uninstall", { catalogId: "not-a-catalog-id" });
    assert.ok(isRecord(badId));
    assert.equal(badId.ok, false);
    assert.equal(badId.errorCode, "invalid-catalog-id");

    const traversal = await invoke(null, "experts:uninstall", { catalogId: "installed:../evil" });
    assert.ok(isRecord(traversal));
    assert.equal(traversal.ok, false);
    assert.equal(traversal.errorCode, "invalid-catalog-id");

    const personal = await invoke(null, "experts:uninstall", { catalogId: "personal:whatever" });
    assert.ok(isRecord(personal));
    assert.equal(personal.ok, false);
    assert.equal(personal.errorCode, "use-my-experts-delete");

    const missing = await invoke(null, "experts:uninstall", { catalogId: "installed:missing" });
    assert.ok(isRecord(missing));
    assert.equal(missing.ok, true);
    assert.deepEqual(missing.removed, []);
    assert.deepEqual(missing.skipped, []);

    // 装一个 installed 包再走 catalogList：条目可见且不带内部字段，随后卸载成功。
    const coveragePackageDir = path.join(home, ".mobilework", "experts", "installed", "coverage-expert");
    await mkdir(path.join(coveragePackageDir, ".opencode", "agents"), { recursive: true });
    await writeFile(path.join(coveragePackageDir, "expert.json"), JSON.stringify({
      slug: "coverage-expert",
      type: "expert",
      name: "IPC coverage expert",
      agent: { id: "coverage-expert-agent" },
    }), "utf8");
    await writeFile(
      path.join(coveragePackageDir, ".opencode", "agents", "coverage-expert-agent.md"),
      "coverage agent\n",
      "utf8",
    );
    const synced = await syncExpertPackageToStore({
      kind: "installed",
      slug: "coverage-expert",
      packageDir: coveragePackageDir,
      homeDir: home,
    });
    assert.equal(synced.ok, true);

    const catalog = await invoke(null, "experts:catalogList", {});
    assert.ok(isRecord(catalog));
    assert.equal(catalog.ok, true);
    assert.ok(Array.isArray(catalog.entries));
    const entry = catalog.entries.find((item) => isRecord(item) && item.id === "installed:coverage-expert");
    assert.ok(isRecord(entry));
    assert.equal(entry.kind, "installed");
    assert.equal(entry.slug, "coverage-expert");
    assert.equal(entry.packageType, "expert");
    assert.equal(entry.primaryAgentId, "coverage-expert-agent");
    assert.deepEqual(entry.agentIds, ["coverage-expert-agent"]);
    assert.equal(entry.memberCount, 1);
    assert.equal("globalAgentFiles" in entry, false);
    assert.equal("packagePath" in entry, false);

    const uninstalled = await invoke(null, "experts:uninstall", { catalogId: "installed:coverage-expert" });
    assert.ok(isRecord(uninstalled));
    assert.equal(uninstalled.ok, true);
    assert.deepEqual(uninstalled.removed, ["coverage-expert-agent.md"]);
    assert.equal(existsSync(coveragePackageDir), false);
    const afterUninstall = await invoke(null, "experts:catalogList", {});
    assert.ok(isRecord(afterUninstall));
    assert.deepEqual(afterUninstall.entries, []);

    const unknown = await invoke(null, "coverage:unknown", {});
    assert.ok(isRecord(unknown));
    assert.equal(unknown.ok, false);
    assert.ok(isMobileWorkIpcErrorBody(unknown.error));
    assert.equal(unknown.error.causeCode, "coverage:unknown");
    assert.match(unknown.error.diagnosticMessage, /Unknown mobilework action/);
  } finally {
    _resetConfigDir();
    if (previousHome === undefined) delete process.env.HOME;
    else process.env.HOME = previousHome;
    if (previousUserProfile === undefined) delete process.env.USERPROFILE;
    else process.env.USERPROFILE = previousUserProfile;
    if (previousSkillsDir === undefined) delete process.env.MOBILEWORK_SKILLS_DIR;
    else process.env.MOBILEWORK_SKILLS_DIR = previousSkillsDir;
    if (previousExpertsDir === undefined) delete process.env.MOBILEWORK_MY_EXPERTS_DIR;
    else process.env.MOBILEWORK_MY_EXPERTS_DIR = previousExpertsDir;
    await rm(root, { recursive: true, force: true });
  }
});

test("modelPolicy:prepareSession validates payload, forwards to wiring, and fails explicitly when unassembled", async () => {
  /** @type {Array<Record<string, unknown>>} */
  const calls = [];
  const invoke = captureMobileWorkInvoke({
    modelPolicy: {
      prepareSession: async (input) => {
        calls.push(input);
        return {
          ok: true,
          capabilityId: input.capabilityId,
          policies: [{ id: "auto-router-allowed-models", cached: false }],
        };
      },
    },
  });

  // 合法载荷：去掉首尾空白后原样委托给装配实现，结果原样返回。
  const forwarded = await invoke(null, "modelPolicy:prepareSession", {
    sessionId: "  session-1  ",
    capabilityId: " deep-insight ",
  });
  assert.deepEqual(forwarded, {
    ok: true,
    capabilityId: "deep-insight",
    policies: [{ id: "auto-router-allowed-models", cached: false }],
  });
  assert.deepEqual(calls, [{ sessionId: "session-1", capabilityId: "deep-insight" }]);

  // 非法载荷：主进程直接判失败，不调用装配实现。
  const badPayloads = [
    undefined,
    null,
    {},
    { sessionId: "session-1" },
    { capabilityId: "deep-insight" },
    { sessionId: "   ", capabilityId: "deep-insight" },
    { sessionId: "session-1", capabilityId: "  " },
  ];
  for (const badPayload of badPayloads) {
    const invalid = await invoke(null, "modelPolicy:prepareSession", badPayload);
    assert.ok(isRecord(invalid));
    assert.equal(invalid.ok, false);
    assert.equal(invalid.errorCode, "invalid-payload");
    assert.ok(isMobileWorkIpcErrorBody(invalid.error));
  }
  assert.equal(calls.length, 1);

  // 装配实现返回的业务失败（如能力未登记）原样透传，由统一边界归一错误体。
  const failing = captureMobileWorkInvoke({
    modelPolicy: {
      prepareSession: async () => ({
        ok: false,
        errorCode: "unknown-capability",
        error: "未登记的模型策略能力。",
      }),
    },
  });
  const failure = await failing(null, "modelPolicy:prepareSession", {
    sessionId: "session-1",
    capabilityId: "not-registered",
  });
  assert.ok(isRecord(failure));
  assert.equal(failure.ok, false);
  assert.equal(failure.errorCode, "unknown-capability");
  assert.ok(isMobileWorkIpcErrorBody(failure.error));

  // 未装配（独立主进程/测试环境）：明确失败而不是抛异常。
  const unassembled = captureMobileWorkInvoke();
  const unavailable = await unassembled(null, "modelPolicy:prepareSession", {
    sessionId: "session-1",
    capabilityId: "deep-insight",
  });
  assert.ok(isRecord(unavailable));
  assert.equal(unavailable.ok, false);
  assert.equal(unavailable.errorCode, "model-policy-unavailable");
  assert.ok(isMobileWorkIpcErrorBody(unavailable.error));
});

test("modelPolicy:forgetSession validates payload, forwards to wiring, and fails explicitly when unassembled", async () => {
  /** @type {Array<Record<string, unknown>>} */
  const calls = [];
  const invoke = captureMobileWorkInvoke({
    modelPolicy: {
      prepareSession: async () => ({ ok: true }),
      forgetSession: async (input) => {
        calls.push(input);
        return { ok: true, cleared: true };
      },
    },
  });

  // 合法载荷：去掉首尾空白后委托解绑实现，结果原样返回。
  const forwarded = await invoke(null, "modelPolicy:forgetSession", { sessionId: " session-1 " });
  assert.deepEqual(forwarded, { ok: true, cleared: true });
  assert.deepEqual(calls, [{ sessionId: "session-1" }]);

  // 非法载荷：直接判失败，不调用装配实现。
  for (const badPayload of [undefined, null, {}, { sessionId: "   " }, { sessionId: 42 }]) {
    const invalid = await invoke(null, "modelPolicy:forgetSession", badPayload);
    assert.ok(isRecord(invalid));
    assert.equal(invalid.ok, false);
    assert.equal(invalid.errorCode, "invalid-payload");
    assert.ok(isMobileWorkIpcErrorBody(invalid.error));
  }
  assert.equal(calls.length, 1);

  // 装配了 prepareSession 但没提供 forgetSession：明确失败，不抛异常。
  const partial = captureMobileWorkInvoke({
    modelPolicy: { prepareSession: async () => ({ ok: true }) },
  });
  const unavailableForget = await partial(null, "modelPolicy:forgetSession", {
    sessionId: "session-1",
  });
  assert.ok(isRecord(unavailableForget));
  assert.equal(unavailableForget.ok, false);
  assert.equal(unavailableForget.errorCode, "model-policy-unavailable");
  assert.ok(isMobileWorkIpcErrorBody(unavailableForget.error));

  // 未装配（独立主进程/测试环境）：同样明确失败。
  const unassembled = captureMobileWorkInvoke();
  const unavailable = await unassembled(null, "modelPolicy:forgetSession", {
    sessionId: "session-1",
  });
  assert.ok(isRecord(unavailable));
  assert.equal(unavailable.ok, false);
  assert.equal(unavailable.errorCode, "model-policy-unavailable");
  assert.ok(isMobileWorkIpcErrorBody(unavailable.error));
});

test("session:contextUsage 在查询存储前拒绝畸形消息并返回规范错误体", async () => {
  const invoke = captureMobileWorkInvoke();
  for (const message of [null, {}, { info: { id: "m", role: "assistant" }, parts: [null] }]) {
    const result = await invoke({}, "session:contextUsage", { sessionId: "s", messages: [message] });
    assert.equal(result.ok, false);
    assert.ok(isMobileWorkIpcErrorBody(result.error));
  }
});

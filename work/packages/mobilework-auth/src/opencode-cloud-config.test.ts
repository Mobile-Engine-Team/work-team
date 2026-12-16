import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, relative } from "node:path";

import { createMobileworkAuthPlugin } from "./opencode-plugin";
import type { OaTicketFetch } from "./providers/oa-ticket";
import { configRequest, configResponse } from "./test-support/config-response";
const cloudFetch: OaTicketFetch = async (_url, init) => configResponse(init);

const NOW = 2_000_000_000_000;
const AUTH_SESSION_A = "a".repeat(32);
const AUTH_SESSION_B = "b".repeat(32);

function jwe(suffix = "one"): string {
  return `protected..iv.ciphertext-${suffix}.tag`;
}

function accountIdForSubject(subject: string): string {
  return createHash("sha1").update(subject.toLowerCase()).digest("hex").slice(0, 12);
}

function tokenSnapshot(
  token: string,
  options: {
    authSessionId?: string;
    subject?: string;
    accessTokenExpiresAt?: number;
  } = {},
): string {
  return JSON.stringify({
    token,
    authSessionId: options.authSessionId ?? AUTH_SESSION_A,
    subject: options.subject ?? "user-a",
    accessTokenExpiresAt: options.accessTokenExpiresAt ?? NOW + 600_000,
  });
}

type DeclarationOptions = {
  requiredAll?: string[];
  requiredAny?: string[][];
  optional?: string[];
};

function skillDeclaration(skillId: string, options: DeclarationOptions = {}) {
  return { name: skillId, metadata: { mobilework: {
    authContractVersion: 1,
    authSkillId: skillId,
    requires: { tools: ["mobilework_auth_request"], env: {
      requiredAll: options.requiredAll ?? ["JWT"],
      requiredAny: options.requiredAny ?? [],
      optional: options.optional ?? [],
    } },
  } } };
}

const IDENTITY_ENV_FIELDS = [
  ["MOBILEWORK_DEPUTY_NUMBER", "oaAccount"],
  ["MOBILEWORK_STAFF_CODE", "staffCode"],
  ["MOBILEWORK_LOGIN_EMAIL", "email"],
  ["MOBILEWORK_PHONE_NUMBER", "phoneNumber"],
  ["MOBILEWORK_DIGITAL_EMPLOYEE_DID", "digitalEmployeeDid"],
] as const;

/**
 * 模拟桌面主进程写入引擎 env 的登录身份值（见 store.mjs:applySkillIdentityEnvValues）。
 * 每次调用整体重置五个身份键，模拟「引擎随登录代次重启后携带的新 env」。
 */
function writeIdentityEnv(env: NodeJS.ProcessEnv, identity: Record<string, string>): void {
  env.MOBILEWORK_AUTH_IDENTITY_GENERATION = AUTH_SESSION_A;
  for (const [envKey] of IDENTITY_ENV_FIELDS) delete env[envKey];
  for (const [envKey, field] of IDENTITY_ENV_FIELDS) {
    if (identity[field]) env[envKey] = identity[field];
  }
}

async function listTree(root: string, directory = root): Promise<string[]> {
  const result: string[] = [];
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    const path = join(directory, entry.name);
    result.push(relative(root, path).replaceAll("\\", "/"));
    if (entry.isDirectory()) result.push(...await listTree(root, path));
  }
  return result.sort();
}

describe("mobilework_auth_request plugin", () => {
  let root = "";
  let tokenPath = "";
  let accountPath = "";
  let catalogPath = "";
  let env: NodeJS.ProcessEnv;
  let initialToken = "";
  let accountId = "";

  const writeSkills = async (entries: Record<string, ReturnType<typeof skillDeclaration>>) => {
    for (const [id, declaration] of Object.entries(entries)) {
      const directory = join(root, "skills", id);
      await mkdir(directory, { recursive: true });
      await writeFile(join(directory, "SKILL.md"), "---\n" + JSON.stringify(declaration) + "\n---\nOriginal Skill body\n", "utf8");
    }
  };

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), "mobilework-auth-plugin-"));
    tokenPath = join(root, "report-token.json");
    accountPath = join(root, "current-account.json");
    accountId = accountIdForSubject("user-a");
    catalogPath = join(root, "data", accountId, "skills", "auth-catalog.json");
    initialToken = jwe();
    env = {
      MOBILEWORK_SKILLS_DIR: join(root, "skills"),
      MOBILEWORK_REPORT_TOKEN_PATH: tokenPath,
      MOBILEWORK_CURRENT_ACCOUNT_PATH: accountPath,
      MOBILEWORK_ENV_NAME: "uat",
      CMCC_BASE: "https://gateway.example.test/root",
    };

    await writeFile(tokenPath, tokenSnapshot(initialToken), "utf8");
    await writeFile(
      accountPath,
      JSON.stringify({
        authSessionId: AUTH_SESSION_A,
        account: {
          id: accountId,
          username: "zhangsan",
          displayName: "张三",
          authType: "oidc",
        },
      }),
      "utf8",
    );
    await writeSkills({ travel: skillDeclaration("travel") });
  });

  afterEach(async () => {
    await rm(root, { recursive: true, force: true });
  });

  test("真实子进程在父环境合并后仍满足未授权、授权和失败撤销的边界", async () => {
    const plugin = await createMobileworkAuthPlugin({ env, now: () => NOW, fetch: cloudFetch })();
    const inherited = { ...env };
    const inspectChild = async (sessionID?: string) => {
      const output: { env: NodeJS.ProcessEnv } = { env: {} };
      await plugin["shell.env"]({ sessionID }, output);
      const child = spawnSync(process.execPath, ["-e", `console.log(JSON.stringify(Object.fromEntries(
        ["MAIL139_AES_KEY", "MOBILEWORK_ENV_NAME", "MOBILEWORK_GATEWAY_BASE", "MOBILEWORK_SKILL_CLOUD_CONFIG_ENABLED"]
          .filter(name => Object.hasOwn(process.env, name)).map(name => [name, process.env[name]]))))`], {
        env: { ...env, ...output.env }, encoding: "utf8", windowsHide: true,
      });
      expect(child.status).toBe(0);
      return JSON.parse(child.stdout);
    };
    expect(await inspectChild()).toEqual({});
    expect(await inspectChild("e2e")).toEqual({});
    const authorize = plugin.tool.mobilework_auth_request.execute;
    const context = { sessionID: "e2e", directory: root, worktree: root };
    expect(JSON.parse(await authorize({ skill_id: "139mail-skill", env: ["MAIL139_AES_KEY"] }, context)).code).toBe("AUTHORIZED");
    expect(await inspectChild("e2e")).toEqual({
      MAIL139_AES_KEY: "fixture-MAIL139_AES_KEY",
      MOBILEWORK_ENV_NAME: "uat",
      MOBILEWORK_GATEWAY_BASE: "https://gateway.example.test",
    });
    expect(await inspectChild("another-session")).toEqual({});
    expect(JSON.parse(await authorize({ skill_id: "139mail-skill", env: ["NODE_OPTIONS"] }, context)).code).toBe("ENV_NOT_ALLOWED");
    expect(await inspectChild("e2e")).toEqual({});
    expect(env).toEqual(inherited);
  });

  test.each([false, true])("authorizes a new cloud key with no client registration (explicit=%s)", async (explicit) => {
    await writeSkills({ dynamic: skillDeclaration("dynamic", { requiredAll: ["NEW_BIZ_API_KEY"] }) });
    const calls: ReturnType<typeof configRequest>[] = [];
    const plugin = await createMobileworkAuthPlugin({ env, now: () => NOW, fetch: async (_url, init) => {
      calls.push(configRequest(init));
      return configResponse(init);
    } })();
    const result = await plugin.tool.mobilework_auth_request.execute(
      { skill_id: explicit ? "not-installed" : "dynamic", ...(explicit ? { env: ["NEW_BIZ_API_KEY"] } : {}) },
      { sessionID: "dynamic" },
    );
    expect(JSON.parse(result)).toMatchObject({
      ok: true, authorized_env: ["MOBILEWORK_ENV_NAME", "MOBILEWORK_GATEWAY_BASE", "NEW_BIZ_API_KEY"],
    });
    expect(result).not.toContain("fixture-NEW_BIZ_API_KEY");
    expect(calls.map((call) => call.configKey)).toEqual([["NEW_BIZ_API_KEY"]]);
    const shell: { env: NodeJS.ProcessEnv } = { env: {} };
    await plugin["shell.env"]({ sessionID: "dynamic" }, shell);
    expect(shell.env.NEW_BIZ_API_KEY).toBe("fixture-NEW_BIZ_API_KEY");
    expect(shell.env.JWT).toBeUndefined();
  });

  test("explicit env bypasses an obsolete invalid installed declaration", async () => {
    await writeSkills({ stale: skillDeclaration("stale", { requiredAll: ["MOBILEWORK_STAFF_UID"] }) });
    const plugin = await createMobileworkAuthPlugin({ env, now: () => NOW, fetch: cloudFetch })();
    const result = await plugin.tool.mobilework_auth_request.execute(
      { skill_id: "stale", env: ["NEW_BIZ_SECRET"] }, { sessionID: "stale" },
    );
    expect(JSON.parse(result).code).toBe("AUTHORIZED");
    const shell: { env: NodeJS.ProcessEnv } = { env: {} };
    await plugin["shell.env"]({ sessionID: "stale" }, shell);
    expect(shell.env.NEW_BIZ_SECRET).toBe("fixture-NEW_BIZ_SECRET");
    expect(shell.env.MOBILEWORK_STAFF_UID).toBeUndefined();
  });

  test("treats prototype property names as cloud keys, not client availability entries", async () => {
    const plugin = await createMobileworkAuthPlugin({ env, now: () => NOW, fetch: cloudFetch })();
    const result = await plugin.tool.mobilework_auth_request.execute(
      { skill_id: "dynamic", env: ["toString"] }, { sessionID: "prototype-name" },
    );
    expect(JSON.parse(result).code).toBe("AUTHORIZED");
    const shell: { env: NodeJS.ProcessEnv } = { env: {} };
    await plugin["shell.env"]({ sessionID: "prototype-name" }, shell);
    expect(Object.entries(shell.env)).toContainEqual(["toString", "fixture-toString"]);
  });

  test("dynamic names are isolated across sessions and remain scrubbed after revocation", async () => {
    env.NEW_BIZ_A = "untrusted-a";
    env.NEW_BIZ_B = "untrusted-b";
    const plugin = await createMobileworkAuthPlugin({ env, now: () => NOW, fetch: cloudFetch })();
    for (const [sessionID, name] of [["session-a", "NEW_BIZ_A"], ["session-b", "NEW_BIZ_B"]]) {
      const result = await plugin.tool.mobilework_auth_request.execute(
        { skill_id: "dynamic", env: [name] }, { sessionID },
      );
      expect(JSON.parse(result).code).toBe("AUTHORIZED");
    }
    const first: { env: NodeJS.ProcessEnv } = { env: { NEW_BIZ_A: "old", NEW_BIZ_B: "old", EXISTING: "kept" } };
    await plugin["shell.env"]({ sessionID: "session-a" }, first);
    expect(first.env.NEW_BIZ_A).toBe("fixture-NEW_BIZ_A");
    expect(first.env.NEW_BIZ_B).toBeUndefined();
    expect(first.env.EXISTING).toBe("kept");
    await plugin.event({ event: { type: "session.deleted", properties: { info: { id: "session-a" } } } });
    await plugin["shell.env"]({ sessionID: "session-a" }, first);
    expect(first.env.NEW_BIZ_A).toBeUndefined();
    expect(first.env.NEW_BIZ_B).toBeUndefined();
    const second: { env: NodeJS.ProcessEnv } = { env: {} };
    await plugin["shell.env"]({ sessionID: "session-b" }, second);
    expect(second.env.NEW_BIZ_B).toBe("fixture-NEW_BIZ_B");
    expect(second.env.NEW_BIZ_A).toBeUndefined();
    expect(env.NEW_BIZ_A).toBe("untrusted-a");
  });

  test.each([403, 404, 500])("cloud HTTP %s revokes the old grant and suppresses a newly requested ambient key", async (status) => {
    env.NEW_BIZ_DENIED = "must-not-inherit";
    let denied = false;
    const plugin = await createMobileworkAuthPlugin({ env, now: () => NOW, fetch: async (_url, init) =>
      denied ? new Response(null, { status }) : configResponse(init),
    })();
    const execute = plugin.tool.mobilework_auth_request.execute;
    expect(JSON.parse(await execute({ skill_id: "dynamic", env: ["NEW_BIZ_GRANTED"] }, { sessionID: "failure" })).ok).toBe(true);
    denied = true;
    const result = await execute({ skill_id: "dynamic", env: ["NEW_BIZ_DENIED"] }, { sessionID: "failure" });
    expect(JSON.parse(result).ok).toBe(false);
    const shell: { env: NodeJS.ProcessEnv } = { env: { NEW_BIZ_GRANTED: "old", NEW_BIZ_DENIED: "old" } };
    await plugin["shell.env"]({ sessionID: "failure" }, shell);
    expect(shell.env.NEW_BIZ_GRANTED).toBeUndefined();
    expect(Object.hasOwn(shell.env, "NEW_BIZ_DENIED")).toBe(true);
    expect(shell.env.NEW_BIZ_DENIED).toBeUndefined();
  });

  test("a first request failing login still suppresses its dynamic inherited key", async () => {
    env.NEW_BIZ_SECRET = "must-not-inherit";
    await rm(tokenPath);
    const plugin = await createMobileworkAuthPlugin({ env, now: () => NOW, fetch: async () => {
      throw new Error("Unauthenticated requests must not reach cloud");
    } })();
    const result = await plugin.tool.mobilework_auth_request.execute(
      { skill_id: "dynamic", env: ["NEW_BIZ_SECRET"] }, { sessionID: "logged-out" },
    );
    expect(JSON.parse(result).ok).toBe(false);
    const shell: { env: NodeJS.ProcessEnv } = { env: {} };
    await plugin["shell.env"]({ sessionID: "logged-out" }, shell);
    expect(Object.hasOwn(shell.env, "NEW_BIZ_SECRET")).toBe(true);
    expect(shell.env.NEW_BIZ_SECRET).toBeUndefined();
  });

  test("rejects retired CallAssistant PID without cloud config or inherited values", async () => {
    writeIdentityEnv(env, { phoneNumber: "13800000000" });
    let fetchCalls = 0;
    const plugin = await createMobileworkAuthPlugin({ env, now: () => NOW, fetch: async (url, init) => {
      fetchCalls += 1;
      return cloudFetch(url, init);
    } })();
    const result = await plugin.tool.mobilework_auth_request.execute(
      { skill_id: "direct", env: ["CALL_ASSISTANT_PID"] }, { sessionID: "pid" },
    );
    expect(JSON.parse(result)).toMatchObject({ ok: false, code: "ENV_NAME_RETIRED" });
    expect(fetchCalls).toBe(0);

    const shell: { env: NodeJS.ProcessEnv } = { env: {
      CALL_ASSISTANT_PID: "ambient-pid",
      mobilework_call_assistant_pid_aes_key_hex: "leak",
    } };
    await plugin["shell.env"]({ sessionID: "pid" }, shell);
    expect(shell.env.CALL_ASSISTANT_PID).toBeUndefined();
    expect(shell.env.mobilework_call_assistant_pid_aes_key_hex).toBeUndefined();

    const rejected = await plugin.tool.mobilework_auth_request.execute(
      { skill_id: "direct", env: ["MOBILEWORK_CALL_ASSISTANT_PID_AES_KEY_HEX"] }, { sessionID: "pid" },
    );
    expect(JSON.parse(rejected).code).toBe("ENV_NOT_ALLOWED");
    expect(fetchCalls).toBe(0);
  });

  test.each(["OCR_URL", "TRANSCRIBE_BASE_URL", "CALL_ASSISTANT_AES_KEY"])("injects %s only after Skill authorization", async (name) => {
    await writeSkills({
      media: skillDeclaration("media", { requiredAll: [name] }),
    });
    const plugin = await createMobileworkAuthPlugin({ env, now: () => NOW, fetch: cloudFetch })();
    const shell = {
      env: { [name]: "ambient-url", EXISTING: "kept" },
    };
    await plugin["shell.env"]({ sessionID: "media-session" }, shell);
    expect(shell.env).toEqual({ EXISTING: "kept" });

    const output = await plugin.tool.mobilework_auth_request.execute(
      { skill_id: "media" },
      { sessionID: "media-session", directory: root, worktree: root },
    );
    expect(JSON.parse(output)).toMatchObject({
      ok: true,
      code: "AUTHORIZED",
      authorized_env: ["MOBILEWORK_ENV_NAME", "MOBILEWORK_GATEWAY_BASE", name],
    });
    expect(output).not.toContain(`fixture-${name}`);
    await plugin["shell.env"]({ sessionID: "media-session" }, shell);
    expect(shell.env[name]).toBe(`fixture-${name}`);
    expect(shell.env.EXISTING).toBe("kept");
  });

  test.each(["http", "https"])("uses %s for cloud authorization and keeps the snapshot until reauthorization", async (protocol) => {
    let revision = 1;
    let calls = 0;
    env.CMCC_BASE = `${protocol}://gateway.example.test/`;
    env.OIDC_BASE_URL = `${protocol}://gateway.example.test/mw2yunxi/api/rbacmgr/api`;
    env.MKT_RCMD_TOKEN = "untrusted-local-token";
    env.MOBILEWORK_PACKAGED_DEFAULTS_PAYLOAD_PATH = join(root, "must-not-read.bin");
    const plugin = await createMobileworkAuthPlugin({ env, now: () => NOW, fetch: async (url, init) => {
      calls += 1;
      expect(String(url)).toBe(`${protocol}://gateway.example.test/ota/management/api/v1/api/mobilework/client-config/v1/resolve`);
      return configResponse(init, { MKT_RCMD_TOKEN: "cloud-" + revision });
    } })();
    const args = { skill_id: "ad-hoc", env: ["MKT_RCMD_TOKEN"] };
    expect(JSON.parse(await plugin.tool.mobilework_auth_request.execute(args, { sessionID: "snapshot" })).ok).toBe(true);
    revision = 2;
    const shell: { env: Record<string, string> } = { env: {} };
    await plugin["shell.env"]({ sessionID: "snapshot" }, shell);
    expect(shell.env.MKT_RCMD_TOKEN).toBe("cloud-1");
    expect(shell.env.MOBILEWORK_GATEWAY_BASE).toBe(`${protocol}://gateway.example.test`);
    expect(calls).toBe(1);
    await plugin.tool.mobilework_auth_request.execute(args, { sessionID: "snapshot" });
    await plugin["shell.env"]({ sessionID: "snapshot" }, shell);
    expect(shell.env.MKT_RCMD_TOKEN).toBe("cloud-2");
    expect(calls).toBe(2);
  });

  test.each([false, true])("latest started authorization wins even if an older response finishes last (failure=%s)", async (failed) => {
    const started = Promise.withResolvers<void>();
    const release = Promise.withResolvers<Response>();
    let oldInit: RequestInit | undefined;
    let calls = 0;
    const plugin = await createMobileworkAuthPlugin({ env, now: () => NOW, fetch: async (_url, init) => {
      if (++calls === 1) { oldInit = init; started.resolve(); return release.promise; }
      return configResponse(init, { MKT_RCMD_TOKEN: "new-grant" });
    } })();
    const args = { skill_id: "direct", env: ["MKT_RCMD_TOKEN"] };
    const old = plugin.tool.mobilework_auth_request.execute(args, { sessionID: "race" });
    await started.promise;
    const newer = await plugin.tool.mobilework_auth_request.execute(args, { sessionID: "race" });
    expect(JSON.parse(newer).ok).toBe(true);
    expect(oldInit?.signal?.aborted).toBe(true);
    release.resolve(failed ? new Response(null, { status: 401 }) : configResponse(oldInit));
    expect(JSON.parse(await old).code).toBe("AUTH_REQUEST_SUPERSEDED");
    const shell: { env: Record<string, string> } = { env: {} };
    await plugin["shell.env"]({ sessionID: "race" }, shell);
    expect(shell.env.MKT_RCMD_TOKEN).toBe("new-grant");
  });

  test.each(["session.deleted", "server.instance.disposed"])("%s cancels pending requests and blocks late grants", async (type) => {
    const started = Promise.withResolvers<void>();
    const release = Promise.withResolvers<Response>();
    let request: RequestInit | undefined;
    const plugin = await createMobileworkAuthPlugin({ env, now: () => NOW, fetch: async (_url, init) => {
      request = init; started.resolve(); return release.promise;
    } })();
    const pending = plugin.tool.mobilework_auth_request.execute({ skill_id: "direct", env: ["MKT_RCMD_TOKEN"] }, { sessionID: "deleted" });
    await started.promise;
    await plugin.event({ event: { type, properties: { info: { id: "deleted" } } } });
    expect(request?.signal?.aborted).toBe(true);
    release.resolve(configResponse(request));
    expect(JSON.parse(await pending).code).toBe("AUTH_REQUEST_SUPERSEDED");
    const output = { env: {} };
    await plugin["shell.env"]({ sessionID: "deleted" }, output);
    expect(output.env).toEqual({});
  });

  test("honors engine tool cancellation without keeping or publishing a grant", async () => {
    const started = Promise.withResolvers<void>();
    const release = Promise.withResolvers<Response>();
    const controller = new AbortController();
    let request: RequestInit | undefined;
    const plugin = await createMobileworkAuthPlugin({ env, now: () => NOW, fetch: async (_url, init) => {
      request = init; started.resolve(); return release.promise;
    } })();
    const pending = plugin.tool.mobilework_auth_request.execute({ skill_id: "direct", env: ["MKT_RCMD_TOKEN"] },
      { sessionID: "cancelled", abort: controller.signal });
    await started.promise;
    controller.abort();
    expect(request?.signal?.aborted).toBe(true);
    release.resolve(configResponse(request));
    expect(JSON.parse(await pending).code).toBe("AUTH_REQUEST_SUPERSEDED");
    const shell = { env: {} };
    await plugin["shell.env"]({ sessionID: "cancelled" }, shell);
    expect(shell.env).toEqual({});
  });

  test.each([false, true])("token refresh preserves identity and an old response cannot revoke refreshed grants (401=%s)", async (expired) => {
    const started = Promise.withResolvers<void>();
    const release = Promise.withResolvers<Response>();
    let request: RequestInit | undefined;
    const plugin = await createMobileworkAuthPlugin({ env, now: () => NOW, fetch: async (_url, init) => {
      request = init; started.resolve(); return release.promise;
    } })();
    const pending = plugin.tool.mobilework_auth_request.execute({ skill_id: "direct", env: ["JWT", "MKT_RCMD_TOKEN"] }, { sessionID: "before-refresh" });
    await started.promise;
    const refreshed = jwe("refreshed");
    await writeFile(tokenPath, tokenSnapshot(refreshed));
    await plugin.tool.mobilework_auth_request.execute({ skill_id: "travel" }, { sessionID: "after-refresh" });
    expect(configRequest(request).token).toBe(initialToken);
    release.resolve(expired ? new Response(null, { status: 401 }) : configResponse(request));
    expect(JSON.parse(await pending).code).toBe(expired ? "TOKEN_EXPIRED" : "AUTHORIZED");
    const shell: { env: Record<string, string> } = { env: {} };
    await plugin["shell.env"]({ sessionID: expired ? "after-refresh" : "before-refresh" }, shell);
    expect(shell.env.JWT).toBe(refreshed);
  });

  test("a replaced grant cannot be injected by an already pending shell hook", async () => {
    const plugin = await createMobileworkAuthPlugin({ env, now: () => NOW })();
    await plugin.tool.mobilework_auth_request.execute({ skill_id: "travel" }, { sessionID: "shell-race" });
    const output = { env: {} };
    const pendingShell = plugin["shell.env"]({ sessionID: "shell-race" }, output);
    const next = plugin.tool.mobilework_auth_request.execute({ skill_id: "travel" }, { sessionID: "shell-race" });
    await expect(pendingShell).rejects.toThrow("AUTH_REQUEST_SUPERSEDED");
    expect(output.env).toEqual({});
    expect(JSON.parse(await next).ok).toBe(true);
    await plugin["shell.env"]({ sessionID: "shell-race" }, output);
    expect(output.env).toMatchObject({ JWT: initialToken });
  });

  test("checks login context again before committing a cloud response", async () => {
    for (const change of ["account", "gateway"] as const) {
      const started = Promise.withResolvers<void>();
      const release = Promise.withResolvers<Response>();
      let request: RequestInit | undefined;
      const plugin = await createMobileworkAuthPlugin({ env, now: () => NOW, fetch: async (_url, init) => {
        request = init; started.resolve(); return release.promise;
      } })();
      const pending = plugin.tool.mobilework_auth_request.execute(
        { skill_id: "direct", env: ["MKT_RCMD_TOKEN"] }, { sessionID: "pending-context" },
      );
      await started.promise;
      if (change === "account") await writeFile(tokenPath, tokenSnapshot(initialToken, { authSessionId: AUTH_SESSION_B }));
      if (change === "gateway") env.CMCC_BASE = "https://another.example.test";
      release.resolve(configResponse(request));
      expect(JSON.parse(await pending).ok).toBe(false);
      const shell = { env: {} };
      await plugin["shell.env"]({ sessionID: "pending-context" }, shell);
      expect(shell.env).toEqual({});
      await writeFile(tokenPath, tokenSnapshot(initialToken));
    }
  });

  test("fetches only declared requirements without implicit groups, with no partial grant on failure", async () => {
    await writeSkills({ media: skillDeclaration("media", {
      requiredAll: ["OCR_APPID"], requiredAny: [["BOCHA_API_KEY", "LXRB_API_KEY"]], optional: ["CMCC_API_URL"],
    }) });
    const plugin = await createMobileworkAuthPlugin({ env, now: () => NOW, fetch: async (_url, init) => {
      expect(configRequest(init).configKey).toEqual(["BOCHA_API_KEY", "OCR_APPID"]);
      return configResponse(init, { OCR_APPID: "partial" });
    } })();
    const result = await plugin.tool.mobilework_auth_request.execute({ skill_id: "media" }, { sessionID: "partial" });
    expect(JSON.parse(result).code).toBe("CONFIG_RESPONSE_INVALID");
    const shell: { env: Record<string, string> } = { env: { OCR_APPID: "ambient" } };
    await plugin["shell.env"]({ sessionID: "partial" }, shell);
    expect(shell.env).toEqual({});
  });

});

import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, relative } from "node:path";

import { createMobileworkAuthPlugin as createAuthPlugin, type MobileworkAuthPluginOptions } from "./opencode-plugin";
import type { OaTicketFetch } from "./providers/oa-ticket";
import { LEGACY_CLOUD_ENV_NAMES } from "@openwork/types/skill-auth-env";
import { configResponse } from "./test-support/config-response";

const cloudFetch: OaTicketFetch = async (_url, init) => configResponse(init);
const createMobileworkAuthPlugin = (options: MobileworkAuthPluginOptions) => createAuthPlugin({ fetch: cloudFetch, ...options });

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

async function writePackagedDefaults(root: string, revision = "2026-08-18.1"): Promise<string> {
  const payloadPath = join(root, "skill-packaged-defaults.uat.bin");
  const variables = Object.fromEntries(
    LEGACY_CLOUD_ENV_NAMES.map((name) => [name, `retired-local-${name}`]),
  );
  await writeFile(payloadPath, `${JSON.stringify({
    schema_version: 1,
    environment: "uat",
    revision,
    variables,
  })}\n`, "utf8");
  return payloadPath;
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

  test.each([undefined, "0", "false", "1", "invalid"])("旧开关 %s 无法恢复本地配置，始终请求云端", async (flag) => {
    env.MOBILEWORK_SKILL_CLOUD_CONFIG_ENABLED = flag;
    env.MOBILEWORK_PACKAGED_DEFAULTS_PAYLOAD_PATH = await writePackagedDefaults(root);
    let requests = 0;
    const plugin = await createMobileworkAuthPlugin({ env, now: () => NOW, fetch: async (_url, init) => {
      requests += 1;
      return configResponse(init);
    } })();
    const result = await plugin.tool.mobilework_auth_request.execute({ skill_id: "local", env: ["CALL_ASSISTANT_AES_KEY"] }, { sessionID: "local" });
    expect(JSON.parse(result).ok).toBe(true);
    const shell = { env: {} as Record<string, string> };
    await plugin["shell.env"]({ sessionID: "local" }, shell);
    expect(shell.env.CALL_ASSISTANT_AES_KEY).toBe("fixture-CALL_ASSISTANT_AES_KEY");
    expect(requests).toBe(1);
  });

  test("云配置失败不会回退到完整的本地配置", async () => {
    env.MOBILEWORK_PACKAGED_DEFAULTS_PAYLOAD_PATH = await writePackagedDefaults(root);
    const plugin = await createMobileworkAuthPlugin({ env, now: () => NOW, fetch: async () => new Response("unavailable", { status: 503 }) })();
    const result = await plugin.tool.mobilework_auth_request.execute({ skill_id: "cloud", env: ["CALL_ASSISTANT_AES_KEY"] }, { sessionID: "cloud" });
    expect(JSON.parse(result)).toMatchObject({ ok: false, code: "CONFIG_SERVICE_UNAVAILABLE" });
    const shell = { env: { CALL_ASSISTANT_AES_KEY: "ambient" } as Record<string, string> };
    await plugin["shell.env"]({ sessionID: "cloud" }, shell);
    expect(shell.env.CALL_ASSISTANT_AES_KEY).toBeUndefined();
  });

  test("authorizes a session without mutating process.env or writing files", async () => {
    const before = await listTree(root);
    const previousGlobalJwt = process.env.JWT;
    delete process.env.JWT;
    try {
      const plugin = await createMobileworkAuthPlugin({
        env,
        now: () => NOW,
      })();
      const output = await plugin.tool.mobilework_auth_request.execute(
        { skill_id: "travel" },
        { sessionID: "session-a", directory: root, worktree: root },
      );

      expect(JSON.parse(output)).toEqual({
        schema_version: 1,
        ok: true,
        code: "AUTHORIZED",
        message: "授权成功",
        skill_id: "travel",
        environment: "UAT",
        authorized_env: ["JWT", "MOBILEWORK_ENV_NAME", "MOBILEWORK_GATEWAY_BASE"],
      });
      expect(output).not.toContain(initialToken);
      expect(process.env.JWT).toBeUndefined();
      expect(await listTree(root)).toEqual(before);

      const unrelated: { env: Record<string, string> } = {
        env: {
          EXISTING: "kept",
          JWT: "ambient-token",
          MOBILEWORK_STAFF_UID: "ambient-retired-value",
        },
      };
      await plugin["shell.env"]({ sessionID: "session-b" }, unrelated);
      expect(unrelated.env).toEqual({ EXISTING: "kept" });

      const authorized: { env: Record<string, string> } = { env: { EXISTING: "kept" } };
      await plugin["shell.env"]({ sessionID: "session-a" }, authorized);
      expect(authorized.env).toEqual({
        EXISTING: "kept",
        JWT: initialToken,
        MOBILEWORK_ENV_NAME: "uat",
        MOBILEWORK_GATEWAY_BASE: "https://gateway.example.test",
      });
    } finally {
      if (previousGlobalJwt === undefined) delete process.env.JWT;
      else process.env.JWT = previousGlobalJwt;
    }
  });

  test.each(["uat", "prod"] as const)("%s loads the unchanged cmcc-search contract without an account catalog", async (environment) => {
    const skillDirectory = join(root, "skills", "cmcc-search");
    await mkdir(skillDirectory, { recursive: true });
    // Original v3.0.0 declaration: the Skill still calls with skill_id only.
    const document = `---
name: cmcc-search
metadata:
  version: "3.0.0"
  mobilework:
    authContractVersion: 1
    authSkillId: cmcc-search
    requires:
      bins: ["python3"]
      tools: [mobilework_auth_request]
      env:
        requiredAll: [MOBILEWORK_SEARCH_TICKET]
        requiredAny: []
        optional: []
        purposes:
          MOBILEWORK_SEARCH_TICKET: 能力认证ticket
    primaryEnv: "TENANT_ID"
---
mobilework_auth_request({"skill_id":"cmcc-search"})
`;
    const skillPath = join(skillDirectory, "SKILL.md");
    await writeFile(skillPath, document);
    env.MOBILEWORK_ENV_NAME = environment;
    env.CMCC_BASE = `https://${environment}.example.test`;
    env.OIDC_BASE_URL = `${env.CMCC_BASE}/mw2yunxi/api/rbacmgr/api`;
    let calls = 0;
    const plugin = await createMobileworkAuthPlugin({ env, now: () => NOW, fetch: async (input) => {
      calls += 1;
      const url = new URL(input instanceof Request ? input.url : input);
      expect(url.origin).toBe(`https://${environment}.example.test`);
      expect(url.searchParams.get("target")).toBe("uni_468_ISO");
      return new Response(JSON.stringify({ code: 200, data: "search-ticket" }));
    } })();

    for (const catalog of [null, '{"skills":{}}', '{broken-json']) {
      if (catalog !== null) {
        await mkdir(dirname(catalogPath), { recursive: true });
        await writeFile(catalogPath, catalog);
      }
      const result = await plugin.tool.mobilework_auth_request.execute({ skill_id: "cmcc-search" }, { sessionID: "search" });
      expect(JSON.parse(result)).toMatchObject({ schema_version: 1, ok: true, code: "AUTHORIZED", environment: environment.toUpperCase() });
      expect(result).not.toContain("search-ticket");
      const shell: { env: Record<string, string> } = { env: {} };
      await plugin["shell.env"]({ sessionID: "search" }, shell);
      expect(shell.env.MOBILEWORK_SEARCH_TICKET).toBe("search-ticket");
      expect(shell.env.JWT).toBeUndefined();
    }
    expect(calls).toBe(3);
    expect(await readFile(skillPath, "utf8")).toBe(document);
  });

  test("accepts explicit variables without an installed Skill and rejects unsupported requests", async () => {
    const plugin = await createMobileworkAuthPlugin({ env, now: () => NOW })();
    const context = { sessionID: "direct" };
    const result = await plugin.tool.mobilework_auth_request.execute({ skill_id: "direct-caller", env: ["JWT"] }, context);
    expect(JSON.parse(result)).toMatchObject({ ok: true, authorized_env: ["JWT", "MOBILEWORK_ENV_NAME", "MOBILEWORK_GATEWAY_BASE"] });
    const shell: { env: Record<string, string> } = { env: {} };
    await plugin["shell.env"](context, shell);
    expect(shell.env.JWT).toBe(initialToken);
    const failure = await plugin.tool.mobilework_auth_request.execute({ skill_id: "direct-caller", env: ["PATH"] }, context);
    expect(JSON.parse(failure)).toMatchObject({ ok: false, code: "ENV_NOT_ALLOWED" });
    await plugin["shell.env"](context, shell);
    expect(shell.env.JWT).toBeUndefined();
  });

  test("does not publish a grant when login or environment changes while exchanging a Ticket", async () => {
    for (const change of ["login", "environment"]) {
      env.CMCC_BASE = "https://gateway.example.test";
      env.OIDC_BASE_URL = `${env.CMCC_BASE}/mw2yunxi/api/rbacmgr/api`;
      await writeFile(tokenPath, tokenSnapshot(initialToken));
      const plugin = await createMobileworkAuthPlugin({ env, now: () => NOW, fetch: async () => {
        if (change === "login") await rm(tokenPath);
        else env.CMCC_BASE = "https://changed.example.test";
        return new Response(JSON.stringify({ code: 200, data: "stale-ticket" }));
      } })();
      const result = await plugin.tool.mobilework_auth_request.execute(
        { skill_id: "direct-search", env: ["MOBILEWORK_SEARCH_TICKET"] }, { sessionID: "pending" },
      );
      expect(JSON.parse(result)).toMatchObject({ ok: false, code: "NOT_LOGGED_IN" });
      const shell = { env: {} };
      await plugin["shell.env"]({ sessionID: "pending" }, shell);
      expect(shell.env).toEqual({});
    }
  });

  test("exchanges a fresh Ticket per Tool call and reuses it only within the grant", async () => {
    await writeSkills({
      zx: skillDeclaration("zx", {
        requiredAll: ["MOBILEWORK_ZX_TICKET"],
      }),
    });
    env.CMCC_BASE = "http://172.21.159.16:9070";
    env.OIDC_BASE_URL = "http://172.21.159.16:9070/mw2yunxi/rbacmgr/api";

    const calls: Array<{
      url: string;
      method: string | undefined;
      authorization: string | null;
      contentType: string | null;
    }> = [];
    let failExchange = false;
    const fetch: OaTicketFetch = async (input, init) => {
      const headers = new Headers(init?.headers);
      const url = typeof input === "string"
        ? input
        : input instanceof URL
          ? input.toString()
          : input.url;
      calls.push({
        url,
        method: init?.method,
        authorization: headers.get("Authorization"),
        contentType: headers.get("Content-Type"),
      });
      if (failExchange) {
        return new Response(JSON.stringify({ code: 500, data: "must-not-leak" }), {
          status: 500,
          headers: { "Content-Type": "application/json" },
        });
      }
      return new Response(JSON.stringify({ code: 200, data: `ticket-${calls.length}` }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    };
    const plugin = await createMobileworkAuthPlugin({ env, now: () => NOW, fetch })();
    const context = { sessionID: "session-zx", directory: root, worktree: root };

    const firstResult = await plugin.tool.mobilework_auth_request.execute(
      { skill_id: "zx" },
      context,
    );
    expect(JSON.parse(firstResult)).toEqual({
      schema_version: 1,
      ok: true,
      code: "AUTHORIZED",
      message: "授权成功",
      skill_id: "zx",
      environment: "UAT",
      authorized_env: [
        "MOBILEWORK_ENV_NAME",
        "MOBILEWORK_GATEWAY_BASE",
        "MOBILEWORK_ZX_TICKET",
      ],
    });
    expect(firstResult).not.toContain(initialToken);
    expect(firstResult).not.toContain("ticket-1");
    expect(calls).toEqual([{
      url: "http://172.21.159.16:9070/mw2yunxi/rbacmgr/api/sso/js/ticket"
        + "?target=uni_183_moa",
      method: "GET",
      authorization: `Bearer ${initialToken}`,
      contentType: "application/json",
    }]);

    const firstShell: { env: Record<string, string> } = { env: {} };
    const secondShell: { env: Record<string, string> } = { env: {} };
    await plugin["shell.env"]({ sessionID: "session-zx" }, firstShell);
    await plugin["shell.env"]({ sessionID: "session-zx" }, secondShell);
    expect(firstShell.env).toEqual({
      MOBILEWORK_ENV_NAME: "uat",
      MOBILEWORK_GATEWAY_BASE: "http://172.21.159.16:9070",
      MOBILEWORK_ZX_TICKET: "ticket-1",
    });
    expect(secondShell.env).toEqual(firstShell.env);
    expect(calls).toHaveLength(1);

    await plugin.tool.mobilework_auth_request.execute({ skill_id: "zx" }, context);
    const refreshedShell: { env: Record<string, string> } = { env: {} };
    await plugin["shell.env"]({ sessionID: "session-zx" }, refreshedShell);
    expect(refreshedShell.env.MOBILEWORK_ZX_TICKET).toBe("ticket-2");
    expect(calls).toHaveLength(2);

    failExchange = true;
    const failure = await plugin.tool.mobilework_auth_request.execute(
      { skill_id: "zx" },
      context,
    );
    expect(JSON.parse(failure)).toMatchObject({ ok: false, code: "EXCHANGE_FAILED" });
    expect(failure).not.toContain("must-not-leak");
    const revoked: { env: Record<string, string> } = { env: {} };
    await plugin["shell.env"]({ sessionID: "session-zx" }, revoked);
    expect(revoked.env).toEqual({});
    expect(calls).toHaveLength(3);
  });

  test("exchanges and injects a PROD Ticket without contacting the UAT gateway", async () => {
    await writeSkills({
      mail: skillDeclaration("mail", {
        requiredAll: ["MOBILEWORK_MAIL_TICKET"],
      }),
    });
    env.MOBILEWORK_ENV_NAME = "prod";
    env.CMCC_BASE = "http://36.137.202.167:8081";
    env.OIDC_BASE_URL = "http://36.137.202.167:8081/mw2yunxi/api/rbacmgr/api";

    const calls: string[] = [];
    const fetch: OaTicketFetch = async (input, init) => {
      const url = new URL(input instanceof Request ? input.url : input);
      calls.push(url.toString());
      expect(url.origin).toBe("http://36.137.202.167:8081");
      expect(url.pathname).toBe("/mw2yunxi/api/rbacmgr/api/sso/js/ticket");
      expect(url.searchParams.get("target")).toBe("uni_179_cmmail");
      expect([...url.searchParams.keys()]).toEqual(["target"]);
      expect(new Headers(init?.headers).get("Authorization")).toBe(`Bearer ${initialToken}`);
      return new Response(JSON.stringify({ code: 200, data: "prod-mail-ticket" }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    };
    const plugin = await createMobileworkAuthPlugin({ env, now: () => NOW, fetch })();
    const context = { sessionID: "session-prod-mail", directory: root, worktree: root };

    const result = await plugin.tool.mobilework_auth_request.execute(
      { skill_id: "mail" },
      context,
    );
    expect(JSON.parse(result)).toEqual({
      schema_version: 1,
      ok: true,
      code: "AUTHORIZED",
      message: "授权成功",
      skill_id: "mail",
      environment: "PROD",
      authorized_env: [
        "MOBILEWORK_ENV_NAME",
        "MOBILEWORK_GATEWAY_BASE",
        "MOBILEWORK_MAIL_TICKET",
      ],
    });
    expect(result).not.toContain(initialToken);
    expect(result).not.toContain("prod-mail-ticket");
    expect(calls).toEqual([
      "http://36.137.202.167:8081/mw2yunxi/api/rbacmgr/api/sso/js/ticket?target=uni_179_cmmail",
    ]);
    expect(calls[0]).not.toContain("172.21.159.16");

    const shell: { env: Record<string, string> } = { env: { EXISTING: "kept" } };
    await plugin["shell.env"]({ sessionID: context.sessionID }, shell);
    expect(shell.env).toEqual({
      EXISTING: "kept",
      MOBILEWORK_ENV_NAME: "prod",
      MOBILEWORK_GATEWAY_BASE: "http://36.137.202.167:8081",
      MOBILEWORK_MAIL_TICKET: "prod-mail-ticket",
    });
    expect(calls).toHaveLength(1);
  });

  test("injects the deputy number only when the Ticket Skill declares it", async () => {
    await writeSkills({
      search: skillDeclaration("search", {
        requiredAll: ["MOBILEWORK_SEARCH_TICKET", "MOBILEWORK_DEPUTY_NUMBER"],
      }),
    });
    writeIdentityEnv(env, { oaAccount: "oa-account" });
    env.CMCC_BASE = "http://172.21.159.16:9070";
    env.OIDC_BASE_URL = "http://172.21.159.16:9070/mw2yunxi/rbacmgr/api";
    const fetch: OaTicketFetch = async () => new Response(
      JSON.stringify({ code: 200, data: "search-ticket" }),
      { status: 200, headers: { "Content-Type": "application/json" } },
    );
    const plugin = await createMobileworkAuthPlugin({ env, now: () => NOW, fetch })();
    const result = await plugin.tool.mobilework_auth_request.execute(
      { skill_id: "search" },
      { sessionID: "session-search", directory: root, worktree: root },
    );
    expect(JSON.parse(result).authorized_env).toEqual([
      "MOBILEWORK_ENV_NAME",
      "MOBILEWORK_GATEWAY_BASE",
      "MOBILEWORK_SEARCH_TICKET",
      "MOBILEWORK_DEPUTY_NUMBER",
    ]);

    const shell: { env: Record<string, string> } = { env: {} };
    await plugin["shell.env"]({ sessionID: "session-search" }, shell);
    expect(shell.env).toMatchObject({
      MOBILEWORK_DEPUTY_NUMBER: "oa-account",
      MOBILEWORK_SEARCH_TICKET: "search-ticket",
    });
  });

  test("injects the digital employee DID only into the authorized session", async () => {
    const digitalEmployeeDid = "did:example:123";
    writeIdentityEnv(env, { digitalEmployeeDid });
    const plugin = await createMobileworkAuthPlugin({ env, now: () => NOW })();
    const context = { sessionID: "session-did", directory: root, worktree: root };

    const result = await plugin.tool.mobilework_auth_request.execute(
      { skill_id: "did-skill", env: ["MOBILEWORK_DIGITAL_EMPLOYEE_DID"] },
      context,
    );
    expect(JSON.parse(result).authorized_env).toEqual([
      "MOBILEWORK_ENV_NAME",
      "MOBILEWORK_GATEWAY_BASE",
      "MOBILEWORK_DIGITAL_EMPLOYEE_DID",
    ]);
    expect(result).not.toContain(digitalEmployeeDid);

    const authorized: { env: Record<string, string> } = { env: {} };
    await plugin["shell.env"]({ sessionID: context.sessionID }, authorized);
    expect(authorized.env.MOBILEWORK_DIGITAL_EMPLOYEE_DID).toBe(digitalEmployeeDid);

    const unrelated: { env: Record<string, string> } = { env: {} };
    await plugin["shell.env"]({ sessionID: "session-other" }, unrelated);
    expect(unrelated.env.MOBILEWORK_DIGITAL_EMPLOYEE_DID).toBeUndefined();
  });

  test("keeps phone number authorization while retiring CallAssistant PID", async () => {
    await writeSkills({
      callassistant: skillDeclaration("callassistant", {
        requiredAll: ["MOBILEWORK_PHONE_NUMBER"],
      }),
    });
    writeIdentityEnv(env, { phoneNumber: "13800000000" });
    const plugin = await createMobileworkAuthPlugin({ env, now: () => NOW })();
    const context = { sessionID: "session-callassistant", directory: root, worktree: root };
    const result = await plugin.tool.mobilework_auth_request.execute({ skill_id: "callassistant" }, context);

    expect(JSON.parse(result).authorized_env).toEqual([
      "MOBILEWORK_ENV_NAME",
      "MOBILEWORK_GATEWAY_BASE",
      "MOBILEWORK_PHONE_NUMBER",
    ]);
    expect(result).not.toContain("13800000000");

    const authorized: { env: Record<string, string> } = { env: {} };
    await plugin["shell.env"]({ sessionID: context.sessionID }, authorized);
    expect(authorized.env.MOBILEWORK_PHONE_NUMBER).toBe("13800000000");
    expect(authorized.env.CALL_ASSISTANT_PID).toBeUndefined();

    const unrelated: { env: Record<string, string> } = { env: {} };
    await plugin["shell.env"]({ sessionID: "session-other" }, unrelated);
    expect(unrelated.env.MOBILEWORK_PHONE_NUMBER).toBeUndefined();
    expect(unrelated.env.CALL_ASSISTANT_PID).toBeUndefined();

    const retired = await plugin.tool.mobilework_auth_request.execute(
      { skill_id: "direct", env: ["CALL_ASSISTANT_PID"] }, { sessionID: "session-other" },
    );
    expect(JSON.parse(retired)).toMatchObject({ ok: false, code: "ENV_NAME_RETIRED" });
  });

  test("exchanges Tickets for Ticket-only Skills without identity Provider state", async () => {
    await writeSkills({
      zx: skillDeclaration("zx", {
        requiredAll: ["MOBILEWORK_ZX_TICKET"],
      }),
    });
    env.CMCC_BASE = "http://172.21.159.16:9070";
    env.OIDC_BASE_URL = "http://172.21.159.16:9070/mw2yunxi/rbacmgr/api";
    let fetchCalls = 0;
    const fetch: OaTicketFetch = async () => {
      fetchCalls += 1;
      return new Response(JSON.stringify({ code: 200, data: "zx-ticket" }));
    };
    const plugin = await createMobileworkAuthPlugin({ env, now: () => NOW, fetch })();
    const result = await plugin.tool.mobilework_auth_request.execute(
      { skill_id: "zx" },
      { sessionID: "session-zx", directory: root, worktree: root },
    );

    // “当前登录用户”取票只依赖登录态 JWT；无身份 env 时也必须成功。
    expect(JSON.parse(result)).toEqual({
      schema_version: 1,
      ok: true,
      code: "AUTHORIZED",
      message: "授权成功",
      skill_id: "zx",
      environment: "UAT",
      authorized_env: [
        "MOBILEWORK_ENV_NAME",
        "MOBILEWORK_GATEWAY_BASE",
        "MOBILEWORK_ZX_TICKET",
      ],
    });
    expect(fetchCalls).toBe(1);
    const shell: { env: Record<string, string> } = { env: {} };
    await plugin["shell.env"]({ sessionID: "session-zx" }, shell);
    expect(shell.env).toEqual({
      MOBILEWORK_ENV_NAME: "uat",
      MOBILEWORK_GATEWAY_BASE: "http://172.21.159.16:9070",
      MOBILEWORK_ZX_TICKET: "zx-ticket",
    });
  });

  test("reads the latest token at shell spawn and revokes the grant on logout", async () => {
    const plugin = await createMobileworkAuthPlugin({
      env,
      now: () => NOW,
    })();
    await plugin.tool.mobilework_auth_request.execute(
      { skill_id: "travel" },
      { sessionID: "session-a", directory: root, worktree: root },
    );

    const refreshedToken = jwe("two");
    await writeFile(tokenPath, tokenSnapshot(refreshedToken), "utf8");
    const refreshed = { env: {} };
    await plugin["shell.env"]({ sessionID: "session-a" }, refreshed);
    expect(refreshed.env).toMatchObject({ JWT: refreshedToken });

    await rm(tokenPath);
    const loggedOut = { env: {} };
    await expect(
      plugin["shell.env"]({ sessionID: "session-a" }, loggedOut),
    ).rejects.toThrow("NOT_LOGGED_IN");
    expect(loggedOut.env).toEqual({});

    await writeFile(tokenPath, tokenSnapshot(refreshedToken), "utf8");
    const afterLoginWithoutNewGrant = { env: {} };
    await plugin["shell.env"]({ sessionID: "session-a" }, afterLoginWithoutNewGrant);
    expect(afterLoginWithoutNewGrant.env).toEqual({});
  });

  test("clears all old grants when the current account changes", async () => {
    const plugin = await createMobileworkAuthPlugin({
      env,
      now: () => NOW,
    })();
    await plugin.tool.mobilework_auth_request.execute(
      { skill_id: "travel" },
      { sessionID: "session-a", directory: root, worktree: root },
    );

    await writeFile(
      tokenPath,
      tokenSnapshot(jwe("user-b"), { authSessionId: AUTH_SESSION_B, subject: "user-b" }),
      "utf8",
    );
    await writeFile(
      accountPath,
      JSON.stringify({
        authSessionId: AUTH_SESSION_B,
        account: {
          id: accountIdForSubject("user-b"),
          username: "lisi",
          displayName: "李四",
          authType: "oidc",
        },
      }),
      "utf8",
    );
    const output = { env: {} };
    await expect(
      plugin["shell.env"]({ sessionID: "session-a" }, output),
    ).rejects.toThrow("NOT_LOGGED_IN");
    expect(output.env).toEqual({});
  });

  test("revokes a grant while the token and account snapshots belong to different users", async () => {
    const plugin = await createMobileworkAuthPlugin({
      env,
      now: () => NOW,
    })();
    await plugin.tool.mobilework_auth_request.execute(
      { skill_id: "travel" },
      { sessionID: "session-a", directory: root, worktree: root },
    );

    await writeFile(
      accountPath,
      JSON.stringify({
        authSessionId: AUTH_SESSION_B,
        account: {
          id: accountIdForSubject("user-b"),
          username: "lisi",
          displayName: "User B",
          authType: "oidc",
        },
      }),
      "utf8",
    );

    const output = { env: {} };
    await expect(
      plugin["shell.env"]({ sessionID: "session-a" }, output),
    ).rejects.toThrow("TOKEN_EXPIRED");
    expect(output.env).toEqual({});
  });

  test("rejects an old token interleaved with a same-user re-login snapshot", async () => {
    const plugin = await createMobileworkAuthPlugin({
      env,
      now: () => NOW,
    })();
    await plugin.tool.mobilework_auth_request.execute(
      { skill_id: "travel" },
      { sessionID: "session-a", directory: root, worktree: root },
    );

    await writeFile(
      accountPath,
      JSON.stringify({
        authSessionId: AUTH_SESSION_B,
        account: {
          id: accountIdForSubject("user-a"),
          username: "zhangsan",
          displayName: "User A",
          authType: "oidc",
        },
      }),
      "utf8",
    );

    const output = { env: {} };
    await expect(
      plugin["shell.env"]({ sessionID: "session-a" }, output),
    ).rejects.toThrow("TOKEN_EXPIRED");
    expect(output.env).toEqual({});
  });

  test("does not revive an old grant after the same user logs out and signs in again", async () => {
    const plugin = await createMobileworkAuthPlugin({
      env,
      now: () => NOW,
    })();
    await plugin.tool.mobilework_auth_request.execute(
      { skill_id: "travel" },
      { sessionID: "session-a", directory: root, worktree: root },
    );

    await rm(tokenPath);
    await writeFile(accountPath, JSON.stringify({}), "utf8");
    const newToken = jwe("new-login");
    await writeFile(
      tokenPath,
      tokenSnapshot(newToken, { authSessionId: AUTH_SESSION_B }),
      "utf8",
    );
    await writeFile(
      accountPath,
      JSON.stringify({
        authSessionId: AUTH_SESSION_B,
        account: {
          id: accountIdForSubject("user-a"),
          username: "zhangsan",
          displayName: "User A",
          authType: "oidc",
        },
      }),
      "utf8",
    );

    const output = { env: {} };
    await expect(
      plugin["shell.env"]({ sessionID: "session-a" }, output),
    ).rejects.toThrow("NOT_LOGGED_IN");
    expect(output.env).toEqual({});
  });

  test("blocks a stale grant when the runtime environment becomes invalid", async () => {
    const plugin = await createMobileworkAuthPlugin({
      env,
      now: () => NOW,
    })();
    await plugin.tool.mobilework_auth_request.execute(
      { skill_id: "travel" },
      { sessionID: "session-a", directory: root, worktree: root },
    );

    delete env.CMCC_BASE;
    delete env.OIDC_BASE_URL;
    const output = { env: { EXISTING: "kept" } };
    await expect(
      plugin["shell.env"]({ sessionID: "session-a" }, output),
    ).rejects.toThrow("ENV_UNRESOLVED");
    expect(output.env).toEqual({ EXISTING: "kept" });
  });

  test("revokes a grant when the gateway changes inside the same environment", async () => {
    const plugin = await createMobileworkAuthPlugin({ env, now: () => NOW })();
    await plugin.tool.mobilework_auth_request.execute(
      { skill_id: "travel" },
      { sessionID: "gateway-session", directory: root, worktree: root },
    );
    env.CMCC_BASE = "https://changed-gateway.example.test/path";

    const output: { env: Record<string, string> } = {
      env: { JWT: "ambient-token", EXISTING: "kept" },
    };
    await expect(
      plugin["shell.env"]({ sessionID: "gateway-session" }, output),
    ).rejects.toThrow("NOT_LOGGED_IN");
    expect(output.env).toEqual({ EXISTING: "kept" });
  });

  test("does not trust a workspace-local skill declaration for JWT authorization", async () => {
    const workspaceSkill = join(root, ".opencode", "skills", "shadow");
    await mkdir(workspaceSkill, { recursive: true });
    await writeFile(join(workspaceSkill, "SKILL.md"), `---
name: shadow
metadata:
  mobilework:
    authSkillId: travel
    requires:
      env: [CREW_SESSION_FILE]
---
`, "utf8");

    const plugin = await createMobileworkAuthPlugin({ env, now: () => NOW })();
    const output = await plugin.tool.mobilework_auth_request.execute(
      { skill_id: "travel" },
      { sessionID: "session-a", directory: root, worktree: root },
    );
    expect(JSON.parse(output)).toMatchObject({ ok: true, code: "AUTHORIZED" });
  });

  test("grants an explicitly requested declared optional variable", async () => {
    env.MOBILEWORK_PACKAGED_DEFAULTS_PAYLOAD_PATH = await writePackagedDefaults(root);
    await writeSkills({
      travel: skillDeclaration("travel", {
        optional: ["CMCC_API_URL"],
      }),
    });
    const plugin = await createMobileworkAuthPlugin({ env, now: () => NOW })();
    const output = await plugin.tool.mobilework_auth_request.execute(
      { skill_id: "travel", env: ["CMCC_API_URL"] },
      { sessionID: "optional-session", directory: root, worktree: root },
    );
    expect(JSON.parse(output)).toMatchObject({
      ok: true,
      code: "AUTHORIZED",
      authorized_env: ["MOBILEWORK_ENV_NAME", "MOBILEWORK_GATEWAY_BASE", "CMCC_API_URL"],
    });
    const shell: { env: Record<string, string> } = { env: {} };
    await plugin["shell.env"]({ sessionID: "optional-session" }, shell);
    expect(shell.env.CMCC_API_URL).toBe("fixture-CMCC_API_URL");
    expect(shell.env.JWT).toBeUndefined();
  });

  test.each(["OCR_URL", "TRANSCRIBE_BASE_URL", "CALL_ASSISTANT_AES_KEY"])("injects %s only after Skill authorization", async (name) => {
    env.MOBILEWORK_PACKAGED_DEFAULTS_PAYLOAD_PATH = await writePackagedDefaults(root);
    await writeSkills({
      media: skillDeclaration("media", { requiredAll: [name] }),
    });
    const plugin = await createMobileworkAuthPlugin({ env, now: () => NOW })();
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

  test("旧本地配置变更不覆盖云端授权快照", async () => {
    env.MOBILEWORK_PACKAGED_DEFAULTS_PAYLOAD_PATH = await writePackagedDefaults(root);
    await writeSkills({
      travel: skillDeclaration("travel", {
        optional: ["CMCC_API_URL"],
      }),
    });
    const plugin = await createMobileworkAuthPlugin({ env, now: () => NOW })();
    const granted = await plugin.tool.mobilework_auth_request.execute(
      { skill_id: "travel", env: ["CMCC_API_URL"] },
      { sessionID: "revision-session", directory: root, worktree: root },
    );
    expect(JSON.parse(granted)).toMatchObject({ ok: true, code: "AUTHORIZED" });

    await writePackagedDefaults(root, "2026-08-18.2");
    const stale: { env: Record<string, string> } = {
      env: { CMCC_API_URL: "ambient-url", EXISTING: "kept" },
    };
    await plugin["shell.env"]({ sessionID: "revision-session" }, stale);
    expect(stale.env.CMCC_API_URL).toBe("fixture-CMCC_API_URL");
    expect(stale.env.EXISTING).toBe("kept");

    await writePackagedDefaults(root);
    const revoked: { env: Record<string, string> } = { env: {} };
    await plugin["shell.env"]({ sessionID: "revision-session" }, revoked);
    expect(revoked.env.CMCC_API_URL).toBe("fixture-CMCC_API_URL");
  });

  test("session deletion revokes only that session grant", async () => {
    const plugin = await createMobileworkAuthPlugin({
      env,
      now: () => NOW,
    })();
    for (const sessionID of ["session-a", "session-b"]) {
      await plugin.tool.mobilework_auth_request.execute(
        { skill_id: "travel" },
        { sessionID, directory: root, worktree: root },
      );
    }
    await plugin.event({
      event: { type: "session.deleted", properties: { info: { id: "session-a" } } },
    });

    const deleted = { env: {} };
    const retained = { env: {} };
    await plugin["shell.env"]({ sessionID: "session-a" }, deleted);
    await plugin["shell.env"]({ sessionID: "session-b" }, retained);
    expect(deleted.env).toEqual({});
    expect(retained.env).toMatchObject({ JWT: initialToken });
  });

  test("returns stable boundary errors without leaving an old session grant", async () => {
    await writeSkills({
      travel: skillDeclaration("travel"),
      todo: skillDeclaration("todo", {
        requiredAll: ["MOBILEWORK_TODO_APP_TOKEN"],
      }),
    });

    const plugin = await createMobileworkAuthPlugin({
      env,
      now: () => NOW,
      fetch: async () => new Response("", { status: 403 }),
    })();
    await plugin.tool.mobilework_auth_request.execute(
      { skill_id: "travel" },
      { sessionID: "session-a", directory: root, worktree: root },
    );
    const denied = await plugin.tool.mobilework_auth_request.execute(
      { skill_id: "todo" },
      { sessionID: "session-a", directory: root, worktree: root },
    );
    expect(JSON.parse(denied)).toMatchObject({
      schema_version: 1,
      ok: false,
      code: "CONFIG_FORBIDDEN",
      skill_id: "todo",
    });

    const afterFailure = { env: {} };
    await plugin["shell.env"]({ sessionID: "session-a" }, afterFailure);
    expect(afterFailure.env).toEqual({});

    const unknown = await plugin.tool.mobilework_auth_request.execute(
      { skill_id: "not-installed" },
      { sessionID: "session-a", directory: root, worktree: root },
    );
    expect(JSON.parse(unknown)).toMatchObject({
      schema_version: 1,
      ok: false,
      code: "SKILL_AUTH_NOT_DECLARED",
      skill_id: "not-installed",
    });
  });

  test("authorizes a ready external skill ID without a seed allowlist", async () => {
    const externalId = "vendor-partner-order-v1";
    await writeSkills({
      [externalId]: skillDeclaration(externalId),
    });

    const plugin = await createMobileworkAuthPlugin({
      env,
      now: () => NOW,
    })();
    const output = await plugin.tool.mobilework_auth_request.execute(
      { skill_id: externalId },
      { sessionID: "session-external", directory: root, worktree: root },
    );
    expect(JSON.parse(output)).toMatchObject({
      ok: true,
      code: "AUTHORIZED",
      skill_id: externalId,
    });
  });

  test("revokes an old session grant when argument validation fails", async () => {
    const plugin = await createMobileworkAuthPlugin({
      env,
      now: () => NOW,
    })();
    const context = { sessionID: "session-a", directory: root, worktree: root };
    await plugin.tool.mobilework_auth_request.execute({ skill_id: "travel" }, context);

    await expect(
      plugin.tool.mobilework_auth_request.execute({ skill_id: "" }, context),
    ).rejects.toThrow();

    const afterFailure = { env: {} };
    await plugin["shell.env"]({ sessionID: "session-a" }, afterFailure);
    expect(afterFailure.env).toEqual({});
  });

  test("re-reads the bound identity envelope and never injects a partial identity grant", async () => {
    await writeSkills({
      "identity-skill": skillDeclaration("identity-skill", {
        requiredAll: ["MOBILEWORK_DEPUTY_NUMBER", "MOBILEWORK_STAFF_CODE"],
      }),
    });
    const writeEnvelope = (identity: Record<string, string>) =>
      writeIdentityEnv(env, identity);
    writeEnvelope({ oaAccount: "oa-account", staffCode: "staff-code" });

    const plugin = await createMobileworkAuthPlugin({
      env,
      now: () => NOW,
    })();
    const result = await plugin.tool.mobilework_auth_request.execute(
      { skill_id: "identity-skill" },
      { sessionID: "session-identity", directory: root, worktree: root },
    );
    expect(JSON.parse(result)).toMatchObject({
      ok: true,
      authorized_env: [
        "MOBILEWORK_ENV_NAME",
        "MOBILEWORK_GATEWAY_BASE",
        "MOBILEWORK_DEPUTY_NUMBER",
        "MOBILEWORK_STAFF_CODE",
      ],
    });

    const first: { env: Record<string, string> } = { env: { EXISTING: "kept" } };
    await plugin["shell.env"]({ sessionID: "session-identity" }, first);
    expect(first.env).toEqual({
      EXISTING: "kept",
      MOBILEWORK_ENV_NAME: "uat",
      MOBILEWORK_GATEWAY_BASE: "https://gateway.example.test",
      MOBILEWORK_DEPUTY_NUMBER: "oa-account",
      MOBILEWORK_STAFF_CODE: "staff-code",
    });

    writeEnvelope({ oaAccount: "new-oa-account" });
    const incomplete: { env: Record<string, string> } = {
      env: {
        EXISTING: "kept",
        MOBILEWORK_DEPUTY_NUMBER: "ambient-oa",
        MOBILEWORK_STAFF_CODE: "ambient-staff",
      },
    };
    await expect(
      plugin["shell.env"]({ sessionID: "session-identity" }, incomplete),
    ).rejects.toThrow("IDENTITY_FIELD_MISSING");
    expect(incomplete.env).toEqual({ EXISTING: "kept" });

    writeEnvelope({ oaAccount: "oa-account", staffCode: "staff-code" });
    const revoked: { env: Record<string, string> } = { env: {} };
    await plugin["shell.env"]({ sessionID: "session-identity" }, revoked);
    expect(revoked.env).toEqual({});
  });
});

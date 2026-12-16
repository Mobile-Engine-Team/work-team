import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { startServer } from "./server.js";
import type { ServerConfig } from "./types.js";

type Served = {
  port: number;
  stop: (closeActiveConnections?: boolean) => void | Promise<void>;
};

const HOST_TOKEN = "owt_env_host_token";
const stops: Array<() => void | Promise<void>> = [];
const dirs: string[] = [];
const priorEnvStore = process.env.MOBILEWORK_ENV_STORE;
const priorTokenStore = process.env.MOBILEWORK_TOKEN_STORE;
const priorOpenAiApiKey = process.env.OPENAI_API_KEY;
const nativeFetch = globalThis.fetch;

function baseConfig(): ServerConfig {
  return {
    host: "127.0.0.1",
    port: 0,
    token: "owt_env_client_token",
    hostToken: HOST_TOKEN,
    corsOrigins: ["*"],
    workspaces: [],
    authorizedRoots: [],
    readOnly: false,
    startedAt: Date.now(),
    tokenSource: "cli",
    hostTokenSource: "cli",
    logFormat: "pretty",
    logRequests: false,
  } as ServerConfig;
}

async function boot() {
  const server = await startServer(baseConfig()) as Served;
  stops.push(() => server.stop(true));
  return {
    server,
    base: `http://127.0.0.1:${server.port}`,
  };
}

function hostAuth() {
  return { "x-openwork-host-token": HOST_TOKEN, "content-type": "application/json" };
}

beforeEach(() => {
  const dir = mkdtempSync(join(tmpdir(), "openwork-env-routes-"));
  dirs.push(dir);
  // Redirect the shared env.json path into a throwaway dir so the test never
  // touches the developer's real ~/.config/openwork/env.json.
  process.env.MOBILEWORK_ENV_STORE = join(dir, "env.json");
  process.env.MOBILEWORK_TOKEN_STORE = join(dir, "tokens.json");
});

afterEach(async () => {
  while (stops.length) {
    await stops.pop()?.();
  }
  while (dirs.length) {
    rmSync(dirs.pop()!, { recursive: true, force: true });
  }
  if (priorEnvStore === undefined) {
    delete process.env.MOBILEWORK_ENV_STORE;
  } else {
    process.env.MOBILEWORK_ENV_STORE = priorEnvStore;
  }
  if (priorTokenStore === undefined) {
    delete process.env.MOBILEWORK_TOKEN_STORE;
  } else {
    process.env.MOBILEWORK_TOKEN_STORE = priorTokenStore;
  }
  if (priorOpenAiApiKey === undefined) {
    delete process.env.OPENAI_API_KEY;
  } else {
    process.env.OPENAI_API_KEY = priorOpenAiApiKey;
  }
  globalThis.fetch = nativeFetch;
});

describe("env routes", () => {
  test("rejects unauthenticated requests", async () => {
    const { base } = await boot();
    const response = await fetch(`${base}/env/keys`);
    expect(response.status).toBe(401);
  });

  test("rejects owner bearer tokens", async () => {
    const { base } = await boot();
    const issued = await fetch(`${base}/tokens`, {
      method: "POST",
      headers: hostAuth(),
      body: JSON.stringify({ scope: "owner", label: "test owner" }),
    });
    expect(issued.status).toBe(201);
    const body = (await issued.json()) as { token: string };

    const response = await fetch(`${base}/env/keys`, {
      headers: { authorization: `Bearer ${body.token}` },
    });
    expect(response.status).toBe(401);
  });

  test("GET /env/keys returns names without values", async () => {
    writeFileSync(
      process.env.MOBILEWORK_ENV_STORE!,
      JSON.stringify({
        schemaVersion: 1,
        updatedAt: Date.now(),
        variables: [
          { key: "ANTHROPIC_API_KEY", value: "sk-ant-abc", updatedAt: 1 },
          { key: "NBA_LIVE_KEY", value: "secret-value", updatedAt: 1 },
        ],
      }),
    );
    const { base } = await boot();

    const list = await fetch(`${base}/env/keys`, { headers: hostAuth() });
    expect(list.status).toBe(200);
    expect(await list.json()).toEqual({ keys: ["ANTHROPIC_API_KEY", "NBA_LIVE_KEY"] });
  });

  test("invalid env store returns 409 on GET /env/keys", async () => {
    writeFileSync(process.env.MOBILEWORK_ENV_STORE!, "{ this is not json");
    const { base } = await boot();

    const response = await fetch(`${base}/env/keys`, { headers: hostAuth() });

    expect(response.status).toBe(409);
    const body = (await response.json()) as { causeCode: string };
    expect(body.causeCode).toBe("invalid_env_store");
  });

  test("removed env write routes are not served", async () => {
    const { base } = await boot();
    const put = await fetch(`${base}/env`, {
      method: "PUT",
      headers: hostAuth(),
      body: JSON.stringify({ key: "SAFE", value: "new" }),
    });
    expect(put.status).toBe(404);
  });

  test("voice realtime session accepts owner bearer token", async () => {
    process.env.OPENAI_API_KEY = "sk-test";
    globalThis.fetch = ((input, init) => {
      const url = String(input);
      if (url === "https://api.openai.com/v1/realtime/client_secrets") {
        expect(init?.headers).toMatchObject({ Authorization: "Bearer sk-test" });
        return Promise.resolve(new Response(JSON.stringify({ client_secret: { value: "rt-secret", expires_at: 123 } }), {
          status: 200,
          headers: { "content-type": "application/json" },
        }));
      }
      return nativeFetch(input, init);
    }) as typeof fetch;

    const { base } = await boot();
    const issued = await fetch(`${base}/tokens`, {
      method: "POST",
      headers: hostAuth(),
      body: JSON.stringify({ scope: "owner", label: "voice owner" }),
    });
    const tokenBody = (await issued.json()) as { token: string };

    const response = await fetch(`${base}/voice/realtime/session`, {
      method: "POST",
      headers: { authorization: `Bearer ${tokenBody.token}`, "content-type": "application/json" },
      body: JSON.stringify({}),
    });

    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      ok: true,
      clientSecret: "rt-secret",
      expiresAt: 123,
    });
  });
});

import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { closeEngineEventHubsForTests } from "./engine-event-hub.js";
import { connectedTestEngineEventResponse } from "./test-http-event-stream.js";
import { startServer } from "./server.js";
import type { ServerConfig } from "./types.js";

const cleanups: Array<() => Promise<void>> = [];
export async function cleanupSkillHotUpdates() {
  closeEngineEventHubsForTests();
  while (cleanups.length) await cleanups.pop()?.();
}

export async function skillHotUpdateFixture() {
  const outputs = join(import.meta.dir, "../../../outputs");
  await mkdir(outputs, { recursive: true });
  const root = await mkdtemp(join(outputs, "mobilework-skill-hot-"));
  const pool = join(root, "pool"), overlay = join(root, "overlay");
  const before = { ...process.env };
  Object.assign(process.env, { MOBILEWORK_SKILLS_DIR: pool, MOBILEWORK_SKILLS_ENABLED_DIR: overlay, MOBILEWORK_RUNTIME_DB: join(root, "runtime.sqlite") });
  const requests: string[] = [], prompts: unknown[] = [];
  const engine = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: async request => {
    const url = new URL(request.url);
    if (url.pathname === "/global/event") return connectedTestEngineEventResponse();
    requests.push(url.pathname);
    if (url.pathname.endsWith("/prompt_async")) { prompts.push(await request.json()); return new Response(null, { status: 204 }); }
    if (url.pathname === "/session/status") return Response.json({ active: { type: "busy" } });
    if (url.pathname === "/skill" || url.pathname === "/config" || url.pathname === "/instance/dispose") return new Response("must not be called", { status: 503 });
    return Response.json([]);
  } });
  const config: ServerConfig = {
    host: "127.0.0.1", port: 0, token: "test-token", hostToken: "test-host-token", corsOrigins: [],
    workspaces: ["one", "two"].map(id => ({ id, name: id, path: join(root, id), preset: "starter", workspaceType: "local", baseUrl: `http://127.0.0.1:${engine.port}` })),
    authorizedRoots: [root], readOnly: false, startedAt: Date.now(), tokenSource: "cli", hostTokenSource: "cli", logFormat: "pretty", logRequests: false,
  };
  for (const workspace of config.workspaces) await mkdir(workspace.path, { recursive: true });
  const server = await startServer(config);
  cleanups.push(async () => {
    await server.stop(); engine.stop(true);
    for (const key of ["MOBILEWORK_SKILLS_DIR", "MOBILEWORK_SKILLS_ENABLED_DIR", "MOBILEWORK_RUNTIME_DB"]) {
      if (before[key] === undefined) delete process.env[key]; else process.env[key] = before[key];
    }
    await rm(root, { recursive: true, force: true });
  });
  const call = (path: string, body?: unknown, method = "POST") => fetch(`http://127.0.0.1:${server.port}` + path, {
    method, headers: { authorization: "Bearer test-token", "content-type": "application/json" }, ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const install = async (id: string, prefix = "", entry = "SKILL.md") => {
    const directory = join(pool, prefix, id); await mkdir(directory, { recursive: true });
    await writeFile(join(directory, entry), `---\nname: ${id}\ndescription: Test skill\n---\n正文`);
    return directory;
  };
  return { root, pool, overlay, requests, prompts, call, install,
    save: (enabled: Record<string, boolean>) => call("/workspace/one/runtime-config/skills", { enabled }, "PUT"),
    send: (body: unknown) => call("/workspace/one/opencode/session/ses_test/prompt_async", body),
  };
}

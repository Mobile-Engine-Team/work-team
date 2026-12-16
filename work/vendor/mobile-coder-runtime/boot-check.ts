import assert from "node:assert/strict";
import { mkdir, readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { createMobileCoderClient } from "@mobile-coder/sdk/v2/client";
import { createManagedOpencodeServer } from "../../apps/server/src/managed-opencode";

process.env.MOBILEWORK_MC_SDK_ENTRY = resolve(import.meta.dir, "serve.ts");
process.env.MC_SDK_ENGINE_STATE_ROOT ??= resolve(import.meta.dir, "../../outputs/mc-sdk-boot-state");
const directory = resolve(import.meta.dir, "../../outputs/mc-sdk-boot-workspace");
await mkdir(directory, { recursive: true });
// 期望版本从已安装的引擎包派生，避免升级 SDK 时多处手改（评审 2026-10-14）。
const engineVersion = JSON.parse(await readFile(resolve(import.meta.dir, "node_modules/@mobile-coder/engine/package.json"), "utf8")).version;
const engine = await createManagedOpencodeServer({ cwd: directory, timeoutMs: 60_000 });
try {
  const auth = `Basic ${Buffer.from(`${engine.username}:${engine.password}`).toString("base64")}`;
  const anonymous = await fetch(`${engine.url}/global/health`);
  assert.equal(anonymous.status, 401, "Managed engine must require authentication");
  const client = createMobileCoderClient({ baseUrl: engine.url, directory, headers: { Authorization: auth }, throwOnError: true });
  const { data: health } = await client.global.health();
  assert.equal(health?.version, engineVersion);
  const response = await fetch(`${engine.url}/mc-sdk/identity`, { headers: { Authorization: auth } });
  assert(response.ok);
  const identity = await response.json();
  assert.equal(identity.pid, engine.pid);
  assert.equal(identity.engine, "@mobile-coder/engine");
  const sandbox = await fetch(`${engine.url}/sandbox/status`, { headers: { Authorization: auth } }).then(r => r.json());
  assert.equal(sandbox.supported, process.platform === "win32" || process.platform === "linux");
  const conflict = await fetch(`${engine.url}/global/health`, { headers: {
    Authorization: auth, "x-opencode-directory": "A", "x-mobile-coder-directory": "B",
  } });
  assert.equal(conflict.status, 400, "Conflicting directory headers must not be silently accepted");
  assert.equal(engine.execution.command, "bun");
  assert(engine.execution.args.includes(process.env.MOBILEWORK_MC_SDK_ENTRY));
  console.log(JSON.stringify({ result: "PASS", health, identity, sandbox, command: engine.execution.command }, null, 2));
} finally {
  await engine.close();
}
await assert.rejects(fetch(`${engine.url}/global/health`), "Engine must exit when its owner closes it");
console.log("PASS: new SDK engine start, auth, identity, and shutdown");

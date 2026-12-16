import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { registerHooks } from "node:module";
import path from "node:path";
import test from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";

import { createDesktopPathContext } from "./desktop-path-context.mjs";
import { _resetMcpServersRegistryPath, setMcpServersRegistryPath } from "./mobilework/mcp-servers.mjs";

test("内嵌服务端不再隐藏手机会话，也不再注入归属账本过滤", async () => {
  const outputs = fileURLToPath(new URL("../../../outputs/", import.meta.url));
  await mkdir(outputs, { recursive: true });
  const root = await mkdtemp(path.join(outputs, "runtime-session-visibility-"));
  const originalEnv = { ...process.env };
  const embeddedPath = path.join(root, "embedded.mjs");
  // 只替换服务端启动边界，实际执行 runtime 的配置装配；不拉起服务或引擎。
  await writeFile(embeddedPath, `
    export let options;
    export async function startEmbeddedServer(input) {
      options = input;
      throw Object.assign(new Error("已捕获启动配置"), { code: "TEST_CAPTURED_CONFIG" });
    }
  `);
  const artifactUrl = new URL("./server-artifact.mjs", import.meta.url).href;
  const hook = registerHooks({
    load(url, context, nextLoad) {
      if (url === artifactUrl) {
        return {
          format: "module", shortCircuit: true,
          source: `export function resolveServerArtifact() { return ${JSON.stringify(embeddedPath)}; }`,
        };
      }
      return nextLoad(url, context);
    },
  });
  try {
    const home = path.join(root, "home");
    const userDataDir = path.join(root, "user-data");
    const paths = createDesktopPathContext({ systemHomeDir: home, userDataDir, dev: true });
    process.env.HOME = home;
    process.env.USERPROFILE = home;
    process.env.MOBILEWORK_DEV_MODE = "1";
    process.env.MOBILEWORK_ENV_STORE = path.join(root, "env.json");
    process.env.MOBILEWORK_SERVER_CONFIG = path.join(root, "server.json");
    setMcpServersRegistryPath(path.join(root, "mcp-servers.json"));
    const { createRuntimeManager } = await import("./runtime.mjs");
    const runtime = createRuntimeManager({
      app: {
        getPath(name) {
          if (name === "home") return home;
          if (name === "userData") return userDataDir;
          if (name === "exe") return path.join(root, "MobileWork");
          throw new Error(`未提供的应用路径：${name}`);
        },
      },
      desktopRoot: path.join(root, "desktop"),
      desktopPaths: paths,
    });
    await assert.rejects(runtime.openworkServerRestart(), { code: "TEST_CAPTURED_CONFIG" });
    const captured = await import(pathToFileURL(embeddedPath).href);
    assert.equal(Object.hasOwn(captured.options, "isSessionHiddenFromClients"), false);
  } finally {
    hook.deregister();
    _resetMcpServersRegistryPath();
    for (const key of Object.keys(process.env)) {
      if (!Object.hasOwn(originalEnv, key)) delete process.env[key];
    }
    Object.assign(process.env, originalEnv);
    await rm(root, { recursive: true, force: true });
  }
});

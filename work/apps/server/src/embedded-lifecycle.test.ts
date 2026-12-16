import { expect, spyOn, test } from "bun:test";
import * as fs from "node:fs/promises";
import { resolve, join } from "node:path";
import { startEmbeddedServer } from "./embedded.js";

test("首个配置提交前已有关闭归属，撤销等待原文件写完且不继续启动", async () => {
  const outputs = resolve("outputs");
  await fs.mkdir(outputs, { recursive: true });
  const root = await fs.mkdtemp(join(outputs, "embedded-owner-"));
  const configPath = join(root, "server.json");
  const entered = Promise.withResolvers<void>();
  const writing = Promise.withResolvers<void>();
  let close: (() => Promise<void>) | undefined;
  const original = fs.rename;
  const rename = spyOn(fs, "rename").mockImplementation(async (from, to) => {
    if (to === configPath) { entered.resolve(); await writing.promise; }
    return original(from, to);
  });
  const starting = startEmbeddedServer({ host: "127.0.0.1", port: 0, configPath, workspaces: [],
    token: "fixture", hostToken: "fixture-host", logRequests: false,
    registerCleanup: cleanup => { close = cleanup; },
  }).catch((error: unknown) => error);
  try {
    await entered.promise;
    if (!close) throw new Error("首个写入没有登记清理责任");
    let closed = false;
    const closing = close().then(() => { closed = true; });
    await new Promise(resolve => setImmediate(resolve));
    expect(closed).toBe(false);
    writing.resolve();
    expect(await starting).toBeInstanceOf(Error);
    await closing;
    expect(closed).toBe(true);
    expect(JSON.parse(await fs.readFile(configPath, "utf8"))).toMatchObject({ defaultWorkspaceBootstrap: { state: "pending" } });
  } finally {
    writing.resolve();
    rename.mockRestore();
    await starting;
    await close?.();
    await fs.rm(root, { recursive: true, force: true });
  }
});


test("空登记只启动 HTTP 服务，配置过引擎路径不等于已有托管引擎", async () => {
  const outputs = resolve("outputs");
  await fs.mkdir(outputs, { recursive: true });
  const root = await fs.mkdtemp(join(outputs, "embedded-empty-"));
  let ready = 0;
  const handle = await startEmbeddedServer({ host: "127.0.0.1", port: 0,
    configPath: join(root, "server.json"), workspaces: [], manageOpencode: true,
    opencodeBin: join(root, "must-not-be-spawned"),
    token: "fixture", hostToken: "fixture-host", logRequests: false,
    onManagedEngineReady: () => { ready++; },
  });
  try {
    expect(handle.hasManagedEngine).toBe(false);
    expect(handle.managedOpencodeExecution).toBeNull();
    expect(handle.config.engineControl).toBeUndefined();
    expect(handle.config.workspaces).toHaveLength(0);
    expect(await handle.canReuseManagedEngine(join(root, "first-workspace"))).toBe(false);
    expect((await fetch(`${handle.url}/health`)).ok).toBe(true);
    expect(ready).toBe(0);
  } finally {
    await handle.stop();
    await fs.rm(root, { recursive: true, force: true });
  }
});

/**
 * 托管引擎回调回归（Electron 主进程回写 engineState 的契约）。
 *
 * 主进程只在 startOpenworkServer 里探一次 `/workspaces`；引擎崩溃后 supervisor
 * 可能换端口重拉（实测 SIGKILL 后同端口复用有时失败）。若 embedded 不在每次拉起
 * 后回调宿主，host 侧 `engineInfo()` / `runtimeStatus()`（诊断弹窗、上报元数据）
 * 会一直显示已死的旧地址。这里锁死：首次启动与崩溃重拉都要回调，且回调里的地址
 * 必须与服务端 `config` 实际使用的地址一致；宿主回调抛错不得把重拉判成失败。
 */
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { startEmbeddedServer, type EmbeddedServerHandle } from "./embedded.js";

const CLIENT_TOKEN = "owt_embedded_managed_client";
const HOST_TOKEN = "owt_embedded_managed_host";

/** 最小 opencode 替身：绑定端口、回 401（等价于引擎在监听）、把 pid 落盘。 */
const FAKE_OPENCODE = `#!/usr/bin/env bun
import { writeFileSync } from "node:fs";

const args = process.argv.slice(2);
const port = Number(args[args.indexOf("--port") + 1]) || 0;
const hostname = args.indexOf("--hostname") >= 0 ? args[args.indexOf("--hostname") + 1] : "127.0.0.1";
const http = await import("node:http");
const server = http.createServer((_req, res) => { res.statusCode = 401; res.end("unauthorized"); });
server.listen(port, hostname, () => {
  if (process.env.FAKE_PIDFILE) {
    try { writeFileSync(process.env.FAKE_PIDFILE, String(process.pid)); } catch {}
  }
  process.stdout.write(\`opencode server listening on http://\${hostname}:\${port}\\n\`);
});
`;

const roots: string[] = [];
const stops: Array<() => void | Promise<void>> = [];
const priorDataDir = process.env.MOBILEWORK_DATA_DIR;
const priorTokenStore = process.env.MOBILEWORK_TOKEN_STORE;
const priorFakePidFile = process.env.FAKE_PIDFILE;

type EngineNotice = { baseUrl: string; username: string; password: string };

async function freePort(): Promise<number> {
  return new Promise<number>((resolve, reject) => {
    const server = createServer();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      if (!address || typeof address === "string") {
        server.close();
        reject(new Error("Could not allocate a free port"));
        return;
      }
      server.close((error) => (error ? reject(error) : resolve(address.port)));
    });
  });
}

async function waitFor(predicate: () => boolean, timeoutMs = 20_000): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) return true;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  return predicate();
}

beforeEach(async () => {
  const root = await mkdtemp(join(tmpdir(), "openwork-embedded-managed-env-"));
  roots.push(root);
  process.env.MOBILEWORK_DATA_DIR = join(root, "data");
  process.env.MOBILEWORK_TOKEN_STORE = join(root, "tokens.json");
});

afterEach(async () => {
  while (stops.length > 0) await stops.pop()?.();
  while (roots.length > 0) await rm(roots.pop()!, { recursive: true, force: true });
  if (priorDataDir === undefined) delete process.env.MOBILEWORK_DATA_DIR;
  else process.env.MOBILEWORK_DATA_DIR = priorDataDir;
  if (priorTokenStore === undefined) delete process.env.MOBILEWORK_TOKEN_STORE;
  else process.env.MOBILEWORK_TOKEN_STORE = priorTokenStore;
  if (priorFakePidFile === undefined) delete process.env.FAKE_PIDFILE;
  else process.env.FAKE_PIDFILE = priorFakePidFile;
});

async function boot(options: {
  onManagedEngineReady?: (engine: EngineNotice) => void;
} = {}): Promise<{ handle: EmbeddedServerHandle; notices: EngineNotice[]; pidFile: string }> {
  const root = await mkdtemp(join(tmpdir(), "openwork-embedded-managed-"));
  roots.push(root);
  const workspaceRoot = join(root, "workspace");
  await mkdir(workspaceRoot, { recursive: true });
  const fakeBin = join(root, "fake-opencode");
  await writeFile(fakeBin, FAKE_OPENCODE, "utf8");
  await chmod(fakeBin, 0o755);
  const pidFile = join(root, "engine.pid");
  process.env.FAKE_PIDFILE = pidFile;

  const notices: EngineNotice[] = [];
  const handle = await startEmbeddedServer({
    host: "127.0.0.1",
    port: await freePort(),
    configPath: join(root, "server.json"),
    workspaces: [workspaceRoot],
    token: CLIENT_TOKEN,
    hostToken: HOST_TOKEN,
    logRequests: false,
    manageOpencode: true,
    opencodeBin: fakeBin,
    opencodeCwd: root,
    onManagedEngineReady: (engine) => {
      notices.push({ baseUrl: engine.baseUrl, username: engine.username, password: engine.password });
      options.onManagedEngineReady?.(engine);
    },
  });
  stops.push(() => handle.stop());
  return { handle, notices, pidFile };
}

describe("embedded managed engine callback", () => {
  test("notifies the host on first start with the address the server actually uses", async () => {
    const { handle, notices } = await boot();

    expect(notices).toHaveLength(1);
    expect(notices[0].baseUrl).toBe(handle.config.opencodeBaseUrl ?? "");
    expect(notices[0].baseUrl).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/);
    expect(notices[0].username).toBe(handle.config.opencodeUsername ?? "");
    expect(notices[0].password.length).toBeGreaterThan(0);
    expect(handle.config.engineControl?.availability()).toBe("ready");
    // 执行快照里的端口必须与回调地址一致（诊断弹窗会展示 command + args）。
    const enginePort = new URL(notices[0].baseUrl).port;
    expect(handle.managedOpencodeExecution?.args ?? []).toContain(enginePort);
  });

  test("notifies again after an unexpected crash and keeps config in sync", async () => {
    const { handle, notices, pidFile } = await boot();
    expect(await waitFor(() => existsSync(pidFile))).toBe(true);
    const firstPid = Number(await readFile(pidFile, "utf8"));
    expect(Number.isInteger(firstPid)).toBe(true);

    process.kill(firstPid, "SIGKILL");

    // 崩溃重拉至少 1s 后才发生；回调必须再发一次，且地址与 config 一致。
    expect(await waitFor(() => notices.length >= 2)).toBe(true);
    expect(handle.config.engineControl?.availability()).toBe("ready");
    expect(notices.at(-1)?.baseUrl).toBe(handle.config.opencodeBaseUrl);
    expect(handle.config.engineControl?.attempts().used).toBe(1);
  }, 30_000);

  test("a throwing host callback does not turn a healthy engine into a failed restart", async () => {
    const { handle, notices } = await boot({
      onManagedEngineReady: () => {
        throw new Error("host callback exploded");
      },
    });

    expect(notices).toHaveLength(1);
    expect(handle.config.engineControl?.availability()).toBe("ready");
    expect(handle.config.engineControl?.lastError()).toBeNull();
  });
});

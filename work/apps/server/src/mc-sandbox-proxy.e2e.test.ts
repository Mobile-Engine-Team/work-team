import { afterEach, expect, test } from "bun:test";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { join, resolve } from "node:path";
import { startServer } from "./server.js";
import { SessionSubdirStore } from "./session-subdir-map.js";
const stops: Array<() => void | Promise<void>> = [];
const roots: string[] = [];
const priorTokenStore = process.env.MOBILEWORK_TOKEN_STORE;
afterEach(async () => {
  while (stops.length) await stops.pop()?.();
  while (roots.length) await rm(roots.pop()!, { recursive: true, force: true });
  if (priorTokenStore === undefined) delete process.env.MOBILEWORK_TOKEN_STORE;
  else process.env.MOBILEWORK_TOKEN_STORE = priorTokenStore;
});
async function fixture() {
  const output = resolve(process.env.MOBILEWORK_TEST_OUTPUT_ROOT ?? resolve(import.meta.dir, "../../../outputs"));
  await mkdir(output, { recursive: true });
  const root = await mkdtemp(join(output, "sandbox-proxy-test-"));
  roots.push(root);
  process.env.MOBILEWORK_TOKEN_STORE = join(root, "tokens.json");
  const store = new SessionSubdirStore(root);
  const dirId = store.allocateTimestampDir();
  const directory = join(root, dirId);
  store.bind("ses_test", dirId);
  const seen: Array<{ path: string; directory: string | null; header: string | null }> = [];
  const engine = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch(request) {
    const url = new URL(request.url);
    seen.push({ path: url.pathname, directory: url.searchParams.get("directory"), header: request.headers.get("x-opencode-directory") });
    return Response.json({});
  } });
  stops.push(() => engine.stop(true));
  const server = await startServer({
    host: "127.0.0.1", port: 0, token: "test-token", hostToken: "host-token",
    corsOrigins: ["*"],
    workspaces: [{ id: "ws", name: "测试", path: root, preset: "starter", workspaceType: "local", baseUrl: `http://127.0.0.1:${engine.port}` }],
    authorizedRoots: [root], readOnly: false, startedAt: Date.now(), tokenSource: "cli", hostTokenSource: "cli", logFormat: "pretty", logRequests: false,
  });
  stops.push(() => server.stop());
  const base = `http://127.0.0.1:${server.port}`;
  async function token(scope: string) {
    const response = await fetch(`${base}/tokens`, { method: "POST", headers: { "x-openwork-host-token": "host-token", "content-type": "application/json" }, body: JSON.stringify({ scope, label: "测试" }) });
    expect(response.status).toBe(201);
    const result = await response.json();
    return { authorization: `Bearer ${result.token}`, "content-type": "application/json" };
  }
  return { base, root, directory, seen, token };
}
test("沙箱快照、审批与权限模式定向会话目录，越界请求不转发", async () => {
  const f = await fixture();
  const headers = await f.token("owner");
  for (const [method, path] of [["GET", "/sandbox/session/ses_test"], ["POST", "/sandbox/session/ses_test/approval/a"], ["POST", "/session/ses_test/permission-mode"]]) {
    const response = await fetch(`${f.base}/workspace/ws/opencode${path}?directory=${encodeURIComponent(f.root)}`, { method, headers, ...(method !== "GET" ? { body: "{}" } : {}) });
    expect(response.status).toBe(200);
    const observed = f.seen.pop();
    expect(observed?.directory).toBe(f.directory);
    expect(resolve(decodeURIComponent(observed?.header ?? ""))).toBe(f.directory);
  }
  const before = f.seen.length;
  const outside = await fetch(`${f.base}/workspace/ws/opencode/sandbox/session/ses_test?directory=${encodeURIComponent(resolve(f.root, ".."))}`, { headers });
  expect(outside.status).toBe(403);
  expect(f.seen.length).toBe(before);
});
test("协作者不能审批或修改策略及权限模式，编码和重复斜杠不能绕过", async () => {
  const f = await fixture();
  const headers = await f.token("collaborator");
  const before = f.seen.length;
  for (const prefix of ["/workspace/ws/opencode", "/opencode"]) {
    for (const [method, path] of [["POST", "/sandbox/session/ses_test/approval/a"], ["PUT", "/sandbox/policy"], ["PUT", "/sandbox/enabled"], ["POST", "/session/ses_test/permission-mode"], ["POST", "/%73andbox/session/ses_test/approval/a"], ["PUT", "//sandbox//enabled"]]) {
      const response = await fetch(`${f.base}${prefix}${path}`, { method, headers, body: "{}" });
      expect({ path, status: response.status }).toEqual({ path, status: 403 });
    }
  }
  expect(f.seen.length).toBe(before);
  expect((await fetch(`${f.base}/workspace/ws/opencode/sandbox/status`, { headers })).status).toBe(200);
  expect((await fetch(`${f.base}/workspace/ws/opencode/sandbox/policy`, { headers })).status).toBe(200);
});
// 审计历史按引擎保留的全量记录读（跨项目）。本夹具的工作区不是默认工作区，正是代理注入目录的那一类：
// 注入了就会拿工作区根去精确过滤，而记录里存的是会话目录（工作区根下的时间戳子目录）⇒ 页面全空。
test("沙箱审计历史不注入目录过滤，普通读仍按工作区注入", async () => {
  const f = await fixture();
  const headers = await f.token("owner");

  const history = await fetch(`${f.base}/workspace/ws/opencode/global/sandbox/audit/records?limit=20`, { headers });
  expect(history.status).toBe(200);
  const observed = f.seen.pop();
  expect(observed?.path).toBe("/global/sandbox/audit/records");
  expect(observed?.directory).toBeNull();

  // 客户端自己指定的目录原样透传，代理不改写（页面不传；传了就是调用方的选择）。
  await fetch(`${f.base}/workspace/ws/opencode/global/sandbox/audit/records?directory=${encodeURIComponent(f.directory)}`, { headers });
  expect(f.seen.pop()?.directory).toBe(f.directory);

  // 对照：普通读照旧注入工作区目录，目录路由语义不变。
  await fetch(`${f.base}/workspace/ws/opencode/provider`, { headers });
  expect(f.seen.pop()?.directory).toBe(f.root);
});

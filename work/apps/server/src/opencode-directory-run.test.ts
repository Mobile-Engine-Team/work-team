import { afterEach, describe, expect, test } from "bun:test";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createOpencodeClient } from "@opencode-ai/sdk/v2/client";
import { OpencodeDirectoryRuns } from "./opencode-directory-run.js";

const cleanups: Array<() => Promise<void>> = [];
afterEach(async () => { for (const cleanup of cleanups.splice(0)) await cleanup(); });

async function fixture() {
  const root = await mkdtemp(join(tmpdir(), "mw-directory-models-"));
  cleanups.push(() => rm(root, { recursive: true, force: true }));
  const providersPath = join(root, "providers.jsonc");
  const config = (value: string) => ({ provider: { custom: { models: { [value]: { name: value } } } } });
  await writeFile(providersPath, JSON.stringify(config("old")));
  const instances = new Map<string, string>();
  const disposed: string[] = [];
  let busy = false;
  let waiting = false;
  let failDispose = false;
  let projection = "old";
  const seenDirectories: string[] = [];
  let configReads = 0;
  const server = Bun.serve({ port: 0, async fetch(request) {
    const url = new URL(request.url);
    const directory = url.searchParams.get("directory") ?? "";
    seenDirectories.push(directory);
    if (url.pathname === "/config") {
      configReads += 1;
      if (!instances.has(directory)) instances.set(directory, projection);
      return Response.json(config(instances.get(directory) ?? projection));
    }
    if (url.pathname === "/instance/dispose") {
      if (failDispose) return new Response("failure", { status: 500 });
      disposed.push(directory);
      instances.delete(directory);
      return Response.json(true);
    }
    if (url.pathname === "/session/status") return Response.json(busy ? { session: { type: "busy" } } : {});
    if (url.pathname === "/permission") return Response.json(waiting ? [{ sessionID: "session" }] : []);
    if (url.pathname === "/question") return Response.json([]);
    return new Response("unexpected request", { status: 404 });
  } });
  cleanups.push(async () => { server.stop(true); });
  const baseUrl = `http://127.0.0.1:${server.port}`;
  const client = createOpencodeClient({ baseUrl });
  const runs = new OpencodeDirectoryRuns();
  const update = async (value: string) => { projection = value; await writeFile(providersPath, JSON.stringify(config(value))); };
  const run = (directory = "wiki", execute = async () => {
    if (!instances.has(directory)) instances.set(directory, projection);
    return instances.get(directory);
  }) => runs.run({ baseUrl, client, directory, providersPath, execute });
  return { run, update, disposed, seenDirectories, configReads: () => configReads, warm: () => { instances.set("wiki", "old"); }, setBusy: (value: boolean) => { busy = value; },
    setWaiting: (value: boolean) => { waiting = value; },
    setFailDispose: (value: boolean) => { failDispose = value; } };
}

describe("internal directory provider refresh", () => {
  test("同一物理目录的不同拼写共用一条队列，而发给引擎的仍是**传输拼写**（片 32 修正）", async () => {
    // 回归：片 32 一度把「排队键」的目录身份（realpath + 磁盘拼写 + win32 折叠/分隔符）当成了
    // 发给引擎的目录 —— Windows 上会变成 `c:/users/...`，而引擎按盘符路径过滤会话，会返回空列表。
    // 传输值必须继续走 normalizeOpencodeDirectory（只剥扩展前缀），身份键只用于排队。
    const f = await fixture();
    await f.update("added");

    await f.run("wiki/");
    const readsAfterFirst = f.configReads();
    expect(readsAfterFirst).toBeGreaterThan(0);

    // 引擎侧看到的是**调用方给的传输拼写**（`wiki/`），不是身份键（`wiki`）——这条钉住「不要
    // 把 identity key 发给引擎」。
    expect(new Set(f.seenDirectories)).toEqual(new Set(["wiki/"]));
    // 第二种拼写：共用同一条队列（revision 已就绪）⇒ 不再产生引擎请求。
    await f.run("wiki");
    expect(f.configReads()).toBe(readsAfterFirst);
    expect(new Set(f.seenDirectories)).toEqual(new Set(["wiki/"]));
  });

  test("first admission refreshes an instance previously warmed by another caller", async () => {
    const f = await fixture();
    f.warm();
    await f.update("added");
    expect(await f.run()).toBe("added");
    expect(f.disposed).toEqual(["wiki"]);
  });
  test("cold start and unchanged config do not dispose; add/edit/delete become visible without restart", async () => {
    const f = await fixture();
    expect(await f.run()).toBe("old");
    expect(await f.run()).toBe("old");
    expect(f.disposed).toEqual([]);
    for (const revision of ["added", "edited", "deleted"]) {
      await f.update(revision);
      expect(await f.run()).toBe(revision);
    }
    expect(f.disposed).toEqual(["wiki", "wiki", "wiki"]);
  });

  test("configuration changes wait for the current run; another directory remains independent", async () => {
    const f = await fixture();
    let finish = () => {};
    let entered = () => {};
    const started = new Promise<void>((resolve) => { entered = resolve; });
    const gate = new Promise<void>((resolve) => { finish = resolve; });
    const active = f.run("wiki", async () => { entered(); await gate; return "old"; });
    await started;
    await f.update("added");
    const next = f.run();
    expect(await f.run("other-wiki")).toBe("added");
    expect(f.disposed).toEqual([]);
    finish();
    expect(await active).toBe("old");
    expect(await next).toBe("added");
    expect(f.disposed).toEqual(["wiki"]);
  });

  test("external busy/waiting sessions and disposal failure keep the revision pending", async () => {
    const f = await fixture();
    await f.run();
    await f.update("added");
    f.setBusy(true);
    await expect(f.run()).rejects.toThrow("仍有任务");
    f.setBusy(false);
    f.setWaiting(true);
    await expect(f.run()).rejects.toThrow("仍有任务");
    f.setWaiting(false);
    f.setFailDispose(true);
    await expect(f.run()).rejects.toThrow();
    expect(f.disposed).toEqual([]);
    f.setFailDispose(false);
    expect(await f.run()).toBe("added");
    expect(f.disposed).toEqual(["wiki"]);
  });
});

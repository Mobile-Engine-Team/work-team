import { readSkillPolicy } from "@openwork/mobilework-paths/skill-policy";
import { afterEach, describe, expect, test } from "bun:test";
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

// 与 engine-reload-singleflight.e2e.test.ts 相同的读模型钉住理由。

import { startServer } from "./server.js";
import { withEngineInstanceDisposeEvents } from "./test-engine-instance-events.js";
import type { ServerConfig } from "./types.js";

/** 技能发布与实例重载解耦；显式配置恢复仍保留原生命周期契约。 */

type Served = { port: number; stop: (closeActiveConnections?: boolean) => void | Promise<void> };

const stops: Array<() => void | Promise<void>> = [];
const roots: string[] = [];

afterEach(async () => {
  while (stops.length) await stops.pop()?.();
  // runtime.sqlite 连接在 Windows 上锁住目录，清理失败吞掉（对齐 withWorkspace 模式）。
  while (roots.length) await rm(roots.pop()!, { recursive: true, force: true }).catch(() => undefined);
  delete process.env.MOBILEWORK_SKILLS_DIR;
  delete process.env.MOBILEWORK_SKILLS_ENABLED_DIR;
  delete process.env.MOBILEWORK_RUNTIME_DB;
  delete process.env.MOBILEWORK_MC_SDK_ENTRY;
});

function startFakeOpencode() {
  const disposeCalls: Array<string | null> = [];
  const state: {
    busyDirectory: string | null;
    failStatus: boolean;
    failDisposeDirectory: string | null;
    prompts: number;
    /** applied：插件 config 钩子已把策略写进 /config。not-loaded：实例仍应答，但钩子没跑。endpoint-down：/skill 与 /config 本身 503。 */
    policyHook: "applied" | "not-loaded" | "endpoint-down";
    skillReads: number;
    configReads: number;
    omitSkillAllow: boolean;
  } = { busyDirectory: null, failStatus: false, failDisposeDirectory: null, prompts: 0, policyHook: "applied", skillReads: 0, configReads: 0, omitSkillAllow: false };
  const server = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    // 释放屏障要等 `server.instance.disposed` 事件，模拟引擎必须补发（真实 1.16.2 行为）。
    fetch: withEngineInstanceDisposeEvents(async (request) => {
      const url = new URL(request.url);
      if (url.pathname === "/session/status") {
        if (state.failStatus) return new Response("unavailable", { status: 503 });
        return Response.json(url.searchParams.get("directory") === state.busyDirectory ? { active: { type: "busy" } } : {});
      }
      if (url.pathname.endsWith("/prompt_async")) { state.prompts += 1; return new Response(null, { status: 204 }); }
      if (request.method === "POST" && url.pathname === "/instance/dispose") {
        disposeCalls.push(url.searchParams.get("directory"));
        if (url.searchParams.get("directory") === state.failDisposeDirectory) return new Response("dispose failed", { status: 503 });
        // 实例被释放 = 它承载的会话随之消失：忙标记跟着清掉（真实引擎同语义）。
        if (url.searchParams.get("directory") === state.busyDirectory) state.busyDirectory = null;
        return Response.json({ ok: true });
      }
      if (["/session", "/permission", "/question"].includes(url.pathname)) return Response.json([]);
      if (url.pathname === "/skill") state.skillReads += 1;
      if (url.pathname === "/config") state.configReads += 1;
      if ((url.pathname === "/skill" || url.pathname === "/config") && state.policyHook === "endpoint-down") {
        return new Response("unavailable", { status: 503 });
      }
      if (state.policyHook === "not-loaded") {
        if (url.pathname === "/skill") return Response.json([]);
        if (url.pathname === "/config") return Response.json({ permission: { skill: {} } });
      }
      const enabled = (await readSkillPolicy())?.published?.enabled ?? {};
      if (url.pathname === "/skill") return Response.json(Object.entries(enabled).filter(([, value]) => value).map(([name]) => ({ name })));
      if (url.pathname === "/config") return Response.json({ permission: { skill: Object.fromEntries(Object.entries(enabled).filter(([, value]) => !state.omitSkillAllow || !value).map(([id, value]) => [id, value ? "allow" : "deny"])) } });
      return Response.json({});
    }),
  });
  stops.push(() => server.stop(true));
  return { baseUrl: `http://127.0.0.1:${server.port}`, disposeCalls, state };
}

async function writePoolSkill(pool: string, id: string): Promise<void> {
  await mkdir(join(pool, id), { recursive: true });
  await writeFile(
    join(pool, id, "SKILL.md"),
    `---\nname: ${id}\ndescription: ${id} skill for application tests.\n---\n`,
    "utf8",
  );
}

async function putRuntimeSkills(
  base: string,
  token: string,
  enabled: Record<string, boolean>,
): Promise<Response> {
  return fetch(`${base}/workspace/ws_1/runtime-config/skills`, {
    method: "PUT",
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
    body: JSON.stringify({ enabled }),
  });
}

async function postReload(base: string, token: string): Promise<Response> {
  return fetch(`${base}/workspace/ws_1/engine/reload?force=true`, {
    method: "POST",
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
    body: "{}",
  });
}

/** 非 force（= 客户端 defer 门禁的路径）：busy 时只排队，不释放实例。 */
async function postReloadDeferred(base: string, token: string): Promise<Response> {
  return fetch(`${base}/workspace/ws_1/engine/reload`, {
    method: "POST",
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
    body: "{}",
  });
}

async function markRootTouched(base: string, token: string): Promise<void> {
  // 经 /opencode 代理发一次真实请求，把根目录标记为 touched（dispose 目标）。
  const response = await fetch(`${base}/workspace/ws_1/opencode/session`, {
    headers: { Authorization: `Bearer ${token}` },
  });
  expect(response.status).toBe(200);
}

describe("技能发布与显式配置恢复", () => {
  test.each([false, true])("技能启用后显式配置恢复仍正常（implicit allow: %s）", async (implicitAllow) => {
    if (implicitAllow) process.env.MOBILEWORK_MC_SDK_ENTRY = "fixture";
    const root = await mkdtemp(join(tmpdir(), "openwork-skills-restart-"));
    roots.push(root);
    const pool = join(root, "skills-pool");
    const overlay = join(root, "skills-overlay");
    process.env.MOBILEWORK_SKILLS_DIR = pool;
    process.env.MOBILEWORK_SKILLS_ENABLED_DIR = overlay;
    process.env.MOBILEWORK_RUNTIME_DB = join(root, "runtime.sqlite");
    await writePoolSkill(pool, "meeting-and-brief");
    await writePoolSkill(pool, "workday-calendar");

    const engine = startFakeOpencode();
    engine.state.omitSkillAllow = implicitAllow;
    const config: ServerConfig = {
      host: "127.0.0.1",
      port: 0,
      token: "owt_test_token",
      hostToken: "owt_host_token",
      corsOrigins: ["*"],
      workspaces: [{
        id: "ws_1",
        name: "Workspace",
        path: root,
        preset: "starter",
        workspaceType: "local",
        baseUrl: engine.baseUrl,
      }],
      authorizedRoots: [root],
      readOnly: false,
      startedAt: Date.now(),
      tokenSource: "cli",
      hostTokenSource: "cli",
      logFormat: "pretty",
      logRequests: false,
    };
    const server = await startServer(config) as Served;
    stops.push(() => server.stop(true));
    const base = `http://127.0.0.1:${server.port}`;
    const token = config.token as string;
    await markRootTouched(base, token);

    const enable = await putRuntimeSkills(base, token, {
      "meeting-and-brief": true,
      "workday-calendar": true,
    });
    expect(enable.status).toBe(200);
    const reload = await postReload(base, token);
    expect(reload.status).toBe(200);
    expect(await reload.json()).toMatchObject({ reloaded: true });
    expect(engine.disposeCalls.length).toBe(1);

    const repeat = await putRuntimeSkills(base, token, {
      "meeting-and-brief": true,
      "workday-calendar": true,
    });
    expect(repeat.status).toBe(200);
    const repeatReload = await postReload(base, token);
    expect(repeatReload.status).toBe(200);
    expect(await repeatReload.json()).not.toHaveProperty("engineProcessRestarted");
    const send = await fetch(base + "/workspace/ws_1/opencode/session/ses_test/prompt_async", {
      method: "POST",
      headers: { Authorization: "Bearer " + token, "Content-Type": "application/json" },
      body: JSON.stringify({ parts: [] }),
    });
    expect(send.status).toBe(204);
    expect(engine.state.prompts).toBe(1);
    expect(engine.state.configReads).toBe(0);
  });

  test.each([false, true])("技能禁用立即发布，显式恢复仍处理状态读取失败（implicit allow: %s）", async (implicitAllow) => {
    if (implicitAllow) process.env.MOBILEWORK_MC_SDK_ENTRY = "fixture";
    const root = await mkdtemp(join(tmpdir(), "openwork-skills-disable-"));
    roots.push(root);
    const pool = join(root, "skills-pool");
    const overlay = join(root, "skills-overlay");
    process.env.MOBILEWORK_SKILLS_DIR = pool;
    process.env.MOBILEWORK_SKILLS_ENABLED_DIR = overlay;
    process.env.MOBILEWORK_RUNTIME_DB = join(root, "runtime.sqlite");
    await writePoolSkill(pool, "meeting-and-brief");

    const engine = startFakeOpencode();
    engine.state.omitSkillAllow = implicitAllow;
    const config: ServerConfig = {
      host: "127.0.0.1",
      port: 0,
      token: "owt_test_token",
      hostToken: "owt_host_token",
      corsOrigins: ["*"],
      workspaces: [{
        id: "ws_1",
        name: "Workspace",
        path: root,
        preset: "starter",
        workspaceType: "local",
        baseUrl: engine.baseUrl,
      }],
      authorizedRoots: [root],
      readOnly: false,
      startedAt: Date.now(),
      tokenSource: "cli",
      hostTokenSource: "cli",
      logFormat: "pretty",
      logRequests: false,
    };
    const server = await startServer(config) as Served;
    stops.push(() => server.stop(true));
    const base = `http://127.0.0.1:${server.port}`;
    const token = config.token as string;
    await markRootTouched(base, token);

    const enable = await putRuntimeSkills(base, token, { "meeting-and-brief": true });
    expect(enable.status).toBe(200);
    const firstReload = await postReload(base, token);
    expect(firstReload.status).toBe(200);
    await markRootTouched(base, token);

    const second = join(root, "second-workspace");
    config.workspaces.push({ id: "ws_2", name: "Second", preset: "starter", path: second, workspaceType: "local", baseUrl: engine.baseUrl });
    await fetch(base + "/workspace/ws_2/opencode/session", { headers: { Authorization: "Bearer " + token } });
    engine.state.busyDirectory = second;
    const disable = await putRuntimeSkills(base, token, { "meeting-and-brief": false });
    expect(disable.status).toBe(200);
    // 显式重载只看目标工作区，另一工作区忙碌不再成为技能应用门禁。
    const deferred = await postReloadDeferred(base, token);
    expect(await deferred.json()).toMatchObject({ reloaded: true });
    expect((await readSkillPolicy())?.published?.enabled["meeting-and-brief"]).toBe(false);
    const send = () => fetch(base + "/workspace/ws_1/opencode/session/ses_test/prompt_async", {
      method: "POST", headers: { Authorization: "Bearer " + token, "Content-Type": "application/json" }, body: JSON.stringify({ parts: [] }),
    });
    // 显式引用已禁用技能也交给引擎的当前权限处理，发送不做全局应用。
    const sendReferencingPending = () => fetch(base + "/workspace/ws_1/opencode/session/ses_test/prompt_async", {
      method: "POST",
      headers: { Authorization: "Bearer " + token, "Content-Type": "application/json" },
      body: JSON.stringify({ parts: [{ type: "text", text: "Load [skill meeting-and-brief] and follow its instructions." }] }),
    });
    expect((await sendReferencingPending()).status).toBe(204);
    // 普通消息同样正常转发。
    expect((await send()).status).toBe(204);
    expect(engine.state.prompts).toBe(2);
    engine.state.busyDirectory = null;
    engine.state.failStatus = true;
    // 显式恢复沿用通用配置恢复的容错口径，不再进入技能专用的严格状态检查。
    expect((await postReloadDeferred(base, token)).status).toBe(200);
    expect((await readSkillPolicy())?.published?.enabled["meeting-and-brief"]).toBe(false);
    // 显式 force 恢复不依赖状态接口；技能在此之前已经生效。
    const forcedWhenStatusUnavailable = await postReload(base, token);
    expect(forcedWhenStatusUnavailable.status).toBe(200);
    expect(await forcedWhenStatusUnavailable.json()).toMatchObject({ reloaded: true });
    engine.state.failStatus = false;
    const secondReload = await postReload(base, token);
    expect(secondReload.status).toBe(200);
    expect(await secondReload.json()).not.toHaveProperty("engineProcessRestarted");
    expect(engine.disposeCalls.length).toBeGreaterThanOrEqual(2);
    expect((await send()).status).toBe(204);
    expect(engine.state.prompts).toBe(3);
  });

  test("显式 force 可终止忙碌工作区，技能在重载之前已经生效", async () => {
    const root = await mkdtemp(join(tmpdir(), "openwork-skills-force-"));
    roots.push(root);
    const pool = join(root, "skills-pool");
    const overlay = join(root, "skills-overlay");
    process.env.MOBILEWORK_SKILLS_DIR = pool;
    process.env.MOBILEWORK_SKILLS_ENABLED_DIR = overlay;
    process.env.MOBILEWORK_RUNTIME_DB = join(root, "runtime.sqlite");
    await writePoolSkill(pool, "meeting-and-brief");

    const engine = startFakeOpencode();
    const config: ServerConfig = {
      host: "127.0.0.1",
      port: 0,
      token: "owt_force_token",
      hostToken: "owt_force_host_token",
      corsOrigins: ["*"],
      workspaces: [{
        id: "ws_1",
        name: "Workspace",
        path: root,
        preset: "starter",
        workspaceType: "local",
        baseUrl: engine.baseUrl,
      }],
      authorizedRoots: [root],
      readOnly: false,
      startedAt: Date.now(),
      tokenSource: "cli",
      hostTokenSource: "cli",
      logFormat: "pretty",
      logRequests: false,
    };
    const server = await startServer(config) as Served;
    stops.push(() => server.stop(true));
    const base = `http://127.0.0.1:${server.port}`;
    const token = config.token as string;
    await markRootTouched(base, token);
    // 该工作区有会话在跑（等价于现场「左侧栏会话执行中」）。
    engine.state.busyDirectory = root;

    expect((await putRuntimeSkills(base, token, { "meeting-and-brief": true })).status).toBe(200);

    // 非 force：busy → 排队，不释放实例（既有契约不变）。
    expect(await (await postReloadDeferred(base, token)).json())
      .toMatchObject({ reloaded: false, deferred: true });
    expect(engine.disposeCalls.length).toBe(0);

    expect((await readSkillPolicy())?.published?.enabled["meeting-and-brief"]).toBe(true);
    // 此处为用户显式配置恢复，技能发布本身没有释放实例。
    const forced = await postReload(base, token);
    expect(forced.status).toBe(200);
    expect(await forced.json()).toMatchObject({ reloaded: true });
    expect(engine.disposeCalls.length).toBe(1);

    const application = await fetch(`${base}/runtime-config/skills/application`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    expect(application.status).toBe(200);
    const state = await application.json() as { state?: string; pendingSkillIds?: string[] };
    expect(state.state).toBe("applied");
    expect(state.pendingSkillIds ?? []).toEqual([]);
    expect((await readSkillPolicy())?.published?.enabled["meeting-and-brief"]).toBe(true);
  });

  test("技能发布不影响其他工作区；配置恢复保留去重、真实变更和失败重试", async () => {
    const root = await mkdtemp(join(tmpdir(), "openwork-skills-force-all-"));
    roots.push(root);
    const pool = join(root, "skills-pool");
    const overlay = join(root, "skills-overlay");
    process.env.MOBILEWORK_SKILLS_DIR = pool;
    process.env.MOBILEWORK_SKILLS_ENABLED_DIR = overlay;
    process.env.MOBILEWORK_RUNTIME_DB = join(root, "runtime.sqlite");
    await writePoolSkill(pool, "meeting-and-brief");

    const engine = startFakeOpencode();
    const second = join(root, "second-workspace");
    const config: ServerConfig = {
      host: "127.0.0.1",
      port: 0,
      token: "owt_force_all_token",
      hostToken: "owt_force_all_host_token",
      corsOrigins: ["*"],
      workspaces: [
        { id: "ws_1", name: "Workspace", path: root, preset: "starter", workspaceType: "local", baseUrl: engine.baseUrl },
        { id: "ws_2", name: "Second", path: second, preset: "starter", workspaceType: "local", baseUrl: engine.baseUrl },
      ],
      authorizedRoots: [root],
      readOnly: false,
      startedAt: Date.now(),
      tokenSource: "cli",
      hostTokenSource: "cli",
      logFormat: "pretty",
      logRequests: false,
    };
    const server = await startServer(config) as Served;
    stops.push(() => server.stop(true));
    const base = `http://127.0.0.1:${server.port}`;
    const token = config.token as string;
    await markRootTouched(base, token);
    // 另一工作区仍在执行；技能发布与目标工作区的显式配置恢复各自独立。
    engine.state.busyDirectory = second;
    await fetch(`${base}/workspace/ws_2/opencode/session`, { headers: { Authorization: `Bearer ${token}` } });
    expect((await putRuntimeSkills(base, token, { "meeting-and-brief": true })).status).toBe(200);
    expect(engine.disposeCalls).toEqual([]);
    expect((await readSkillPolicy())?.published?.enabled["meeting-and-brief"]).toBe(true);
    const reloadConfig = (id: string) => fetch(`${base}/workspace/${id}/engine/reload?ifChanged=true`, {
      method: "POST", headers: { Authorization: `Bearer ${token}` },
    });
    const applied = await reloadConfig("ws_1");
    expect(applied.status).toBe(200);
    expect(await applied.json()).toMatchObject({ reloaded: true, unchanged: false });
    expect(await Promise.all(engine.disposeCalls.map(directory => directory === null ? null : realpath(directory)))).toEqual([await realpath(root)]);
    const duplicates = await Promise.all([reloadConfig("ws_1"), reloadConfig("ws_1")]);
    for (const response of duplicates) expect(await response.json()).toMatchObject({ reloaded: true, unchanged: true });
    expect(engine.disposeCalls).toHaveLength(1);
    expect(engine.state.busyDirectory).toBe(second);

    // 已生效的配置确认不释放实例，即使目标工作区此时有新任务也不能结算它。
    engine.state.busyDirectory = root;
    expect(await (await reloadConfig("ws_1")).json()).toMatchObject({ reloaded: true, unchanged: true });
    expect(engine.disposeCalls).toHaveLength(1);
    expect(engine.state.busyDirectory).toBe(root);
    engine.state.busyDirectory = second;

    // 技能文件变化不改变通用配置版本，模型配置变化仍会触发真实重载。
    await writePoolSkill(pool, "new-skill");
    expect((await reloadConfig("ws_1")).status).toBe(200);
    expect(engine.disposeCalls).toHaveLength(1);
    await markRootTouched(base, token);
    await mkdir(join(root, ".mobile-coder"), { recursive: true });
    await writeFile(join(root, ".mobile-coder/mobile-coder.jsonc"), '{"model":"test/changed"}');
    expect((await reloadConfig("ws_1")).status).toBe(200);
    expect(engine.disposeCalls).toHaveLength(2);

    // 即使显式配置恢复失败，已经发布的技能选择也不回退；恢复失败仍向调用方报告。
    expect((await putRuntimeSkills(base, token, { "meeting-and-brief": false })).status).toBe(200);
    engine.state.failDisposeDirectory = second;
    const forceSecond = () => fetch(`${base}/workspace/ws_2/engine/reload?force=true`, { method: "POST", headers: { Authorization: `Bearer ${token}` } });
    expect((await forceSecond()).status).toBe(502);
    expect((await readSkillPolicy())?.published?.enabled["meeting-and-brief"]).toBe(false);
    engine.state.failDisposeDirectory = null;
    expect((await forceSecond()).status).toBe(200);
    expect(await realpath(engine.disposeCalls.at(-1)!)).toBe(await realpath(second));
    const application = await fetch(`${base}/runtime-config/skills/application`, { headers: { Authorization: `Bearer ${token}` } });
    expect(await application.json()).toMatchObject({ state: "applied", pendingSkillIds: [] });
  });

  test("配置钩子或发现接口不可读不再成为发送前验证门禁", async () => {
    const root = await mkdtemp(join(tmpdir(), "openwork-skills-plugin-miss-"));
    roots.push(root);
    const pool = join(root, "skills-pool");
    const overlay = join(root, "skills-overlay");
    process.env.MOBILEWORK_SKILLS_DIR = pool;
    process.env.MOBILEWORK_SKILLS_ENABLED_DIR = overlay;
    process.env.MOBILEWORK_RUNTIME_DB = join(root, "runtime.sqlite");
    await writePoolSkill(pool, "meeting-and-brief");

    const engine = startFakeOpencode();
    const config: ServerConfig = {
      host: "127.0.0.1",
      port: 0,
      token: "owt_test_token",
      hostToken: "owt_host_token",
      corsOrigins: ["*"],
      workspaces: [{
        id: "ws_1",
        name: "Workspace",
        path: root,
        preset: "starter",
        workspaceType: "local",
        baseUrl: engine.baseUrl,
      }],
      authorizedRoots: [root],
      readOnly: false,
      startedAt: Date.now(),
      tokenSource: "cli",
      hostTokenSource: "cli",
      logFormat: "pretty",
      logRequests: false,
    };
    const server = await startServer(config) as Served;
    stops.push(() => server.stop(true));
    const base = `http://127.0.0.1:${server.port}`;
    const token = config.token as string;
    await markRootTouched(base, token);
    engine.state.policyHook = "not-loaded";

    const enable = await putRuntimeSkills(base, token, { "meeting-and-brief": true });
    expect(enable.status).toBe(200);
    const send = () => fetch(base + "/workspace/ws_1/opencode/session/ses_test/prompt_async", {
      method: "POST",
      headers: { Authorization: "Bearer " + token, "Content-Type": "application/json" },
      body: JSON.stringify({ parts: [] }),
    });

    expect((await send()).status).toBe(204);
    expect(engine.state.prompts).toBe(1);
    expect(engine.state.skillReads).toBe(0);
    expect(engine.state.configReads).toBe(0);
    expect((await fetch(engine.baseUrl + "/session")).status).toBe(200);

    engine.state.policyHook = "endpoint-down";
    expect((await send()).status).toBe(204);
    expect(engine.state.prompts).toBe(2);
    expect(engine.state.skillReads).toBe(0);
    expect(engine.state.configReads).toBe(0);

    engine.state.policyHook = "applied";
    expect((await send()).status).toBe(204);
    expect(engine.state.prompts).toBe(3);
    expect(engine.disposeCalls).toEqual([]);
  });
});

describe("分类目录布局的技能（任意深度）：零迁移即可生效", () => {
  // 2026-09-29：引擎实测（钉住 v1.16.2）递归发现任意深度的
  // `<发现根>/…/<技能>/SKILL.md`；不认分类布局的只有 MobileWork 自己的投影层。
  // 修好后存量机器的 `<池>/<分类>/<技能>` 不需要任何搬迁，第一次发布就按真实路径建链接。
  test("两层分类目录里的技能：重载 200、覆盖层指向真实路径、发送放行", async () => {
    const root = await mkdtemp(join(tmpdir(), "openwork-skills-nested-"));
    roots.push(root);
    const pool = join(root, "skills-pool");
    const overlay = join(root, "skills-overlay");
    process.env.MOBILEWORK_SKILLS_DIR = pool;
    process.env.MOBILEWORK_SKILLS_ENABLED_DIR = overlay;
    process.env.MOBILEWORK_RUNTIME_DB = join(root, "runtime.sqlite");
    const nestedDir = join(pool, "office", "deep", "nested-skill");
    await mkdir(nestedDir, { recursive: true });
    await writeFile(
      join(nestedDir, "SKILL.md"),
      "---\nname: nested-skill\ndescription: nested skill for application tests.\n---\n",
      "utf8",
    );

    const engine = startFakeOpencode();
    const config: ServerConfig = {
      host: "127.0.0.1",
      port: 0,
      token: "owt_test_token",
      hostToken: "owt_host_token",
      corsOrigins: ["*"],
      workspaces: [{
        id: "ws_1",
        name: "Workspace",
        path: root,
        preset: "starter",
        workspaceType: "local",
        baseUrl: engine.baseUrl,
      }],
      authorizedRoots: [root],
      readOnly: false,
      startedAt: Date.now(),
      tokenSource: "cli",
      hostTokenSource: "cli",
      logFormat: "pretty",
      logRequests: false,
    };
    const server = await startServer(config) as Served;
    stops.push(() => server.stop(true));
    const base = `http://127.0.0.1:${server.port}`;
    const token = config.token as string;

    const enable = await putRuntimeSkills(base, token, { "nested-skill": true });
    expect(enable.status).toBe(200);

    const reload = await postReload(base, token);
    expect(reload.status).toBe(200);
    expect(await reload.json()).toMatchObject({ reloaded: true });
    // 覆盖层链接必须指向分类目录里的真实路径（旧的 <池>/<id> 假设会让它建不出来 → missing → 409）。
    const overlayLink = join(overlay, "nested-skill");
    expect((await readFile(join(overlayLink, "SKILL.md"), "utf8"))).toContain("name: nested-skill");
    expect(await realpath(overlayLink)).toBe(await realpath(nestedDir));

    const send = () => fetch(base + "/workspace/ws_1/opencode/session/ses_test/prompt_async", {
      method: "POST", headers: { Authorization: "Bearer " + token, "Content-Type": "application/json" }, body: JSON.stringify({ parts: [] }),
    });
    expect((await send()).status).toBe(204);
    expect(engine.state.prompts).toBe(1);
  });
});

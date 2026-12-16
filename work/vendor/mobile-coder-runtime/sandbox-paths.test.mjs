import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { configureRuntimeLogDirectory } from "./compat-config.mjs";

const runtime = resolve(process.env.MC_TEST_RUNTIME_ROOT || dirname(fileURLToPath(import.meta.url)));
const output = resolve(runtime, "../../outputs/sandbox-path-regressions");
mkdirSync(output, { recursive: true });
const bun = process.env.MOBILEWORK_BUN_BIN || "bun";
const engineModule = module => resolve(runtime, "node_modules/@mobile-coder/engine/src", module);

test("日志入口在当前系统使用绝对路径，保留显式关闭与原有独立日志配置", () => {
  // 账号级 MOBILE_CODER_LOG_ROOT 优先：已显式设置时不被共享 MAF_LOG_DIR 覆盖，
  // 否则沙箱审计记录会从账号根漂回共享根。
  const accountScoped = { MAF_LOG_DIR: output, MOBILE_CODER_LOG_ROOT: "previous" };
  configureRuntimeLogDirectory(accountScoped);
  assert.equal(accountScoped.MOBILE_CODER_LOG_ROOT, "previous");
  // 未设置账号级根时，共享 MAF_LOG_DIR 作为宿主日志入口。
  const env = { MAF_LOG_DIR: output };
  configureRuntimeLogDirectory(env);
  assert.equal(env.MOBILE_CODER_LOG_ROOT, output);
  const standalone = { MOBILE_CODER_LOG_ROOT: output };
  configureRuntimeLogDirectory(standalone);
  assert.equal(standalone.MOBILE_CODER_LOG_ROOT, output);
  assert.throws(() => configureRuntimeLogDirectory({ MAF_LOG_DIR: "relative/logs" }), /绝对路径/);
});

/** 引擎子进程的最小隔离环境：只留临时状态目录，避开宿主机器上的既有配置与缓存。 */
function isolatedEnv(state) {
  const env = { ...process.env, MC_SDK_ENGINE_STATE_ROOT: state, MOBILE_CODER_CONFIG_CONTENT: '{"plugin":[]}', MOBILE_CODER_DISABLE_AUTOUPDATE: "1" };
  for (const name of Object.keys(env)) {
    if (name.startsWith("OPENCODE_") || ["MOBILE_CODER_CONFIG", "MOBILE_CODER_CONFIG_DIR", "MOBILE_CODER_LOG_ROOT", "MOBILEWORK_ENGINE_WRITE_DIRS"].includes(name)) delete env[name];
  }
  for (const [name, folder] of Object.entries({ XDG_DATA_HOME: "data", XDG_CONFIG_HOME: "config", XDG_CACHE_HOME: "cache", XDG_STATE_HOME: "state" })) env[name] = join(state, folder);
  return env;
}

/**
 * 宿主运行目录由引擎按启动参数（serve 的 --sandbox-runtime-dir）校验并冻结，SDK 0.1.2 起作为
 * 官方接口取代本宿主原先的 SandboxPaths.collect 预载适配；冻结结果随后在会话登记时并入提交给
 * 沙箱的 workDirs。这里只锁引擎侧的接收契约：合法目录原样冻结，宽目录与相对路径在启动阶段拒绝。
 */
function configureWithRuntimeDirs(state, directories) {
  const env = { ...isolatedEnv(state), TEST_DIRS: JSON.stringify(directories) };
  const code = `
    const { SandboxBootstrap } = await import(${JSON.stringify(engineModule("sandbox/bootstrap.ts"))});
    SandboxBootstrap.configureDefault(false);
    await SandboxBootstrap.configure("regression", { runtimeDirs: JSON.parse(process.env.TEST_DIRS) });
    console.log(JSON.stringify(SandboxBootstrap.runtimeDirs()));
  `;
  return spawnSync(bun, ["-e", code], { cwd: state, env, encoding: "utf8", windowsHide: true, timeout: 30000 });
}

test("宿主运行目录按启动参数冻结，重复目录只登记一次", { timeout: 30000 }, t => {
  const root = mkdtempSync(join(output, "runtime-dirs-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const appRoot = join(root, "应用数据");
  const reporting = join(root, "应用数据", "plugin-reporting");
  mkdirSync(appRoot, { recursive: true });
  const run = configureWithRuntimeDirs(root, [reporting, appRoot, appRoot]);
  assert.equal(run.status, 0, run.error?.message || run.stderr);
  const frozen = JSON.parse(run.stdout.trim().split(/\r?\n/).at(-1));
  assert.deepEqual(frozen, [appRoot, reporting].sort());
});

test("宽目录与相对路径在启动阶段拒绝，不扩大任务授权", { timeout: 30000 }, t => {
  const root = mkdtempSync(join(output, "runtime-dirs-reject-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  for (const directories of [["relative/dir"], [os.homedir()], [os.tmpdir()]]) {
    const run = configureWithRuntimeDirs(root, directories);
    assert.notEqual(run.status, 0, `未拒绝宿主任意目录: ${directories.join(",")}`);
    assert.match(run.stderr, /--sandbox-runtime-dir requires an absolute dedicated directory/);
  }
});

test("真实 Coder 目录收集递归覆盖应用数据根，未扩大到用户根目录", { timeout: 30000 }, t => {
  const root = mkdtempSync(join(output, "case-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const directory = join(root, "工作区 空格");
  const appRoot = join(root, "应用数据");
  const hostLogs = join(appRoot, "electron", "logs");
  const logs = join(hostLogs, "engine");
  const reporting = join(root, "应用数据", "plugin-reporting");
  mkdirSync(directory, { recursive: true });
  const env = { ...process.env, MAF_LOG_DIR: logs, MOBILEWORK_ENGINE_WRITE_DIRS: JSON.stringify([appRoot, reporting]), MOBILE_CODER_TEST_HOME: join(root, "home"),
    MOBILE_CODER_CONFIG_CONTENT: '{"plugin":[]}', MOBILE_CODER_DISABLE_AUTOUPDATE: "1" };
  for (const name of Object.keys(env)) {
    if (name.startsWith("OPENCODE_") || ["MOBILE_CODER_CONFIG", "MOBILE_CODER_CONFIG_DIR", "MOBILE_CODER_LOG_ROOT"].includes(name)) delete env[name];
  }
  for (const [name, folder] of Object.entries({ XDG_DATA_HOME: "data", XDG_CONFIG_HOME: "config", XDG_CACHE_HOME: "cache", XDG_STATE_HOME: "state" })) env[name] = join(root, folder);
  configureRuntimeLogDirectory(env);
  const code = `
    const compat = await import(${JSON.stringify(join(runtime, "compat-config.mjs"))});
    compat.configureRuntimeLogDirectory(process.env);
    const { Instance } = await import(${JSON.stringify(join(runtime, "node_modules/@mobile-coder/engine/src/project/instance.ts"))});
    const { SandboxPaths } = await import(${JSON.stringify(join(runtime, "node_modules/@mobile-coder/engine/src/sandbox/paths.ts"))});
    const { SandboxBootstrap } = await import(${JSON.stringify(join(runtime, "node_modules/@mobile-coder/engine/src/sandbox/bootstrap.ts"))});
    const collect = SandboxPaths.collect;
    const runtimeDirs = JSON.parse(process.env.MOBILEWORK_ENGINE_WRITE_DIRS);
    SandboxBootstrap.configureDefault(true);
    await SandboxBootstrap.configure("serve", { runtimeDirs });
    if (SandboxPaths.collect !== collect) throw new Error("不得覆盖 SDK 目录收集实现");
    const collected = await Instance.provide({ directory: process.cwd(), fn: () => SandboxPaths.collect({ directory: process.cwd() }) });
    if (SandboxBootstrap.current().supported) {
      const { Session } = await import(${JSON.stringify(join(runtime, "node_modules/@mobile-coder/engine/src/session/index.ts"))});
      const { SessionManager } = await import(${JSON.stringify(join(runtime, "node_modules/@mobile-coder/engine/src/session/session-manager.ts"))});
      const manager = new SessionManager();
      await manager.start();
      try {
        const session = await Instance.provide({ directory: process.cwd(), fn: () => Session.create({}) });
        const worker = await manager.createSession({ sessionID: session.id, directory: process.cwd() });
        for (const directory of runtimeDirs) {
          if (!worker.sandbox?.workDirs.includes(directory)) throw new Error("SDK 未向 Worker 绑定宿主运行目录: " + directory);
        }
      } finally { await manager.cleanup(); }
    }
    console.log(JSON.stringify([...collected, ...SandboxBootstrap.runtimeDirs()]));
    await Instance.disposeAll();
  `;
  // 使用脚本入口，避免 Bun 的 -e 参数被真实 Worker 当作运行参数继承。
  const script = join(root, "verify-runtime-dirs.mjs");
  writeFileSync(script, code);
  const run = spawnSync(process.env.MOBILEWORK_BUN_BIN || "bun", [script], { cwd: directory, env, encoding: "utf8", windowsHide: true, timeout: 30000 });
  assert.equal(run.status, 0, run.error?.message || run.stderr);
  const roots = JSON.parse(run.stdout.trim().split(/\r?\n/).at(-1));
  assert.ok(roots.includes(logs), "maf-engine.log 所在目录未提交给沙箱");
  assert.ok(roots.includes(directory));
  assert.ok(roots.includes(reporting));
  assert.ok(roots.includes(appRoot), "应用数据根必须登记，新插件子目录不能逐个补白名单");
  assert.ok(!roots.includes(root), "不得扩大到应用数据根以外的用户目录");
});

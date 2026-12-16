import { existsSync, readdirSync } from "node:fs";
import { mkdir, readFile, readdir } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { parseArgs } from "node:util";
import { configureRuntimeLogDirectory, projectLegacyConfig } from "./compat-config.mjs";
import { applySandboxIdentityPatch } from "./patch-sandbox-identity.mjs";
import { applyPlanExitConfirmationPatch } from "./patch-plan-exit-confirmation.mjs";

// 与 apps/desktop/electron/engine-runtime.mjs 的 MOBILE_CODER_HOST_BINARY、
// 服务端 isCompiledMobileCoderHost 保持同一文件名。不以 bun 开头，引擎才会走独立二进制的 worker 重入。
const HOST_BINARY_NAMES = new Set(["mobile-coder-host.exe", "mobile-coder-host"]);

function isCompiledHost() {
  const base = process.execPath.split(/[/\\]/).pop()?.toLowerCase() ?? "";
  return HOST_BINARY_NAMES.has(base);
}

function shippedCanvasNative(scope) {
  if (!existsSync(scope)) return;
  const prefix = `canvas-${process.platform}-${process.arch}`;
  for (const entry of readdirSync(scope)) {
    if (!entry.startsWith(prefix)) continue;
    const dir = resolve(scope, entry);
    let names;
    try { names = readdirSync(dir); } catch { continue; }
    const node = names.find((name) => name.endsWith(".node"));
    if (node) return resolve(dir, node);
  }
}

// bun build --compile 后 import.meta.dir 在虚拟文件系统里，旁边没有预加载脚本和引擎原包。
const compiled = isCompiledHost();
const runtimeDir = compiled ? dirname(process.execPath) : import.meta.dir;
if (!compiled) {
  applySandboxIdentityPatch(runtimeDir);
  applyPlanExitConfirmationPatch(runtimeDir);
}

const { values } = parseArgs({
  args: process.argv.slice(2),
  allowPositionals: true,
  options: {
    hostname: { type: "string", default: "127.0.0.1" },
    port: { type: "string", default: "4096" },
    cors: { type: "string", multiple: true },
    // 宿主必要运行目录：由服务端宿主按桌面路径解析后传入，引擎启动时校验并冻结（SDK 0.1.2
    // 起提供，取代本宿主原先的 SandboxPaths.collect 预载适配）。
    "sandbox-runtime-dir": { type: "string", multiple: true },
    // 候选工作区根：按会话 directory 最长匹配追加一个根，不进入全局运行目录。
    "sandbox-workspace-dir": { type: "string", multiple: true },
    version: { type: "boolean" },
    help: { type: "boolean" },
  },
});
if (values.version || values.help) {
  const versionFile = Bun.file(resolve(runtimeDir, "node_modules/@mobile-coder/engine/package.json"));
  const installed = await versionFile.exists()
    ? await versionFile.json()
    : await import("@mobile-coder/engine/installation/index").then(module => ({ version: module.Installation.VERSION }));
  console.log(values.version ? installed.version : "用法：bun serve.ts serve --hostname 127.0.0.1 --port <端口> --cors <来源> [--sandbox-runtime-dir <绝对目录>] [--sandbox-workspace-dir <绝对目录>]");
  process.exit(0);
}
const port = Number(values.port);
if (!Number.isInteger(port) || port < 0 || port > 65535) throw new Error("Invalid engine port");
if (process.platform === "win32" || process.platform === "linux") {
  const enabled = (name) => process.env[name] === "1";
  const selected = ["MOBILE_WORK_PUB_PROC", "MOBILE_WORKUAT_PUB_PROC"].filter(enabled);
  const foreign = ["MOBILE_CODER_DEV_PROC", "MOBILE_WORK_DEV_PROC", "MOBILE_WORKUAT_DEV_PROC"].some(enabled);
  if (foreign || selected.length !== 1) {
    throw new Error("宿主必须在创建引擎子进程前设置 MOBILE_WORK_PUB_PROC=1（公众版生产）或 MOBILE_WORKUAT_PUB_PROC=1（公众版 UAT），只能启用其中一个，并清除政企版与 Coder 标记。");
  }
}

const stateBase = process.env.MC_SDK_ENGINE_STATE_ROOT ?? process.env.XDG_STATE_HOME;
if (!stateBase) throw new Error("宿主必须指定 MC_SDK_ENGINE_STATE_ROOT 或 XDG_STATE_HOME，禁止向安装资源目录写运行数据");
const stateRoot = resolve(stateBase);
if (process.env.MOBILEWORK_MC_SDK_COMPAT_CONFIG === "1" && process.env.MOBILE_CODER_CONFIG_CONTENT) {
  const projected = await projectLegacyConfig(JSON.parse(process.env.MOBILE_CODER_CONFIG_CONTENT));
  process.env.MOBILE_CODER_CONFIG_CONTENT = JSON.stringify(projected.config);
  const shell = typeof projected.config.shell === "string" ? projected.config.shell.trim() : "";
  if (shell) process.env.SHELL = shell;
  await mkdir(stateRoot, { recursive: true });
  await Bun.write(resolve(stateRoot, "compat-config.json"), JSON.stringify({
    scope: "我方宿主临时规格适配；供方原包未修改，E02不视为官方修复",
    changes: projected.changes,
  }, null, 2));
}
for (const [name, folder] of Object.entries({
  XDG_DATA_HOME: "data", XDG_CONFIG_HOME: "config", XDG_CACHE_HOME: "cache", XDG_STATE_HOME: "state",
})) {
  process.env[name] ??= resolve(stateRoot, folder);
}
process.env.MOBILE_CODER_DISABLE_AUTOUPDATE = "1";
// 供方 desktop 标记会跳过沙箱；本宿主由独立 Bun 执行，应走受管 Worker 沙箱链路。
process.env.MOBILE_CODER_CLIENT = "mobilework";
// 交互式工具（question、plan_enter/plan_exit）按 CLIENT 白名单注册时，本宿主的 mobilework 标识不在清单内；
// 显式声明交互能力，工具注册不再取决于产品标识。
process.env.MOBILE_CODER_ENABLE_INTERACTIVE_TOOLS = "1";
// 编译后 pdfjs 在二进制里，import.meta.resolve 找不到磁盘上的包，中日韩字符映射要放在宿主旁边。
const pdfjsCmaps = resolve(runtimeDir, "pdfjs-cmaps");
if (existsSync(pdfjsCmaps)) process.env.MOBILE_CODER_PDFJS_CMAP_DIR = pdfjsCmaps;
const canvasDir = resolve(runtimeDir, "node_modules/@napi-rs/canvas");
if (existsSync(resolve(canvasDir, "index.js"))) {
  process.env.MOBILE_CODER_CANVAS_DIR = canvasDir;
  const native = shippedCanvasNative(resolve(runtimeDir, "node_modules/@napi-rs"));
  if (native) {
    process.env.MOBILE_CODER_CANVAS_NATIVE = native;
    process.env.NAPI_RS_NATIVE_LIBRARY_PATH ??= native;
  }
}
configureRuntimeLogDirectory(process.env);
const configPreload = resolve(runtimeDir, "engine-config-preload.mjs");
// 字面量导入才会打进编译产物。开发时 worker 是另一个 bun 进程，仍靠磁盘上的预加载脚本。
await import("./engine-config-preload.mjs");
if (!compiled) process.execArgv.push("--preload", configPreload);

if (process.argv.includes("__session-worker")) {
  // 独立二进制的 execPath 不以 bun 开头，引擎只重入本程序并传入这个标记，不会再加载外部 worker 脚本。
  // 预加载已在上面执行；这里不能再带 --preload，引擎注明该参数会让 worker 启动即退出。
  await import("@mobile-coder/engine/session/worker-entry-ndjson");
} else {
  await startServer();
}

async function startServer() {
const engineEntry = compiled
  ? "@mobile-coder/engine/server/server"
  : Bun.resolveSync("@mobile-coder/engine/server/server", runtimeDir);
const { Server } = await import("@mobile-coder/engine/server/server");
const { Installation } = await import("@mobile-coder/engine/installation/index");
const { SandboxBootstrap } = await import("@mobile-coder/engine/sandbox/bootstrap");
const { Log } = await import("@mobile-coder/engine/util/log");
await Log.init({ print: false, dev: false, component: "backend", version: Installation.VERSION, level: "INFO" });
try {
  // 0.1.2 起 approval / audit 通道与审计历史同放 <组件目录>/sdk/audit：目录按引擎自己落盘的诊断文件位置推导，不写死组件名。
  const logFile = Log.file();
  if (!logFile) throw new Error("引擎未落盘诊断日志文件");
  const sandboxLogDirectory = resolve(dirname(logFile), "sdk", "audit");
  // Log.init 返回不代表异步文件已打开；确认审批通道真实落盘后才能接收请求。
  Log.create({ service: "sandbox.approval", channel: "approval" }).info("approval logging initialized", { kind: "lifecycle" });
  await Log.flush();
  const files = (await readdir(sandboxLogDirectory)).filter(name => name.startsWith("approval--") && name.includes(`--${process.pid}--`) && name.endsWith(".ndjson"));
  const contents = await Promise.all(files.map(name => readFile(resolve(sandboxLogDirectory, name), "utf8")));
  if (!contents.some(content => content.includes('"message":"approval logging initialized"') && content.includes(`"run_id":"${Log.id()}"`))) {
    throw new Error("审批日志通道未确认落盘");
  }
} catch (cause) {
  await Log.shutdown();
  throw new Error("无法写入沙箱审批日志，请检查日志目录权限和可用空间后重试。", { cause });
}
// Windows/Linux 发行版随包交付本机服务；显式落盘的关闭设置仍由 SDK 解释。
SandboxBootstrap.configureDefault(process.platform === "win32" || process.platform === "linux");
// 运行目录与候选工作区根都在启动时校验、规范化并冻结。运行目录并入每条会话；
// 工作区根只按该会话 directory 的最长匹配追加一个。
const sandboxScope = await SandboxBootstrap.configure("serve", {
  runtimeDirs: values["sandbox-runtime-dir"] ?? [],
  workspaceDirs: values["sandbox-workspace-dir"] ?? [],
});
if (sandboxScope.supported && sandboxScope.enabled) {
  try {
    const coordinator = await SandboxBootstrap.coordinator();
    await coordinator.ensure();
  } catch (cause) {
    await SandboxBootstrap.close();
    await Log.shutdown();
    throw new Error("本机沙箱尚未就绪，请由管理员安装或修复沙箱服务，再重新启动应用。", { cause });
  }
}
const identity = {
  engine: "@mobile-coder/engine", version: Installation.VERSION,
  runtime: "bun", runtimeVersion: Bun.version, pid: process.pid,
  engineEntry,
  // 引擎实际冻结的宿主运行目录与候选工作区根：启动诊断与宿主测试据此确认声明已生效。
  sandboxRuntimeDirs: SandboxBootstrap.runtimeDirs(),
  sandboxWorkspaceDirs: SandboxBootstrap.workspaceDirs(),
};
// 宿主自有的渲染层入口只有身份端点；沙箱审计历史由 SDK 0.1.2 的 GET /global/sandbox/audit/records 提供。
Server.configure({
  routes: (app) => app.get("/mc-sdk/identity", (context) => context.json(identity)),
});
// 验证阶段保留渲染层客户端；转换已由服务端校验归属的旧目录头。
const app = Server.App();
const fetchCore = app.fetch;
app.fetch = (request, ...args) => {
  const headers = new Headers(request.headers);
  for (const suffix of ["directory", "workspace-folders", "workspace-file"]) {
    const legacy = headers.get(`x-opencode-${suffix}`);
    const current = headers.get(`x-mobile-coder-${suffix}`);
    if (legacy && current && legacy !== current) return new Response("引擎目录请求头冲突", { status: 400 });
    if (legacy && !current) headers.set(`x-mobile-coder-${suffix}`, legacy);
  }
  return fetchCore(new Request(request, { headers }), ...args);
};
const server = await Server.listen({ hostname: values.hostname, port, cors: values.cors });
const identityPath = resolve(stateRoot, "identity.json");
await mkdir(dirname(identityPath), { recursive: true });
await Bun.write(identityPath, JSON.stringify({ ...identity, url: server.url.href }, null, 2));
console.log(`[mc-sdk] ${JSON.stringify(identity)}`);
console.log(`Mobile Coder server listening on http://${server.hostname}:${server.port}`);

let stopping = false;
const stop = async () => {
  if (stopping) return;
  stopping = true;
  await Server.shutdown();
  await server.stop(true);
  await Log.shutdown();
  process.exit(0);
};
process.once("SIGTERM", stop);
process.once("SIGINT", stop);
}

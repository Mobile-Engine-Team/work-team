import { spawn, type ChildProcess } from "node:child_process";
import { mkdir, realpath } from "node:fs/promises";
import net from "node:net";
import os from "node:os";
import { stripMafCloudEnv } from "@openwork/maf-shield/host-contract";
import { stripSearchPrivateEnv } from "@openwork/types/search-contract";
import { tagMobileWorkRuntimeError } from "@openwork/types/runtime-errors";
import { randomUUID } from "node:crypto";
import { dirname, isAbsolute, parse, resolve } from "node:path";
import {
  migrateLegacyEngineConfigDir,
  prepareMobileworkEnabledSkillsDiscovery,
  resolveOpencodeConfigDir,
} from "@openwork/mobilework-paths";
import { ENGINE_SESSION_WORKERS_ENV, NPMMIRROR_REGISTRY } from "@openwork/mobilework-paths/constants";
import { applyOpencodeLoopbackNoProxyEnv } from "@openwork/mobilework-paths/opencode-env";
import {
  stripMobileworkAuthManagedEnv,
} from "./env-file.js";
import { resetTouchedOpencodeDirectories } from "./opencode-touched-directories.js";
import { resetOnDiskDirectorySpellingCache } from "./on-disk-directory.js";

export type ManagedOpencodeServer = {
  url: string;
  username: string;
  password: string;
  pid: number | null;
  execution: OpencodeExecutionSnapshot;
  close: () => Promise<void>;
  /**
   * 注册「readiness 之后子进程意外退出」的监听，返回取消函数。
   * `close()` 主动停止不触发监听 —— 调用方据此区分「引擎崩溃需要重拉」与
   * 「正常停机」。返回的取消函数在重拉成功后被再次调用（同一时间只有一个活实例）。
   */
  onUnexpectedExit: (listener: () => void) => () => void;
};

/**
 * 受管引擎进程代次，随每次成功拉起新引擎进程递增（与 touched 目录重置同一步）。
 * 实例准备协调器用它判定「旧实例事实作废」；测试可用 `resetManagedEngineGeneration()` 复位。
 */
let engineGeneration = 0;

export function managedEngineGeneration(): number {
  return engineGeneration;
}

export function resetManagedEngineGeneration(): void {
  engineGeneration = 0;
}

export type OpencodeExecutionEnvEntry = {
  name: string;
  value: string;
  redacted: boolean;
};

export type OpencodeExecutionSnapshot = {
  command: string;
  args: string[];
  cwd: string;
  env: OpencodeExecutionEnvEntry[];
  diagnostics: string[];
};

const SECRET_ENV_PATTERN = /(TOKEN|PASSWORD|USERNAME|AUTH|SECRET|KEY|CREDENTIAL)/i;

// How long to wait for managed OpenCode to report ready before giving up.
// The old hard-coded 15s was too tight on Windows, where a cold start of the
// ~140MB opencode.exe gets serialized behind Defender's real-time scan and
// routinely takes longer — blowing the timeout, failing the base-URL handoff,
// and surfacing as `opencode_unconfigured`. Default generously; allow per-call
// (desktop passes a platform-tuned value) and env overrides.
const DEFAULT_STARTUP_TIMEOUT_MS = 120_000;
const HEALTH_POLL_INTERVAL_MS = 400;
// 退出后的 stdio 可能仍被后代持有；仅给尾部诊断留一个有限排空窗口。
const STARTUP_EXIT_DRAIN_TIMEOUT_MS = 500;
const AUTH_CONTEXT_ENV_KEYS = [
  "MOBILEWORK_ENV_NAME",
  "MOBILEWORK_GATEWAY_BASE",
] as const;

// 登录身份 env：桌面主进程登录后写入 process.env（值源自 session.json 的 SM4
// 加密信封，见 apps/desktop/electron/mobilework/store.mjs）。变量名清单与
// demo-env.mjs 的 MOBILEWORK_SKILL_IDENTITY_ENV_KEYS 保持一致。
const MOBILEWORK_AUTH_IDENTITY_GENERATION_KEY = "MOBILEWORK_AUTH_IDENTITY_GENERATION";
const MOBILEWORK_AUTH_IDENTITY_ENV_KEYS = [
  "MOBILEWORK_DEPUTY_NUMBER",
  "MOBILEWORK_STAFF_CODE",
  "MOBILEWORK_LOGIN_EMAIL",
  "MOBILEWORK_PHONE_NUMBER",
  "MOBILEWORK_DIGITAL_EMPLOYEE_DID",
] as const;
const AUTH_SESSION_ID_PATTERN = /^[a-f0-9]{32}$/;

function envValue(source: NodeJS.ProcessEnv, expectedName: string): string {
  for (const [name, value] of Object.entries(source)) {
    if (name.toUpperCase() !== expectedName) continue;
    return String(value ?? "").trim();
  }
  return "";
}

/**
 * 受管引擎的 npm 源环境（片 26 的实测结论）。
 *
 * opencode 在处理**第一个目录级请求**时会为配置目录解析/安装插件依赖，这一步走的是它自己的
 * 包管理器调用，**不读配置目录里那份 `.npmrc`**（`ensureOpencodeRegistryConfig` 写的那份是给
 * 我们自己的安装脚本用的）。于是它默认打 `registry.npmjs.org`（Cloudflare）：受限网络下实测
 * 冷启动被这一步吃掉 ~20s——同一个 `/agent` 冷启动在有镜像环境变量时 25.5s → 5.2s，而用死代理
 * 强制网络失败是 70.6s（说明是网络等待+重试，不是本地计算）。
 *
 * 这里把仓库既有的镜像约定（`NPMMIRROR_REGISTRY`，`MOBILEWORK_NPM_REGISTRY` 可覆盖、
 * 置空则不注入）传给它，dev 与生产同一条装配路径（embedded → createManagedOpencodeServer）。
 */
export function managedOpencodeNpmRegistryEnv(source: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  const override = source.MOBILEWORK_NPM_REGISTRY;
  const registry = override === undefined ? NPMMIRROR_REGISTRY : override.trim();
  if (!registry) return {};
  return {
    npm_config_registry: registry,
    NPM_CONFIG_REGISTRY: registry,
    BUN_CONFIG_REGISTRY: registry,
  };
}

function httpOrigin(value: string): string {
  try {
    const parsed = new URL(value);
    return parsed.protocol === "http:" || parsed.protocol === "https:" ? parsed.origin : "";
  } catch {
    return "";
  }
}

/**
 * Preserve only host-owned Auth bootstrap metadata across the ambient scrub.
 * Canonical Skill values and retired local configuration inputs are never copied.
 */
export function trustedMobileworkAuthBootstrapEnv(
  source: NodeJS.ProcessEnv,
): NodeJS.ProcessEnv {
  const environment = envValue(source, AUTH_CONTEXT_ENV_KEYS[0]).toLowerCase();
  const gatewayBase = httpOrigin(envValue(source, AUTH_CONTEXT_ENV_KEYS[1]));
  const output: NodeJS.ProcessEnv = {
    ...(environment === "uat" || environment === "prod"
      ? { MOBILEWORK_ENV_NAME: environment }
      : {}),
    ...(gatewayBase ? { MOBILEWORK_GATEWAY_BASE: gatewayBase } : {}),
  };

  return output;
}

/**
 * Preserve host-owned skill identity values across the ambient scrub.
 *
 * 桌面主进程登录后把身份值与登录代次标记写入 process.env（值源自 session.json
 * 的 SM4 加密信封）。引擎 env 组装会剥离全部受管键，这里按与
 * trustedMobileworkAuthBootstrapEnv 相同的信任模型回填：只认宿主 env，且代次
 * 标记必须是合法 authSessionId——缺标记（含登录代次未知）一律不回填。引擎内
 * auth 插件还会把标记与当前登录代次复核，防止登出/换号后旧值被注入新授权。
 */
export function trustedMobileworkSkillIdentityEnv(
  source: NodeJS.ProcessEnv,
): NodeJS.ProcessEnv {
  const generation = envValue(source, MOBILEWORK_AUTH_IDENTITY_GENERATION_KEY);
  if (!AUTH_SESSION_ID_PATTERN.test(generation)) return {};
  const output: NodeJS.ProcessEnv = { [MOBILEWORK_AUTH_IDENTITY_GENERATION_KEY]: generation };
  for (const key of MOBILEWORK_AUTH_IDENTITY_ENV_KEYS) {
    const value = envValue(source, key);
    if (value) output[key] = value;
  }
  return output;
}

function resolveStartupTimeoutMs(explicit: number | undefined): number {
  if (typeof explicit === "number" && Number.isFinite(explicit) && explicit > 0) {
    return explicit;
  }
  const fromEnv = Number(process.env.MOBILEWORK_OPENCODE_STARTUP_TIMEOUT_MS);
  if (Number.isFinite(fromEnv) && fromEnv > 0) {
    return fromEnv;
  }
  return DEFAULT_STARTUP_TIMEOUT_MS;
}

/** 按桌面可信运行环境选择沙箱身份，仅注入 Windows/Linux 引擎子进程。 */
export function mobileCoderSpawnEnv(
  source: NodeJS.ProcessEnv,
  platform: NodeJS.Platform,
  usesMobileCoder: boolean,
): NodeJS.ProcessEnv {
  const env = { ...source };
  for (const name of Object.keys(env)) {
    if ([
      "MOBILE_CODER_DEV_PROC",
      "MOBILE_WORK_DEV_PROC",
      "MOBILE_WORKUAT_DEV_PROC",
      "MOBILE_WORK_PUB_PROC",
      "MOBILE_WORKUAT_PUB_PROC",
    ].includes(name.toUpperCase())) delete env[name];
  }
  if ((platform === "linux" || platform === "win32") && usesMobileCoder) {
    const environment = envValue(source, "MOBILEWORK_ENV_NAME").toLowerCase();
    if (environment && environment !== "uat" && environment !== "prod") throw new Error("引擎运行环境必须为 uat 或 prod");
    env[environment === "uat" ? "MOBILE_WORKUAT_PUB_PROC" : "MOBILE_WORK_PUB_PROC"] = "1";
  }
  return env;
}

/**
 * 声明给沙箱的宿主必要运行目录（`MOBILEWORK_ENGINE_WRITE_DIRS`，由桌面路径上下文写入），
 * 转成引擎的 `--sandbox-runtime-dir` 参数。目录来自桌面路径权威，不接受模型或网络请求指定；
 * 引擎按同一份清单校验并冻结，随后并入每条会话提交给沙箱的 workDirs，使整个应用数据根
 * 不被沙箱审批打扰。这里先做与引擎一致的宽目录拒绝和符号链接对账，避免把家目录、盘根或
 * 系统临时目录顶替成具体目录。桌面未声明时返回空数组（独立 server 形态没有这份清单）。
 */
export async function mobileCoderSandboxRuntimeDirs(
  source: NodeJS.ProcessEnv = process.env,
): Promise<string[]> {
  const declared = source.MOBILEWORK_ENGINE_WRITE_DIRS?.trim();
  if (!declared) return [];
  const parsed: unknown = JSON.parse(declared);
  const wellFormed = Array.isArray(parsed) && parsed.every(
    (directory): directory is string =>
      typeof directory === "string" && directory.trim().length > 0 && !directory.includes("\0") && isAbsolute(directory),
  );
  if (!wellFormed) throw new Error("引擎运行目录必须是绝对路径数组");
  const identity = (directory: string) => (process.platform === "win32" ? directory.toLowerCase() : directory);
  const broad = [os.homedir(), os.tmpdir(), source.MOBILE_CODER_TEST_HOME]
    .filter((value): value is string => Boolean(value?.trim()))
    .map((value) => identity(resolve(value)));
  const check = (directory: string) => {
    if (broad.includes(identity(directory)) || directory === parse(directory).root) {
      throw new Error("引擎运行目录不能是用户根目录、磁盘根目录或系统临时目录");
    }
  };
  const resolved = await Promise.all(
    [...new Set(parsed.map((directory) => resolve(directory)))].map(async (directory) => {
      check(directory);
      await mkdir(directory, { recursive: true });
      const actual = await realpath(directory);
      check(actual);
      return actual;
    }),
  );
  return [...new Set(resolved)].sort();
}

/**
 * 本地工作区目录的候选根：把用户注册的本地工作区（含默认工作区）交给
 * `--sandbox-workspace-dir`。引擎按会话 directory 只追加包含它的最深根，使该任务的
 * 沙箱范围覆盖工作区本身，而不是只覆盖会话产物目录，也不会把其它工作区放进全局运行目录。
 * 工作区之外照旧逐条询问，黑名单条目照旧强制询问。清单在引擎启动时冻结，变更后随引擎重启生效。
 *
 * 与 `mobileCoderSandboxRuntimeDirs` 的三处刻意差异：
 * - 宽目录（家目录 / 盘根 / 系统临时目录）与相对路径**跳过不报错**：工作区是用户
 *   选的，选到家目录是合法输入，不能因此让引擎起不来（引擎侧对宽目录会直接抛错，
 *   所以必须在提交前滤掉；滤掉即退回「只有会话产物目录受保护范围」的既有行为）；
 * - 目录不存在时跳过，**不创建**：工作区是用户目录，登记动作不该凭空造目录；
 * - 不做 mkdir / 不因读不到 realpath 失败 —— 拿不到真实路径就当这条不存在。
 */
export async function sandboxWorkspaceRuntimeDirs(
  directories: readonly string[] | undefined,
): Promise<string[]> {
  const candidates = (directories ?? [])
    .map((value) => value?.trim() ?? "")
    .filter((value) => value.length > 0 && !value.includes("\0") && isAbsolute(value));
  if (candidates.length === 0) return [];
  const identity = (directory: string) => (process.platform === "win32" ? directory.toLowerCase() : directory);
  const broad = [os.homedir(), os.tmpdir()]
    .filter((value): value is string => Boolean(value?.trim()))
    .map((value) => identity(resolve(value)));
  const unusable = (directory: string) => broad.includes(identity(directory)) || directory === parse(directory).root;
  const resolved: string[] = [];
  for (const candidate of [...new Set(candidates.map((directory) => resolve(directory)))].sort()) {
    if (unusable(candidate)) continue;
    const actual = await realpath(candidate).catch(() => null);
    if (!actual || unusable(actual)) continue;
    resolved.push(actual);
  }
  return [...new Set(resolved)];
}

function randomSecret(): string {
  return randomUUID().replace(/-/g, "") + randomUUID().replace(/-/g, "");
}

async function findFreePortOnce(hostname: string): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.once("error", reject);
    server.listen(0, hostname, () => {
      const address = server.address();
      server.close(() => {
        if (address && typeof address === "object") resolve(address.port);
        else reject(new Error("Failed to resolve free port"));
      });
    });
  });
}

async function findFreePort(hostname: string, excludedPorts: number[] = []): Promise<number> {
  const excluded = new Set(
    excludedPorts.filter((port) => Number.isInteger(port) && port > 0 && port <= 65535),
  );
  for (let attempt = 0; attempt < 20; attempt += 1) {
    const port = await findFreePortOnce(hostname);
    if (!excluded.has(port)) return port;
  }
  throw new Error("Failed to resolve free port outside the excluded set");
}

const COMPILED_MOBILE_CODER_HOSTS = new Set(["mobile-coder-host", "mobile-coder-host.exe"]);

export function isCompiledMobileCoderHost(entry: string): boolean {
  const name = entry.split(/[\\/]/).pop();
  return name !== undefined && COMPILED_MOBILE_CODER_HOSTS.has(name);
}

/** 开发入口是 serve.ts，交给 bun；打包入口是编译宿主，直接执行，参数里不再带脚本路径。 */
export function managedEngineCommand(sdkEntry: string | undefined, bin: string | undefined): { command: string; entryArgs: string[] } {
  if (sdkEntry && isCompiledMobileCoderHost(sdkEntry)) return { command: sdkEntry, entryArgs: [] };
  if (sdkEntry) return { command: bin?.trim() || "bun", entryArgs: [sdkEntry] };
  return { command: bin?.trim() || "opencode", entryArgs: [] };
}

export async function createManagedOpencodeServer(options: {
  signal?: AbortSignal;
  registerPendingCleanup?: (close: () => Promise<void>) => void;
  bin?: string;
  cwd: string;
  hostname?: string;
  port?: number;
  excludedPorts?: number[];
  timeoutMs?: number;
  env?: Record<string, string | undefined>;
  baseEnv?: NodeJS.ProcessEnv;
  projectDirectories?: string[];
  /**
   * 复用上一次实例的 Basic 凭据。崩溃重拉时传入，让 server/workspace 注册表里
   * 的上游认证保持稳定（省去每次重拉换一份随机凭据带来的连带更新）。
   */
  credentials?: { username: string; password: string };
}): Promise<ManagedOpencodeServer> {
  const baseEnv = { ...(options.baseEnv ?? process.env) };
  options.signal?.throwIfAborted();
  const hostname = options.hostname ?? "127.0.0.1";
  const port = options.port ?? await findFreePort(hostname, options.excludedPorts);
  const username = options.credentials?.username ?? randomSecret();
  const password = options.credentials?.password ?? randomSecret();
  const sdkEntry = baseEnv.MOBILEWORK_MC_SDK_ENTRY?.trim();
  const declaredEnv = { ...baseEnv, ...(options.env ?? {}) };
  // 应用数据根走全局运行目录；本地工作区走候选根，由引擎按会话最长匹配追加。
  const sandboxRuntimeDirs = sdkEntry ? await mobileCoderSandboxRuntimeDirs(declaredEnv) : [];
  const sandboxWorkspaceDirs = sdkEntry ? await sandboxWorkspaceRuntimeDirs(options.projectDirectories) : [];
  const launch = managedEngineCommand(sdkEntry, options.bin);
  const args = [
    ...launch.entryArgs,
    "serve", "--hostname", hostname, "--port", String(port), "--cors", "*",
    ...sandboxRuntimeDirs.flatMap((directory) => ["--sandbox-runtime-dir", directory]),
    ...sandboxWorkspaceDirs.flatMap((directory) => ["--sandbox-workspace-dir", directory]),
  ];
  const command = launch.command;
  const trustedAuthBootstrap = trustedMobileworkAuthBootstrapEnv(declaredEnv);
  const trustedSkillIdentityEnv = trustedMobileworkSkillIdentityEnv(declaredEnv);
  const envOverrides = stripMobileworkAuthManagedEnv({ ...(options.env ?? {}) });
  delete envOverrides.MOBILE_CODER_DISABLE_PROJECT_CONFIG;
  stripSearchPrivateEnv(envOverrides);
  stripMafCloudEnv(envOverrides);
  const env: NodeJS.ProcessEnv = stripMobileworkAuthManagedEnv({
    ...baseEnv,
    ...envOverrides,
    MOBILE_CODER_SERVER_USERNAME: username,
    MOBILE_CODER_SERVER_PASSWORD: password,
    // Enable opencode's v2 event mirror so tool-input deltas
    // (session.next.tool.input.*) are published on the event stream — the UI
    // uses them to render tool-call arguments as they stream in (otherwise a
    // large file write shows nothing until the args are complete). The flag
    // is additive: v1 message.part.* events are unaffected.
    ...(sdkEntry ? {} : { OPENCODE_EXPERIMENTAL_EVENT_SYSTEM: "1" }),
  });
  Object.assign(env, managedOpencodeNpmRegistryEnv(env));
  delete env.MOBILE_CODER_DISABLE_PROJECT_CONFIG;
  const diagnostics: string[] = [];
  if (sdkEntry) {
    env.MOBILE_CODER_CONFIG_DIR ||= resolveOpencodeConfigDir(env);
    await migrateLegacyEngineConfigDir(dirname(env.MOBILE_CODER_CONFIG_DIR)).catch(() => null);
    env.MOBILEWORK_MC_SDK_COMPAT_CONFIG ??= "1";
    // 本引擎把会话执行放在 session worker 进程（多进程默认形态）。上报插件据此
    // 认定属主在 worker：只有 worker 内的副本发上报，主进程的若干目录副本只做镜像
    // ——引擎会把 worker 的事件转发回主进程，不这么分会让同一事件被十余份副本各发
    // 一次（重复投递根因）。多进程被显式回退时插件按 MULTI_PROCESS_ENABLED 自行让位。
    env[ENGINE_SESSION_WORKERS_ENV] ??= "1";
  }
  const discovery = await prepareMobileworkEnabledSkillsDiscovery({ env }).catch((error) => {
    const diagnostic =
      `MobileWork global skill discovery degraded; OpenCode will still start: ` +
      `${error instanceof Error ? error.message : String(error)}`;
    diagnostics.push(diagnostic);
    return null;
  });
  if (discovery && !discovery.ok) {
    diagnostics.push(discovery.diagnostic);
  }
  // 技能发现可能扩充子进程环境；启动前再次收紧身份与密钥边界。
  stripMobileworkAuthManagedEnv(env);
  Object.assign(env, trustedAuthBootstrap);
  Object.assign(env, trustedSkillIdentityEnv);
  stripSearchPrivateEnv(env);
  stripMafCloudEnv(env);
  applyOpencodeLoopbackNoProxyEnv(env);
  // Coder reads this during process startup, so it must be present in Bun's
  // environment before spawn; do not put it on the Electron/server host process.
  const childEnv = mobileCoderSpawnEnv(env, process.platform, Boolean(sdkEntry));
  const injectedEnv = Object.entries({
    ...envOverrides,
    MOBILE_CODER_SERVER_USERNAME: username,
    MOBILE_CODER_SERVER_PASSWORD: password,
  })
    .filter((entry): entry is [string, string] => typeof entry[1] === "string")
    .map(([name, value]) => ({
      name,
      value: SECRET_ENV_PATTERN.test(name) ? "<redacted>" : value,
      redacted: SECRET_ENV_PATTERN.test(name),
    }))
    .sort((left, right) => left.name.localeCompare(right.name));
  options.signal?.throwIfAborted();
  const child: ChildProcess = spawn(command, args, {
    cwd: options.cwd,
    env: childEnv,
    stdio: ["ignore", "pipe", "pipe"],
  });

  let closePromise: Promise<void> | null = null;
  const exited = new Promise<void>((resolve) => {
    child.once("exit", () => resolve());
  });

  let closed = false;
  const hasExited = () => child.exitCode !== null || child.signalCode !== null || !child.pid;
  const close = (): Promise<void> => {
    if (closePromise) return closePromise;
    closed = true;
    const task = (async () => {
      if (hasExited()) return;
      child.kill("SIGTERM");
      await Promise.race([exited, new Promise<void>((resolve) => setTimeout(resolve, 1000))]);
      if (!hasExited()) {
        child.kill("SIGKILL");
        await Promise.race([exited, new Promise<void>((resolve) => setTimeout(resolve, 500))]);
      }
      if (!hasExited()) throw new Error("引擎进程未退出，保留句柄以便继续清理");
      child.stdout?.destroy();
      child.stderr?.destroy();
    })();
    closePromise = task;
    void task.catch(() => { if (closePromise === task) closePromise = null; });
    return task;
  };
  options.registerPendingCleanup?.(close);

  const expectedUrl = `http://${hostname}:${port}`;
  const startupTimeoutMs = resolveStartupTimeoutMs(options.timeoutMs);

  const url = await new Promise<string>((resolve, reject) => {
    let settled = false;
    let output = "";
    let healthTimer: ReturnType<typeof setTimeout> | undefined;
    let exitDrainTimer: ReturnType<typeof setTimeout> | undefined;
    const hasExited = () => child.exitCode !== null || child.signalCode !== null;

    const onStdout = (chunk: Buffer) => scan(chunk);
    const onStderr = (chunk: Buffer) => scan(chunk);

    const cleanup = () => {
      clearTimeout(timeout);
      if (healthTimer) clearTimeout(healthTimer);
      if (exitDrainTimer) clearTimeout(exitDrainTimer);
      child.stdout?.off("data", onStdout);
      child.stderr?.off("data", onStderr);
      child.off("error", onError);
      child.off("exit", onExit);
      child.off("close", onClose);
      options.signal?.removeEventListener("abort", onAbort);
    };
    const done = (value: string) => {
      if (settled || hasExited()) return;
      settled = true;
      cleanup();
      resolve(value);
    };
    const fail = (error: Error) => {
      if (settled) return;
      settled = true;
      cleanup();
      void close().then(
        () => reject(tagMobileWorkRuntimeError(error)),
        (cleanupError: unknown) => reject(new AggregateError([error, cleanupError], "引擎启动失败且清理未完成")),
      );
    };

    const timeout = setTimeout(
      () => fail(Object.assign(
        new Error(`Timeout waiting for OpenCode server after ${startupTimeoutMs}ms${output.trim() ? `\n${output}` : ""}`),
        { startupTimeout: true },
      )),
      startupTimeoutMs,
    );

    // Primary readiness signal: the "listening" line. OpenCode normally logs it
    // to stdout, but we scan stderr too since some builds/log configs route it
    // there — missing it was a silent path to the timeout.
    const scan = (chunk: Buffer) => {
      output += chunk.toString();
      if (hasExited()) return;
      for (const line of output.split("\n")) {
        if (!line.startsWith(sdkEntry ? "Mobile Coder server listening" : "opencode server listening")) continue;
        const match = line.match(/on\s+(https?:\/\/[^\s]+)/);
        if (!match?.[1]) return fail(new Error(`Failed to parse OpenCode server URL from: ${line}`));
        return done(match[1]);
      }
    };

    // Fallback readiness signal: poll /health on the port we told OpenCode to
    // bind. If the process is actually serving (even returning 401), accept it
    // regardless of whether we caught the log line. Any HTTP response — including
    // 4xx — proves the listener is up.
    const pollHealth = async () => {
      if (settled || hasExited()) return;
      try {
        const response = await fetch(`${expectedUrl}/${sdkEntry ? "global/health" : "health"}`, {
          signal: AbortSignal.timeout(2000),
          ...(sdkEntry ? { headers: { Authorization: `Basic ${Buffer.from(`${username}:${password}`).toString("base64")}` } } : {}),
        });
        if (sdkEntry && !response.ok) throw new Error(`Engine health returned ${response.status}`);
        return done(expectedUrl);
      } catch {
        // Not ready yet (connection refused / aborted) — keep polling.
      }
      if (!settled && !hasExited()) healthTimer = setTimeout(pollHealth, HEALTH_POLL_INTERVAL_MS);
    };

    const onAbort = () => fail(new Error("引擎启动已取消", { cause: options.signal?.reason }));
    const onError = (error: Error) => fail(error);
    const onClose = (code: number | null, signal: NodeJS.Signals | null) =>
      fail(Object.assign(
        new Error(`OpenCode server exited with code ${code}, signal ${signal}${output.trim() ? `\n${output}` : ""}`),
        { exitCode: code, signal },
      ));
    const onExit = (code: number | null, signal: NodeJS.Signals | null) => {
      // exit 已证明启动失败，不能再被启动超时或迟到的就绪信号改判。
      // close 优先收齐尾部日志；后代不关管道时仍按真实退出元数据结算。
      clearTimeout(timeout);
      if (healthTimer) clearTimeout(healthTimer);
      exitDrainTimer = setTimeout(() => onClose(code, signal), STARTUP_EXIT_DRAIN_TIMEOUT_MS);
    };

    child.stdout?.on("data", onStdout);
    child.stderr?.on("data", onStderr);
    child.once("error", onError);
    child.once("exit", onExit);
    child.once("close", onClose);
    options.signal?.addEventListener("abort", onAbort, { once: true });
    if (options.signal?.aborted) onAbort();
    else healthTimer = setTimeout(pollHealth, HEALTH_POLL_INTERVAL_MS);
  });

  // 崩溃监管：readiness 的 exit/close 监听在上面随结算被 cleanup() 摘掉（那时它只用于
  // 启动失败）。这里补一个常驻监听，让托管 supervisor 能在引擎意外退出后重拉。
  // `close()` 主动停机不触发 —— 否则正常关停会被当成崩溃，引发无意义的重拉。
  const unexpectedExitListeners = new Set<() => void>();
  const notifyUnexpectedExit = () => {
    if (closed) return;
    for (const listener of [...unexpectedExitListeners]) {
      try {
        listener();
      } catch {
        // 单个监听方的异常不得影响其余监听方。
      }
    }
  };
  if (child.exitCode !== null) queueMicrotask(notifyUnexpectedExit);
  else child.once("exit", notifyUnexpectedExit);

  // A freshly spawned engine has no per-directory instances: reset the
  // touched-directory registry (opencode-touched-directories.ts) so
  // reloadOpencodeEngine skips dispose calls that would otherwise boot an
  // instance just to tear it down. Reset only after readiness is confirmed —
  // on startup failure the previous engine (if any) may still hold instances.
  resetTouchedOpencodeDirectories();
  resetOnDiskDirectorySpellingCache();
  // 新引擎进程 = 新代次：实例准备协调器用它作废旧实例事实（旧代的 ready/失败都不再复用）。
  engineGeneration += 1;

  return {
    url,
    username,
    password,
    pid: child.pid ?? null,
    execution: {
      command,
      args,
      cwd: options.cwd,
      env: injectedEnv,
      diagnostics,
    },
    onUnexpectedExit(listener) {
      unexpectedExitListeners.add(listener);
      return () => {
        unexpectedExitListeners.delete(listener);
      };
    },
    close,
  };
}

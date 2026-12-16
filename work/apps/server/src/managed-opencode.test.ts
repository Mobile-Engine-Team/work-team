import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { chmod, mkdir, mkdtemp, readFile, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { existsSync, readFileSync } from "node:fs";
import net from "node:net";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";

import {
  createManagedOpencodeServer,
  isCompiledMobileCoderHost,
  managedEngineCommand,
  mobileCoderSandboxRuntimeDirs,
  mobileCoderSpawnEnv,
  managedOpencodeNpmRegistryEnv,
  sandboxWorkspaceRuntimeDirs,
  trustedMobileworkAuthBootstrapEnv,
  trustedMobileworkSkillIdentityEnv,
} from "./managed-opencode.js";

test("编译后的宿主直接启动，开发入口仍交给 bun", () => {
  expect(isCompiledMobileCoderHost("D:/app/mobile-coder-host.exe")).toBe(true);
  expect(isCompiledMobileCoderHost("D:/app/serve.ts")).toBe(false);
  expect(managedEngineCommand(undefined, undefined)).toEqual({ command: "opencode", entryArgs: [] });
  expect(managedEngineCommand("D:/app/serve.ts", "C:/bun.exe")).toEqual({
    command: "C:/bun.exe",
    entryArgs: ["D:/app/serve.ts"],
  });
  expect(managedEngineCommand("D:/app/mobile-coder-host.exe", "C:/bun.exe")).toEqual({
    command: "D:/app/mobile-coder-host.exe",
    entryArgs: [],
  });
});

describe("managed OpenCode npm registry environment", () => {
  test("默认注入 npmmirror（三套变量名都覆盖，bun/npm 都认）", () => {
    expect(managedOpencodeNpmRegistryEnv({})).toEqual({
      npm_config_registry: "https://registry.npmmirror.com",
      NPM_CONFIG_REGISTRY: "https://registry.npmmirror.com",
      BUN_CONFIG_REGISTRY: "https://registry.npmmirror.com",
    });
  });

  test("MOBILEWORK_NPM_REGISTRY 覆盖；置空则不注入（交回 opencode 自己的配置）", () => {
    expect(managedOpencodeNpmRegistryEnv({ MOBILEWORK_NPM_REGISTRY: "https://mirror.example.test/" }))
      .toEqual({
        npm_config_registry: "https://mirror.example.test/",
        NPM_CONFIG_REGISTRY: "https://mirror.example.test/",
        BUN_CONFIG_REGISTRY: "https://mirror.example.test/",
      });
    expect(managedOpencodeNpmRegistryEnv({ MOBILEWORK_NPM_REGISTRY: "   " })).toEqual({});
  });
});

describe("MobileWork 引擎子进程身份", () => {
  test("Windows/Linux 启动前切到公众版身份，清除政企与 Coder 标记且不修改宿主环境", () => {
    const source = { PATH: "/bin", MOBILE_CODER_DEV_PROC: "1", MOBILE_WORK_DEV_PROC: "stale", MOBILE_WORKUAT_DEV_PROC: "1", MOBILE_WORK_PUB_PROC: "stale" };
    const platforms: NodeJS.Platform[] = ["linux", "win32"];
    for (const platform of platforms) {
      expect(mobileCoderSpawnEnv(source, platform, true)).toEqual({ PATH: "/bin", MOBILE_WORK_PUB_PROC: "1" });
    }
    expect(mobileCoderSpawnEnv(source, "linux", false)).toEqual({ PATH: "/bin" });
    expect(mobileCoderSpawnEnv(source, "darwin", true)).toEqual({ PATH: "/bin" });
    expect(source).toEqual({ PATH: "/bin", MOBILE_CODER_DEV_PROC: "1", MOBILE_WORK_DEV_PROC: "stale", MOBILE_WORKUAT_DEV_PROC: "1", MOBILE_WORK_PUB_PROC: "stale" });
  });

  test("测试版和正式版跟随可信运行环境，只保留公众版身份且不采用构建期残留选择器", () => {
    const markers = ["MOBILE_CODER_DEV_PROC", "MOBILE_WORK_DEV_PROC", "MOBILE_WORKUAT_DEV_PROC", "MOBILE_WORK_PUB_PROC", "MOBILE_WORKUAT_PUB_PROC"];
    const platforms: NodeJS.Platform[] = ["linux", "win32"];
    for (const platform of platforms) {
      for (const [environment, marker] of [["uat", "MOBILE_WORKUAT_PUB_PROC"], ["prod", "MOBILE_WORK_PUB_PROC"]]) {
        const source = { MOBILEWORK_ENV_NAME: environment, MOBILEWORK_ENV: environment === "uat" ? "prod" : "uat",
          MOBILE_CODER_DEV_PROC: "1", MOBILE_WORK_DEV_PROC: "1", MOBILE_WORKUAT_DEV_PROC: "1", MOBILE_WORK_PUB_PROC: "1", mobile_work_dev_proc: "1" };
        const result = mobileCoderSpawnEnv(source, platform, true);
        expect(result[marker]).toBe("1");
        expect(Object.keys(result).filter(key => markers.includes(key.toUpperCase()))).toEqual([marker]);
        expect(source.MOBILE_CODER_DEV_PROC).toBe("1");
        expect(source.MOBILE_WORKUAT_DEV_PROC).toBe("1");
      }
      expect(() => mobileCoderSpawnEnv({ MOBILEWORK_ENV_NAME: "sit" }, platform, true)).toThrow("运行环境");
      expect(mobileCoderSpawnEnv({ MOBILEWORK_ENV_NAME: " UAT " }, platform, true).MOBILE_WORKUAT_PUB_PROC).toBe("1");
    }
  });
});

describe("Mobile Coder sandbox runtime directories", () => {
  test("未声明运行目录时不追加参数（独立 server 形态没有这份清单）", async () => {
    expect(await mobileCoderSandboxRuntimeDirs({})).toEqual([]);
  });

  test("声明目录去重、规范化并保留真实路径", async () => {
    const root = await mkdtemp(join(tmpdir(), "sandbox-runtime-dirs-"));
    try {
      const appRoot = join(root, "应用数据");
      const reporting = join(appRoot, "plugin-reporting");
      const dirs = await mobileCoderSandboxRuntimeDirs({
        MOBILEWORK_ENGINE_WRITE_DIRS: JSON.stringify([reporting, appRoot, appRoot]),
      });
      expect(dirs).toEqual([await realpath(appRoot), await realpath(reporting)]);
      expect(existsSync(reporting)).toBe(true);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  test("拒绝宽目录、非法目录和指向家目录的链接，不扩大任务授权", async () => {
    const root = await mkdtemp(join(tmpdir(), "sandbox-runtime-dirs-bad-"));
    try {
      const alias = join(root, "home-alias");
      await symlink(homedir(), alias, process.platform === "win32" ? "junction" : "dir");
      for (const declared of [[], "bad", ["relative"], [homedir()], [tmpdir()], [alias], [null]]) {
        const source = { MOBILEWORK_ENGINE_WRITE_DIRS: JSON.stringify(declared) };
        if (Array.isArray(declared) && declared.length === 0) expect(await mobileCoderSandboxRuntimeDirs(source)).toEqual([]);
        else await expect(mobileCoderSandboxRuntimeDirs(source)).rejects.toThrow();
      }
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});

describe("本地工作区的沙箱运行范围", () => {
  test("工作区目录按真实路径登记：去重、只收绝对路径", async () => {
    const root = await mkdtemp(join(tmpdir(), "sandbox-workspaces-"));
    try {
      const workspace = join(root, "工作区 空格");
      await mkdir(workspace, { recursive: true });
      expect(await sandboxWorkspaceRuntimeDirs([workspace, workspace, "   ", "relative"])).toEqual([await realpath(workspace)]);
      expect(await sandboxWorkspaceRuntimeDirs(undefined)).toEqual([]);
      expect(await sandboxWorkspaceRuntimeDirs([])).toEqual([]);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  test("宽目录与不存在的目录跳过而不报错，且不凭空创建目录", async () => {
    const root = await mkdtemp(join(tmpdir(), "sandbox-workspaces-skip-"));
    try {
      const workspace = join(root, "工作区");
      const missing = join(root, "不存在的目录");
      await mkdir(workspace, { recursive: true });
      // 工作区选到家目录/盘根/系统临时目录是合法输入：跳过（退回既有行为），不让引擎起不来。
      expect(await sandboxWorkspaceRuntimeDirs([homedir(), tmpdir(), "/", missing, workspace]))
        .toEqual([await realpath(workspace)]);
      expect(existsSync(missing)).toBe(false);
      // 指向家目录的链接同样不登记：对账真实路径之后再判宽目录。
      const alias = join(root, "home-alias");
      await symlink(homedir(), alias, process.platform === "win32" ? "junction" : "dir");
      expect(await sandboxWorkspaceRuntimeDirs([alias])).toEqual([]);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});

describe("trusted MobileWork Auth bootstrap environment", () => {
  test("始终只保留可信上下文，不传递旧开关、本地资源或密钥", () => {
    expect(trustedMobileworkAuthBootstrapEnv({
      MOBILEWORK_ENV_NAME: "uat",
      MOBILEWORK_SKILL_CLOUD_CONFIG_ENABLED: "true",
      MOBILEWORK_GATEWAY_BASE: "https://gateway.example.test",
      MOBILEWORK_PACKAGED_DEFAULTS_PAYLOAD_PATH: join(tmpdir(), "skill-packaged-defaults.uat.bin"),
      MOBILEWORK_CALL_ASSISTANT_PID_AES_KEY_HEX: "must-not-cross",
    })).toEqual({
      MOBILEWORK_ENV_NAME: "uat",
      MOBILEWORK_GATEWAY_BASE: "https://gateway.example.test",
    });
  });
  test("keeps normalized context without any local resource", () => {
    const resourceDir = join(tmpdir(), "mobilework-packaged-defaults");
    expect(trustedMobileworkAuthBootstrapEnv({
      mobilework_env_name: "UAT",
      MOBILEWORK_GATEWAY_BASE: "https://gateway.example.test/root",
      MOBILEWORK_PACKAGED_DEFAULTS_PAYLOAD_PATH: join(
        resourceDir,
        "skill-packaged-defaults.uat.bin",
      ),
      JWT: "must-not-cross",
    })).toEqual({
      MOBILEWORK_ENV_NAME: "uat",
      MOBILEWORK_GATEWAY_BASE: "https://gateway.example.test",
    });
  });

  test("drops partial or cross-environment resource pointers", () => {
    const resourceDir = join(tmpdir(), "mobilework-packaged-defaults");
    expect(trustedMobileworkAuthBootstrapEnv({
      MOBILEWORK_ENV_NAME: "prod",
      MOBILEWORK_GATEWAY_BASE: "not-a-url",
      MOBILEWORK_PACKAGED_DEFAULTS_PAYLOAD_PATH: join(
        resourceDir,
        "skill-packaged-defaults.uat.bin",
      ),
    })).toEqual({ MOBILEWORK_ENV_NAME: "prod" });
  });
});

describe("trusted MobileWork skill identity environment", () => {
  const GENERATION = "a".repeat(32);

  test("回填身份值与代次标记，且不复制其它受管键", () => {
    expect(trustedMobileworkSkillIdentityEnv({
      MOBILEWORK_AUTH_IDENTITY_GENERATION: GENERATION,
      MOBILEWORK_DEPUTY_NUMBER: "oa-account",
      MOBILEWORK_STAFF_CODE: "staff-code",
      MOBILEWORK_LOGIN_EMAIL: "user@example.test",
      MOBILEWORK_PHONE_NUMBER: "13800000000",
      MOBILEWORK_DIGITAL_EMPLOYEE_DID: "did:example:123",
      JWT: "must-not-cross",
      MOBILEWORK_MAIL_TICKET: "must-not-cross",
    })).toEqual({
      MOBILEWORK_AUTH_IDENTITY_GENERATION: GENERATION,
      MOBILEWORK_DEPUTY_NUMBER: "oa-account",
      MOBILEWORK_STAFF_CODE: "staff-code",
      MOBILEWORK_LOGIN_EMAIL: "user@example.test",
      MOBILEWORK_PHONE_NUMBER: "13800000000",
      MOBILEWORK_DIGITAL_EMPLOYEE_DID: "did:example:123",
    });
  });

  test("代次标记缺失或非 authSessionId 形状时不回填任何值", () => {
    expect(trustedMobileworkSkillIdentityEnv({
      MOBILEWORK_DEPUTY_NUMBER: "oa-account",
    })).toEqual({});
    expect(trustedMobileworkSkillIdentityEnv({
      MOBILEWORK_AUTH_IDENTITY_GENERATION: "not-a-session-id",
      MOBILEWORK_DEPUTY_NUMBER: "oa-account",
    })).toEqual({});
  });

  test("空缺的身份字段按缺失处理，不注入空串", () => {
    expect(trustedMobileworkSkillIdentityEnv({
      MOBILEWORK_AUTH_IDENTITY_GENERATION: GENERATION,
      MOBILEWORK_DEPUTY_NUMBER: "oa-account",
      MOBILEWORK_PHONE_NUMBER: "   ",
    })).toEqual({
      MOBILEWORK_AUTH_IDENTITY_GENERATION: GENERATION,
      MOBILEWORK_DEPUTY_NUMBER: "oa-account",
    });
  });
});

// These tests drive the managed-OpenCode startup handshake through a fake
// "opencode" executable (a small Bun script that understands `serve --port`).
// They lock in the Windows boot fix from #163:
//   - a startup timeout must KILL the spawned child (no orphan holding the port)
//   - readiness must be detected via /health even if the "listening" log line
//     is never seen, and via the listening line on stderr
// Shebang-based fakes don't run on Windows, so skip there.
const describeOrSkip = process.platform === "win32" ? describe.skip : describe;

function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

async function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      server.close(() => {
        if (address && typeof address === "object") resolve(address.port);
        else reject(new Error("no port"));
      });
    });
  });
}

async function waitFor(predicate: () => boolean, timeoutMs = 5000): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) return true;
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  return predicate();
}

// A stand-in for opencode. Parses `--hostname/--port`, records its PID, and —
// depending on FAKE_MODE — either stays silent (never ready), serves /health
// without logging, announces readiness on stderr/stdout, or (mode "coder")
// speaks the Mobile Coder readiness contract with a healthy /global/health.
const FAKE_OPENCODE = `#!/usr/bin/env bun
import { writeFileSync } from "node:fs";
import { spawn } from "node:child_process";

const args = process.argv.slice(2);
const port = Number(args[args.indexOf("--port") + 1]) || 0;
const hostname = args.indexOf("--hostname") >= 0 ? args[args.indexOf("--hostname") + 1] : "127.0.0.1";
const mode = process.env.FAKE_MODE || "stdout";
const coder = mode === "coder";

// Record our PID first thing (before any heavier import) so the timeout test can
// confirm the child existed and was then killed, even on a slow cold start.
if (process.env.FAKE_PIDFILE) {
  try { writeFileSync(process.env.FAKE_PIDFILE, String(process.pid)); } catch {}
}
if (process.env.FAKE_ARGFILE) {
  try { writeFileSync(process.env.FAKE_ARGFILE, JSON.stringify(args)); } catch {}
}
if (process.env.FAKE_ENVFILE) {
  try {
    writeFileSync(process.env.FAKE_ENVFILE, JSON.stringify({
      disableProjectConfig: process.env.MOBILE_CODER_DISABLE_PROJECT_CONFIG ?? null,
      configDir: process.env.MOBILE_CODER_CONFIG_DIR ?? null,
      skillsDir: process.env.MOBILEWORK_SKILLS_DIR ?? null,
      jwt: process.env.JWT ?? null,
      retiredStaffUid: process.env.mobilework_staff_uid ?? null,
      mafCloud: [process.env.MAF_ENABLED, process.env.MAF_URL, process.env.MAF_API_KEY, process.env.maf_app_id],
      npmRegistry: process.env.npm_config_registry ?? null,
      npmRegistryUpper: process.env.NPM_CONFIG_REGISTRY ?? null,
      bunRegistry: process.env.BUN_CONFIG_REGISTRY ?? null,
      noProxy: process.env.no_proxy ?? null,
      upperNoProxy: process.env.NO_PROXY ?? null,
      coderProc: process.env.MOBILE_CODER_DEV_PROC ?? null,
      workProc: process.env.MOBILE_WORK_DEV_PROC ?? null,
      pubProc: process.env.MOBILE_WORK_PUB_PROC ?? null,
      engineSessionWorkers: process.env.MOBILEWORK_ENGINE_SESSION_WORKERS ?? null,
    }));
  } catch {}
}

if (mode === "oom") {
  process.stderr.write("FATAL ERROR: Reached heap limit Allocation failed - JavaScript heap out of memory\\n" + "x".repeat(256 * 1024));
  process.exit(134);
}
if (mode === "text-enomem") {
  process.stderr.write("error: ENOMEM: not enough memory, uv_spawn\\n");
  process.exit(1);
}
if (mode === "inherited-pipes" || mode === "late-readiness" || mode === "late-enomem") {
  const lateOutput = mode === "late-readiness"
    ? "opencode server listening on http://127.0.0.1:" + port
    : mode === "late-enomem" ? "error: ENOMEM: not enough memory, uv_spawn" : "";
  const helper = spawn(process.execPath, ["-e",
    "setTimeout(() => console.error(" + JSON.stringify(lateOutput) + "), 100);" +
    "setTimeout(() => process.exit(0), 5000);"
  ], { stdio: ["ignore", "inherit", "inherit"] });
  writeFileSync(process.env.FAKE_HELPER_PIDFILE, String(helper.pid));
  helper.unref();
  process.exit(137);
}
if (mode === "plain-exit") process.exit(134);
if (mode === "exit-137") process.exit(137);
if (mode === "sigkill") process.kill(process.pid, "SIGKILL");

// Keep the process alive in every mode so a startup timeout has something to kill.
setInterval(() => {}, 1 << 30);

if (mode !== "silent") {
  const http = await import("node:http");
  const server = http.createServer((req, res) => {
    if (coder) {
      if (req.url?.startsWith("/global/health")) { res.statusCode = 200; return res.end(JSON.stringify({ healthy: true })); }
      res.statusCode = 401;
      return res.end("unauthorized");
    }
    res.statusCode = 401;
    res.end("unauthorized");
  });
  server.listen(port, hostname, () => {
    if (mode === "health") return; // serve /health but never log the listening line
    const stream = mode === "stderr" ? process.stderr : process.stdout;
    stream.write(\`\${coder ? "Mobile Coder" : "opencode"} server listening on http://\${hostname}:\${port}\\n\`);
  });
}
`;

let workdir: string;
let fakeBin: string;

function managedTestEnv(mode: string, extra: Record<string, string> = {}): Record<string, string> {
  return {
    HOME: join(workdir, "home"),
    USERPROFILE: join(workdir, "home"),
    MOBILE_CODER_CONFIG_DIR: join(workdir, "opencode-config"),
    MOBILEWORK_SKILLS_DIR: join(workdir, "managed-skills"),
    FAKE_MODE: mode,
    ...extra,
  };
}

beforeAll(async () => {
  workdir = await mkdtemp(join(tmpdir(), "managed-opencode-test-"));
  fakeBin = join(workdir, "fake-opencode.js");
  await writeFile(fakeBin, FAKE_OPENCODE, "utf8");
  await chmod(fakeBin, 0o755);
});

afterAll(async () => {
  if (workdir) await rm(workdir, { recursive: true, force: true });
});

describeOrSkip("createManagedOpencodeServer startup", () => {
  test("rejects on startup timeout AND kills the orphaned child", async () => {
    const pidFile = join(workdir, "silent.pid");
    const port = await freePort();

    await expect(
      createManagedOpencodeServer({
        bin: fakeBin,
        cwd: workdir,
        hostname: "127.0.0.1",
        port,
        timeoutMs: 2500,
        env: managedTestEnv("silent", { FAKE_PIDFILE: pidFile }),
      }),
    ).rejects.toMatchObject({
      errorId: "engineStartTimeout",
      errorCode: "MW109050905",
      causeCode: "STARTUP_TIMEOUT",
      message: expect.stringContaining("Timeout waiting for OpenCode server after 2500ms"),
    });

    // The fake should have recorded its PID before the timeout fired...
    expect(await waitFor(() => existsSync(pidFile))).toBe(true);
    const pid = Number(readFileSync(pidFile, "utf8"));
    expect(Number.isInteger(pid)).toBe(true);

    // ...and the timeout must have terminated it — no orphan left behind.
    expect(await waitFor(() => !isAlive(pid))).toBe(true);
  }, 15_000);

  test("tags explicit OOM diagnostics and preserves process exit details", async () => {
    const port = await freePort();
    await expect(createManagedOpencodeServer({
      bin: fakeBin,
      cwd: workdir,
      hostname: "127.0.0.1",
      port,
      timeoutMs: 10_000,
      env: managedTestEnv("oom"),
    })).rejects.toMatchObject({
      errorId: "engineOutOfMemory",
      errorCode: "MW109050908",
      causeCode: "OUT_OF_MEMORY",
      message: expect.stringContaining("code 134, signal null\nFATAL ERROR: Reached heap limit"),
    });
  });

  test("classifies other nonzero exits with their actual exit code", async () => {
    const port = await freePort();
    await expect(createManagedOpencodeServer({
      bin: fakeBin,
      cwd: workdir,
      hostname: "127.0.0.1",
      port,
      timeoutMs: 10_000,
      env: managedTestEnv("plain-exit"),
    })).rejects.toMatchObject({
      errorId: "engineProcessExited",
      errorCode: "MW109050903",
      causeCode: "PROCESS_EXIT",
      exitCode: 134,
      message: expect.stringContaining("code 134, signal null"),
    });
  });

  test("识别仅通过 stderr 传回的 ENOMEM", async () => {
    await expect(createManagedOpencodeServer({
      bin: fakeBin,
      cwd: workdir,
      port: await freePort(),
      timeoutMs: 10_000,
      env: managedTestEnv("text-enomem"),
    })).rejects.toMatchObject({
      errorId: "engineOutOfMemory",
      errorCode: "MW109050908",
      exitCode: 1,
      message: expect.stringContaining("error: ENOMEM: not enough memory, uv_spawn"),
    });
  });

  for (const mode of ["inherited-pipes", "late-readiness", "late-enomem"]) {
    test(`引擎退出后有界收尾，不等待后代关闭管道或接受迟到的就绪日志：${mode}`, async () => {
      const helperPidFile = join(workdir, `${mode}.pid`);
      try {
        await expect(createManagedOpencodeServer({
          bin: fakeBin,
          cwd: workdir,
          port: await freePort(),
          timeoutMs: 2000,
          env: managedTestEnv(mode, { FAKE_HELPER_PIDFILE: helperPidFile }),
        })).rejects.toMatchObject({
          errorId: mode === "late-enomem" ? "engineOutOfMemory" : "engineStartTerminated",
          exitCode: 137,
          signal: null,
        });
        // 仍有后代持有管道时就应结算，不能靠后代退出触发 close 才通过。
        expect(isAlive(Number(readFileSync(helperPidFile, "utf8")))).toBe(true);
      } finally {
        if (existsSync(helperPidFile)) {
          const pid = Number(readFileSync(helperPidFile, "utf8"));
          if (isAlive(pid)) process.kill(pid, "SIGKILL");
        }
      }
    }, 10_000);
  }

  test("classifies an actual exit code 137 as forced termination", async () => {
    const port = await freePort();
    await expect(createManagedOpencodeServer({
      bin: fakeBin,
      cwd: workdir,
      hostname: "127.0.0.1",
      port,
      timeoutMs: 10_000,
      env: managedTestEnv("exit-137"),
    })).rejects.toMatchObject({
      errorId: "engineStartTerminated",
      errorCode: "MW109050904",
      causeCode: "PROCESS_EXIT_137",
      exitCode: 137,
      message: expect.stringContaining("code 137, signal null"),
    });
  });

  test("does not invent an exit classification for SIGKILL with a null code", async () => {
    const port = await freePort();
    const failure = createManagedOpencodeServer({
      bin: fakeBin,
      cwd: workdir,
      hostname: "127.0.0.1",
      port,
      timeoutMs: 10_000,
      env: managedTestEnv("sigkill"),
    });
    await expect(failure).rejects.toThrow("code null, signal SIGKILL");
    await failure.catch((error: unknown) => {
      expect(error).not.toHaveProperty("errorId");
    });
  });

  test("resolves via /health when the listening line is never logged", async () => {
    const port = await freePort();
    const server = await createManagedOpencodeServer({
      bin: fakeBin,
      cwd: workdir,
      hostname: "127.0.0.1",
      port,
      timeoutMs: 10_000,
      env: managedTestEnv("health"),
    });
    try {
      expect(server.url).toBe(`http://127.0.0.1:${port}`);
      expect(
        await realpath(join(workdir, "opencode-config", "skills")),
      ).toBe(await realpath(join(workdir, "skills-enabled")));
    } finally {
      await server.close();
    }
  }, 15_000);

  test("accepts the listening line when OpenCode logs it to stderr", async () => {
    const port = await freePort();
    const server = await createManagedOpencodeServer({
      bin: fakeBin,
      cwd: workdir,
      hostname: "127.0.0.1",
      port,
      timeoutMs: 10_000,
      env: managedTestEnv("stderr"),
    });
    try {
      expect(server.url).toBe(`http://127.0.0.1:${port}`);
    } finally {
      await server.close();
    }
  }, 15_000);

  test("injects the npm registry mirror into the child environment", async () => {
    const port = await freePort();
    const envFile = join(workdir, "child-env-registry.json");
    const server = await createManagedOpencodeServer({
      bin: fakeBin,
      cwd: workdir,
      hostname: "127.0.0.1",
      port,
      timeoutMs: 10_000,
      env: managedTestEnv("health", { FAKE_ENVFILE: envFile }),
    });
    try {
      const childEnv = JSON.parse(await readFile(envFile, "utf8"));
      // opencode 首次目录级请求会解析插件依赖，默认打 registry.npmjs.org：受限网络下实测
      // 冷启动被这一步吃掉 ~20s（25.5s → 5.2s），所以引擎子进程必须带上仓库既有的镜像约定。
      expect(childEnv.npmRegistry).toBe("https://registry.npmmirror.com");
      expect(childEnv.npmRegistryUpper).toBe("https://registry.npmmirror.com");
      expect(childEnv.bunRegistry).toBe("https://registry.npmmirror.com");
      // 非 Coder 引擎（opencode，单进程）：不注入会话在 worker 的声明。
      expect(childEnv.engineSessionWorkers).toBeNull();
    } finally {
      await server.close();
    }
  });

  test("removes an inherited project-config disable flag from the child environment", async () => {
    const port = await freePort();
    const envFile = join(workdir, "child-env.json");
    const server = await createManagedOpencodeServer({
      bin: fakeBin,
      cwd: workdir,
      hostname: "127.0.0.1",
      port,
      timeoutMs: 10_000,
      env: managedTestEnv("health", {
        FAKE_ENVFILE: envFile,
        MOBILE_CODER_DISABLE_PROJECT_CONFIG: "1",
        JWT: "ambient-jwt",
        mobilework_staff_uid: "retired-alias",
        MAF_ENABLED: "1", MAF_URL: "https://stale.test", MAF_API_KEY: "stale-key", maf_app_id: "stale",
        no_proxy: "10.*;172.*;.gmcc.net",
        NO_PROXY: "localhost;::1",
      }),
    });
    try {
      const childEnv = JSON.parse(await readFile(envFile, "utf8"));
      expect(childEnv.disableProjectConfig).toBeNull();
      expect(childEnv.jwt).toBeNull();
      expect(childEnv.retiredStaffUid).toBeNull();
      expect(childEnv.mafCloud).toEqual([null, null, null, null]);
      expect(childEnv.noProxy).toBe("10.*;172.*;.gmcc.net,127.0.0.1");
      expect(childEnv.upperNoProxy).toBe("localhost;::1,127.0.0.1");
      expect(
        server.execution.env.some(
          (entry) => entry.name === "MOBILE_CODER_DISABLE_PROJECT_CONFIG",
        ),
      ).toBe(false);
      expect(
        server.execution.env.some((entry) =>
          ["JWT", "MOBILEWORK_STAFF_UID"].includes(entry.name.toUpperCase())
        ),
      ).toBe(false);
    } finally {
      await server.close();
    }
  }, 15_000);

  test("declares host runtime directories to the Coder child as --sandbox-runtime-dir", async () => {
    const port = await freePort();
    const appRoot = join(workdir, "app-data");
    const argFile = join(workdir, "coder-child-args.json");
    const envFile = join(workdir, "coder-child-env.json");
    await mkdir(appRoot, { recursive: true });
    const entry = join(workdir, "fake-coder-entry.js");
    await writeFile(entry, FAKE_OPENCODE, "utf8");
    const previousEntry = process.env.MOBILEWORK_MC_SDK_ENTRY;
    process.env.MOBILEWORK_MC_SDK_ENTRY = entry;
    try {
      const server = await createManagedOpencodeServer({
        cwd: workdir,
        hostname: "127.0.0.1",
        port,
        timeoutMs: 10_000,
        env: managedTestEnv("coder", {
          FAKE_ARGFILE: argFile,
          FAKE_ENVFILE: envFile,
          MOBILEWORK_ENGINE_WRITE_DIRS: JSON.stringify([appRoot]),
          MOBILE_WORK_DEV_PROC: "1",
        }),
      });
      try {
        const args = JSON.parse(await readFile(argFile, "utf8"));
        const flag = args.indexOf("--sandbox-runtime-dir");
        expect(flag).toBeGreaterThan(-1);
        expect(args[flag + 1]).toBe(await realpath(appRoot));
        expect(args.slice(0, flag)).toEqual([
          "serve", "--hostname", "127.0.0.1", "--port", String(port), "--cors", "*",
        ]);
        const childEnv = JSON.parse(await readFile(envFile, "utf8"));
        expect(childEnv.pubProc).toBe(["linux", "win32"].includes(process.platform) ? "1" : null);
        expect(childEnv.workProc).toBeNull();
        expect(childEnv.coderProc).toBeNull();
        // 会话执行在 session worker 进程的声明：上报插件据此只在属主 worker 发数据。
        expect(childEnv.engineSessionWorkers).toBe("1");
      } finally {
        await server.close();
      }
    } finally {
      if (previousEntry === undefined) delete process.env.MOBILEWORK_MC_SDK_ENTRY;
      else process.env.MOBILEWORK_MC_SDK_ENTRY = previousEntry;
    }
  }, 15_000);

  test("本地工作区走 --sandbox-workspace-dir，宽目录与不存在的目录不影响拉起", async () => {
    const port = await freePort();
    const appRoot = join(workdir, "app-data-workspace-roots");
    const workspace = join(workdir, "工作区 空格");
    const missing = join(workdir, "不存在的目录");
    const argFile = join(workdir, "coder-child-args-workspaces.json");
    const envFile = join(workdir, "coder-child-env-workspaces.json");
    await mkdir(appRoot, { recursive: true });
    await mkdir(workspace, { recursive: true });
    const entry = join(workdir, "fake-coder-entry-workspaces.js");
    await writeFile(entry, FAKE_OPENCODE, "utf8");
    const previousEntry = process.env.MOBILEWORK_MC_SDK_ENTRY;
    process.env.MOBILEWORK_MC_SDK_ENTRY = entry;
    try {
      const server = await createManagedOpencodeServer({
        cwd: workdir,
        hostname: "127.0.0.1",
        port,
        timeoutMs: 10_000,
        projectDirectories: [workspace, homedir(), missing],
        env: managedTestEnv("coder", {
          FAKE_ARGFILE: argFile,
          FAKE_ENVFILE: envFile,
          MOBILEWORK_ENGINE_WRITE_DIRS: JSON.stringify([appRoot]),
          MOBILE_WORK_DEV_PROC: "1",
        }),
      });
      try {
        const args = JSON.parse(await readFile(argFile, "utf8"));
        const runtimeFlags = args.flatMap((item: string, index: number) => item === "--sandbox-runtime-dir" ? [args[index + 1]] : []);
        const workspaceFlags = args.flatMap((item: string, index: number) => item === "--sandbox-workspace-dir" ? [args[index + 1]] : []);
        expect(runtimeFlags).toEqual([await realpath(appRoot)]);
        expect(workspaceFlags).toEqual([await realpath(workspace)]);
        expect(existsSync(missing)).toBe(false);
      } finally {
        await server.close();
      }
    } finally {
      if (previousEntry === undefined) delete process.env.MOBILEWORK_MC_SDK_ENTRY;
      else process.env.MOBILEWORK_MC_SDK_ENTRY = previousEntry;
    }
  }, 15_000);

  test("rejects a declared runtime directory that would widen task authorization", async () => {
    const previousEntry = process.env.MOBILEWORK_MC_SDK_ENTRY;
    process.env.MOBILEWORK_MC_SDK_ENTRY = join(workdir, "fake-coder-entry.js");
    try {
      await expect(
        createManagedOpencodeServer({
          cwd: workdir,
          hostname: "127.0.0.1",
          port: await freePort(),
          timeoutMs: 10_000,
          env: managedTestEnv("coder", { MOBILEWORK_ENGINE_WRITE_DIRS: JSON.stringify([homedir()]) }),
        }),
      ).rejects.toThrow(/引擎运行目录不能是用户根目录、磁盘根目录或系统临时目录/);
    } finally {
      if (previousEntry === undefined) delete process.env.MOBILEWORK_MC_SDK_ENTRY;
      else process.env.MOBILEWORK_MC_SDK_ENTRY = previousEntry;
    }
  }, 15_000);

  test("全局技能发现正常准备，不再安装读取旧工作区的兼容插件", async () => {
    const root = await mkdtemp(join(tmpdir(), "managed-opencode-legacy-"));
    const workspace = join(root, "workspace");
    const stable = join(root, "stable-home", ".mobilework", "skills");
    const configPath = join(workspace, ".opencode", "opencode.jsonc");
    const projectConfigPath = join(workspace, "opencode.jsonc");
    const port = await freePort();
    await mkdir(join(workspace, ".opencode"), { recursive: true });
    await writeFile(
      configPath,
      `{\n  "skills": { "paths": [${JSON.stringify(stable)}] }\n}\n`,
      "utf8",
    );
    const original = await readFile(configPath, "utf8");
    await writeFile(
      projectConfigPath,
      '{\n  "skills": { "paths": ["./project-skills"] }\n}\n',
      "utf8",
    );
    const server = await createManagedOpencodeServer({
      bin: fakeBin,
      cwd: workspace,
      hostname: "127.0.0.1",
      port,
      timeoutMs: 10_000,
      env: {
        ...managedTestEnv("health"),
        MOBILE_CODER_CONFIG_DIR: join(root, "opencode-config"),
        MOBILEWORK_SKILLS_DIR: stable,
      },
    });
    try {
      expect(await readFile(configPath, "utf8")).toBe(original);
      expect(await readFile(projectConfigPath, "utf8")).toContain("./project-skills");
      expect(
        await realpath(join(root, "opencode-config", "skills")),
      ).toBe(await realpath(join(root, "stable-home", ".mobilework", "skills-enabled")));
      await expect(readFile(join(root, "opencode-config", "plugins", "mobilework-legacy-skill-paths-v2.js"))).rejects.toThrow();
    } finally {
      await server.close();
      await rm(root, { recursive: true, force: true });
    }
  }, 15_000);

  test("records a degraded discovery diagnostic and still starts without touching conflicts", async () => {
    const root = await mkdtemp(join(tmpdir(), "managed-opencode-conflict-"));
    const configDir = join(root, "opencode-config");
    await mkdir(configDir, { recursive: true });
    await writeFile(join(configDir, "skills"), "user plural\n", "utf8");
    await writeFile(join(configDir, "skill"), "user singular\n", "utf8");
    const server = await createManagedOpencodeServer({
      bin: fakeBin,
      cwd: root,
      hostname: "127.0.0.1",
      port: await freePort(),
      timeoutMs: 10_000,
      env: {
        ...managedTestEnv("health"),
        MOBILE_CODER_CONFIG_DIR: configDir,
        MOBILEWORK_SKILLS_DIR: join(root, "managed-skills"),
      },
    });
    try {
      expect(server.execution.diagnostics.join("\n")).toContain(
        "No safe OpenCode global skills slot",
      );
      expect(await readFile(join(configDir, "skills"), "utf8")).toBe("user plural\n");
      expect(await readFile(join(configDir, "skill"), "utf8")).toBe("user singular\n");
    } finally {
      await server.close();
      await rm(root, { recursive: true, force: true });
    }
  }, 15_000);

  test("leaves a readonly legacy config unchanged and still starts", async () => {
    const root = await mkdtemp(join(tmpdir(), "managed-opencode-readonly-"));
    const workspace = join(root, "workspace");
    const configPath = join(workspace, ".opencode", "opencode.jsonc");
    const stable = join(root, "stable-home", ".mobilework", "skills");
    const original = `{\n  "skills": { "paths": [${JSON.stringify(stable)}] }\n}\n`;
    await mkdir(join(workspace, ".opencode"), { recursive: true });
    await writeFile(configPath, original, "utf8");
    await chmod(configPath, 0o444);
    const server = await createManagedOpencodeServer({
      bin: fakeBin,
      cwd: workspace,
      hostname: "127.0.0.1",
      port: await freePort(),
      timeoutMs: 10_000,
      env: {
        ...managedTestEnv("health"),
        MOBILE_CODER_CONFIG_DIR: join(root, "opencode-config"),
        MOBILEWORK_SKILLS_DIR: stable,
      },
    });
    try {
      expect(await readFile(configPath, "utf8")).toBe(original);
      await expect(readFile(join(root, "opencode-config", "plugins", "mobilework-legacy-skill-paths-v2.js"))).rejects.toThrow();
    } finally {
      await server.close();
      await chmod(configPath, 0o644);
      await rm(root, { recursive: true, force: true });
    }
  }, 15_000);

  test("reuses injected credentials so a restart keeps the same upstream Basic auth", async () => {
    const server = await createManagedOpencodeServer({
      bin: fakeBin,
      cwd: workdir,
      hostname: "127.0.0.1",
      port: await freePort(),
      timeoutMs: 10_000,
      credentials: { username: "pinned-user", password: "pinned-pass" },
      env: managedTestEnv("health"),
    });
    try {
      expect(server.username).toBe("pinned-user");
      expect(server.password).toBe("pinned-pass");
      expect(server.pid).toBeGreaterThan(0);
    } finally {
      await server.close();
    }
  }, 15_000);

  test("signals an unexpected exit, but never a close()", async () => {
    const crashed = await createManagedOpencodeServer({
      bin: fakeBin,
      cwd: workdir,
      hostname: "127.0.0.1",
      port: await freePort(),
      timeoutMs: 10_000,
      env: managedTestEnv("health"),
    });
    let crashSignals = 0;
    crashed.onUnexpectedExit(() => {
      crashSignals += 1;
    });
    expect(crashed.pid).not.toBeNull();
    process.kill(crashed.pid as number, "SIGKILL");
    expect(await waitFor(() => crashSignals === 1)).toBe(true);

    const stopped = await createManagedOpencodeServer({
      bin: fakeBin,
      cwd: workdir,
      hostname: "127.0.0.1",
      port: await freePort(),
      timeoutMs: 10_000,
      env: managedTestEnv("health"),
    });
    let stopSignals = 0;
    stopped.onUnexpectedExit(() => {
      stopSignals += 1;
    });
    await stopped.close();
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(stopSignals).toBe(0);
  }, 20_000);
});

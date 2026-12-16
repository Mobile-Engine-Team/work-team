import { afterEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import { cp, lstat, mkdir, mkdtemp, readdir, readFile, readlink, rm, stat, symlink, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";

import { globalSkillsLinkType, mobileworkExpertMetaPath, mobileworkSkillsDir } from "@openwork/mobilework-paths";
import { tagMobileWorkRuntimeError } from "@openwork/types/runtime-errors";

import { createDesktopPathContext } from "./desktop-path-context.mjs";
import { writeExpertCatalog } from "./mobilework/expert-catalog.mjs";
import {
  commandMatchesPackagedSidecar,
  createEngineWorkspaceUnreachableError,
  createModulePrefetcher,
  createRuntimeManager,
  listRegisteredLocalWorkspacePaths,
  opencodeFlockEntryIsStale,
  parsePosixProcessList,
  parseWindowsProcessList,
  prepareFallbackManagedOpencodeEnv,
  resolveOpenworkServerConfigPath,
  resolveReportingIdentityFromSession,
  resolveYunxiServerEnv,
  seedWorkspacePathsForEmbeddedServer,
  selectStickyOpenworkPortWorkspace,
} from "./runtime.mjs";
import {
  _resetMcpServersRegistryPath,
  setMcpServersRegistryPath,
} from "./mobilework/mcp-servers.mjs";

describe("resolveYunxiServerEnv", () => {
  const saved = Object.fromEntries(
    ["CMCC_BASE", "OIDC_BASE_URL", "YUNXI_BASE_URL", "YUNXI_API_PREFIX"].map((key) => [key, process.env[key]]),
  );

  afterEach(() => {
    for (const [key, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });

  it("derives YUNXI_BASE_URL from CMCC_BASE origin (same as login)", () => {
    delete process.env.CMCC_BASE;
    process.env.YUNXI_BASE_URL = "";
    const env = resolveYunxiServerEnv({ CMCC_BASE: "http://172.16.251.159:9070/with/path" });
    assert.equal(env.YUNXI_BASE_URL, "http://172.16.251.159:9070");
  });

  it("falls back to OIDC_BASE_URL origin when CMCC_BASE is missing", () => {
    delete process.env.CMCC_BASE;
    delete process.env.OIDC_BASE_URL;
    process.env.YUNXI_BASE_URL = "";
    const env = resolveYunxiServerEnv({ OIDC_BASE_URL: "https://idp.example.com/api/v1/userInfo/" });
    assert.equal(env.YUNXI_BASE_URL, "https://idp.example.com");
  });

  it("explicit YUNXI_BASE_URL wins over derivation", () => {
    process.env.YUNXI_BASE_URL = "http://rbacmgr-direct:8080";
    const env = resolveYunxiServerEnv({ CMCC_BASE: "http://172.16.251.159:9070" });
    assert.equal(env.YUNXI_BASE_URL, "http://rbacmgr-direct:8080");
  });

  it("returns empty string when no origin is derivable (no hardcoded fallback)", () => {
    delete process.env.CMCC_BASE;
    delete process.env.OIDC_BASE_URL;
    process.env.YUNXI_BASE_URL = "";
    const env = resolveYunxiServerEnv({});
    assert.equal(env.YUNXI_BASE_URL, "");
  });

  it("keeps YUNXI_API_PREFIX from env source", () => {
    delete process.env.YUNXI_API_PREFIX;
    const env = resolveYunxiServerEnv({ YUNXI_API_PREFIX: "/rbacmgr/api" });
    assert.equal(env.YUNXI_API_PREFIX, "/rbacmgr/api");
  });
});

describe("createEngineWorkspaceUnreachableError", () => {
  it("rewrites the Node verbatim mkdir degradation with the real workspace path", () => {
    const cause = Object.assign(
      new Error("ENOENT: no such file or directory, mkdir '\\\\?'"),
      { code: "ENOENT" },
    );
    const error = createEngineWorkspaceUnreachableError("E:\\work\\ws", cause);
    assert.match(error.message, /E:\\work\\ws/);
    assert.match(error.message, /ENOENT/);
    assert.equal(error.errorId, "engineWorkspaceUnreachable");
    assert.equal(error.errorCode, "MW109030901");
    assert.equal(error.causeCode, "ENOENT");
  });

  it("falls back to ENOENT causeCode when the cause carries no code", () => {
    const error = createEngineWorkspaceUnreachableError("/tmp/ws", new Error("boom"));
    assert.equal(error.causeCode, "ENOENT");
    assert.match(error.message, /boom/);
  });

  it("reclassifies wrapped ENOMEM and EACCES instead of hiding them as an unreachable directory", () => {
    for (const [code, errorId] of [["ENOMEM", "engineOutOfMemory"], ["EACCES", "enginePermissionDenied"]]) {
      const error = createEngineWorkspaceUnreachableError(
        "/tmp/ws",
        Object.assign(new Error(code), { code }),
      );
      tagMobileWorkRuntimeError(error);
      assert.equal(error.errorId, errorId);
      assert.equal(error.causeCode, code);
    }
  });
});

describe("opencodeFlockEntryIsStale", () => {
  const now = 1_000_000;

  it("is stale when the freshest mtime is older than the stale window", () => {
    assert.equal(
      opencodeFlockEntryIsStale({ heartbeat: now - 61_000, meta: now - 80_000, dir: now - 90_000 }, now),
      true,
    );
  });

  it("is not stale while the heartbeat is inside the stale window", () => {
    assert.equal(
      opencodeFlockEntryIsStale({ heartbeat: now - 20_000, meta: now - 80_000, dir: now - 90_000 }, now),
      false,
    );
  });

  it("falls back to meta/dir mtimes when the heartbeat file is missing", () => {
    assert.equal(opencodeFlockEntryIsStale({ heartbeat: null, meta: now - 61_000, dir: null }, now), true);
    assert.equal(opencodeFlockEntryIsStale({ heartbeat: null, meta: null, dir: now - 5_000 }, now), false);
  });

  it("treats an unreadable entry as not stale (never deletes what it cannot date)", () => {
    assert.equal(opencodeFlockEntryIsStale({ heartbeat: null, meta: null, dir: null }, now), false);
  });
});

describe("resolveReportingIdentityFromSession", () => {
  it("reads the injected stable session path instead of the process HOME", async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "mobilework-reporting-session-"));
    const sessionPath = path.join(root, "system-home", ".mobilework", "session.json");
    await mkdir(path.dirname(sessionPath), { recursive: true });
    await writeFile(sessionPath, JSON.stringify({
      account: { username: "alice", displayName: "Alice" },
      oidc: { claims: { phoneNumber: "13800000000" } },
    }), "utf8");
    const previousHome = process.env.HOME;
    process.env.HOME = path.join(root, "runtime-home");
    try {
      assert.deepEqual(await resolveReportingIdentityFromSession(sessionPath), {
        userId: "alice",
        userName: "Alice",
        phoneNumber: "13800000000",
      });
    } finally {
      if (previousHome === undefined) delete process.env.HOME;
      else process.env.HOME = previousHome;
      await rm(root, { recursive: true, force: true });
    }
  });
});

describe("seedWorkspacePathsForEmbeddedServer", () => {
  it("uses persisted server config instead of Electron workspace state once config exists", () => {
    assert.deepEqual(
      seedWorkspacePathsForEmbeddedServer(["/workspace/legacy"], true),
      [],
    );
  });

  it("seeds from Electron workspace state before server config exists", () => {
    assert.deepEqual(
      seedWorkspacePathsForEmbeddedServer(["/workspace/first"], false),
      ["/workspace/first"],
    );
  });
});

describe("selectStickyOpenworkPortWorkspace", () => {
  it("uses the requested workspace even when server config owns workspace loading", () => {
    assert.equal(
      selectStickyOpenworkPortWorkspace(["/workspace/current"], []),
      "/workspace/current",
    );
  });

  it("falls back to server workspace paths when no requested path is available", () => {
    assert.equal(
      selectStickyOpenworkPortWorkspace([], ["/workspace/from-server"]),
      "/workspace/from-server",
    );
  });
});

describe("commandMatchesPackagedSidecar", () => {
  it("matches packaged opencode sidecars with platform suffixes", () => {
    assert.equal(
      commandMatchesPackagedSidecar(
        "/Applications/OpenWork.app/Contents/Resources/sidecars/opencode-aarch64-apple-darwin serve --hostname 127.0.0.1 --port 49174 --cors *",
        ["/Applications/OpenWork.app/Contents/Resources/sidecars"],
      ),
      true,
    );
  });

  it("does not match unrelated opencode processes outside sidecar directories", () => {
    assert.equal(
      commandMatchesPackagedSidecar(
        "/usr/local/bin/opencode serve --hostname 127.0.0.1 --port 49174",
        ["/Applications/OpenWork.app/Contents/Resources/sidecars"],
      ),
      false,
    );
  });
});

describe("parsePosixProcessList", () => {
  it("parses `ps -Ao pid=,command=` rows into pid/command pairs", () => {
    const stdout = [
      "  501 /Applications/MobileWork.app/Contents/Resources/sidecars/opencode serve --port 49174",
      "  777 /bin/zsh",
      "",
    ].join("\n");
    assert.deepEqual(parsePosixProcessList(stdout), [
      {
        pid: 501,
        command: "/Applications/MobileWork.app/Contents/Resources/sidecars/opencode serve --port 49174",
      },
      { pid: 777, command: "/bin/zsh" },
    ]);
  });

  it("returns an empty list when ps produced nothing", () => {
    assert.deepEqual(parsePosixProcessList(undefined), []);
  });
});

describe("parseWindowsProcessList", () => {
  it("parses the ConvertTo-Json array form", () => {
    const stdout = JSON.stringify([
      { ProcessId: 4321, CommandLine: '"C:\\Programs\\mobilework\\resources\\sidecars\\opencode.exe" serve' },
      { ProcessId: 8, CommandLine: "C:\\Windows\\System32\\svchost.exe" },
    ]);
    assert.deepEqual(parseWindowsProcessList(stdout), [
      { pid: 4321, command: '"C:\\Programs\\mobilework\\resources\\sidecars\\opencode.exe" serve' },
      { pid: 8, command: "C:\\Windows\\System32\\svchost.exe" },
    ]);
  });

  it("parses the single-object form ConvertTo-Json emits for one match", () => {
    const stdout = JSON.stringify({ ProcessId: 4321, CommandLine: "opencode.exe serve" });
    assert.deepEqual(parseWindowsProcessList(stdout), [{ pid: 4321, command: "opencode.exe serve" }]);
  });

  it("drops rows without a command line and survives non-JSON output", () => {
    // System/Idle 这类进程 CommandLine 为 null;PowerShell 缺失时 stdout 是空/报错文本。
    const stdout = JSON.stringify([
      { ProcessId: 0, CommandLine: null },
      { ProcessId: 4, CommandLine: null },
    ]);
    assert.deepEqual(parseWindowsProcessList(stdout), []);
    assert.deepEqual(parseWindowsProcessList("'powershell' is not recognized"), []);
    assert.deepEqual(parseWindowsProcessList(undefined), []);
  });
});

describe("resolveOpenworkServerConfigPath", () => {
  it("respects explicit server config path", () => {
    assert.equal(
      resolveOpenworkServerConfigPath({ MOBILEWORK_SERVER_CONFIG: "/tmp/openwork/server.json" }),
      path.resolve("/tmp/openwork/server.json"),
    );
  });

  it("uses unified mobilework config dir", () => {
    assert.equal(
      resolveOpenworkServerConfigPath({ HOME: "/home/test" }),
      path.join("/home/test", ".mobilework", "config", "server.json"),
    );
  });

  it("isolates uat server.json under MOBILEWORK_DIR_NAME", () => {
    assert.equal(
      resolveOpenworkServerConfigPath({
        HOME: "/home/test",
        MOBILEWORK_DIR_NAME: ".mobilework-uat",
      }),
      path.join("/home/test", ".mobilework-uat", "config", "server.json"),
    );
  });
});

describe("prepareFallbackManagedOpencodeEnv", () => {
  it("keeps providers in a live config file and project config inline", async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "mobilework-runtime-provider-"));
    const projectDir = path.join(root, "workspace");
    const providersPath = path.join(root, "providers.jsonc");
    try {
      const env = await prepareFallbackManagedOpencodeEnv(projectDir, {
        env: {},
        globalProvidersPath: providersPath,
      });

      assert.equal(env.MOBILE_CODER_CONFIG, providersPath);
      assert.equal(JSON.parse(env.MOBILE_CODER_CONFIG_CONTENT).$schema, "https://opencode.ai/config.json");
      assert.deepEqual(JSON.parse(await readFile(providersPath, "utf8")), {
        $schema: "https://opencode.ai/config.json",
      });

      const updated = `${JSON.stringify({ provider: { local: { models: { model: {} } } } }, null, 2)}\n`;
      await writeFile(providersPath, updated, "utf8");
      const next = await prepareFallbackManagedOpencodeEnv(projectDir, {
        env: {},
        globalProvidersPath: providersPath,
      });
      assert.equal(next.MOBILE_CODER_CONFIG, providersPath);
      assert.equal(next.MOBILE_CODER_CONFIG_CONTENT.includes("provider"), false);
      assert.equal(await readFile(providersPath, "utf8"), updated);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("preserves explicit host config precedence", async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "mobilework-runtime-provider-override-"));
    const projectDir = path.join(root, "workspace");
    const providersPath = path.join(root, "providers.jsonc");
    const explicitPath = path.join(root, "host-opencode.jsonc");
    const configDir = path.join(root, "opencode-config");
    const skillsDir = path.join(root, "stable-home", ".mobilework", "skills");
    try {
      await writeFile(
        providersPath,
        `${JSON.stringify({ provider: { local: { models: { model: {} } } } })}\n`,
        "utf8",
      );
      const env = await prepareFallbackManagedOpencodeEnv(projectDir, {
        env: {
          MOBILE_CODER_CONFIG: explicitPath,
          MOBILE_CODER_CONFIG_DIR: configDir,
          MOBILEWORK_SKILLS_DIR: skillsDir,
        },
        globalProvidersPath: providersPath,
      });

      assert.equal(Object.hasOwn(env, "MOBILE_CODER_CONFIG"), false);
      assert.equal(JSON.parse(env.MOBILE_CODER_CONFIG_CONTENT).provider.local.models.model !== undefined, true);
      assert.equal(
        await readlink(path.join(configDir, "skills")),
        path.join(path.dirname(skillsDir), "skills-enabled"),
      );
      await assert.rejects(readFile(path.join(configDir, "plugins", "mobilework-legacy-skill-paths-v2.js")), { code: "ENOENT" });
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("新引擎配置不回读旧工作区内容，旧文件保留", async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "mobilework-runtime-legacy-content-"));
    const projectDir = path.join(root, "workspace");
    const hiddenConfig = path.join(projectDir, ".opencode", "opencode.jsonc");
    const providersPath = path.join(root, "providers.jsonc");
    const configDir = path.join(root, "opencode-config");
    const skillsDir = path.join(root, "stable-home", ".mobilework", "skills");
    try {
      await mkdir(path.dirname(hiddenConfig), { recursive: true });
      await writeFile(
        hiddenConfig,
        `{\n  "skills": { "paths": [${JSON.stringify(skillsDir)}] },\n  "mcp": {}\n}\n`,
        "utf8",
      );
      const original = await readFile(hiddenConfig, "utf8");
      const env = await prepareFallbackManagedOpencodeEnv(projectDir, {
        env: {
          HOME: path.join(root, "runtime-home"),
          MOBILE_CODER_CONFIG_DIR: configDir,
          MOBILEWORK_SKILLS_DIR: skillsDir,
        },
        globalProvidersPath: providersPath,
      });

      assert.equal(JSON.parse(env.MOBILE_CODER_CONFIG_CONTENT).skills, undefined);
      assert.equal(await readFile(hiddenConfig, "utf8"), original);
      await assert.rejects(readFile(path.join(configDir, "plugins", "mobilework-legacy-skill-paths-v2.js")), { code: "ENOENT" });
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  // 委派授权闸门（PRD §7）的 permission.task deny 基线写在全局
  // <opencodeConfigDir>/config.json；本函数把工作区 config 作为
  // MOBILE_CODER_CONFIG_CONTENT 注入，同键后写赢（§16 实测 D-c）。
  // §7.4 升级路径已实现：注入出口剥掉 catalog 内 expert-owned subagentId 的
  // task 键；工作区文件还会被引擎原生加载（CONTENT 剥离管不到该通道），
  // 检出 owned 键时 console.warn 可见化。homeDir 从 env.HOME 推导，测试注入 tmp HOME。
  const teamCatalog = (subagentIds, primaryAgentId = "bid-lead") => ({
    entries: {
      "personal:bid": {
        id: "personal:bid",
        kind: "personal",
        slug: "bid",
        primaryAgentId,
        subagentIds,
      },
    },
  });

  async function writeTeamPackage(home, subagentIds, primaryAgentId = "bid-lead") {
    const dir = path.join(home, ".mobilework", "experts", "personal", "bid");
    await mkdir(path.join(dir, ".opencode", "agents"), { recursive: true });
    await writeFile(
      path.join(dir, "expert.json"),
      JSON.stringify({
        slug: "bid",
        type: "team",
        name: "投标专家团",
        primary_agent: { id: primaryAgentId, title: "投标统筹" },
        subagents: subagentIds.map((id) => ({ id, title: id })),
      }, null, 2),
      "utf8",
    );
    for (const agentId of [primaryAgentId, ...subagentIds]) {
      await writeFile(path.join(dir, ".opencode", "agents", `${agentId}.md`), `${agentId}\n`, "utf8");
    }
    return dir;
  }

  async function prepareWithTaskGate(root, workspaceConfig, env = {}) {
    const projectDir = path.join(root, "workspace");
    await mkdir(path.join(projectDir, ".mobile-coder"), { recursive: true });
    await writeFile(path.join(projectDir, ".mobile-coder", "mobile-coder.jsonc"), workspaceConfig, "utf8");
    return prepareFallbackManagedOpencodeEnv(projectDir, {
      env: {
        HOME: path.join(root, "runtime-home"),
        MOBILE_CODER_CONFIG_DIR: path.join(root, "opencode-config"),
        MOBILEWORK_SKILLS_DIR: path.join(root, "skills"),
        ...env,
      },
      globalProvidersPath: path.join(root, "providers.jsonc"),
    });
  }

  function captureConsole() {
    const infos = [];
    const warnings = [];
    const originalInfo = console.info;
    const originalWarn = console.warn;
    console.info = (...args) => infos.push(args.join(" "));
    console.warn = (...args) => warnings.push(args.join(" "));
    return {
      infos,
      warnings,
      restore() {
        console.info = originalInfo;
        console.warn = originalWarn;
      },
    };
  }

  it("剥离 catalog 内 expert-owned 的 task 键；非 owned 键保留，并 warn 原生加载通道（§7.4 已实现）", async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "mobilework-runtime-task-gate-"));
    try {
      await writeExpertCatalog(teamCatalog(["bid-writer"]), { homeDir: path.join(root, "runtime-home") });
      const captured = captureConsole();
      let env;
      try {
        env = await prepareWithTaskGate(
          root,
          `{\n  "permission": { "task": { "bid-writer": "allow", "my-helper": "allow" } }\n}\n`,
        );
      } finally {
        captured.restore();
      }

      const content = JSON.parse(env.MOBILE_CODER_CONFIG_CONTENT);
      assert.equal(content.permission.task["bid-writer"], undefined, "expert-owned task 键必须被剥离");
      assert.equal(content.permission.task["my-helper"], "allow", "非 owned 的 task 键保留");
      assert.ok(
        captured.infos.some((line) => line.includes("[expert-task-gate]") && line.includes("bid-writer")),
        "剥离必须逐行 info 记录 agentId",
      );
      assert.ok(
        captured.warnings.some((line) => line.includes("[expert-task-gate]") && line.includes("原生加载")),
        "工作区文件含 owned 键时必须 warn 原生加载通道的冲突",
      );
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("同时剥离 expert-owned 的 subagent 与 task 键（MobileCoder 双名）", async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "mobilework-runtime-task-gate-"));
    try {
      await writeExpertCatalog(teamCatalog(["bid-writer"]), { homeDir: path.join(root, "runtime-home") });
      const env = await prepareWithTaskGate(
        root,
        `{\n  "permission": {\n    "subagent": { "bid-writer": "allow", "my-helper": "allow" },\n    "task": { "bid-writer": "allow" }\n  }\n}\n`,
      );

      const content = JSON.parse(env.MOBILE_CODER_CONFIG_CONTENT);
      assert.equal(content.permission.subagent["bid-writer"], undefined, "expert-owned subagent 键必须被剥离");
      assert.equal(content.permission.subagent["my-helper"], "allow", "非 owned 的 subagent 键保留");
      assert.equal(content.permission.task, undefined, "task 剥空后连键删除");
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("catalog 损坏但磁盘有包时 rebuild 兜底，仍能正常剥离", async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "mobilework-runtime-task-gate-"));
    const home = path.join(root, "runtime-home");
    try {
      await writeTeamPackage(home, ["bid-writer"]);
      await writeFile(path.join(home, ".mobilework", "experts", ".catalog-cache.json"), "{damaged", "utf8");
      const captured = captureConsole();
      let env;
      try {
        env = await prepareWithTaskGate(root, `{ "permission": { "task": { "bid-writer": "allow" } } }\n`);
      } finally {
        captured.restore();
      }

      const content = JSON.parse(env.MOBILE_CODER_CONFIG_CONTENT);
      assert.equal(content.permission, undefined, "task 剥空后 task/permission 连键删除");
      assert.ok(captured.infos.some((line) => line.includes("[expert-task-gate]") && line.includes("bid-writer")));
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("task 剥空但 permission 有其他键时只删 task", async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "mobilework-runtime-task-gate-"));
    try {
      await writeExpertCatalog(teamCatalog(["bid-writer"]), { homeDir: path.join(root, "runtime-home") });
      const env = await prepareWithTaskGate(
        root,
        `{ "permission": { "task": { "bid-writer": "allow" }, "bash": "allow" } }\n`,
      );

      const content = JSON.parse(env.MOBILE_CODER_CONFIG_CONTENT);
      assert.equal(content.permission.task, undefined);
      assert.equal(content.permission.bash, "allow");
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("catalog 缺失时 fail-open 全保留（无可剥集合）", async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "mobilework-runtime-task-gate-"));
    try {
      const captured = captureConsole();
      let env;
      try {
        env = await prepareWithTaskGate(root, `{ "permission": { "task": { "bid-writer": "allow" } } }\n`);
      } finally {
        captured.restore();
      }

      const content = JSON.parse(env.MOBILE_CODER_CONFIG_CONTENT);
      assert.equal(content.permission.task["bid-writer"], "allow");
      assert.equal(captured.infos.some((line) => line.includes("[expert-task-gate]")), false);
      assert.equal(captured.warnings.some((line) => line.includes("[expert-task-gate]")), false);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("catalog 读取/重建抛错时不剥 + warn，不阻断启动（fail-open）", async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "mobilework-runtime-task-gate-"));
    const home = path.join(root, "runtime-home");
    try {
      // 让一个 source kind 成为文件：scan readdir 在各平台都抛 ENOTDIR，走 catch 分支。
      await mkdir(path.join(home, ".mobilework", "experts"), { recursive: true });
      await writeFile(path.join(home, ".mobilework", "experts", "personal"), "not-a-directory", "utf8");
      const captured = captureConsole();
      let env;
      try {
        env = await prepareWithTaskGate(root, `{ "permission": { "task": { "bid-writer": "allow" } } }\n`);
      } finally {
        captured.restore();
      }

      const content = JSON.parse(env.MOBILE_CODER_CONFIG_CONTENT);
      assert.equal(content.permission.task["bid-writer"], "allow", "异常时 fail-open，不剥任何键");
      assert.ok(
        captured.warnings.some((line) => line.includes("[expert-task-gate]") && line.includes("fail-open")),
        "异常必须 warn 且不静默",
      );
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("primary agentId 的 task 键保留（闸门只管 subagent）", async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "mobilework-runtime-task-gate-"));
    try {
      await writeExpertCatalog(teamCatalog(["bid-writer"], "bid-lead"), {
        homeDir: path.join(root, "runtime-home"),
      });
      const env = await prepareWithTaskGate(
        root,
        `{ "permission": { "task": { "bid-lead": "allow", "bid-writer": "allow" } } }\n`,
      );

      const content = JSON.parse(env.MOBILE_CODER_CONFIG_CONTENT);
      assert.equal(content.permission.task["bid-lead"], "allow", "primary 无闸门语义，保留");
      assert.equal(content.permission.task["bid-writer"], undefined);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("host 显式 MOBILE_CODER_CONFIG_CONTENT 分支透传不剥（既有哲学不变）", async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "mobilework-runtime-task-gate-"));
    try {
      await writeExpertCatalog(teamCatalog(["bid-writer"]), { homeDir: path.join(root, "runtime-home") });
      const explicit = JSON.stringify({ permission: { task: { "bid-writer": "allow" } } });
      const captured = captureConsole();
      let env;
      try {
        env = await prepareWithTaskGate(root, "{}\n", { MOBILE_CODER_CONFIG_CONTENT: explicit });
      } finally {
        captured.restore();
      }

      assert.equal(
        Object.hasOwn(env, "MOBILE_CODER_CONFIG_CONTENT"),
        false,
        "显式 CONTENT 由 host 原样持有，fallback 不重建也不剥",
      );
      assert.equal(captured.infos.some((line) => line.includes("[expert-task-gate]")), false);
      assert.equal(captured.warnings.some((line) => line.includes("[expert-task-gate]")), false);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});

describe("createRuntimeManager", () => {
  it("prepares the managed dev HOME before system skills resolve their install path", async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "mobilework-runtime-dev-home-"));
    const userDataDir = path.join(root, "user-data");
    const envKeys = [
      "HOME",
      "USERPROFILE",
      "XDG_CONFIG_HOME",
      "XDG_DATA_HOME",
      "XDG_CACHE_HOME",
      "XDG_STATE_HOME",
      "MOBILE_CODER_CONFIG_DIR",
      "MOBILE_CODER_TEST_HOME",
      "MOBILE_CODER_DISABLE_PROJECT_CONFIG",
      "OPENCODE_EXPERIMENTAL_OUTPUT_TOKEN_MAX",
      "MOBILE_CODER_EXPERIMENTAL_OUTPUT_TOKEN_MAX",
      "MOBILEWORK_DOMAIN_NAME",
      "MOBILEWORK_UPDATE_DOWNLOAD_HOSTS",
      "MOBILEWORK_DEV_MODE",
      "MOBILEWORK_EXPERT_MANAGER_HOST",
      "MOBILEWORK_EXPERTS_DIR",
      "MOBILEWORK_VENUSGUARD_DIR",
      "MOBILEWORK_MY_EXPERTS_DIR",
      "MOBILEWORK_SKILLS_DIR",
      "MOBILEWORK_DIR_NAME",
      "MOBILEWORK_SERVER_CONFIG",
      "MOBILEWORK_ENV_STORE",
      "MOBILEWORK_SESSION_PATH",
      "MOBILEWORK_CURRENT_ACCOUNT_PATH",
      "MOBILEWORK_REPORT_TOKEN_PATH",
      "MOBILEWORK_GLOBAL_SKILLS_DISCOVERY_ERROR",
      "MOBILEWORK_OPENCODE_PLUGIN_SEED_DIR",
      "MOBILEWORK_CALL_ASSISTANT_PID_AES_KEY_HEX",
      "MOBILEWORK_SEARCH_API_KEY",
      "JWT",
      "MKT_RCMD_TOKEN",
    ];
    const originalEnv = Object.fromEntries(envKeys.map((key) => [key, process.env[key]]));
    process.env.HOME = path.join(root, "launch-shell-home");
    process.env.MOBILE_CODER_DISABLE_PROJECT_CONFIG = "1";
    process.env.MOBILEWORK_DEV_MODE = "1";
    delete process.env.MOBILEWORK_OPENCODE_PLUGIN_SEED_DIR;
    delete process.env.MOBILE_CODER_EXPERIMENTAL_OUTPUT_TOKEN_MAX;
    delete process.env.OPENCODE_EXPERIMENTAL_OUTPUT_TOKEN_MAX;
    delete process.env.MOBILEWORK_DOMAIN_NAME;
    delete process.env.MOBILEWORK_UPDATE_DOWNLOAD_HOSTS;

    try {
      const desktopRoot = path.join(root, "desktop");
      const pluginSeedDir = path.join(desktopRoot, "resources", "opencode-plugin-seed");
      await mkdir(path.join(pluginSeedDir, "node_modules", "@opencode-ai", "plugin"), {
        recursive: true,
      });
      await writeFile(
        path.join(pluginSeedDir, "node_modules", "@opencode-ai", "plugin", "package.json"),
        "{}\n",
        "utf8",
      );
      // npm 会在 node_modules/.bin 下留**相对**符号链接;预置必须把它们复制成实体
      // 文件（见下方断言），而不是重建成指向 App 安装目录的绝对链接。
      await mkdir(path.join(pluginSeedDir, "node_modules", ".bin"), { recursive: true });
      await symlink(
        path.join("..", "@opencode-ai", "plugin", "package.json"),
        path.join(pluginSeedDir, "node_modules", ".bin", "plugin-manifest"),
      );
      await writeFile(path.join(pluginSeedDir, "package.json"), "{}\n", "utf8");
      await writeFile(path.join(pluginSeedDir, "package-lock.json"), "{}\n", "utf8");
      await cp(
        new URL("../resources/plugins", import.meta.url),
        path.join(desktopRoot, "resources", "plugins"),
        { recursive: true },
      );
      const runtime = createRuntimeManager({
        app: {
          getPath(name) {
            if (name === "home") return path.join(root, "os-home");
            if (name === "userData") return userDataDir;
            if (name === "exe") return path.join(root, "MobileWork");
            throw new Error(`Unexpected app path: ${name}`);
          },
        },
        desktopRoot,
      });
      const managedHome = path.join(userDataDir, "mobilework-dev-data", "home");

      const env = await runtime.prepareRuntimePaths();

      assert.equal(Reflect.get(env, "HOME"), managedHome);
      assert.equal(Reflect.get(env, "USERPROFILE"), managedHome);
      // 宿主引擎配置目录固定在数据根 skills-activated 下（不再用 xdg/config/opencode 命名），
      // 否则插件依赖 seed 落错目录、引擎侧重复联网安装。
      assert.equal(env.MOBILE_CODER_CONFIG_DIR, path.join(userDataDir, "mobilework-dev-data", "skills-activated"));
      assert.equal(process.env.HOME, managedHome);
      assert.equal(process.env.USERPROFILE, managedHome);
      assert.equal(env.MOBILEWORK_EXPERT_MANAGER_HOST, "mobilework");
      // personal 与 catalog/全局池同根，统一跟随运行时 home：dev 下指向虚拟 home。
      assert.equal(env.MOBILEWORK_MY_EXPERTS_DIR, path.join(managedHome, "cmcc/.mobilework_dev", "experts", "personal"));
      assert.equal(process.env.MOBILEWORK_MY_EXPERTS_DIR, env.MOBILEWORK_MY_EXPERTS_DIR);
      // 上报映射 expert-meta.json 落在统一存储根下：dev 必须跟虚拟 home 走，且
      // 主进程/子进程读到同一个值——不能依赖各自 os.homedir()（主进程的 HOME 要
      // 到 prepareRuntimePaths 才改写，早于它的解析会落到真实 home）。
      assert.equal(env.MOBILEWORK_EXPERTS_DIR, path.join(managedHome, "cmcc/.mobilework_dev", "experts"));
      assert.equal(process.env.MOBILEWORK_EXPERTS_DIR, env.MOBILEWORK_EXPERTS_DIR);
      assert.equal(
        env.MOBILEWORK_VENUSGUARD_DIR,
        path.join(managedHome, "cmcc/.mobilework_dev", "venusguard"),
      );
      assert.equal(process.env.MOBILEWORK_VENUSGUARD_DIR, env.MOBILEWORK_VENUSGUARD_DIR);
      // 期望版本从同一份 venusguard.manifest.json 读取（上方已拷进 desktopRoot），
      // 预设升版时本断言不必跟着改；硬编码 1.0.3 曾在 10-09 升 1.0.5 时过期。
      const expectedVenusguardVersion = JSON.parse(
        await readFile(path.join(desktopRoot, "resources", "plugins", "venusguard.manifest.json"), "utf8"),
      ).version;
      assert.equal(
        JSON.parse(
          await readFile(path.join(env.MOBILEWORK_VENUSGUARD_DIR, "package.json"), "utf8"),
        ).version,
        expectedVenusguardVersion,
      );
      assert.equal(
        mobileworkExpertMetaPath(),
        path.join(managedHome, "cmcc/.mobilework_dev", "experts", "expert-meta.json"),
      );
      assert.equal(env.MOBILEWORK_SKILLS_DIR, path.join(root, "os-home", "cmcc/.mobilework_dev", "skills"));
      assert.equal(process.env.MOBILEWORK_SKILLS_DIR, env.MOBILEWORK_SKILLS_DIR);
      // 引擎全局技能发现指向 skills-enabled overlay（安装池的启用子集）,
      // 不是安装池本身 —— 与 prepareFallbackManagedOpencodeEnv 用例同口径。
      assert.equal(
        path.resolve(await readlink(path.join(env.MOBILE_CODER_CONFIG_DIR, "skills"))),
        path.join(path.dirname(env.MOBILEWORK_SKILLS_DIR), "skills-enabled"),
      );
      assert.equal(process.env.MOBILE_CODER_DISABLE_PROJECT_CONFIG, undefined);
      assert.equal(mobileworkSkillsDir(), path.join(root, "os-home", "cmcc/.mobilework_dev", "skills"));
      assert.equal((await stat(managedHome)).isDirectory(), true);
      await assert.rejects(stat(path.join(managedHome, ".opencode")), { code: "ENOENT" });
      assert.equal((await stat(path.join(env.MOBILE_CODER_CONFIG_DIR, ".npmrc"))).isFile(), true);
      // dev 虚拟 home 补建标准 shell 子目录：Windows 已知文件夹与系统文件对话框
      // 按 `%USERPROFILE%\<名>` 展开，缺失时「选择本地文件夹创建」等对话框报
      // 「位置不可用」（fix-record 2026-10-17-windows-dev-home-folder-dialog）。
      for (const name of ["Desktop", "Documents", "Downloads"]) {
        assert.equal((await stat(path.join(managedHome, name))).isDirectory(), true, name);
      }
      process.env.JWT = "ambient-process-jwt";
      process.env.MKT_RCMD_TOKEN = "ambient-process-token";
      process.env.MOBILEWORK_CALL_ASSISTANT_PID_AES_KEY_HEX = "ambient-process-key";
      process.env.MOBILEWORK_SEARCH_API_KEY = "cloud-search-secret";
      await mkdir(path.dirname(process.env.MOBILEWORK_ENV_STORE), { recursive: true });
      await writeFile(
        process.env.MOBILEWORK_ENV_STORE,
        JSON.stringify({
          schemaVersion: 1,
          updatedAt: Date.now(),
          variables: [
            { key: "CALL_ASSISTANT_API_KEY", value: "ambient-file-key" },
            { key: "UNRELATED_USER_ENV", value: "kept" },
            { key: "MOBILEWORK_DOMAIN_NAME", value: "https://untrusted.example.test" },
            { key: "MOBILEWORK_UPDATE_DOWNLOAD_HOSTS", value: "untrusted.example.test" },
            { key: "MOBILE_CODER_EXPERIMENTAL_OUTPUT_TOKEN_MAX", value: "1" },
          ],
        }),
        "utf8",
      );
      const childEnv = await runtime.buildChildEnv({
        mObIlEwOrK_sTaFf_UiD: "ambient-extra-retired-alias",
        mobilework_search_api_key: "extra-search-secret",
      });
      assert.equal(childEnv.CMIT_WEBVIEW_PORT, "19224");
      assert.equal(childEnv.UNRELATED_USER_ENV, "kept");
      assert.notEqual(childEnv.MOBILEWORK_DOMAIN_NAME, "https://untrusted.example.test");
      assert.notEqual(childEnv.MOBILEWORK_UPDATE_DOWNLOAD_HOSTS, "untrusted.example.test");
      assert.deepEqual(
        Object.keys(childEnv).filter((key) => [
          "JWT",
          "MKT_RCMD_TOKEN",
          "CALL_ASSISTANT_API_KEY",
          "MOBILEWORK_CALL_ASSISTANT_PID_AES_KEY_HEX",
          "MOBILEWORK_STAFF_UID",
          "MOBILEWORK_SEARCH_API_KEY",
        ].includes(key.toUpperCase())),
        [],
      );
      assert.equal(process.env.MOBILEWORK_SEARCH_API_KEY, "cloud-search-secret");
      assert.equal(
        childEnv.MAF_MODEL_POLICY_PATH,
        path.join(root, "os-home", "cmcc/.mobilework_dev", "signed-out", "models.json"),
      );
      assert.equal(childEnv.MOBILEWORK_EXPERT_MANAGER_HOST, "mobilework");
      assert.equal(
        childEnv.MOBILEWORK_EXPERTS_DIR,
        path.join(managedHome, "cmcc/.mobilework_dev", "experts"),
      );
      assert.equal(
        childEnv.MOBILEWORK_MY_EXPERTS_DIR,
        path.join(managedHome, "cmcc/.mobilework_dev", "experts", "personal"),
      );
      assert.equal(
        childEnv.MOBILEWORK_SKILLS_DIR,
        path.join(root, "os-home", "cmcc/.mobilework_dev", "skills"),
      );
      assert.equal(Object.hasOwn(childEnv, "MOBILE_CODER_DISABLE_PROJECT_CONFIG"), false);
      // 引擎把每次请求的输出上限按「模型 limit.output 与运行时上限取小」截断,运行时
      // 上限缺省 32000 —— 不注入该 env 时,云端/自定义模型配置的更大输出上限不生效。
      // 注入值高于已知任何模型输出上限,仅作防误配兜底;用户显式设置时不覆盖。
      assert.equal(childEnv.MOBILE_CODER_EXPERIMENTAL_OUTPUT_TOKEN_MAX, "524288");
      assert.equal(childEnv.OPENCODE_EXPERIMENTAL_OUTPUT_TOKEN_MAX, undefined);
      // 交给当前 SDK 的真实消费方，防止只验证宿主写了一个引擎不认识的变量名。
      const transformUrl = new URL("../../../vendor/mobile-coder-runtime/node_modules/@mobile-coder/engine/src/provider/transform.ts", import.meta.url).href;
      function engineOutputLimit(env) {
        const result = spawnSync(process.env.MOBILEWORK_BUN_BIN || "bun", ["--eval",
          `const { ProviderTransform } = await import(${JSON.stringify(transformUrl)}); console.log(ProviderTransform.maxOutputTokens({ limit: { output: 65536 } }));`,
        ], { env, encoding: "utf8", timeout: 10000, windowsHide: true });
        assert.equal(result.status, 0, result.error?.message || result.stderr);
        return Number(result.stdout.trim());
      }
      assert.equal(engineOutputLimit(childEnv), 65536);
      process.env.MOBILE_CODER_EXPERIMENTAL_OUTPUT_TOKEN_MAX = "4096";
      const overriddenEnv = await runtime.buildChildEnv();
      assert.equal(
        overriddenEnv.MOBILE_CODER_EXPERIMENTAL_OUTPUT_TOKEN_MAX,
        "4096",
      );
      assert.equal(engineOutputLimit(overriddenEnv), 4096);
      assert.equal(childEnv.MOBILEWORK_OPENCODE_PLUGIN_SEED_DIR, pluginSeedDir);
      assert.equal(
        await readFile(
          path.join(
            childEnv.MOBILE_CODER_CONFIG_DIR,
            "node_modules",
            "@opencode-ai",
            "plugin",
            "package.json",
          ),
          "utf8",
        ),
        "{}\n",
      );
      // 回归:预置以前用 `cp(..., { recursive: true })`,Node 会把 seed 里的相对
      // 链接解析成**绝对**路径重建,于是全局池里的 .bin/* 指回 App 安装目录(App
      // 一移动/卸载就悬空);FAT32/exFAT 上更是建不出链接、留下半个 node_modules
      // 被复播种守卫永久跳过。现在走 @openwork/mobilework-paths/opencode-seed
      // 的 dereference,落盘必须是实体文件。
      const seededBin = path.join(
        childEnv.MOBILE_CODER_CONFIG_DIR,
        "node_modules",
        ".bin",
        "plugin-manifest",
      );
      assert.equal((await lstat(seededBin)).isSymbolicLink(), false);
      assert.equal(await readFile(seededBin, "utf8"), "{}\n");
      // tmp 目录不留残骸（rename 已经把它挪走）。
      assert.deepEqual(
        (await readdir(path.join(childEnv.MOBILE_CODER_CONFIG_DIR))).filter((entry) =>
          entry.startsWith(".node_modules."),
        ),
        [],
      );
    } finally {
      for (const key of envKeys) {
        const value = originalEnv[key];
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
      await rm(root, { recursive: true, force: true });
    }
  });

  it("keeps startup recoverable and returns a visible diagnostic when every global slot is unavailable", async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "mobilework-runtime-global-conflict-"));
    const userDataDir = path.join(root, "user-data");
    const configDir = path.join(userDataDir, "mobilework-dev-data", "skills-activated");
    const originalDevMode = process.env.MOBILEWORK_DEV_MODE;
    const originalDiagnostic = process.env.MOBILEWORK_GLOBAL_SKILLS_DISCOVERY_ERROR;
    process.env.MOBILEWORK_DEV_MODE = "1";
    try {
      await mkdir(configDir, { recursive: true });
      await writeFile(path.join(configDir, "skills"), "user file\n", "utf8");
      await writeFile(path.join(configDir, "skill"), "user file\n", "utf8");
      const runtime = createRuntimeManager({
        app: {
          getPath(name) {
            if (name === "home") return path.join(root, "system-home");
            if (name === "userData") return userDataDir;
            if (name === "exe") return path.join(root, "MobileWork");
            throw new Error(`Unexpected app path: ${name}`);
          },
        },
        desktopRoot: path.join(root, "desktop"),
      });
      const env = await runtime.prepareRuntimePaths();
      assert.match(
        env.MOBILEWORK_GLOBAL_SKILLS_DISCOVERY_ERROR,
        /No safe OpenCode global skills slot/,
      );
      assert.equal(
        process.env.MOBILEWORK_GLOBAL_SKILLS_DISCOVERY_ERROR,
        env.MOBILEWORK_GLOBAL_SKILLS_DISCOVERY_ERROR,
      );
      assert.equal(await readFile(path.join(configDir, "skills"), "utf8"), "user file\n");
      assert.equal(await readFile(path.join(configDir, "skill"), "utf8"), "user file\n");
    } finally {
      if (originalDevMode === undefined) delete process.env.MOBILEWORK_DEV_MODE;
      else process.env.MOBILEWORK_DEV_MODE = originalDevMode;
      if (originalDiagnostic === undefined) {
        delete process.env.MOBILEWORK_GLOBAL_SKILLS_DISCOVERY_ERROR;
      } else {
        process.env.MOBILEWORK_GLOBAL_SKILLS_DISCOVERY_ERROR = originalDiagnostic;
      }
      await rm(root, { recursive: true, force: true });
    }
  });

  it("正式安装只预置实际配置目录，不创建 HOME 旧目录", async () => {
    const homeDir = await mkdtemp(path.join(os.tmpdir(), "mobilework-runtime-home-opencode-"));
    const originalHome = process.env.HOME;
    const originalDevMode = process.env.MOBILEWORK_DEV_MODE;
    process.env.HOME = homeDir;
    delete process.env.MOBILEWORK_DEV_MODE;

    // 伪造打包进 resources 的预置依赖树（真实产物由 prepare-opencode-plugin-seed.mjs 生成）。
    const seedDir = path.join(homeDir, "desktop", "resources", "opencode-plugin-seed");
    await mkdir(path.join(seedDir, "node_modules", "@opencode-ai", "plugin"), { recursive: true });
    await writeFile(path.join(seedDir, "node_modules", "@opencode-ai", "plugin", "package.json"), '{"name":"@opencode-ai/plugin","version":"1.16.2"}', "utf8");
    await writeFile(path.join(seedDir, "package.json"), '{"name":"mobilework-opencode-plugin-seed","private":true,"dependencies":{"@opencode-ai/plugin":"1.16.2"}}', "utf8");
    await writeFile(path.join(seedDir, "package-lock.json"), '{"lockfileVersion":3,"packages":{"":{"name":"mobilework-opencode-plugin-seed","dependencies":{"@opencode-ai/plugin":"1.16.2"}}}}', "utf8");

    try {
      const runtime = createRuntimeManager({
        app: {
          getPath(name) {
            if (name === "home") return homeDir;
            if (name === "userData") return path.join(homeDir, "user-data");
            if (name === "exe") return path.join(homeDir, "MobileWork");
            throw new Error(`Unexpected app path: ${name}`);
          },
        },
        desktopRoot: path.join(homeDir, "desktop"),
      });

      const env = await runtime.buildChildEnv();

      await assert.rejects(stat(path.join(homeDir, ".opencode")), { code: "ENOENT" });
      assert.match(await readFile(path.join(env.MOBILE_CODER_CONFIG_DIR, "package-lock.json"), "utf8"), /@opencode-ai\/plugin/);
      assert.equal((await readFile(path.join(env.MOBILE_CODER_CONFIG_DIR, ".npmrc"), "utf8")).trim(), "registry=https://registry.npmmirror.com");
    } finally {
      if (originalHome === undefined) delete process.env.HOME;
      else process.env.HOME = originalHome;
      if (originalDevMode === undefined) delete process.env.MOBILEWORK_DEV_MODE;
      else process.env.MOBILEWORK_DEV_MODE = originalDevMode;
      await rm(homeDir, { recursive: true, force: true });
    }
  });

  it("creates production XDG directories idempotently", async () => {
    const homeDir = await mkdtemp(path.join(os.tmpdir(), "mobilework-runtime-home-"));
    const originalHome = process.env.HOME;
    const originalDevMode = process.env.MOBILEWORK_DEV_MODE;
    const originalSkillsDir = process.env.MOBILEWORK_SKILLS_DIR;
    process.env.HOME = homeDir;
    delete process.env.MOBILEWORK_DEV_MODE;

    try {
      const runtime = createRuntimeManager({
        app: {
          getPath(name) {
            if (name === "home") return homeDir;
            if (name === "userData") return path.join(homeDir, "user-data");
            if (name === "exe") return path.join(homeDir, "MobileWork");
            throw new Error(`Unexpected app path: ${name}`);
          },
        },
        desktopRoot: path.join(homeDir, "desktop"),
      });
      const xdgRoot = path.join(homeDir, "cmcc/.mobilework", "xdg");
      const paths = {
        xdgConfigHome: path.join(xdgRoot, "config"),
        xdgDataHome: path.join(xdgRoot, "data"),
        xdgCacheHome: path.join(xdgRoot, "cache"),
        xdgStateHome: path.join(xdgRoot, "state"),
        opencodeConfigDir: path.join(homeDir, "cmcc/.mobilework", "skills-activated"),
      };
      const engineDataDir = path.join(paths.xdgDataHome, "opencode");

      const env = await runtime.buildChildEnv({
        MOBILEWORK_SEARCH_API_KEY: "cloud-search-secret",
        mobilework_search_config_path: "private-search-settings",
        MAF_ENABLED: "1", MAF_URL: "http://stale.test", MAF_API_KEY: "stale", maf_app_id: "stale",
      });
      assert.equal(env.MOBILEWORK_SEARCH_API_KEY, undefined);
      assert.equal(env.mobilework_search_config_path, undefined);
      for (const key of ["MAF_ENABLED", "MAF_URL", "MAF_API_KEY", "maf_app_id"]) assert.equal(env[key], undefined);

      assert.equal(env.MOBILEWORK_SKILLS_DIR, path.join(homeDir, "cmcc/.mobilework", "skills"));
      assert.equal(env.MAF_MODEL_POLICY_PATH, path.join(homeDir, "cmcc/.mobilework", "signed-out", "models.json"));
      assert.deepEqual(
        {
          xdgConfigHome: env.XDG_CONFIG_HOME,
          xdgDataHome: env.XDG_DATA_HOME,
          xdgCacheHome: env.XDG_CACHE_HOME,
          xdgStateHome: env.XDG_STATE_HOME,
          opencodeConfigDir: env.MOBILE_CODER_CONFIG_DIR,
        },
        paths,
      );
      assert.equal(env.MOBILE_CODER_CONFIG_DIR, paths.opencodeConfigDir);
      // 引擎全局技能发现指向 skills-enabled overlay（安装池的启用子集）,
      // 不是安装池本身 —— 与 prepareFallbackManagedOpencodeEnv 用例同口径。
      assert.equal(
        path.resolve(await readlink(path.join(env.MOBILE_CODER_CONFIG_DIR, "skills"))),
        path.join(path.dirname(env.MOBILEWORK_SKILLS_DIR), "skills-enabled"),
      );
      assert.equal(env.PYTHONPYCACHEPREFIX, path.join(homeDir, "user-data", "python-cache"));

      for (const [name, dir] of Object.entries(paths)) {
        let directoryStat = null;
        try {
          directoryStat = await stat(dir);
        } catch {
          // The assertion below reports a focused regression failure.
        }
        assert.equal(directoryStat?.isDirectory(), true, `${name} should exist and be a directory`);
      }

      await assert.rejects(stat(path.join(homeDir, ".opencode")), { code: "ENOENT" });
      await assert.rejects(stat(engineDataDir), { code: "ENOENT" });

      const sentinelPath = path.join(paths.opencodeConfigDir, "sentinel");
      await writeFile(sentinelPath, "preserve-me", "utf8");

      await runtime.buildChildEnv();

      assert.equal(await readFile(sentinelPath, "utf8"), "preserve-me");
    } finally {
      if (originalHome === undefined) delete process.env.HOME;
      else process.env.HOME = originalHome;
      if (originalDevMode === undefined) delete process.env.MOBILEWORK_DEV_MODE;
      else process.env.MOBILEWORK_DEV_MODE = originalDevMode;
      if (originalSkillsDir === undefined) delete process.env.MOBILEWORK_SKILLS_DIR;
      else process.env.MOBILEWORK_SKILLS_DIR = originalSkillsDir;
      await rm(homeDir, { recursive: true, force: true });
    }
  });

  it("isolates packaged uat host paths under cmcc/.mobilework_uat", async () => {
    const homeDir = await mkdtemp(path.join(os.tmpdir(), "mobilework-runtime-uat-"));
    const envKeys = [
      "HOME",
      "MOBILEWORK_DEV_MODE",
      "MOBILEWORK_DIR_NAME",
      "MOBILEWORK_HOST_ROOT",
      "MOBILEWORK_SERVER_CONFIG",
      "MOBILEWORK_ENV_STORE",
      "MOBILEWORK_EXPERTS_DIR",
      "MOBILEWORK_SKILLS_DIR",
      "MOBILEWORK_SESSION_PATH",
    ];
    const originalEnv = Object.fromEntries(envKeys.map((key) => [key, process.env[key]]));
    process.env.HOME = homeDir;
    delete process.env.MOBILEWORK_DEV_MODE;
    try {
      const desktopPaths = createDesktopPathContext({
        systemHomeDir: homeDir,
        userDataDir: path.join(homeDir, "cmcc/.mobilework_uat", "electron"),
        dev: false,
        dataDirName: "cmcc/.mobilework_uat",
        defaultWorkspaceName: "cmcc/MobileWork_uat",
      });
      const runtime = createRuntimeManager({
        app: {
          getPath(name) {
            if (name === "home") return homeDir;
            if (name === "userData") return desktopPaths.userDataDir;
            if (name === "exe") return path.join(homeDir, "MobileWork-UAT");
            throw new Error(`Unexpected app path: ${name}`);
          },
        },
        desktopRoot: path.join(homeDir, "desktop"),
        desktopPaths,
      });
      const env = await runtime.prepareRuntimePaths();
      const uatRoot = path.join(homeDir, "cmcc/.mobilework_uat");
      assert.equal(env.MOBILEWORK_DIR_NAME, "cmcc/.mobilework_uat");
      assert.equal(env.MOBILEWORK_HOST_ROOT, uatRoot);
      assert.equal(env.MOBILEWORK_SERVER_CONFIG, path.join(uatRoot, "config", "server.json"));
      assert.equal(env.MOBILEWORK_EXPERTS_DIR, path.join(uatRoot, "experts"));
      assert.equal(env.MOBILEWORK_SKILLS_DIR, path.join(uatRoot, "skills"));
      assert.equal(
        resolveOpenworkServerConfigPath(process.env),
        path.join(uatRoot, "config", "server.json"),
      );
      assert.match(env.MOBILEWORK_SERVER_CONFIG, /cmcc[\\/]\.mobilework_uat/);
      assert.equal(env.MOBILEWORK_SERVER_CONFIG.includes(`${path.sep}.mobilework${path.sep}`), false);
    } finally {
      for (const key of envKeys) {
        const value = originalEnv[key];
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
      await rm(homeDir, { recursive: true, force: true });
    }
  });

  it("selects the Windows junction link type", () => {
    assert.equal(globalSkillsLinkType("win32"), "junction");
    assert.equal(globalSkillsLinkType("darwin"), "dir");
    assert.equal(globalSkillsLinkType("linux"), "dir");
  });

  it("prepareFreshRuntime 没有遗留 runtime 可关闭时不空等 300ms 宽限", async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "mobilework-runtime-cleanup-"));
    const previousDataDir = process.env.MOBILEWORK_DATA_DIR;
    delete process.env.MOBILEWORK_DATA_DIR;
    const runtime = createRuntimeManager({
      app: {
        getPath(name) {
          if (name === "home") return path.join(root, "os-home");
          if (name === "userData") return path.join(root, "user-data");
          if (name === "exe") return path.join(root, "MobileWork");
          throw new Error(`Unexpected app path: ${name}`);
        },
      },
      desktopRoot: path.join(root, "desktop"),
    });
    const delays = [];
    const originalSetTimeout = globalThis.setTimeout;
    // 测试桩只覆盖计时行为；Node 的 setTimeout 类型还带 __promisify__，这里显式声明目标类型。
    globalThis.setTimeout = /** @type {typeof setTimeout} */ ((callback, ms, ...args) => {
      delays.push(ms);
      return originalSetTimeout(callback, ms, ...args);
    });
    try {
      await runtime.prepareFreshRuntime();
    } finally {
      globalThis.setTimeout = originalSetTimeout;
      if (previousDataDir === undefined) delete process.env.MOBILEWORK_DATA_DIR;
      else process.env.MOBILEWORK_DATA_DIR = previousDataDir;
      await rm(root, { recursive: true, force: true });
    }
    // 回归点：requestOrchestratorShutdown 返回 false 时不应再排 300ms 的等待。
    assert.equal(delays.filter((ms) => ms === 300).length, 0);
  });
});

describe("prepareFallbackManagedOpencodeEnv global mcp registry", () => {
  it("keeps registry MCPs out of inline CONTENT (snapshot hazard) — they live in projected workspace jsonc", async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "mobilework-runtime-mcp-registry-"));
    const projectDir = path.join(root, "workspace");
    const providersPath = path.join(root, "providers.jsonc");
    const registryPath = path.join(root, "mcp-servers.json");
    try {
      await writeFile(registryPath, JSON.stringify({
        _schema: 1,
        servers: {
          notion: { server: { type: "remote", url: "https://mcp.example/x", enabled: true } },
        },
      }), "utf8");
      setMcpServersRegistryPath(registryPath);

      // 防回归:MOBILE_CODER_CONFIG_CONTENT 是 spawn 快照,/instance/dispose 不会重算,
      // 注册表条目绝不能进 CONTENT(否则运行中连接的工具 reload 也看不到,直到
      // 重启)。生效通道是 mcp-servers.mjs 投影到工作区 jsonc(活文件)。
      const env = await prepareFallbackManagedOpencodeEnv(projectDir, {
        env: {},
        globalProvidersPath: providersPath,
      });
      const content = JSON.parse(env.MOBILE_CODER_CONFIG_CONTENT);
      assert.equal(content.mcp, undefined, "注册表 MCP 不得进入 inline CONTENT");
    } finally {
      _resetMcpServersRegistryPath();
      await rm(root, { recursive: true, force: true });
    }
  });
});

describe("createModulePrefetcher", () => {
  it("并发与后续调用复用同一次 import", async () => {
    let calls = 0;
    const prefetch = createModulePrefetcher(async () => {
      calls += 1;
      return { ok: true };
    });

    const [first, second] = await Promise.all([prefetch(), prefetch()]);
    assert.deepEqual(first, { ok: true });
    assert.equal(second, first);
    assert.equal(await prefetch(), first);
    assert.equal(calls, 1);
  });

  it("import 失败不缓存、不抛错，下次调用重新尝试", async () => {
    let calls = 0;
    const prefetch = createModulePrefetcher(async () => {
      calls += 1;
      if (calls === 1) throw new Error("chunk 暂时不可读");
      return { ok: true };
    });

    // 失败只回 null：启动链不得因为预取失败而中断，真实调用点会自己再 import。
    assert.equal(await prefetch(), null);
    assert.equal(calls, 1);
    assert.deepEqual(await prefetch(), { ok: true });
    assert.equal(calls, 2);
    assert.deepEqual(await prefetch(), { ok: true });
    assert.equal(calls, 2);
  });
});

describe("listRegisteredLocalWorkspacePaths", () => {
  it("returns only server.json local workspaces at original spelling; folded state/token keys are not paths", async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "mobilework-registered-ws-paths-"));
    const serverConfigPath = path.join(root, "config", "server.json");
    // 大小写混合拼写：折叠小写的登记键与磁盘原始拼写必须能区分（Linux 大小写敏感）。
    const realWorkspace = path.join(root, "MobileWork", "User-Abs");
    const legacyWorkspace = path.join(root, "plain-legacy-ws");
    const previousEnv = {
      MOBILEWORK_SERVER_CONFIG: process.env.MOBILEWORK_SERVER_CONFIG,
      MOBILEWORK_ACCOUNT_ID: process.env.MOBILEWORK_ACCOUNT_ID,
    };
    process.env.MOBILEWORK_SERVER_CONFIG = serverConfigPath;
    delete process.env.MOBILEWORK_ACCOUNT_ID;
    try {
      await mkdir(path.dirname(serverConfigPath), { recursive: true });
      await writeFile(serverConfigPath, `${JSON.stringify({
        defaultWorkspaceBootstrap: { state: "completed" },
        workspaces: [
          { id: "ws_real", path: realWorkspace, name: "默认工作空间", isDefault: true, workspaceType: "local" },
          { id: "ws_legacy", path: legacyWorkspace },
          { id: "ws_remote", path: "https://mobilework.example/ws", workspaceType: "remote" },
        ],
      }, null, 2)}\n`, "utf8");
      // state/token 库按 normalizeWorkspaceKey 折叠小写落键：既有在册工作区的折叠键，
      // 也有已移除工作区的残留折叠键（本机上可能恰与同名小写账号家目录重合）。
      // 它们是登记键不是路径，绝不能出现在文件路径消费列表里（2026-10-18 修复）。
      const foldKey = (value) => path.resolve(value).replace(/\\/g, "/").toLowerCase();
      const foldedReal = foldKey(realWorkspace);
      const foldedStale = foldKey(path.join(root, "Removed-WS"));
      const userDataDir = path.join(root, "user-data");
      await mkdir(userDataDir, { recursive: true });
      await writeFile(path.join(userDataDir, "openwork-server-state.json"), `${JSON.stringify({
        version: 3,
        workspacePorts: { [foldedReal]: 49_001, [foldedStale]: 49_002 },
        preferredPort: null,
      }, null, 2)}\n`, "utf8");
      await writeFile(path.join(userDataDir, "openwork-server-tokens.json"), `${JSON.stringify({
        version: 1,
        workspaces: {
          "": { clientToken: "c", hostToken: "h", ownerToken: null, updatedAt: 1 },
          [foldedReal]: { clientToken: "c", hostToken: "h", ownerToken: null, updatedAt: 2 },
          [foldedStale]: { clientToken: "c", hostToken: "h", ownerToken: null, updatedAt: 3 },
        },
      }, null, 2)}\n`, "utf8");

      assert.deepEqual(await listRegisteredLocalWorkspacePaths(), [realWorkspace, legacyWorkspace]);
    } finally {
      for (const [key, value] of Object.entries(previousEnv)) {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
      await rm(root, { recursive: true, force: true });
    }
  });

  it("returns an empty list when server.json is missing (fail-closed)", async () => {
    const previousConfig = process.env.MOBILEWORK_SERVER_CONFIG;
    process.env.MOBILEWORK_SERVER_CONFIG = path.join(
      os.tmpdir(),
      `mobilework-missing-server-${Date.now()}`,
      "server.json",
    );
    try {
      assert.deepEqual(await listRegisteredLocalWorkspacePaths(), []);
    } finally {
      if (previousConfig === undefined) delete process.env.MOBILEWORK_SERVER_CONFIG;
      else process.env.MOBILEWORK_SERVER_CONFIG = previousConfig;
    }
  });
});

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import os from "node:os";
import path from "node:path";

import {
  applyGlobalTaskDenyBaseline,
  buildGlobalTaskDenyBaseline,
  globalEngineConfigPath,
  globalToolPoolDir,
  publishPackageAgents,
  publishPackageTools,
  syncExpertPackageToStore,
  toExpertPackageRemovalFailure,
  uninstallExpertPackage,
  unpublishAgentFiles,
  unpublishToolFiles,
  unpublishExpertPackageFromStore,
} from "./expert-global-publish.mjs";
import { readExpertCatalog } from "./expert-catalog.mjs";
import { SkillLockedError } from "./skill-filesystem.mjs";

async function withHome(run) {
  const home = await mkdtemp(path.join(os.tmpdir(), "mw-expert-publish-"));
  try {
    return await run(home);
  } finally {
    await rm(home, { recursive: true, force: true });
  }
}

const poolDir = (home) => path.join(home, ".mobilework", "skills-activated", "agents");
const toolsDir = (home) => path.join(home, ".mobilework", "skills-activated", "tools");
const digestOf = (text) => createHash("sha256").update(Buffer.from(text, "utf8")).digest("hex");

async function writePackageAgents(home, slug, agents) {
  const packageDir = path.join(home, ".mobilework", "experts", "installed", slug);
  await mkdir(path.join(packageDir, ".opencode", "agents"), { recursive: true });
  const agentFiles = [];
  for (const [agentId, body] of Object.entries(agents)) {
    await writeFile(path.join(packageDir, ".opencode", "agents", `${agentId}.md`), body, "utf8");
    agentFiles.push({ agentId, fileName: `${agentId}.md`, digest: digestOf(body) });
  }
  return { packageDir, agentFiles };
}

describe("发布 agent 到全局池", () => {
  it("未显式传路径时使用运行时 MOBILE_CODER_CONFIG_DIR，而不是从 HOME 重算", async () => {
    await withHome(async (home) => {
      const runtimeConfigDir = path.join(home, "runtime-xdg", "opencode");
      const previousConfigDir = process.env.MOBILE_CODER_CONFIG_DIR;
      process.env.MOBILE_CODER_CONFIG_DIR = runtimeConfigDir;
      try {
        const { packageDir, agentFiles } = await writePackageAgents(home, "runtime", {
          "runtime-agent": "runtime\n",
        });
        await publishPackageAgents({ packageDir, agentFiles });
        assert.equal(
          await readFile(path.join(runtimeConfigDir, "agents", "runtime-agent.md"), "utf8"),
          "runtime\n",
        );
        assert.equal(existsSync(path.join(poolDir(home), "runtime-agent.md")), false);

        await applyGlobalTaskDenyBaseline({ denyAgentIds: ["runtime-agent"] });
        const baseline = JSON.parse(
          await readFile(path.join(runtimeConfigDir, "config.json"), "utf8"),
        );
        assert.equal(baseline.permission.subagent["runtime-agent"], "deny");
      } finally {
        if (previousConfigDir === undefined) delete process.env.MOBILE_CODER_CONFIG_DIR;
        else process.env.MOBILE_CODER_CONFIG_DIR = previousConfigDir;
      }
    });
  });

  it("扁平复制到 <opencodeConfigDir>/agents，内容一致", async () => {
    await withHome(async (home) => {
      const { packageDir, agentFiles } = await writePackageAgents(home, "bid", {
        "bid-lead": "lead\n",
        "bid-writer": "writer\n",
      });
      const published = await publishPackageAgents({ packageDir, agentFiles, homeDir: home });

      assert.deepEqual(published.map((file) => file.fileName).sort(), ["bid-lead.md", "bid-writer.md"]);
      assert.equal(await readFile(path.join(poolDir(home), "bid-lead.md"), "utf8"), "lead\n");
      assert.equal(await readFile(path.join(poolDir(home), "bid-writer.md"), "utf8"), "writer\n");
    });
  });

  it("重复发布覆盖旧内容（升级路径）", async () => {
    await withHome(async (home) => {
      const first = await writePackageAgents(home, "bid", { "bid-lead": "v1\n" });
      await publishPackageAgents({ packageDir: first.packageDir, agentFiles: first.agentFiles, homeDir: home });
      const second = await writePackageAgents(home, "bid", { "bid-lead": "v2\n" });
      await publishPackageAgents({ packageDir: second.packageDir, agentFiles: second.agentFiles, homeDir: home });
      assert.equal(await readFile(path.join(poolDir(home), "bid-lead.md"), "utf8"), "v2\n");
    });
  });

  it("包内缺文件时抛错，不留半个发布结果", async () => {
    await withHome(async (home) => {
      const { packageDir } = await writePackageAgents(home, "bid", { "bid-lead": "lead\n" });
      await assert.rejects(
        publishPackageAgents({
          packageDir,
          agentFiles: [{ agentId: "ghost", fileName: "ghost.md", digest: digestOf("x") }],
          homeDir: home,
        }),
        /缺少 agent 文件/,
      );
      assert.equal(existsSync(path.join(poolDir(home), "ghost.md")), false);
    });
  });

  it("发布后 digest 与索引不符时抛错", async () => {
    await withHome(async (home) => {
      const { packageDir } = await writePackageAgents(home, "bid", { "bid-lead": "lead\n" });
      await assert.rejects(
        publishPackageAgents({
          packageDir,
          agentFiles: [{ agentId: "bid-lead", fileName: "bid-lead.md", digest: digestOf("其他内容") }],
          homeDir: home,
        }),
        /发布后校验失败/,
      );
    });
  });

  it("拒绝可越出全局池的 agent id 与不匹配文件名", async () => {
    await withHome(async (home) => {
      const packageDir = path.join(home, "package");
      await mkdir(path.join(packageDir, ".opencode", "agents"), { recursive: true });
      const escaped = path.join(path.dirname(poolDir(home)), "escaped.md");
      await mkdir(path.dirname(escaped), { recursive: true });
      await writeFile(escaped, "sentinel\n", "utf8");

      await assert.rejects(
        publishPackageAgents({
          packageDir,
          agentFiles: [{ agentId: "../escaped", fileName: "escaped.md" }],
          homeDir: home,
        }),
        /agent id/,
      );
      await assert.rejects(
        publishPackageAgents({
          packageDir,
          agentFiles: [{ agentId: "safe-agent", fileName: "../escaped.md" }],
          homeDir: home,
        }),
        /文件名与 agent id 不匹配/,
      );
      assert.equal(await readFile(escaped, "utf8"), "sentinel\n");
    });
  });
});

describe("从全局池回收", () => {
  it("digest 相符时删除", async () => {
    await withHome(async (home) => {
      const { packageDir, agentFiles } = await writePackageAgents(home, "bid", { "bid-lead": "lead\n" });
      await publishPackageAgents({ packageDir, agentFiles, homeDir: home });
      const result = await unpublishAgentFiles({ agentFiles, homeDir: home });
      assert.deepEqual(result.removed, ["bid-lead.md"]);
      assert.equal(existsSync(path.join(poolDir(home), "bid-lead.md")), false);
    });
  });

  // 池是扁平命名空间，用户可以手放同名 .md —— 不能按名字删干净。
  it("digest 不符时跳过并告警，不删用户的同名文件", async () => {
    await withHome(async (home) => {
      await mkdir(poolDir(home), { recursive: true });
      await writeFile(path.join(poolDir(home), "bid-lead.md"), "用户自己写的\n", "utf8");

      const warnings = [];
      const originalWarn = console.warn;
      console.warn = (...args) => warnings.push(args.join(" "));
      let result;
      try {
        result = await unpublishAgentFiles({
          agentFiles: [{ agentId: "bid-lead", fileName: "bid-lead.md", digest: digestOf("lead\n") }],
          homeDir: home,
        });
      } finally {
        console.warn = originalWarn;
      }

      assert.deepEqual(result.removed, []);
      assert.deepEqual(result.skipped, [{ fileName: "bid-lead.md", reason: "digest-mismatch" }]);
      assert.equal(warnings.length, 1);
      assert.equal(await readFile(path.join(poolDir(home), "bid-lead.md"), "utf8"), "用户自己写的\n");
    });
  });

  it("force 时不校验 digest（drift 重刷前的覆盖场景）", async () => {
    await withHome(async (home) => {
      await mkdir(poolDir(home), { recursive: true });
      await writeFile(path.join(poolDir(home), "bid-lead.md"), "漂移内容\n", "utf8");
      const result = await unpublishAgentFiles({
        agentFiles: [{ agentId: "bid-lead", fileName: "bid-lead.md", digest: digestOf("lead\n") }],
        homeDir: home,
        force: true,
      });
      assert.deepEqual(result.removed, ["bid-lead.md"]);
    });
  });

  it("文件本就不存在时静默跳过", async () => {
    await withHome(async (home) => {
      const result = await unpublishAgentFiles({
        agentFiles: [{ agentId: "missing", fileName: "missing.md", digest: "x" }],
        homeDir: home,
      });
      assert.deepEqual(result, { removed: [], skipped: [] });
    });
  });

  it("索引条目含越界路径时拒绝删除池外文件", async () => {
    await withHome(async (home) => {
      const escaped = path.join(path.dirname(poolDir(home)), "escaped.md");
      await mkdir(path.dirname(escaped), { recursive: true });
      await writeFile(escaped, "keep\n", "utf8");

      await assert.rejects(
        unpublishAgentFiles({
          agentFiles: [{ agentId: "../escaped", fileName: "escaped.md" }],
          homeDir: home,
          force: true,
        }),
        /agent id/,
      );
      assert.equal(await readFile(escaped, "utf8"), "keep\n");
    });
  });
});

describe("发布和回收 custom tools", () => {
  it("保留相对目录复制到全局 tools，并按 digest 精确回收", async () => {
    await withHome(async (home) => {
      const packageDir = path.join(home, "package");
      const relativePath = "bid/fixture_start.js";
      const body = "export default { start: true };\n";
      await mkdir(path.join(packageDir, ".opencode", "tools", "bid"), { recursive: true });
      await writeFile(path.join(packageDir, ".opencode", "tools", ...relativePath.split("/")), body, "utf8");
      const toolFiles = [{ relativePath, toolName: "fixture_start", digest: digestOf(body) }];

      const published = await publishPackageTools({ packageDir, toolFiles, homeDir: home });
      assert.deepEqual(published, toolFiles);
      assert.equal(await readFile(path.join(toolsDir(home), ...relativePath.split("/")), "utf8"), body);

      const removed = await unpublishToolFiles({ toolFiles, homeDir: home });
      assert.deepEqual(removed, { removed: [relativePath], skipped: [] });
      assert.equal(existsSync(path.join(toolsDir(home), ...relativePath.split("/"))), false);
    });
  });

  it("拒绝越界路径，并保护被手改的全局工具", async () => {
    await withHome(async (home) => {
      const packageDir = path.join(home, "package");
      await mkdir(path.join(packageDir, ".opencode", "tools"), { recursive: true });
      const escaped = path.join(home, "escaped.js");
      await writeFile(escaped, "export default {};\n", "utf8");

      await assert.rejects(
        publishPackageTools({
          packageDir,
          toolFiles: [{ relativePath: "../escaped.js", toolName: "escaped" }],
          homeDir: home,
        }),
        /无效的 custom tool 路径/,
      );

      const body = "export default {};\n";
      const file = { relativePath: "safe.js", toolName: "safe", digest: digestOf(body) };
      await writeFile(path.join(packageDir, ".opencode", "tools", "safe.js"), body, "utf8");
      await publishPackageTools({ packageDir, toolFiles: [file], homeDir: home });
      await writeFile(path.join(toolsDir(home), "safe.js"), "user changed\n", "utf8");
      const result = await unpublishToolFiles({ toolFiles: [file], homeDir: home });
      assert.deepEqual(result, {
        removed: [],
        skipped: [{ relativePath: "safe.js", reason: "digest-mismatch" }],
      });
      assert.equal(await readFile(path.join(toolsDir(home), "safe.js"), "utf8"), "user changed\n");
    });
  });

  it("MOBILE_CODER_CONFIG_DIR 显式路由到引擎实际扫描的 tools", async () => {
    await withHome(async (home) => {
      const configDir = path.join(home, "runtime", "opencode");
      assert.equal(globalToolPoolDir({ opencodeConfigDir: configDir }), path.join(configDir, "tools"));
    });
  });
});

describe("deny 基线生成（纯函数）", () => {
  it("只收 subagent，去重且排序", () => {
    const catalog = {
      entries: {
        "installed:solo": { subagentIds: [], primaryAgentId: "solo-agent" },
        "personal:bid": { subagentIds: ["bid-writer", "bid-pricer"], primaryAgentId: "bid-lead" },
        "preset:dup": { subagentIds: ["bid-writer"], primaryAgentId: "dup-lead" },
      },
    };
    assert.deepEqual(buildGlobalTaskDenyBaseline(catalog), ["bid-pricer", "bid-writer"]);
  });

  it("空索引产出空基线", () => {
    assert.deepEqual(buildGlobalTaskDenyBaseline(null), []);
    assert.deepEqual(buildGlobalTaskDenyBaseline({ entries: {} }), []);
  });
});

describe("deny 基线落盘", () => {
  // 引擎读 config.json / opencode.json / opencode.jsonc 三者并合并；选 config.json
  // 是为了避开 globalMobileworkConfigPath() 的候选名单——「全局 opencode 配置」
  // 的写入路径是整文件覆盖，共用文件会让授权基线被静默抹掉。
  it("写进 config.json：引擎会读，且不与全局配置文件共用", async () => {
    await withHome(async (home) => {
      const file = globalEngineConfigPath(home);
      assert.equal(path.basename(file), "config.json");
      assert.notEqual(path.basename(file), "mobilework.jsonc");
      await applyGlobalTaskDenyBaseline({ homeDir: home, denyAgentIds: ["bid-writer"] });
      const written = JSON.parse(await readFile(file, "utf8"));
      assert.equal(written.permission.subagent["bid-writer"], "deny");
    });
  });

  it("保留同文件里的其他配置与用户自己的 task 规则", async () => {
    await withHome(async (home) => {
      const file = globalEngineConfigPath(home);
      await mkdir(path.dirname(file), { recursive: true });
      await writeFile(
        file,
        JSON.stringify(
          {
            $schema: "https://opencode.ai/config.json",
            mcp: { demo: { type: "local" } },
            // 用户自己写的旧键 task 规则：不受本基线管理，原样保留。
            permission: { bash: "allow", task: { "my-own-agent": "allow" } },
          },
          null,
          2,
        ),
        "utf8",
      );

      await applyGlobalTaskDenyBaseline({ homeDir: home, denyAgentIds: ["bid-writer"] });
      const written = JSON.parse(await readFile(file, "utf8"));
      assert.equal(written.$schema, "https://opencode.ai/config.json");
      assert.deepEqual(written.mcp, { demo: { type: "local" } });
      assert.equal(written.permission.bash, "allow");
      assert.equal(written.permission.task["my-own-agent"], "allow");
      assert.equal(written.permission.subagent["bid-writer"], "deny");
    });
  });

  it("卸载后移除旧 key，但只碰 managedAgentIds 内的 key", async () => {
    await withHome(async (home) => {
      const file = globalEngineConfigPath(home);
      await applyGlobalTaskDenyBaseline({
        homeDir: home,
        denyAgentIds: ["bid-writer", "bid-pricer"],
      });

      // 卸载 bid-pricer 所在的包：desired 不再含它，managed 必须含它才会被清掉。
      const result = await applyGlobalTaskDenyBaseline({
        homeDir: home,
        denyAgentIds: ["bid-writer"],
        managedAgentIds: ["bid-writer", "bid-pricer"],
      });
      assert.deepEqual(result.removed, ["bid-pricer"]);
      const written = JSON.parse(await readFile(file, "utf8"));
      assert.deepEqual(Object.keys(written.permission.subagent), ["bid-writer"]);
    });
  });

  it("不在 managedAgentIds 里的 key 一律不动（新旧两个键同理）", async () => {
    await withHome(async (home) => {
      const file = globalEngineConfigPath(home);
      await mkdir(path.dirname(file), { recursive: true });
      await writeFile(
        file,
        JSON.stringify(
          {
            permission: {
              // 外来（非 managed）规则在旧键 task 与新键 subagent 里都原样保留。
              task: { "foreign-agent": "deny" },
              subagent: { "foreign-agent-2": "deny" },
            },
          },
          null,
          2,
        ),
        "utf8",
      );
      const result = await applyGlobalTaskDenyBaseline({
        homeDir: home,
        denyAgentIds: ["bid-writer"],
        managedAgentIds: ["bid-writer"],
      });
      assert.deepEqual(result.removed, []);
      const written = JSON.parse(await readFile(file, "utf8"));
      assert.equal(written.permission.task["foreign-agent"], "deny");
      assert.equal(written.permission.subagent["foreign-agent-2"], "deny");
      assert.equal(written.permission.subagent["bid-writer"], "deny");
    });
  });

  it("读取/清理兼容旧键：managed key 残留在旧 task map 里也能被清掉", async () => {
    await withHome(async (home) => {
      const file = globalEngineConfigPath(home);
      await mkdir(path.dirname(file), { recursive: true });
      // 历史版本把 deny 基线写进旧键 permission.task；引擎已不读该键，
      // 但 managed key 的清理必须覆盖它，否则卸载后旧键里的 deny 永久残留。
      await writeFile(
        file,
        JSON.stringify(
          {
            permission: {
              task: { "legacy-writer": "deny", "legacy-keeper": "deny" },
            },
          },
          null,
          2,
        ),
        "utf8",
      );

      const result = await applyGlobalTaskDenyBaseline({
        homeDir: home,
        denyAgentIds: ["legacy-keeper"],
        managedAgentIds: ["legacy-writer", "legacy-keeper"],
      });
      // legacy-keeper 仍 desired 但只存在于旧 task map：新键 subagent 缺失，
      // 基线迁移语义是补写到新键（added），旧 task 里的同名 deny 原样保留。
      assert.deepEqual(result.added, ["legacy-keeper"]);
      assert.deepEqual(result.removed, ["legacy-writer"]);
      const written = JSON.parse(await readFile(file, "utf8"));
      assert.equal(written.permission.task["legacy-writer"], undefined);
      assert.equal(written.permission.task["legacy-keeper"], "deny");
      assert.equal(written.permission.subagent["legacy-keeper"], "deny");
    });
  });

  it("同一 managed id 残留在新旧两个 map 时一并清理且只报告一次", async () => {
    await withHome(async (home) => {
      const file = globalEngineConfigPath(home);
      await mkdir(path.dirname(file), { recursive: true });
      await writeFile(
        file,
        JSON.stringify(
          {
            permission: {
              task: { "stray-agent": "deny" },
              subagent: { "stray-agent": "deny" },
            },
          },
          null,
          2,
        ),
        "utf8",
      );

      const result = await applyGlobalTaskDenyBaseline({
        homeDir: home,
        denyAgentIds: [],
        managedAgentIds: ["stray-agent"],
      });
      assert.deepEqual(result.removed, ["stray-agent"]);
      const written = JSON.parse(await readFile(file, "utf8"));
      assert.equal(written.permission.task?.["stray-agent"], undefined);
      assert.equal(written.permission.subagent?.["stray-agent"], undefined);
    });
  });

  it("内容未变化时不重写文件", async () => {
    await withHome(async (home) => {
      const file = globalEngineConfigPath(home);
      await applyGlobalTaskDenyBaseline({ homeDir: home, denyAgentIds: ["bid-writer"] });
      const before = await readFile(file, "utf8");
      const result = await applyGlobalTaskDenyBaseline({ homeDir: home, denyAgentIds: ["bid-writer"] });
      assert.equal(result.changed, false);
      assert.equal(await readFile(file, "utf8"), before);
    });
  });

  it("配置损坏时告警并原样保留，不静默重置", async () => {
    await withHome(async (home) => {
      const file = globalEngineConfigPath(home);
      await mkdir(path.dirname(file), { recursive: true });
      await writeFile(file, "{ 这不是 json", "utf8");

      const warnings = [];
      const originalWarn = console.warn;
      console.warn = (...args) => warnings.push(args.join(" "));
      let result;
      try {
        result = await applyGlobalTaskDenyBaseline({ homeDir: home, denyAgentIds: ["bid-writer"] });
      } finally {
        console.warn = originalWarn;
      }

      assert.equal(result.ok, false);
      assert.equal(result.reason, "corrupt-config");
      assert.equal(warnings.length, 1);
      assert.equal(await readFile(file, "utf8"), "{ 这不是 json");
    });
  });

  it("保留原有内容与注释（surgical modify，非整体重写）", async () => {
    await withHome(async (home) => {
      const file = globalEngineConfigPath(home);
      await mkdir(path.dirname(file), { recursive: true });
      await writeFile(file, ["{", '  // 用户的注释', '  "permission": { "bash": "allow" }', "}", ""].join("\n"), "utf8");
      await applyGlobalTaskDenyBaseline({ homeDir: home, denyAgentIds: ["bid-writer"] });
      const raw = await readFile(file, "utf8");
      assert.match(raw, /\/\/ 用户的注释/);
      assert.match(raw, /"bid-writer"/);
    });
  });
});

async function writeFullPackage(home, kind, slug, manifest, agents, tools = {}) {
  const packageDir = path.join(home, ".mobilework", "experts", kind, slug);
  await mkdir(path.join(packageDir, ".opencode", "agents"), { recursive: true });
  await writeFile(path.join(packageDir, "expert.json"), JSON.stringify(manifest, null, 2), "utf8");
  for (const [agentId, body] of Object.entries(agents)) {
    await writeFile(path.join(packageDir, ".opencode", "agents", `${agentId}.md`), body, "utf8");
  }
  for (const [relativePath, body] of Object.entries(tools)) {
    const target = path.join(packageDir, ".opencode", "tools", ...relativePath.split("/"));
    await mkdir(path.dirname(target), { recursive: true });
    await writeFile(target, body, "utf8");
  }
  return packageDir;
}

const manifestWithTools = (manifest, tools) => ({
  ...manifest,
  runtime_extensions: {
    ...(manifest.runtime_extensions ?? {}),
    custom_tools: Object.entries(tools).map(([toolPath, content]) => ({ path: toolPath, content })),
  },
});

const teamManifest = (slug, primaryId, subIds) => ({
  slug,
  type: "team",
  name: `${slug} 团队`,
  primary_agent: { id: primaryId },
  subagents: subIds.map((id) => ({ id })),
});

describe("syncExpertPackageToStore 共享核心", () => {
  it("发布全局池 + 写索引 + deny 基线；重复同步 unchanged，变更后 updated 并回收旧池文件", async () => {
    await withHome(async (home) => {
      const packageDir = await writeFullPackage(home, "preset", "bid", teamManifest("bid", "bid-lead", ["bid-writer"]), {
        "bid-lead": "lead v1\n",
        "bid-writer": "writer\n",
      });

      const first = await syncExpertPackageToStore({ kind: "preset", slug: "bid", packageDir, homeDir: home });
      assert.equal(first.ok, true);
      assert.equal(first.action, "installed");
      assert.equal(await readFile(path.join(poolDir(home), "bid-lead.md"), "utf8"), "lead v1\n");
      const baseline = JSON.parse(await readFile(globalEngineConfigPath(home), "utf8"));
      assert.equal(baseline.permission.subagent["bid-writer"], "deny");
      assert.equal(baseline.permission.subagent["bid-lead"], undefined);

      const second = await syncExpertPackageToStore({ kind: "preset", slug: "bid", packageDir, homeDir: home });
      assert.equal(second.action, "unchanged");

      // 升级：primary 内容变化 + 砍掉 subagent。
      await writeFile(path.join(packageDir, ".opencode", "agents", "bid-lead.md"), "lead v2\n", "utf8");
      await rm(path.join(packageDir, ".opencode", "agents", "bid-writer.md"));
      await writeFile(path.join(packageDir, "expert.json"), JSON.stringify({
        slug: "bid",
        type: "expert",
        name: "bid",
        agent: { id: "bid-lead" },
      }), "utf8");

      const third = await syncExpertPackageToStore({ kind: "preset", slug: "bid", packageDir, homeDir: home });
      assert.equal(third.action, "updated");
      assert.equal(await readFile(path.join(poolDir(home), "bid-lead.md"), "utf8"), "lead v2\n");
      assert.equal(existsSync(path.join(poolDir(home), "bid-writer.md")), false);
      const after = JSON.parse(await readFile(globalEngineConfigPath(home), "utf8"));
      assert.equal(after.permission?.subagent?.["bid-writer"], undefined);
    });
  });

  it("与既有条目 agentId 冲突时拒绝且不写池", async () => {
    await withHome(async (home) => {
      const firstDir = await writeFullPackage(home, "installed", "alpha", {
        slug: "alpha",
        type: "expert",
        name: "甲",
        agent: { id: "shared-agent" },
      }, { "shared-agent": "alpha\n" });
      const first = await syncExpertPackageToStore({ kind: "installed", slug: "alpha", packageDir: firstDir, homeDir: home });
      assert.equal(first.ok, true);

      const secondDir = await writeFullPackage(home, "preset", "beta", {
        slug: "beta",
        type: "expert",
        name: "乙",
        agent: { id: "shared-agent" },
      }, { "shared-agent": "beta\n" });
      const second = await syncExpertPackageToStore({ kind: "preset", slug: "beta", packageDir: secondDir, homeDir: home });
      assert.equal(second.ok, false);
      assert.equal(second.errorCode, "agent-id-conflict");
      assert.match(second.error, /shared-agent/);
      assert.equal(await readFile(path.join(poolDir(home), "shared-agent.md"), "utf8"), "alpha\n");
    });
  });

  it("基线写失败时回收本次发布的池文件", async () => {
    await withHome(async (home) => {
      await mkdir(path.dirname(globalEngineConfigPath(home)), { recursive: true });
      await writeFile(globalEngineConfigPath(home), "{ corrupt", "utf8");
      const packageDir = await writeFullPackage(home, "preset", "bid", teamManifest("bid", "bid-lead", []), {
        "bid-lead": "lead\n",
      });
      const result = await syncExpertPackageToStore({ kind: "preset", slug: "bid", packageDir, homeDir: home });
      assert.equal(result.ok, false);
      assert.equal(existsSync(path.join(poolDir(home), "bid-lead.md")), false);
      assert.equal(await readFile(globalEngineConfigPath(home), "utf8"), "{ corrupt");
    });
  });

  it("同步 custom tools，升级时覆盖内容并回收旧路径", async () => {
    await withHome(async (home) => {
      const firstTools = {
        "fixture_start.js": "export default { version: 1 };\n",
        "nested/fixture_status.ts": "export default { status: true };\n",
      };
      const packageDir = await writeFullPackage(
        home,
        "personal",
        "recorder",
        manifestWithTools(teamManifest("recorder", "recorder-lead", []), firstTools),
        { "recorder-lead": "lead\n" },
        firstTools,
      );

      const first = await syncExpertPackageToStore({
        kind: "personal", slug: "recorder", packageDir, homeDir: home,
      });
      assert.equal(first.ok, true);
      assert.deepEqual(
        first.publishedTools.map((file) => file.relativePath).sort(),
        ["nested/fixture_status.ts", "fixture_start.js"],
      );
      assert.equal(
        await readFile(path.join(toolsDir(home), "fixture_start.js"), "utf8"),
        firstTools["fixture_start.js"],
      );
      assert.deepEqual(
        first.entry.globalToolFiles.map((file) => file.toolName).sort(),
        ["fixture_start", "fixture_status"],
      );
      const unchanged = await syncExpertPackageToStore({
        kind: "personal", slug: "recorder", packageDir, homeDir: home,
      });
      assert.equal(unchanged.action, "unchanged");

      const secondTools = { "fixture_start.js": "export default { version: 2 };\n" };
      await writeFile(
        path.join(packageDir, "expert.json"),
        JSON.stringify(manifestWithTools(teamManifest("recorder", "recorder-lead", []), secondTools), null, 2),
        "utf8",
      );
      await writeFile(path.join(packageDir, ".opencode", "tools", "fixture_start.js"), secondTools["fixture_start.js"], "utf8");
      const updated = await syncExpertPackageToStore({
        kind: "personal", slug: "recorder", packageDir, homeDir: home,
      });
      assert.equal(updated.action, "updated");
      assert.equal(await readFile(path.join(toolsDir(home), "fixture_start.js"), "utf8"), secondTools["fixture_start.js"]);
      assert.equal(existsSync(path.join(toolsDir(home), "nested", "fixture_status.ts")), false);
    });
  });

  it("拒绝跨包 tool name 冲突与未归属的用户全局工具", async () => {
    await withHome(async (home) => {
      const alphaTools = { "alpha/run.js": "export default { owner: 'a' };\n" };
      const alphaDir = await writeFullPackage(
        home,
        "installed",
        "alpha",
        manifestWithTools(teamManifest("alpha", "alpha-lead", []), alphaTools),
        { "alpha-lead": "alpha\n" },
        alphaTools,
      );
      assert.equal((await syncExpertPackageToStore({
        kind: "installed", slug: "alpha", packageDir: alphaDir, homeDir: home,
      })).ok, true);

      const betaTools = { "beta/run.ts": "export default { owner: 'b' };\n" };
      const betaDir = await writeFullPackage(
        home,
        "installed",
        "beta",
        manifestWithTools(teamManifest("beta", "beta-lead", []), betaTools),
        { "beta-lead": "beta\n" },
        betaTools,
      );
      const conflict = await syncExpertPackageToStore({
        kind: "installed", slug: "beta", packageDir: betaDir, homeDir: home,
      });
      assert.equal(conflict.ok, false);
      assert.equal(conflict.errorCode, "tool-name-conflict");
      assert.equal(existsSync(path.join(poolDir(home), "beta-lead.md")), false);

      await mkdir(toolsDir(home), { recursive: true });
      await writeFile(path.join(toolsDir(home), "external.js"), "export default {};\n", "utf8");
      const gammaTools = { "nested/external.ts": "export default { owner: 'g' };\n" };
      const gammaDir = await writeFullPackage(
        home,
        "installed",
        "gamma",
        manifestWithTools(teamManifest("gamma", "gamma-lead", []), gammaTools),
        { "gamma-lead": "gamma\n" },
        gammaTools,
      );
      const external = await syncExpertPackageToStore({
        kind: "installed", slug: "gamma", packageDir: gammaDir, homeDir: home,
      });
      assert.equal(external.ok, false);
      assert.equal(external.errorCode, "tool-file-conflict");
      assert.equal(await readFile(path.join(toolsDir(home), "external.js"), "utf8"), "export default {};\n");
    });
  });
});

describe("unpublishExpertPackageFromStore", () => {
  it("按索引回收池文件、移除条目并重写 deny 基线", async () => {
    await withHome(async (home) => {
      const packageDir = await writeFullPackage(home, "personal", "bid", teamManifest("bid", "bid-lead", ["bid-writer"]), {
        "bid-lead": "lead\n",
        "bid-writer": "writer\n",
      });
      await syncExpertPackageToStore({ kind: "personal", slug: "bid", packageDir, homeDir: home });

      const result = await unpublishExpertPackageFromStore({ kind: "personal", slug: "bid", homeDir: home });
      assert.deepEqual(result.removed.sort(), ["bid-lead.md", "bid-writer.md"]);
      assert.equal(existsSync(path.join(poolDir(home), "bid-lead.md")), false);
      const baseline = JSON.parse(await readFile(globalEngineConfigPath(home), "utf8"));
      assert.equal(baseline.permission?.subagent?.["bid-writer"], undefined);

      // 幂等：再删一次是 noop。
      const again = await unpublishExpertPackageFromStore({ kind: "personal", slug: "bid", homeDir: home });
      assert.deepEqual(again.removed, []);
    });
  });

  it("回收 catalog 明确拥有的 custom tools", async () => {
    await withHome(async (home) => {
      const tools = { "bid/finish.js": "export default {};\n" };
      const packageDir = await writeFullPackage(
        home,
        "personal",
        "bid",
        manifestWithTools(teamManifest("bid", "bid-lead", []), tools),
        { "bid-lead": "lead\n" },
        tools,
      );
      await syncExpertPackageToStore({ kind: "personal", slug: "bid", packageDir, homeDir: home });
      const result = await unpublishExpertPackageFromStore({ kind: "personal", slug: "bid", homeDir: home });
      assert.deepEqual(result.removedTools, ["bid/finish.js"]);
      assert.equal(existsSync(path.join(toolsDir(home), "bid", "finish.js")), false);
    });
  });

  it("池文件被手改（digest 不符）时跳过删除，保护用户文件", async () => {
    await withHome(async (home) => {
      const packageDir = await writeFullPackage(home, "personal", "bid", teamManifest("bid", "bid-lead", []), {
        "bid-lead": "lead\n",
      });
      await syncExpertPackageToStore({ kind: "personal", slug: "bid", packageDir, homeDir: home });
      await writeFile(path.join(poolDir(home), "bid-lead.md"), "user edited\n", "utf8");

      const result = await unpublishExpertPackageFromStore({ kind: "personal", slug: "bid", homeDir: home });
      assert.deepEqual(result.removed, []);
      assert.deepEqual(result.skipped, [{ fileName: "bid-lead.md", reason: "digest-mismatch" }]);
      assert.equal(await readFile(path.join(poolDir(home), "bid-lead.md"), "utf8"), "user edited\n");
    });
  });
});

describe("uninstallExpertPackage", () => {
  it("回收锁定与普通 I/O 失败都返回稳定且不泄露路径的结构化结果", () => {
    const locked = toExpertPackageRemovalFailure(
      new SkillLockedError(Object.assign(new Error("C:\\Users\\secret\\bid is busy"), { code: "EBUSY" })),
      "global",
    );
    assert.equal(locked.ok, false);
    assert.equal(locked.errorCode, "skill_locked");
    assert.doesNotMatch(locked.error, /Users|secret|bid/);

    const ioFailure = toExpertPackageRemovalFailure(new Error("/Users/secret/bid permission denied"), "package");
    assert.equal(ioFailure.ok, false);
    assert.equal(ioFailure.errorCode, "io_error");
    assert.doesNotMatch(ioFailure.error, /Users|secret|bid/);
  });

  it("installed 包：删包目录 + 回收池文件与索引条目 + 重写 deny 基线", async () => {
    await withHome(async (home) => {
      const packageDir = await writeFullPackage(home, "installed", "bid", teamManifest("bid", "bid-lead", ["bid-writer"]), {
        "bid-lead": "lead\n",
        "bid-writer": "writer\n",
      });
      await syncExpertPackageToStore({ kind: "installed", slug: "bid", packageDir, homeDir: home });

      const result = await uninstallExpertPackage({ kind: "installed", slug: "bid", homeDir: home });
      assert.equal(result.ok, true);
      assert.deepEqual(result.removed.sort(), ["bid-lead.md", "bid-writer.md"]);
      assert.deepEqual(result.skipped, []);
      assert.equal(existsSync(packageDir), false);
      assert.equal(existsSync(path.join(poolDir(home), "bid-lead.md")), false);
      const catalog = await readExpertCatalog({ homeDir: home });
      assert.equal(catalog?.entries?.["installed:bid"], undefined);
      const baseline = JSON.parse(await readFile(globalEngineConfigPath(home), "utf8"));
      assert.equal(baseline.permission?.subagent?.["bid-writer"], undefined);
    });
  });

  it("幂等：目录与索引条目都没有时返回空的 removed/skipped", async () => {
    await withHome(async (home) => {
      const result = await uninstallExpertPackage({ kind: "preset", slug: "ghost", homeDir: home });
      assert.deepEqual(result, { ok: true, removed: [], skipped: [] });
    });
  });

  it("包目录已手删但索引条目还在：仍回收池文件与条目", async () => {
    await withHome(async (home) => {
      const packageDir = await writeFullPackage(home, "preset", "bid", teamManifest("bid", "bid-lead", []), {
        "bid-lead": "lead\n",
      });
      await syncExpertPackageToStore({ kind: "preset", slug: "bid", packageDir, homeDir: home });
      await rm(packageDir, { recursive: true, force: true });

      const result = await uninstallExpertPackage({ kind: "preset", slug: "bid", homeDir: home });
      assert.equal(result.ok, true);
      assert.deepEqual(result.removed, ["bid-lead.md"]);
      assert.equal(existsSync(path.join(poolDir(home), "bid-lead.md")), false);
      const catalog = await readExpertCatalog({ homeDir: home });
      assert.equal(catalog?.entries?.["preset:bid"], undefined);
    });
  });

  it("personal 拒绝处理：不动目录、不动索引，提示走 myExperts:delete", async () => {
    await withHome(async (home) => {
      const packageDir = await writeFullPackage(home, "personal", "mine", teamManifest("mine", "mine-agent", []), {
        "mine-agent": "m\n",
      });
      await syncExpertPackageToStore({ kind: "personal", slug: "mine", packageDir, homeDir: home });

      const result = await uninstallExpertPackage({ kind: "personal", slug: "mine", homeDir: home });
      assert.equal(result.ok, false);
      assert.equal(result.errorCode, "use-my-experts-delete");
      assert.equal(existsSync(packageDir), true);
      assert.equal(existsSync(path.join(poolDir(home), "mine-agent.md")), true);
      const catalog = await readExpertCatalog({ homeDir: home });
      assert.ok(catalog?.entries?.["personal:mine"]);
    });
  });

  it("slug 越界（路径分隔符 / ..）与未知 kind 一律拒绝，不做任何磁盘动作", async () => {
    await withHome(async (home) => {
      const keepDir = await writeFullPackage(home, "installed", "keep", teamManifest("keep", "keep-agent", []), {
        "keep-agent": "k\n",
      });
      await syncExpertPackageToStore({ kind: "installed", slug: "keep", packageDir: keepDir, homeDir: home });
      for (const slug of ["../keep", "a/b", "..", ""]) {
        const result = await uninstallExpertPackage({ kind: "installed", slug, homeDir: home });
        assert.equal(result.ok, false, `slug=${JSON.stringify(slug)}`);
        assert.equal(result.errorCode, "invalid-catalog-id");
      }
      const badKind = await uninstallExpertPackage({ kind: "bundled", slug: "keep", homeDir: home });
      assert.equal(badKind.ok, false);
      assert.equal(badKind.errorCode, "invalid-catalog-id");
      assert.equal(existsSync(keepDir), true);
      const catalog = await readExpertCatalog({ homeDir: home });
      assert.ok(catalog?.entries?.["installed:keep"]);
    });
  });
});

describe("globalEngineConfigPath 的 MOBILE_CODER_CONFIG_DIR 覆盖", () => {
  it("homeDir 缺省时吃 env；显式 homeDir 优先；env 缺失回退 home 推导", () => {
    const engineConfigDir = "/tmp/mw-dev-data/skills-activated";
    // env set + homeDir omitted → env 直给 + config.json（dev：引擎实际扫描目录）。
    assert.equal(
      globalEngineConfigPath(undefined, { MOBILE_CODER_CONFIG_DIR: engineConfigDir }),
      path.join(engineConfigDir, "config.json"),
    );
    // explicit homeDir beats env。
    assert.equal(
      globalEngineConfigPath("/home/alice", { MOBILE_CODER_CONFIG_DIR: engineConfigDir }),
      path.join("/home/alice", ".mobilework", "skills-activated", "config.json"),
    );
    // env unset + homeDir omitted → 池父目录推导（与 mobileworkGlobalAgentsDir 同口径）。
    assert.equal(
      globalEngineConfigPath(undefined, {}),
      path.join(path.dirname(poolDir(os.homedir())), "config.json"),
    );
  });
});

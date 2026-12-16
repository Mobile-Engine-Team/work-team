import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import { reconcileExpertStore } from "./expert-reconcile.mjs";
import { readExpertCatalog, writeExpertCatalog } from "./expert-catalog.mjs";

async function withHome(run) {
  const home = await mkdtemp(path.join(os.tmpdir(), "mw-expert-reconcile-"));
  try {
    return await run(home);
  } finally {
    await rm(home, { recursive: true, force: true });
  }
}

function expertsDir(home) {
  return path.join(home, ".mobilework", "experts");
}

function poolDir(home) {
  return path.join(home, ".mobilework", "skills-activated", "agents");
}

function toolsDir(home) {
  return path.join(home, ".mobilework", "skills-activated", "tools");
}

function engineConfigPath(home) {
  return path.join(home, ".mobilework", "skills-activated", "config.json");
}

function sha256(text) {
  return createHash("sha256").update(text, "utf8").digest("hex");
}

async function writePackage(home, kind, slug, manifest, agents = {}, tools = {}) {
  const dir = path.join(expertsDir(home), kind, slug);
  await mkdir(path.join(dir, ".opencode", "agents"), { recursive: true });
  await writeFile(path.join(dir, "expert.json"), JSON.stringify(manifest, null, 2), "utf8");
  for (const [agentId, body] of Object.entries(agents)) {
    await writeFile(path.join(dir, ".opencode", "agents", `${agentId}.md`), body, "utf8");
  }
  for (const [relativePath, body] of Object.entries(tools)) {
    const target = path.join(dir, ".opencode", "tools", ...relativePath.split("/"));
    await mkdir(path.dirname(target), { recursive: true });
    await writeFile(target, body, "utf8");
  }
  return dir;
}

const withTools = (manifest, tools) => ({
  ...manifest,
  runtime_extensions: {
    custom_tools: Object.entries(tools).map(([toolPath, content]) => ({ path: toolPath, content })),
  },
});

const teamManifest = (slug, primaryId, subIds) => ({
  slug,
  type: "team",
  name: "投标专家团",
  primary_agent: { id: primaryId, title: "投标统筹" },
  subagents: subIds.map((id) => ({ id, title: id })),
});

async function writePoolFile(home, fileName, content) {
  await mkdir(poolDir(home), { recursive: true });
  await writeFile(path.join(poolDir(home), fileName), content, "utf8");
}

async function readEngineConfig(home) {
  return JSON.parse(await readFile(engineConfigPath(home), "utf8"));
}

describe("启动对账 executor", () => {
  it("purge-crashed-install：删包目录与索引条目，池文件按孤儿回收，deny 基线回收其 subagent", async () => {
    await withHome(async (home) => {
      const dir = await writePackage(home, "installed", "half", teamManifest("half", "half-lead", ["half-sub"]), {
        "half-lead": "lead\n",
        "half-sub": "sub\n",
      });
      await writeFile(path.join(dir, ".installing"), "", "utf8");
      await writePoolFile(home, "half-lead.md", "lead\n");
      await writeExpertCatalog(
        {
          entries: {
            "installed:half": {
              id: "installed:half",
              kind: "installed",
              slug: "half",
              subagentIds: ["half-sub"],
              globalAgentFiles: [{ agentId: "half-lead", fileName: "half-lead.md", digest: sha256("lead\n") }],
            },
          },
        },
        { homeDir: home },
      );
      await mkdir(path.dirname(engineConfigPath(home)), { recursive: true });
      await writeFile(
        engineConfigPath(home),
        JSON.stringify({ permission: { task: { "half-sub": "deny", "user-rule": "deny" } } }),
        "utf8",
      );

      const result = await reconcileExpertStore({ homeDir: home });
      assert.deepEqual(result.purged, ["installed:half"]);
      assert.deepEqual(result.orphansRemoved, ["half-lead.md"]);
      assert.deepEqual(result.errors, []);

      assert.equal(existsSync(dir), false);
      assert.equal(existsSync(path.join(poolDir(home), "half-lead.md")), false);
      const catalog = await readExpertCatalog({ homeDir: home });
      assert.deepEqual(Object.keys(catalog.entries), []);
      // 被删条目的 subagent 的 deny 键被回收；非 managed 的用户键保留。
      const config = await readEngineConfig(home);
      assert.deepEqual(config.permission.task, { "user-rule": "deny" });
    });
  });

  it("adopt-package：磁盘有包、索引无条目 → 收编 publish + 索引 + deny 基线", async () => {
    await withHome(async (home) => {
      await writePackage(home, "installed", "bid", teamManifest("bid", "bid-lead", ["bid-writer"]), {
        "bid-lead": "lead\n",
        "bid-writer": "writer\n",
      });

      const result = await reconcileExpertStore({ homeDir: home });
      assert.deepEqual(result.adopted, ["installed:bid"]);
      assert.deepEqual(result.errors, []);

      assert.equal(await readFile(path.join(poolDir(home), "bid-lead.md"), "utf8"), "lead\n");
      assert.equal(await readFile(path.join(poolDir(home), "bid-writer.md"), "utf8"), "writer\n");
      const catalog = await readExpertCatalog({ homeDir: home });
      assert.equal(catalog.entries["installed:bid"].primaryAgentId, "bid-lead");
      const config = await readEngineConfig(home);
      assert.deepEqual(config.permission.subagent, { "bid-writer": "deny" });
    });
  });

  it("收编、drift 重刷和目录消失均覆盖 catalog-owned custom tools", async () => {
    await withHome(async (home) => {
      const tools = { "fixture/fixture_start.js": "export default { version: 1 };\n" };
      const dir = await writePackage(
        home,
        "personal",
        "recorder",
        withTools(teamManifest("recorder", "recorder-lead", []), tools),
        { "recorder-lead": "lead\n" },
        tools,
      );

      const adopted = await reconcileExpertStore({ homeDir: home });
      assert.deepEqual(adopted.adopted, ["personal:recorder"]);
      const target = path.join(toolsDir(home), "recorder", "fixture_start.js");
      assert.equal(await readFile(target, "utf8"), tools["fixture/fixture_start.js"]);
      const catalog = await readExpertCatalog({ homeDir: home });
      assert.deepEqual(
        catalog.entries["personal:recorder"].globalToolFiles.map((file) => file.relativePath),
        ["fixture/fixture_start.js"],
      );

      await writeFile(target, "tampered\n", "utf8");
      const repaired = await reconcileExpertStore({ homeDir: home });
      assert.deepEqual(repaired.toolsRepublished, ["fixture/fixture_start.js"]);
      assert.equal(await readFile(target, "utf8"), tools["fixture/fixture_start.js"]);

      await rm(dir, { recursive: true, force: true });
      const dropped = await reconcileExpertStore({ homeDir: home });
      assert.deepEqual(dropped.dropped, ["personal:recorder"]);
      assert.equal(existsSync(target), false);
    });
  });

  it("未知用户全局工具发生同名冲突时保留原文件并跳过收编", async () => {
    await withHome(async (home) => {
      const tools = { "fixture/run.ts": "export default { package: true };\n" };
      await writePackage(
        home,
        "personal",
        "recorder",
        withTools(teamManifest("recorder", "recorder-lead", []), tools),
        { "recorder-lead": "lead\n" },
        tools,
      );
      await mkdir(path.join(toolsDir(home), "user"), { recursive: true });
      const userTool = path.join(toolsDir(home), "user", "run.js");
      await writeFile(userTool, "export default { user: true };\n", "utf8");

      const result = await reconcileExpertStore({ homeDir: home });
      assert.deepEqual(result.adopted, []);
      assert.deepEqual(result.toolConflicts, [{
        toolName: "run",
        relativePath: "user/run.js",
        holder: "external",
        conflicting: "personal:recorder",
      }]);
      assert.equal(await readFile(userTool, "utf8"), "export default { user: true };\n");
      assert.equal(existsSync(path.join(poolDir(home), "recorder-lead.md")), false);
    });
  });

  it("dev 路径分离时从专家 HOME 读包并投影到显式 MOBILE_CODER_CONFIG_DIR", async () => {
    await withHome(async (home) => {
      const runtimeConfigDir = path.join(home, "runtime-xdg", "opencode");
      await writePackage(
        home,
        "personal",
        "runtime",
        teamManifest("runtime", "runtime-lead", ["runtime-writer"]),
        {
          "runtime-lead": "lead\n",
          "runtime-writer": "writer\n",
        },
      );

      const result = await reconcileExpertStore({
        homeDir: home,
        opencodeConfigDir: runtimeConfigDir,
      });
      assert.deepEqual(result.adopted, ["personal:runtime"]);
      assert.deepEqual(result.errors, []);
      assert.equal(
        await readFile(path.join(runtimeConfigDir, "agents", "runtime-lead.md"), "utf8"),
        "lead\n",
      );
      assert.equal(existsSync(path.join(poolDir(home), "runtime-lead.md")), false);
      const baseline = JSON.parse(
        await readFile(path.join(runtimeConfigDir, "config.json"), "utf8"),
      );
      assert.equal(baseline.permission.subagent["runtime-writer"], "deny");
      assert.ok((await readExpertCatalog({ homeDir: home })).entries["personal:runtime"]);
    });
  });

  it("drop-entry：包目录消失 → 回收池文件并删条目（条目删除后池文件即孤儿，同轮一并清）", async () => {
    await withHome(async (home) => {
      await writePoolFile(home, "gone-lead.md", "lead\n");
      await writePoolFile(home, "gone-sub.md", "用户改过的内容\n");
      await writeExpertCatalog(
        {
          entries: {
            "installed:gone": {
              id: "installed:gone",
              kind: "installed",
              slug: "gone",
              subagentIds: ["gone-sub"],
              globalAgentFiles: [
                { agentId: "gone-lead", fileName: "gone-lead.md", digest: sha256("lead\n") },
                { agentId: "gone-sub", fileName: "gone-sub.md", digest: sha256("sub\n") },
              ],
            },
          },
        },
        { homeDir: home },
      );

      const result = await reconcileExpertStore({ homeDir: home });
      assert.deepEqual(result.dropped, ["installed:gone"]);
      assert.deepEqual(result.errors, []);

      // digest 匹配的由 drop-entry 删掉；不符的先被 unpublish 跳过，但条目删除后
      // 它在同一轮被判为孤儿 force 回收（planner 既定语义：池是纯投影）。
      assert.equal(existsSync(path.join(poolDir(home), "gone-lead.md")), false);
      assert.equal(existsSync(path.join(poolDir(home), "gone-sub.md")), false);
      const catalog = await readExpertCatalog({ homeDir: home });
      assert.deepEqual(Object.keys(catalog.entries), []);
    });
  });

  it("remove-orphan-agent：无人认领的池文件 force 删除", async () => {
    await withHome(async (home) => {
      await writePoolFile(home, "stray.md", "stray\n");

      const result = await reconcileExpertStore({ homeDir: home });
      assert.deepEqual(result.orphansRemoved, ["stray.md"]);
      assert.deepEqual(result.errors, []);
      assert.equal(existsSync(path.join(poolDir(home), "stray.md")), false);
    });
  });

  it("republish-agents：池文件 drift 或缺失时以包目录为准重刷", async () => {
    await withHome(async (home) => {
      await writePackage(home, "preset", "mermaid", teamManifest("mermaid", "mermaid-lead", []), {
        "mermaid-lead": "v2\n",
      });
      await writePoolFile(home, "mermaid-lead.md", "v1-stale\n");
      await writeExpertCatalog(
        {
          entries: {
            "preset:mermaid": {
              id: "preset:mermaid",
              kind: "preset",
              slug: "mermaid",
              subagentIds: [],
              globalAgentFiles: [{ agentId: "mermaid-lead", fileName: "mermaid-lead.md", digest: sha256("v2\n") }],
            },
          },
        },
        { homeDir: home },
      );

      const drift = await reconcileExpertStore({ homeDir: home });
      assert.deepEqual(drift.republished, ["mermaid-lead.md"]);
      assert.equal(await readFile(path.join(poolDir(home), "mermaid-lead.md"), "utf8"), "v2\n");

      // 删掉池文件再跑一轮：missing 也会补发。
      await rm(path.join(poolDir(home), "mermaid-lead.md"));
      const missing = await reconcileExpertStore({ homeDir: home });
      assert.deepEqual(missing.republished, ["mermaid-lead.md"]);
      assert.equal(await readFile(path.join(poolDir(home), "mermaid-lead.md"), "utf8"), "v2\n");
    });
  });

  it("agent-id-conflict：先到先得，冲突方不收编不 publish，只告警", async () => {
    await withHome(async (home) => {
      await writePackage(home, "installed", "a", teamManifest("a", "dup", []), { dup: "A\n" });
      await writePackage(home, "personal", "b", teamManifest("b", "dup", []), { dup: "B\n" });

      const result = await reconcileExpertStore({ homeDir: home });
      assert.deepEqual(result.conflicts, [
        { fileName: "dup.md", holder: "installed:a", conflicting: "personal:b" },
      ]);
      assert.deepEqual(result.adopted, ["installed:a"]);
      assert.deepEqual(result.errors, []);
      assert.equal(await readFile(path.join(poolDir(home), "dup.md"), "utf8"), "A\n");
      const catalog = await readExpertCatalog({ homeDir: home });
      assert.deepEqual(Object.keys(catalog.entries), ["installed:a"]);
    });
  });

  it("skip-invalid-package：无法解析的包不收编也不删除", async () => {
    await withHome(async (home) => {
      const dir = await writePackage(home, "installed", "broken", { slug: "different-slug", type: "expert", agent: { id: "x" } });

      const result = await reconcileExpertStore({ homeDir: home });
      assert.deepEqual(result.skippedInvalid, ["installed:broken"]);
      assert.deepEqual(result.errors, []);
      assert.equal(existsSync(dir), true);
      // 没有可收编的包，不制造空索引文件。
      assert.equal(await readExpertCatalog({ homeDir: home }), null);
    });
  });

  it("幂等：完整一轮后再跑全部 noop", async () => {
    await withHome(async (home) => {
      await writePackage(home, "installed", "bid", teamManifest("bid", "bid-lead", ["bid-writer"]), {
        "bid-lead": "lead\n",
        "bid-writer": "writer\n",
      });
      await writePoolFile(home, "stray.md", "stray\n");

      const first = await reconcileExpertStore({ homeDir: home });
      assert.deepEqual(first.adopted, ["installed:bid"]);
      assert.deepEqual(first.orphansRemoved, ["stray.md"]);
      assert.deepEqual(first.errors, []);

      const second = await reconcileExpertStore({ homeDir: home });
      assert.deepEqual(second, {
        ok: true,
        purged: [],
        adopted: [],
        dropped: [],
        republished: [],
        toolsRepublished: [],
        staleToolsRemoved: [],
        orphansRemoved: [],
        conflicts: [],
        toolConflicts: [],
        skippedInvalid: [],
        baseline: second.baseline,
        errors: [],
      });
      assert.equal(second.baseline.changed, false);
      // deny 基线保持，不被 noop 轮清掉。
      const config = await readEngineConfig(home);
      assert.deepEqual(config.permission.subagent, { "bid-writer": "deny" });
    });
  });

  it("索引损坏：垫空索引后逐包收编，磁盘上的包不丢", async () => {
    await withHome(async (home) => {
      await writePackage(home, "installed", "bid", teamManifest("bid", "bid-lead", ["bid-writer"]), {
        "bid-lead": "lead\n",
        "bid-writer": "writer\n",
      });
      await mkdir(expertsDir(home), { recursive: true });
      await writeFile(path.join(expertsDir(home), ".catalog-cache.json"), "{damaged", "utf8");

      const result = await reconcileExpertStore({ homeDir: home });
      assert.deepEqual(result.adopted, ["installed:bid"]);
      const catalog = await readExpertCatalog({ homeDir: home });
      assert.ok(catalog.entries["installed:bid"]);
    });
  });
});

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import {
  EXPERT_CATALOG_SCHEMA_VERSION,
  buildExpertCatalogFromDisk,
  catalogEntryId,
  normalizeExpertCustomToolPath,
  planExpertCatalogReconcile,
  readExpertCatalog,
  readExpertCatalogOrRebuild,
  readExpertPackageManifest,
  scanExpertPackages,
  scanGlobalAgentPool,
  scanGlobalToolPool,
  upsertExpertCatalogEntry,
  writeExpertCatalog,
} from "./expert-catalog.mjs";

async function withHome(run) {
  const home = await mkdtemp(path.join(os.tmpdir(), "mw-expert-catalog-"));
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

const soloManifest = (slug, agentId) => ({
  slug,
  type: "expert",
  name: "合同审查专家",
  agent: { id: agentId, title: "合同审查" },
});

const teamManifest = (slug, primaryId, subIds) => ({
  slug,
  type: "team",
  name: "投标专家团",
  primary_agent: { id: primaryId, title: "投标统筹" },
  subagents: subIds.map((id) => ({ id, title: id })),
});

describe("expert.json → 索引身份解析", () => {
  it("解析单成员专家与多成员专家团", async () => {
    await withHome(async (home) => {
      const soloDir = await writePackage(home, "installed", "contract", soloManifest("contract", "contract-reviewer"), {
        "contract-reviewer": "solo\n",
      });
      const teamDir = await writePackage(
        home,
        "personal",
        "bid",
        teamManifest("bid", "bid-lead", ["bid-writer", "bid-pricer"]),
        { "bid-lead": "lead\n", "bid-writer": "writer\n", "bid-pricer": "pricer\n" },
      );

      const solo = await readExpertPackageManifest(soloDir, "contract");
      assert.equal(solo.packageType, "expert");
      assert.equal(solo.primaryAgentId, "contract-reviewer");
      assert.deepEqual(solo.subagentIds, []);
      assert.equal(solo.memberCount, 1);

      const team = await readExpertPackageManifest(teamDir, "bid");
      assert.equal(team.packageType, "team");
      assert.equal(team.primaryAgentId, "bid-lead");
      assert.deepEqual(team.subagentIds, ["bid-writer", "bid-pricer"]);
      assert.deepEqual(team.agentIds, ["bid-lead", "bid-writer", "bid-pricer"]);
      assert.equal(team.memberCount, 3);
    });
  });

  it("解析并规范化 custom tool 声明，拒绝越界与同名映射", async () => {
    await withHome(async (home) => {
      const tools = { "contract/validate.ts": "export default {};\n" };
      const dir = await writePackage(
        home,
        "installed",
        "contract",
        withTools(soloManifest("contract", "contract-reviewer"), tools),
        { "contract-reviewer": "solo\n" },
        tools,
      );
      const manifest = await readExpertPackageManifest(dir, "contract");
      assert.deepEqual(manifest.customTools, [{
        relativePath: "contract/validate.ts",
        toolName: "validate",
        content: tools["contract/validate.ts"],
      }]);
      assert.deepEqual(normalizeExpertCustomToolPath("nested/run.js"), {
        relativePath: "nested/run.js",
        toolName: "run",
      });
      assert.throws(() => normalizeExpertCustomToolPath("../run.js"), /path traversal/);

      await writeFile(path.join(dir, "expert.json"), JSON.stringify(withTools(
        soloManifest("contract", "contract-reviewer"),
        { "a/run.js": "a", "b/run.ts": "b" },
      )), "utf8");
      assert.equal(await readExpertPackageManifest(dir, "contract"), null);
    });
  });

  it("目录名与 expert.json.slug 不符时判为无效包", async () => {
    await withHome(async (home) => {
      const dir = await writePackage(home, "installed", "on-disk", soloManifest("in-json", "a"), { a: "x\n" });
      assert.equal(await readExpertPackageManifest(dir, "on-disk"), null);
    });
  });

  it("缺主 agent id 或 type 非法时判为无效包", async () => {
    await withHome(async (home) => {
      const noAgent = await writePackage(home, "installed", "no-agent", { slug: "no-agent", type: "expert" });
      assert.equal(await readExpertPackageManifest(noAgent, "no-agent"), null);
      const badType = await writePackage(home, "installed", "bad-type", {
        slug: "bad-type",
        type: "plugin",
        agent: { id: "x" },
      });
      assert.equal(await readExpertPackageManifest(badType, "bad-type"), null);
    });
  });
});

describe("索引读写", () => {
  it("不存在与损坏都返回 null（交由重建），损坏时告警不静默", async () => {
    await withHome(async (home) => {
      assert.equal(await readExpertCatalog({ homeDir: home }), null);

      await mkdir(expertsDir(home), { recursive: true });
      await writeFile(path.join(expertsDir(home), ".catalog-cache.json"), "{damaged", "utf8");
      const warnings = [];
      const originalWarn = console.warn;
      console.warn = (...args) => warnings.push(args.join(" "));
      try {
        assert.equal(await readExpertCatalog({ homeDir: home }), null);
      } finally {
        console.warn = originalWarn;
      }
      assert.equal(warnings.length, 1);
      assert.match(warnings[0], /\.catalog-cache\.json/);
    });
  });

  it("schema 版本不认识时返回 null 而不是硬塞旧结构", async () => {
    await withHome(async (home) => {
      await mkdir(expertsDir(home), { recursive: true });
      await writeFile(
        path.join(expertsDir(home), ".catalog-cache.json"),
        JSON.stringify({ schemaVersion: 99, entries: {} }),
        "utf8",
      );
      assert.equal(await readExpertCatalog({ homeDir: home }), null);
    });
  });

  it("写入后可读回，schemaVersion 由写入方钉死", async () => {
    await withHome(async (home) => {
      await writeExpertCatalog({ entries: { "installed:a": { id: "installed:a" } } }, { homeDir: home });
      const roundTrip = await readExpertCatalog({ homeDir: home });
      assert.equal(roundTrip.schemaVersion, EXPERT_CATALOG_SCHEMA_VERSION);
      assert.deepEqual(Object.keys(roundTrip.entries), ["installed:a"]);
    });
  });
});

describe("从磁盘重建索引", () => {
  it("三类来源都被扫到，条目内容来自包目录", async () => {
    await withHome(async (home) => {
      await writePackage(home, "installed", "contract", soloManifest("contract", "contract-reviewer"), {
        "contract-reviewer": "solo\n",
      });
      await writePackage(home, "personal", "bid", teamManifest("bid", "bid-lead", ["bid-writer"]), {
        "bid-lead": "lead\n",
        "bid-writer": "writer\n",
      });
      await writePackage(home, "preset", "mermaid", soloManifest("mermaid", "mermaid-expert"), {
        "mermaid-expert": "preset\n",
      });

      const catalog = await buildExpertCatalogFromDisk({ homeDir: home });
      assert.deepEqual(Object.keys(catalog.entries).sort(), [
        "installed:contract",
        "personal:bid",
        "preset:mermaid",
      ]);

      const team = catalog.entries["personal:bid"];
      assert.equal(team.packageType, "team");
      assert.equal(team.status, "installed");
      assert.equal(team.packagePath, "personal/bid");
      assert.deepEqual(team.subagentIds, ["bid-writer"]);
      assert.deepEqual(
        team.globalAgentFiles.map((file) => file.fileName).sort(),
        ["bid-lead.md", "bid-writer.md"],
      );
      assert.ok(team.globalAgentFiles.every((file) => /^[0-9a-f]{64}$/.test(file.digest)));
    });
  });

  it("装到一半的包（.installing 残留）不进索引", async () => {
    await withHome(async (home) => {
      const dir = await writePackage(home, "installed", "half", soloManifest("half", "half-agent"), {
        "half-agent": "x\n",
      });
      await writeFile(path.join(dir, ".installing"), "", "utf8");
      const catalog = await buildExpertCatalogFromDisk({ homeDir: home });
      assert.deepEqual(Object.keys(catalog.entries), []);
    });
  });

  it("assetId / installedAt 无法从磁盘派生，从旧索引继承", async () => {
    await withHome(async (home) => {
      await writePackage(home, "installed", "contract", soloManifest("contract", "contract-reviewer"), {
        "contract-reviewer": "solo\n",
      });
      const previous = {
        entries: {
          "installed:contract": {
            assetId: "asset-7",
            packageVersion: "1.2.0",
            installedAt: "2026-01-01T00:00:00.000Z",
          },
        },
      };
      const catalog = await buildExpertCatalogFromDisk({ homeDir: home, previous });
      const entry = catalog.entries["installed:contract"];
      assert.equal(entry.assetId, "asset-7");
      assert.equal(entry.packageVersion, "1.2.0");
      assert.equal(entry.installedAt, "2026-01-01T00:00:00.000Z");
    });
  });

  it("包内容变化会改变 packageRevision", async () => {
    await withHome(async (home) => {
      const dir = await writePackage(home, "installed", "contract", soloManifest("contract", "contract-reviewer"), {
        "contract-reviewer": "v1\n",
      });
      const before = await buildExpertCatalogFromDisk({ homeDir: home });
      await writeFile(path.join(dir, ".opencode", "agents", "contract-reviewer.md"), "v2\n", "utf8");
      const after = await buildExpertCatalogFromDisk({ homeDir: home });
      assert.notEqual(
        before.entries["installed:contract"].packageRevision,
        after.entries["installed:contract"].packageRevision,
      );
    });
  });
});

describe("全局池扫描", () => {
  it("池不存在时返回空，只认 .md", async () => {
    await withHome(async (home) => {
      assert.deepEqual(await scanGlobalAgentPool({ homeDir: home }), []);
      await mkdir(poolDir(home), { recursive: true });
      await writeFile(path.join(poolDir(home), "a.md"), "a\n", "utf8");
      await writeFile(path.join(poolDir(home), "notes.txt"), "x\n", "utf8");
      const files = await scanGlobalAgentPool({ homeDir: home });
      assert.deepEqual(files.map((file) => file.fileName), ["a.md"]);
    });
  });

  it("递归扫描全局 custom tools，但不把未知文件判为可删除资产", async () => {
    await withHome(async (home) => {
      await mkdir(path.join(toolsDir(home), "nested"), { recursive: true });
      await writeFile(path.join(toolsDir(home), "nested", "run.ts"), "export default {};\n", "utf8");
      await writeFile(path.join(toolsDir(home), "README.md"), "keep\n", "utf8");
      const files = await scanGlobalToolPool({ toolPoolDir: toolsDir(home) });
      assert.equal(files.length, 1);
      assert.equal(files[0].relativePath, "nested/run.ts");
      assert.equal(files[0].toolName, "run");
    });
  });
});

describe("对账计划（纯函数，PRD §5.3 五种场景）", () => {
  const pkg = (kind, slug, agentFiles, extra = {}) => ({
    kind,
    slug,
    packageDir: `/pkgs/${kind}/${slug}`,
    installing: false,
    manifest: { slug, packageType: "expert", agentIds: agentFiles.map((file) => file.agentId) },
    agentFiles,
    toolFiles: [],
    ...extra,
  });
  const file = (agentId, digest) => ({ agentId, fileName: `${agentId}.md`, digest });
  const tool = (relativePath, digest) => ({
    relativePath,
    toolName: path.posix.basename(relativePath, path.posix.extname(relativePath)),
    digest,
  });

  it("包目录存在、索引无条目 → 收编", () => {
    const { actions, entries } = planExpertCatalogReconcile({
      packages: [pkg("installed", "a", [file("a1", "d1")])],
      catalog: { entries: {} },
      poolFiles: [{ fileName: "a1.md", digest: "d1" }],
    });
    assert.deepEqual(
      actions.map((action) => action.type),
      ["adopt-package"],
    );
    assert.deepEqual(Object.keys(entries), []);
  });

  it("索引有条目、包目录消失 → 删条目并连带清池文件", () => {
    const { actions, entries } = planExpertCatalogReconcile({
      packages: [],
      catalog: {
        entries: {
          "installed:gone": { id: "installed:gone", globalAgentFiles: [file("g1", "d1")] },
        },
      },
      poolFiles: [{ fileName: "g1.md", digest: "d1" }],
    });
    const drop = actions.find((action) => action.type === "drop-entry");
    assert.deepEqual(drop.removeAgentFiles, ["g1.md"]);
    assert.deepEqual(Object.keys(entries), []);
    // 条目被删后该文件即无人认领，同一轮里也应被列为孤儿。
    assert.ok(actions.some((action) => action.type === "remove-orphan-agent" && action.fileName === "g1.md"));
  });

  it(".installing 残留 → 清整个包目录，且不留索引条目", () => {
    const { actions, entries } = planExpertCatalogReconcile({
      packages: [{ ...pkg("installed", "half", []), installing: true, manifest: null }],
      catalog: { entries: { "installed:half": { id: "installed:half", globalAgentFiles: [] } } },
      poolFiles: [],
    });
    assert.ok(actions.some((action) => action.type === "purge-crashed-install" && action.slug === "half"));
    assert.deepEqual(Object.keys(entries), []);
  });

  it("池内无人认领的 .md → 孤儿删除", () => {
    const { actions } = planExpertCatalogReconcile({
      packages: [pkg("installed", "a", [file("a1", "d1")])],
      catalog: { entries: { "installed:a": { id: "installed:a", globalAgentFiles: [file("a1", "d1")] } } },
      poolFiles: [
        { fileName: "a1.md", digest: "d1" },
        { fileName: "stray.md", digest: "dx" },
      ],
    });
    assert.deepEqual(
      actions.filter((action) => action.type === "remove-orphan-agent").map((action) => action.fileName),
      ["stray.md"],
    );
  });

  it("池内 digest 漂移或文件缺失 → republish，并区分原因", () => {
    const catalog = { entries: { "installed:a": { id: "installed:a", globalAgentFiles: [file("a1", "d1")] } } };
    const drift = planExpertCatalogReconcile({
      packages: [pkg("installed", "a", [file("a1", "d1")])],
      catalog,
      poolFiles: [{ fileName: "a1.md", digest: "STALE" }],
    });
    assert.deepEqual(
      drift.actions.filter((action) => action.type === "republish-agents").map((action) => action.reason),
      ["drift"],
    );

    const missing = planExpertCatalogReconcile({
      packages: [pkg("installed", "a", [file("a1", "d1")])],
      catalog,
      poolFiles: [],
    });
    assert.deepEqual(
      missing.actions.filter((action) => action.type === "republish-agents").map((action) => action.reason),
      ["missing"],
    );
  });

  // 回归：期望文件必须取自磁盘扫描而非索引，否则刚收编的包的池文件会被当孤儿删掉。
  it("新收编包的池文件不被误判为孤儿", () => {
    const { actions } = planExpertCatalogReconcile({
      packages: [pkg("installed", "fresh", [file("f1", "d1")])],
      catalog: { entries: {} },
      poolFiles: [{ fileName: "f1.md", digest: "d1" }],
    });
    assert.equal(actions.some((action) => action.type === "remove-orphan-agent"), false);
    assert.equal(actions.some((action) => action.type === "republish-agents"), false);
  });

  it("两个包发布同名 agentId → 报冲突，先到先得", () => {
    const { actions } = planExpertCatalogReconcile({
      packages: [
        pkg("installed", "a", [file("dup", "d1")]),
        pkg("personal", "b", [file("dup", "d2")]),
      ],
      catalog: { entries: {} },
      poolFiles: [{ fileName: "dup.md", digest: "d1" }],
    });
    const conflict = actions.find((action) => action.type === "agent-id-conflict");
    assert.equal(conflict.holder, catalogEntryId("installed", "a"));
    assert.equal(conflict.conflicting, catalogEntryId("personal", "b"));
    assert.equal(actions.some((action) => action.type === "remove-orphan-agent"), false);
  });

  it("custom tool 缺失或 drift 时只重刷 catalog 已拥有的路径", () => {
    const owned = tool("a/run.js", "d1");
    const catalog = { entries: { "installed:a": { id: "installed:a", globalToolFiles: [owned] } } };
    const missing = planExpertCatalogReconcile({
      packages: [pkg("installed", "a", [file("a1", "a1")], { toolFiles: [owned] })],
      catalog,
      poolFiles: [{ fileName: "a1.md", digest: "a1" }],
      toolPoolFiles: [],
    });
    assert.deepEqual(
      missing.actions.filter((action) => action.type === "republish-tools").map((action) => action.reason),
      ["missing"],
    );

    const drift = planExpertCatalogReconcile({
      packages: [pkg("installed", "a", [file("a1", "a1")], { toolFiles: [owned] })],
      catalog,
      poolFiles: [{ fileName: "a1.md", digest: "a1" }],
      toolPoolFiles: [{ ...owned, digest: "stale" }],
    });
    assert.deepEqual(
      drift.actions.filter((action) => action.type === "republish-tools").map((action) => action.reason),
      ["drift"],
    );
  });

  it("未知用户全局工具不被删除或覆盖，并阻断同名包工具", () => {
    const declared = tool("package/run.ts", "package");
    const { actions } = planExpertCatalogReconcile({
      packages: [pkg("personal", "recorder", [file("lead", "lead")], { toolFiles: [declared] })],
      catalog: { entries: {} },
      poolFiles: [{ fileName: "lead.md", digest: "lead" }],
      toolPoolFiles: [tool("user/run.js", "user")],
    });
    assert.ok(actions.some((action) =>
      action.type === "external-tool-conflict" && action.id === "personal:recorder"));
    assert.equal(actions.some((action) => action.type === "remove-orphan-tool"), false);
    assert.equal(actions.some((action) => action.type === "republish-tools"), false);
  });

  it("两个包的不同路径映射同一 tool name 时先到先得", () => {
    const { actions } = planExpertCatalogReconcile({
      packages: [
        pkg("installed", "a", [file("a", "a")], { toolFiles: [tool("a/run.js", "d1")] }),
        pkg("personal", "b", [file("b", "b")], { toolFiles: [tool("b/run.ts", "d2")] }),
      ],
      catalog: { entries: {} },
      poolFiles: [{ fileName: "a.md", digest: "a" }, { fileName: "b.md", digest: "b" }],
      toolPoolFiles: [],
    });
    const conflict = actions.find((action) => action.type === "tool-name-conflict");
    assert.equal(conflict.toolName, "run");
    assert.equal(conflict.holder, "installed:a");
    assert.equal(conflict.conflicting, "personal:b");
  });

  it("包移除声明或目录消失时，仅回收旧索引明确拥有的 custom tool", () => {
    const old = tool("a/old.js", "old");
    const live = planExpertCatalogReconcile({
      packages: [pkg("installed", "a", [file("a", "a")], { toolFiles: [] })],
      catalog: { entries: { "installed:a": { id: "installed:a", globalToolFiles: [old] } } },
      poolFiles: [{ fileName: "a.md", digest: "a" }],
      toolPoolFiles: [old],
    });
    assert.ok(live.actions.some((action) =>
      action.type === "remove-stale-tool" && action.file.relativePath === "a/old.js"));

    const gone = planExpertCatalogReconcile({
      packages: [],
      catalog: { entries: { "installed:a": { id: "installed:a", globalToolFiles: [old] } } },
      poolFiles: [],
      toolPoolFiles: [old, tool("user/keep.js", "keep")],
    });
    const drop = gone.actions.find((action) => action.type === "drop-entry");
    assert.deepEqual(drop.removeToolFiles, [old]);
    assert.equal(gone.actions.some((action) => action.type === "remove-orphan-tool"), false);
  });

  it("解析失败的包既不收编也不清理，只标记跳过", () => {
    const { actions, entries } = planExpertCatalogReconcile({
      packages: [{ ...pkg("installed", "broken", []), manifest: null }],
      catalog: { entries: {} },
      poolFiles: [],
    });
    assert.deepEqual(actions.map((action) => action.type), ["skip-invalid-package"]);
    assert.deepEqual(Object.keys(entries), []);
  });
});

describe("磁盘扫描", () => {
  it("扫描结果带 installing 标记与 agentFiles", async () => {
    await withHome(async (home) => {
      await writePackage(home, "installed", "ok", soloManifest("ok", "ok-agent"), { "ok-agent": "x\n" });
      const halfDir = await writePackage(home, "installed", "half", soloManifest("half", "half-agent"), {
        "half-agent": "x\n",
      });
      await writeFile(path.join(halfDir, ".installing"), "", "utf8");

      const packages = await scanExpertPackages({ homeDir: home });
      const byslug = Object.fromEntries(packages.map((entry) => [entry.slug, entry]));
      assert.equal(byslug.ok.installing, false);
      assert.deepEqual(byslug.ok.agentFiles.map((f) => f.fileName), ["ok-agent.md"]);
      assert.equal(byslug.half.installing, true);
      assert.equal(byslug.half.manifest, null);
      assert.deepEqual(byslug.half.agentFiles, []);
    });
  });
});

describe("安装期 upsert", () => {
  it("以磁盘包目录为准写入条目，并记录显式传入的资产身份", async () => {
    await withHome(async (home) => {
      await writePackage(home, "installed", "contract", soloManifest("contract", "contract-reviewer"), {
        "contract-reviewer": "solo\n",
      });

      const entry = await upsertExpertCatalogEntry({
        kind: "installed",
        slug: "contract",
        assetId: "asset-9",
        packageVersion: "1.2.0",
        homeDir: home,
      });
      assert.equal(entry.id, "installed:contract");
      assert.equal(entry.assetId, "asset-9");
      assert.equal(entry.packageVersion, "1.2.0");
      assert.equal(entry.status, "installed");
      assert.deepEqual(entry.globalAgentFiles.map((f) => f.fileName), ["contract-reviewer.md"]);

      const catalog = await readExpertCatalog({ homeDir: home });
      assert.equal(catalog.entries["installed:contract"].assetId, "asset-9");
    });
  });

  it("重复 upsert 保留 installedAt、覆盖资产身份；包无效时返回 null 且不动索引", async () => {
    await withHome(async (home) => {
      await writePackage(home, "installed", "contract", soloManifest("contract", "contract-reviewer"), {
        "contract-reviewer": "solo\n",
      });
      const first = await upsertExpertCatalogEntry({
        kind: "installed",
        slug: "contract",
        assetId: "asset-9",
        packageVersion: "1.2.0",
        homeDir: home,
      });
      const second = await upsertExpertCatalogEntry({
        kind: "installed",
        slug: "contract",
        assetId: "asset-10",
        packageVersion: "2.0.0",
        homeDir: home,
      });
      assert.equal(second.installedAt, first.installedAt);
      assert.equal(second.assetId, "asset-10");
      assert.equal(second.packageVersion, "2.0.0");

      const before = await readExpertCatalog({ homeDir: home });
      const missing = await upsertExpertCatalogEntry({
        kind: "installed",
        slug: "not-on-disk",
        assetId: "asset-x",
        packageVersion: "1.0.0",
        homeDir: home,
      });
      assert.equal(missing, null);
      const after = await readExpertCatalog({ homeDir: home });
      assert.deepEqual(Object.keys(after.entries), Object.keys(before.entries));
    });
  });

  it("索引损坏时先全量重建再合入新条目", async () => {
    await withHome(async (home) => {
      await writePackage(home, "personal", "mine", soloManifest("mine", "mine-agent"), { "mine-agent": "m\n" });
      await writePackage(home, "installed", "contract", soloManifest("contract", "contract-reviewer"), {
        "contract-reviewer": "solo\n",
      });
      await mkdir(expertsDir(home), { recursive: true });
      await writeFile(path.join(expertsDir(home), ".catalog-cache.json"), "{damaged", "utf8");

      const entry = await upsertExpertCatalogEntry({
        kind: "installed",
        slug: "contract",
        assetId: "asset-9",
        packageVersion: "1.2.0",
        homeDir: home,
      });
      assert.equal(entry.slug, "contract");
      const catalog = await readExpertCatalog({ homeDir: home });
      assert.ok(catalog.entries["personal:mine"]);
      assert.ok(catalog.entries["installed:contract"]);
    });
  });
});

describe("readExpertCatalogOrRebuild", () => {
  it("索引缺失时从磁盘重建，且只重建不落盘", async () => {
    await withHome(async (home) => {
      await writePackage(home, "installed", "contract", soloManifest("contract", "contract-reviewer"), {
        "contract-reviewer": "solo\n",
      });

      const catalog = await readExpertCatalogOrRebuild({ homeDir: home });
      assert.ok(catalog.entries["installed:contract"]);
      // 重建结果是内存态：磁盘上依然没有索引文件，直读仍是 null。
      assert.equal(await readExpertCatalog({ homeDir: home }), null);
    });
  });

  it("索引损坏时告警后从磁盘重建", async () => {
    await withHome(async (home) => {
      await writePackage(home, "preset", "bid", soloManifest("bid", "bid-lead"), { "bid-lead": "lead\n" });
      await mkdir(expertsDir(home), { recursive: true });
      await writeFile(path.join(expertsDir(home), ".catalog-cache.json"), "{damaged", "utf8");

      const catalog = await readExpertCatalogOrRebuild({ homeDir: home });
      assert.ok(catalog.entries["preset:bid"]);
    });
  });

  it("索引正常时直读，不重建（保留无法从磁盘派生的字段）", async () => {
    await withHome(async (home) => {
      await writePackage(home, "installed", "contract", soloManifest("contract", "contract-reviewer"), {
        "contract-reviewer": "solo\n",
      });
      // 写一份带 assetId 的索引：assetId 无法从磁盘派生，若被重建就会丢。
      await writeExpertCatalog({
        entries: {
          "installed:contract": {
            id: "installed:contract",
            kind: "installed",
            slug: "contract",
            assetId: "asset-42",
          },
        },
      }, { homeDir: home });

      const catalog = await readExpertCatalogOrRebuild({ homeDir: home });
      assert.equal(catalog.entries["installed:contract"].assetId, "asset-42");
    });
  });
});

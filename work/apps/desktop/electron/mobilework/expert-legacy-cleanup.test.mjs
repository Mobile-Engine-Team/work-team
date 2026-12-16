import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import { parse as parseJsonc } from "jsonc-parser";

import { mobileworkExpertMetaPath } from "@openwork/mobilework-paths";

import { cleanupExpertWorkspaceLegacy } from "./expert-legacy-cleanup.mjs";

async function withHome(run) {
  const home = await mkdtemp(path.join(os.tmpdir(), "mw-expert-legacy-"));
  try {
    return await run(home);
  } finally {
    await rm(home, { recursive: true, force: true });
  }
}

function sha256(text) {
  return createHash("sha256").update(text, "utf8").digest("hex");
}

async function writeWorkspaceFile(workspace, relative, content) {
  const file = path.join(workspace, relative);
  await mkdir(path.dirname(file), { recursive: true });
  await writeFile(file, content, "utf8");
  return file;
}

function receiptLedger(installations) {
  return JSON.stringify({ version: 1, installations }, null, 2);
}

function projectionLedger(extra) {
  return JSON.stringify(
    { version: 1, resources: {}, configObjects: {}, configLists: {}, configScalars: {}, packages: {}, ...extra },
    null,
    2,
  );
}

async function readConfig(workspace, relative = path.join(".opencode", "opencode.jsonc")) {
  return parseJsonc(await readFile(path.join(workspace, relative), "utf8"));
}

describe("工作区 legacy 清理", () => {
  it("收据台账：digest 匹配的受管 copy 删除、不符的保留；config 的 agent.* 键清除", async () => {
    await withHome(async (home) => {
      const ws = path.join(home, "ws-a");
      await writeWorkspaceFile(ws, path.join(".opencode", "agents", "foo.md"), "managed foo\n");
      await writeWorkspaceFile(ws, path.join(".opencode", "agents", "bar.md"), "user edited\n");
      await writeWorkspaceFile(
        ws,
        path.join(".mobilework-engine", "asset-preset-installations.json"),
        receiptLedger({
          "asset-1": {
            schemaVersion: 1,
            assetId: "asset-1",
            packageVersion: "1.0.0",
            primaryAgentId: "foo",
            agents: [
              { relativePath: "foo.md", digest: sha256("managed foo\n") },
              { relativePath: "bar.md", digest: sha256("original bar\n") },
            ],
            configAgents: [{ agentId: "foo", digest: "x" }],
            skills: [],
          },
        }),
      );
      await writeWorkspaceFile(
        ws,
        path.join(".opencode", "opencode.jsonc"),
        `{
  // 用户自己的注释要留住
  "agent": {
    "foo": { "mode": "primary" },
    "my-own": { "mode": "subagent" }
  },
  "model": "gateway/model"
}
`,
      );

      const result = await cleanupExpertWorkspaceLegacy({ workspacePaths: [ws], homeDir: home });
      assert.equal(result.ok, true);
      const [workspace] = result.workspaces;
      assert.deepEqual(workspace.removedAgentFiles, [path.join(ws, ".opencode", "agents", "foo.md")]);
      assert.deepEqual(workspace.keptAgentFiles, [
        { file: path.join(ws, ".opencode", "agents", "bar.md"), reason: "digest-mismatch" },
      ]);
      assert.deepEqual(workspace.removedConfigKeys, ["agent/foo"]);

      assert.equal(existsSync(path.join(ws, ".opencode", "agents", "foo.md")), false);
      assert.equal(existsSync(path.join(ws, ".opencode", "agents", "bar.md")), true);
      const config = await readConfig(ws);
      assert.deepEqual(config.agent, { "my-own": { mode: "subagent" } });
      assert.equal(config.model, "gateway/model");
      // 注释与非受管键不被 jsonc 逐 key modify 波及。
      const raw = await readFile(path.join(ws, ".opencode", "opencode.jsonc"), "utf8");
      assert.match(raw, /用户自己的注释要留住/);
      // 台账删除；目录空了 → 整目录回收。
      assert.deepEqual(workspace.removedLedgers, [path.join(ws, ".mobilework-engine", "asset-preset-installations.json")]);
      assert.equal(workspace.removedEngineDir, true);
      assert.equal(existsSync(path.join(ws, ".mobilework-engine")), false);
    });
  });

  it("无台账的工作区：.opencode/agents 与 config 一律不动", async () => {
    await withHome(async (home) => {
      const ws = path.join(home, "ws-b");
      await writeWorkspaceFile(ws, path.join(".opencode", "agents", "keep.md"), "keep\n");
      await writeWorkspaceFile(
        ws,
        path.join(".opencode", "opencode.jsonc"),
        JSON.stringify({ agent: { keep: { mode: "primary" } } }),
      );

      const result = await cleanupExpertWorkspaceLegacy({ workspacePaths: [ws], homeDir: home });
      const [workspace] = result.workspaces;
      assert.equal(workspace.ok, true);
      assert.equal(workspace.changed, false);
      assert.equal(existsSync(path.join(ws, ".opencode", "agents", "keep.md")), true);
      assert.deepEqual((await readConfig(ws)).agent, { keep: { mode: "primary" } });
    });
  });

  it("投影台账：resources/configObjects/configLists/configScalars 全口径清理", async () => {
    await withHome(async (home) => {
      const ws = path.join(home, "ws-c");
      await writeWorkspaceFile(ws, path.join(".opencode", "agents", "x.md"), "agent x\n");
      await writeWorkspaceFile(
        ws,
        path.join(".mobilework-engine", "my-expert-projections.json"),
        projectionLedger({
          resources: {
            [path.join(".opencode", "agents", "x.md")]: { slug: "mine", revision: "r1", digest: sha256("agent x\n") },
          },
          configObjects: { "mcp/server-x": { slug: "mine", revision: "r1", digest: "d" } },
          configLists: { "plugin/legacy-plugin": { slug: "mine", revision: "r1", digest: "d" } },
          configScalars: { theme: { slug: "mine", revision: "r1", digest: "d" } },
        }),
      );
      await writeWorkspaceFile(
        ws,
        path.join(".opencode", "opencode.jsonc"),
        JSON.stringify({
          mcp: { "server-x": { type: "local" }, "server-y": { type: "remote" } },
          plugin: ["legacy-plugin", "user-plugin"],
          theme: "dark",
        }),
      );

      const result = await cleanupExpertWorkspaceLegacy({ workspacePaths: [ws], homeDir: home });
      const [workspace] = result.workspaces;
      assert.equal(workspace.ok, true);
      assert.deepEqual(
        workspace.removedConfigKeys.sort(),
        ["mcp/server-x", "plugin/legacy-plugin", "theme"].sort(),
      );
      assert.equal(existsSync(path.join(ws, ".opencode", "agents", "x.md")), false);
      const config = await readConfig(ws);
      assert.deepEqual(config.mcp, { "server-y": { type: "remote" } });
      assert.deepEqual(config.plugin, ["user-plugin"]);
      assert.equal("theme" in config, false);
    });
  });

  it("对象键清空后整块删除；遍历所有存在的 config 候选文件", async () => {
    await withHome(async (home) => {
      const ws = path.join(home, "ws-d");
      await writeWorkspaceFile(
        ws,
        path.join(".mobilework-engine", "asset-preset-installations.json"),
        receiptLedger({
          "asset-1": {
            schemaVersion: 1,
            assetId: "asset-1",
            packageVersion: "1.0.0",
            primaryAgentId: "foo",
            agents: [],
            configAgents: [{ agentId: "foo", digest: "x" }],
            skills: [],
          },
        }),
      );
      await writeWorkspaceFile(
        ws,
        path.join(".opencode", "opencode.jsonc"),
        JSON.stringify({ agent: { foo: { mode: "primary" } }, model: "a/b" }),
      );
      // 同一工作区的第二个候选文件（历史 mobilework.jsonc）也要清。
      await writeWorkspaceFile(
        ws,
        "mobilework.jsonc",
        JSON.stringify({ agent: { foo: { mode: "primary" }, bar: { mode: "subagent" } } }),
      );

      const result = await cleanupExpertWorkspaceLegacy({ workspacePaths: [ws], homeDir: home });
      const [workspace] = result.workspaces;
      assert.equal(workspace.ok, true);
      assert.equal(workspace.configFiles.length, 2);

      const jsonc = await readConfig(ws);
      assert.equal("agent" in jsonc, false);
      assert.equal(jsonc.model, "a/b");
      const legacy = parseJsonc(await readFile(path.join(ws, "mobilework.jsonc"), "utf8"));
      assert.deepEqual(legacy.agent, { bar: { mode: "subagent" } });
    });
  });

  it("expert-meta.json 并进全局后删除，目录随之回收", async () => {
    await withHome(async (home) => {
      const ws = path.join(home, "ws-e");
      await writeWorkspaceFile(
        ws,
        path.join(".mobilework-engine", "my-expert-projections.json"),
        projectionLedger({}),
      );
      await writeWorkspaceFile(
        ws,
        path.join(".mobilework-engine", "expert-meta.json"),
        JSON.stringify({
          schemaVersion: 1,
          experts: { "agent-1": { assetId: "asset-A", assetName: "资产员A", updatedAt: 10 } },
        }),
      );

      const result = await cleanupExpertWorkspaceLegacy({ workspacePaths: [ws], homeDir: home });
      const [workspace] = result.workspaces;
      assert.equal(workspace.ok, true);
      assert.equal(workspace.migratedExpertMeta, 1);
      assert.equal(workspace.removedLegacyExpertMeta, true);
      assert.equal(workspace.removedEngineDir, true);
      assert.equal(existsSync(path.join(ws, ".mobilework-engine")), false);

      const global = JSON.parse(await readFile(mobileworkExpertMetaPath(home), "utf8"));
      assert.equal(global.schemaVersion, 1);
      assert.deepEqual(global.experts["agent-1"], {
        assetId: "asset-A",
        assetName: "资产员A",
        updatedAt: 10,
      });
    });
  });

  it("expert-meta 合并按 updatedAt 取新，多工作区同 agentId 不互相回退", async () => {
    await withHome(async (home) => {
      const older = path.join(home, "ws-old");
      const newer = path.join(home, "ws-new");
      for (const [ws, updatedAt, assetName] of [[older, 30, "新的"], [newer, 20, "旧的"]]) {
        await writeWorkspaceFile(
          ws,
          path.join(".mobilework-engine", "expert-meta.json"),
          JSON.stringify({
            schemaVersion: 1,
            experts: { shared: { assetId: `asset-${updatedAt}`, assetName, updatedAt } },
          }),
        );
      }

      const result = await cleanupExpertWorkspaceLegacy({
        workspacePaths: [older, newer],
        homeDir: home,
      });
      assert.equal(result.ok, true);

      // 第二个工作区的行 updatedAt 更小 → 不覆盖已并入的更新行。
      const global = JSON.parse(await readFile(mobileworkExpertMetaPath(home), "utf8"));
      assert.deepEqual(global.experts.shared, {
        assetId: "asset-30",
        assetName: "新的",
        updatedAt: 30,
      });
      for (const ws of [older, newer]) {
        assert.equal(existsSync(path.join(ws, ".mobilework-engine")), false);
      }
    });
  });

  it("expert-meta 损坏：无可迁移内容，直接删且不写全局文件", async () => {
    await withHome(async (home) => {
      const ws = path.join(home, "ws-e2");
      await writeWorkspaceFile(ws, path.join(".mobilework-engine", "expert-meta.json"), "{ not json");

      const result = await cleanupExpertWorkspaceLegacy({ workspacePaths: [ws], homeDir: home });
      const [workspace] = result.workspaces;
      assert.equal(workspace.ok, true);
      assert.equal(workspace.migratedExpertMeta, 0);
      assert.equal(workspace.removedLegacyExpertMeta, true);
      assert.equal(existsSync(path.join(ws, ".mobilework-engine")), false);
      assert.equal(existsSync(mobileworkExpertMetaPath(home)), false);
    });
  });

  it("config 损坏：该文件不动、台账保留待下轮，告警但不误判成功", async () => {
    await withHome(async (home) => {
      const ws = path.join(home, "ws-f");
      const ledgerPath = path.join(ws, ".mobilework-engine", "asset-preset-installations.json");
      await writeWorkspaceFile(
        ws,
        path.join(".mobilework-engine", "asset-preset-installations.json"),
        receiptLedger({
          "asset-1": {
            schemaVersion: 1,
            assetId: "asset-1",
            packageVersion: "1.0.0",
            primaryAgentId: "foo",
            agents: [],
            configAgents: [{ agentId: "foo", digest: "x" }],
            skills: [],
          },
        }),
      );
      await writeWorkspaceFile(ws, path.join(".opencode", "opencode.jsonc"), "{ damaged");

      const result = await cleanupExpertWorkspaceLegacy({ workspacePaths: [ws], homeDir: home });
      const [workspace] = result.workspaces;
      assert.equal(workspace.ok, false);
      assert.equal(result.ok, false);
      assert.equal(workspace.warnings.length > 0, true);
      // config 没清成 → 台账必须留，否则受管键的证据丢失。
      assert.equal(existsSync(ledgerPath), true);
      assert.equal(await readFile(path.join(ws, ".opencode", "opencode.jsonc"), "utf8"), "{ damaged");
    });
  });

  it("台账损坏：按无台账处理，不据此删任何文件", async () => {
    await withHome(async (home) => {
      const ws = path.join(home, "ws-g");
      await writeWorkspaceFile(ws, path.join(".opencode", "agents", "keep.md"), "keep\n");
      await writeWorkspaceFile(ws, path.join(".mobilework-engine", "my-expert-projections.json"), "{ broken");

      const result = await cleanupExpertWorkspaceLegacy({ workspacePaths: [ws], homeDir: home });
      const [workspace] = result.workspaces;
      assert.equal(workspace.ok, true);
      assert.equal(workspace.changed, false);
      assert.equal(existsSync(path.join(ws, ".opencode", "agents", "keep.md")), true);
    });
  });

  it("共享技能台账删除；全程幂等，二跑全部 noop", async () => {
    await withHome(async (home) => {
      const ws = path.join(home, "ws-h");
      await writeWorkspaceFile(ws, path.join(".opencode", "agents", "x.md"), "agent x\n");
      await writeWorkspaceFile(
        ws,
        path.join(".mobilework-engine", "my-expert-projections.json"),
        projectionLedger({
          resources: {
            [path.join(".opencode", "agents", "x.md")]: { slug: "mine", revision: "r1", digest: sha256("agent x\n") },
          },
        }),
      );
      const sharedLedger = path.join(home, ".mobilework", "skills", ".mobilework-expert-projections.json");
      await mkdir(path.dirname(sharedLedger), { recursive: true });
      await writeFile(sharedLedger, JSON.stringify({ version: 1, resources: {}, packages: {} }), "utf8");

      const first = await cleanupExpertWorkspaceLegacy({ workspacePaths: [ws], homeDir: home });
      assert.equal(first.ok, true);
      assert.equal(first.removedSharedLedger, true);
      assert.equal(first.workspaces[0].changed, true);
      assert.equal(existsSync(sharedLedger), false);

      const second = await cleanupExpertWorkspaceLegacy({ workspacePaths: [ws], homeDir: home });
      assert.equal(second.ok, true);
      assert.equal(second.removedSharedLedger, false);
      assert.equal(second.workspaces[0].changed, false);
      assert.equal(second.workspaces[0].removedEngineDir, false);
      assert.deepEqual(second.warnings, []);
    });
  });

  it("台账里的越界路径（..）一律拒绝删除", async () => {
    await withHome(async (home) => {
      const ws = path.join(home, "ws-i");
      const outside = await writeWorkspaceFile(ws, "notes.md", "user notes\n");
      await writeWorkspaceFile(
        ws,
        path.join(".mobilework-engine", "asset-preset-installations.json"),
        receiptLedger({
          "asset-1": {
            schemaVersion: 1,
            assetId: "asset-1",
            packageVersion: "1.0.0",
            primaryAgentId: "foo",
            agents: [{ relativePath: "../../notes.md", digest: sha256("user notes\n") }],
            configAgents: [],
            skills: [],
          },
        }),
      );

      const result = await cleanupExpertWorkspaceLegacy({ workspacePaths: [ws], homeDir: home });
      assert.equal(result.ok, true);
      assert.equal(existsSync(outside), true);
      assert.deepEqual(result.workspaces[0].removedAgentFiles, []);
    });
  });
});

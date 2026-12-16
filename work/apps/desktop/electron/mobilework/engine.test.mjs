import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { createServer } from "node:http";
import { existsSync } from "node:fs";
import { cp, mkdtemp, mkdir, readFile, readdir, rename, rm, stat, symlink, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import {
  mobileworkExpertPackageDir,
  mobileworkGlobalAgentsDir,
  mobileworkSkillsDir,
} from "@openwork/mobilework-paths";
import {
  AUTO_MODEL_ID,
  AUTO_PROVIDER_ID,
  AUTO_TARGET_MODEL_ID,
} from "@openwork/mobilework-paths/constants";

import {
  bindPersonalExpertAssetId,
  buildProviderEntry,
  buildProviderModelEntry,
  createSkill,
  EXPERT_MANAGER_REQUIRED_FILES,
  ensureExpertManagerSkill,
  finalizePresetAssetInstallation,
  inspectExpertManagerSkill,
  inspectMobileWorkSkillCreatorMigration,
  inspectSkillPackage,
  inspectPresetAssetInstallation,
  installExpert,
  installPresetZipPackage,
  installSkillPackage,
  installSkillZipPackage,
  installTeam,
  installUserSkillPackage,
  listSkillFiles,
  migrateLegacyMobileWorkSkillCreator,
  migrateMobileWorkSkillCreatorAtStartup,
  projectGlobalModelProviders,
  registerGlobalModelProvider,
  registerConnectorMcp,
  removeConnectorMcp,
  removeSkill,
  syncMyExpertPackage,
  updateSkillMetadata,
  writeSkillFile,
} from "./engine.mjs";
import {
  _resetMcpServersRegistryPath,
  setMcpServersRegistryPath,
  setMcpServersWorkspaceListProvider,
  setWorkspaceEnabled,
} from "./mcp-servers.mjs";
import {
  removeProxyProvider,
  startModelProxy,
  stopModelProxy,
} from "./model-proxy.mjs";
import {
  installSkillDirectory,
  preflightSkillDirectory,
  validateImportedSkillDirectory,
  writeSharedSkillFile,
} from "./skill-filesystem.mjs";
import { readExpertCatalog } from "./expert-catalog.mjs";
import { globalEngineConfigPath } from "./expert-global-publish.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ENGINE_PATH = path.join(HERE, "engine.mjs");

const CRC32_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let index = 0; index < 256; index += 1) {
    let value = index;
    for (let bit = 0; bit < 8; bit += 1) {
      value = (value & 1) ? (0xedb88320 ^ (value >>> 1)) : (value >>> 1);
    }
    table[index] = value >>> 0;
  }
  return table;
})();

function crc32(buffer) {
  let value = 0xffffffff;
  for (const byte of buffer) value = CRC32_TABLE[(value ^ byte) & 0xff] ^ (value >>> 8);
  return (value ^ 0xffffffff) >>> 0;
}

function createStoredZip(entries) {
  const localParts = [];
  const centralParts = [];
  let localOffset = 0;

  for (const entry of entries) {
    const name = Buffer.from(entry.name, "utf8");
    const data = Buffer.from(entry.data, "utf8");
    const checksum = crc32(data);
    const flags = 0x800;

    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(flags, 6);
    local.writeUInt32LE(checksum, 14);
    local.writeUInt32LE(data.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(name.length, 26);
    localParts.push(local, name, data);

    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(0x0314, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(flags, 8);
    central.writeUInt32LE(checksum, 16);
    central.writeUInt32LE(data.length, 20);
    central.writeUInt32LE(data.length, 24);
    central.writeUInt16LE(name.length, 28);
    central.writeUInt32LE((0o100644 << 16) >>> 0, 38);
    central.writeUInt32LE(localOffset, 42);
    centralParts.push(central, name);
    localOffset += local.length + name.length + data.length;
  }

  const centralDirectory = Buffer.concat(centralParts);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(centralDirectory.length, 12);
  end.writeUInt32LE(localOffset, 16);
  return Buffer.concat([...localParts, centralDirectory, end]);
}

async function withTemporaryHome(run) {
  const previousHome = process.env.HOME;
  const previousUserProfile = process.env.USERPROFILE;
  const previousUserSkillsDir = process.env.MOBILEWORK_USER_SKILLS_DIR;
  const previousMyExpertsDir = process.env.MOBILEWORK_MY_EXPERTS_DIR;
  const root = await mkdtemp(path.join(os.tmpdir(), "mobilework-engine-"));
  const home = path.join(root, "user-home");
  const workspace = path.join(root, "workspace");
  process.env.HOME = home;
  process.env.USERPROFILE = home;
  delete process.env.MOBILEWORK_USER_SKILLS_DIR;
  delete process.env.MOBILEWORK_MY_EXPERTS_DIR;
  try {
    await run({ root, home, workspace, skillsDir: mobileworkSkillsDir(home) });
  } finally {
    if (previousHome === undefined) delete process.env.HOME;
    else process.env.HOME = previousHome;
    if (previousUserProfile === undefined) delete process.env.USERPROFILE;
    else process.env.USERPROFILE = previousUserProfile;
    if (previousUserSkillsDir === undefined) delete process.env.MOBILEWORK_USER_SKILLS_DIR;
    else process.env.MOBILEWORK_USER_SKILLS_DIR = previousUserSkillsDir;
    if (previousMyExpertsDir === undefined) delete process.env.MOBILEWORK_MY_EXPERTS_DIR;
    else process.env.MOBILEWORK_MY_EXPERTS_DIR = previousMyExpertsDir;
    await rm(root, { recursive: true, force: true });
  }
}

/** @param {unknown} error @returns {error is Error & { code: string, recoveryPath: string }} */
function hasRecoveryPath(error) {
  return error instanceof Error
    && "code" in error
    && typeof error.code === "string"
    && "recoveryPath" in error
    && typeof error.recoveryPath === "string";
}

function skillConflictResult(id) {
  return {
    ok: false,
    errorCode: "skill_already_exists",
    id,
    error: `Skill already exists: ${id}`,
    errorId: "skillAlreadyExists",
    code: "MW105013903",
    causeCode: "skill_already_exists",
    retryable: false,
    action: "RESOLVE_BLOCKER",
  };
}

function skillInvalidResult(id, error) {
  return {
    ok: false,
    errorCode: "invalid_skill",
    id,
    error,
    errorId: "skillInvalid",
    code: "MW205010906",
    causeCode: "invalid_skill",
    retryable: false,
    action: "CHECK_INPUT",
  };
}

async function digestPath(target, root = target) {
  const entries = await readdir(target, { withFileTypes: true });
  const hash = createHash("sha256");
  for (const entry of entries.sort((left, right) => left.name.localeCompare(right.name))) {
    const absolute = path.join(target, entry.name);
    if (entry.isDirectory()) {
      hash.update(await digestPath(absolute, root));
      continue;
    }
    const relative = path.relative(root, absolute).split(path.sep).join("/");
    hash.update(relative);
    hash.update("\0");
    hash.update(await readFile(absolute));
    hash.update("\0");
  }
  return hash.digest("hex");
}

function assetZipEntries({ expertJson = null, opencodeJson = null, agents = {}, skills = {} }) {
  const entries = [];
  if (expertJson) entries.push({ name: "expert.json", data: JSON.stringify(expertJson) });
  if (opencodeJson) entries.push({ name: "opencode.json", data: JSON.stringify(opencodeJson) });
  for (const [agentId, content] of Object.entries(agents)) {
    entries.push({ name: `.opencode/agents/${agentId}.md`, data: content });
  }
  for (const [skillId, content] of Object.entries(skills)) {
    entries.push({ name: `.opencode/skills/${skillId}/SKILL.md`, data: content });
  }
  return entries;
}

const ASSET_TEAM_MANIFEST = {
  slug: "asset-team",
  type: "team",
  name: "资产专家团",
  primary_agent: { id: "asset-lead" },
  subagents: [{ id: "asset-member" }],
};

describe("asset zip installation into the unified expert store", { concurrency: false }, () => {
  it("publishes agents to the global pool, writes index and deny baseline, and leaves the workspace untouched", async () => {
    await withTemporaryHome(async ({ root, home, workspace, skillsDir }) => {
      const zip = createStoredZip(assetZipEntries({
        expertJson: ASSET_TEAM_MANIFEST,
        agents: { "asset-lead": "lead\n", "asset-member": "member\n" },
        skills: { "asset-skill": "---\nname: asset-skill\ndescription: asset\n---\n" },
      }));
      const installed = await installPresetZipPackage(workspace, zip, {
        overwrite: true,
        assetId: "asset-1",
        packageVersion: "1.0.0",
        assetName: "资产专家团",
      });
      assert.equal(installed.ok, true);
      assert.equal(installed.primaryAgentId, "asset-lead");

      const packageDir = mobileworkExpertPackageDir("installed", "asset-team", home);
      assert.equal(existsSync(path.join(packageDir, "expert.json")), true);
      assert.equal(existsSync(path.join(packageDir, ".installing")), false);

      const poolDir = mobileworkGlobalAgentsDir(home);
      assert.equal(await readFile(path.join(poolDir, "asset-lead.md"), "utf8"), "lead\n");
      assert.equal(await readFile(path.join(poolDir, "asset-member.md"), "utf8"), "member\n");

      const catalog = await readExpertCatalog({ homeDir: home });
      const entry = catalog.entries["installed:asset-team"];
      assert.equal(entry.assetId, "asset-1");
      assert.equal(entry.packageVersion, "1.0.0");
      assert.deepEqual(entry.subagentIds, ["asset-member"]);
      assert.equal(entry.globalAgentFiles.length, 2);

      const baseline = JSON.parse(await readFile(globalEngineConfigPath(home), "utf8"));
      // MobileCoder 引擎权限键为 subagent；deny 基线写 permission.subagent（旧 task 键不再写入）。
      assert.equal(baseline.permission.subagent["asset-member"], "deny");
      assert.equal(baseline.permission.subagent["asset-lead"], undefined);

      assert.equal(existsSync(path.join(skillsDir, "asset-skill", "SKILL.md")), true);

      // 工作区零写入：无 agents copy、无 config merge、无收据账本。
      assert.equal(existsSync(path.join(workspace, ".opencode")), false);
      assert.equal(existsSync(path.join(workspace, ".mobilework-engine")), false);

      const inspected = await inspectPresetAssetInstallation("asset-1", "1.0.0");
      assert.equal(inspected.ok, true);
      assert.equal(inspected.installed, true);
      assert.equal(inspected.primaryAgentId, "asset-lead");
      const mismatch = await inspectPresetAssetInstallation("asset-1", "2.0.0");
      assert.equal(mismatch.installed, false);
      assert.equal(mismatch.reason, "version-mismatch");
      assert.equal((await inspectPresetAssetInstallation("asset-2", "1.0.0")).installed, false);

      // 统一存储是用户级目录：inspect 不区分工作区（签名已无 projectDir，全局命中由上面断言覆盖）。
      const finalized = await finalizePresetAssetInstallation(
        { assetId: "asset-1", packageVersion: "1.0.0", primaryAgentId: "asset-lead" },
        "asset-lead",
      );
      assert.equal(finalized.ok, true);
      assert.equal(finalized.installed, true);
      const wrongAgent = await finalizePresetAssetInstallation(
        { assetId: "asset-1", packageVersion: "1.0.0", primaryAgentId: "asset-lead" },
        "other-agent",
      );
      assert.equal(wrongAgent.ok, false);
    });
  });

  it("replaces the package on upgrade and prunes agents the new version no longer publishes", async () => {
    await withTemporaryHome(async ({ home, workspace }) => {
      const v1 = createStoredZip(assetZipEntries({
        expertJson: ASSET_TEAM_MANIFEST,
        agents: { "asset-lead": "lead v1\n", "asset-member": "member\n" },
      }));
      const first = await installPresetZipPackage(workspace, v1, {
        overwrite: true,
        assetId: "asset-1",
        packageVersion: "1.0.0",
      });
      assert.equal(first.ok, true);

      const v2 = createStoredZip(assetZipEntries({
        expertJson: { slug: "asset-team", type: "expert", name: "资产专家团", agent: { id: "asset-lead" } },
        agents: { "asset-lead": "lead v2\n" },
      }));
      const upgraded = await installPresetZipPackage(workspace, v2, {
        overwrite: true,
        assetId: "asset-1",
        packageVersion: "2.0.0",
      });
      assert.equal(upgraded.ok, true);

      const poolDir = mobileworkGlobalAgentsDir(home);
      assert.equal(await readFile(path.join(poolDir, "asset-lead.md"), "utf8"), "lead v2\n");
      assert.equal(existsSync(path.join(poolDir, "asset-member.md")), false);

      const baseline = JSON.parse(await readFile(globalEngineConfigPath(home), "utf8"));
      assert.equal(baseline.permission?.task?.["asset-member"], undefined);

      const entry = (await readExpertCatalog({ homeDir: home })).entries["installed:asset-team"];
      assert.equal(entry.packageVersion, "2.0.0");
      assert.deepEqual(entry.subagentIds, []);
      assert.equal((await inspectPresetAssetInstallation("asset-1", "1.0.0")).installed, false);
      assert.equal((await inspectPresetAssetInstallation("asset-1", "2.0.0")).installed, true);
    });
  });

  it("rejects a package whose agentId is already published by another package", async () => {
    await withTemporaryHome(async ({ home, workspace }) => {
      const first = await installPresetZipPackage(workspace, createStoredZip(assetZipEntries({
        expertJson: { slug: "alpha", type: "expert", name: "甲", agent: { id: "shared-agent" } },
        agents: { "shared-agent": "alpha\n" },
      })), { overwrite: true, assetId: "asset-alpha", packageVersion: "1.0.0" });
      assert.equal(first.ok, true);

      const second = await installPresetZipPackage(workspace, createStoredZip(assetZipEntries({
        expertJson: { slug: "beta", type: "expert", name: "乙", agent: { id: "shared-agent" } },
        agents: { "shared-agent": "beta\n" },
      })), { overwrite: true, assetId: "asset-beta", packageVersion: "1.0.0" });
      assert.equal(second.ok, false);
      assert.match(second.error ?? "", /shared-agent/);

      const poolDir = mobileworkGlobalAgentsDir(home);
      assert.equal(await readFile(path.join(poolDir, "shared-agent.md"), "utf8"), "alpha\n");
      assert.equal(existsSync(mobileworkExpertPackageDir("installed", "beta", home)), false);
    });
  });

  it("falls back to a normalized assetName slug and synthesizes expert.json when the package has none", async () => {
    await withTemporaryHome(async ({ home, workspace }) => {
      const installed = await installPresetZipPackage(workspace, createStoredZip(assetZipEntries({
        opencodeJson: { agent: { "legacy-agent": { mode: "primary" } } },
        agents: { "legacy-agent": "legacy\n" },
      })), {
        overwrite: true,
        assetId: "asset-legacy",
        packageVersion: "1.0.0",
        assetName: "My Cool Expert",
      });
      assert.equal(installed.ok, true);
      assert.equal(installed.primaryAgentId, "legacy-agent");

      const packageDir = mobileworkExpertPackageDir("installed", "my-cool-expert", home);
      const manifest = JSON.parse(await readFile(path.join(packageDir, "expert.json"), "utf8"));
      assert.equal(manifest.slug, "my-cool-expert");
      assert.equal(manifest.type, "expert");
      assert.equal(manifest.agent.id, "legacy-agent");

      const catalog = await readExpertCatalog({ homeDir: home });
      assert.equal(catalog.entries["installed:my-cool-expert"].assetId, "asset-legacy");
      assert.equal((await inspectPresetAssetInstallation("asset-legacy", "1.0.0")).installed, true);
    });
  });

  it("rejects an expert.json slug that cannot be a package directory name", async () => {
    await withTemporaryHome(async ({ workspace }) => {
      const installed = await installPresetZipPackage(workspace, createStoredZip(assetZipEntries({
        expertJson: { slug: "Bad Slug", type: "expert", agent: { id: "bad-agent" } },
        agents: { "bad-agent": "x\n" },
      })), { overwrite: true, assetId: "asset-bad", packageVersion: "1.0.0" });
      assert.equal(installed.ok, false);
      assert.match(installed.error ?? "", /slug/);
    });
  });

  it("fails cleanly and rolls back when the global deny baseline cannot be written", async () => {
    await withTemporaryHome(async ({ home, workspace }) => {
      const configPath = globalEngineConfigPath(home);
      await mkdir(path.dirname(configPath), { recursive: true });
      await writeFile(configPath, "{ corrupt", "utf8");

      const installed = await installPresetZipPackage(workspace, createStoredZip(assetZipEntries({
        expertJson: ASSET_TEAM_MANIFEST,
        agents: { "asset-lead": "lead\n", "asset-member": "member\n" },
      })), { overwrite: true, assetId: "asset-1", packageVersion: "1.0.0" });
      assert.equal(installed.ok, false);
      assert.match(installed.error ?? "", /基线/);

      assert.equal(existsSync(mobileworkExpertPackageDir("installed", "asset-team", home)), false);
      assert.equal(existsSync(path.join(mobileworkGlobalAgentsDir(home), "asset-lead.md")), false);
      // 损坏的全局配置不被覆盖（AGENTS §2.8：损坏要告警后回落，不得无声重置）。
      assert.equal(await readFile(configPath, "utf8"), "{ corrupt");
    });
  });
});

describe("queued model projection results", { concurrency: false }, () => {
  it("preserves register and full-projection results", async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "mobilework-model-queue-"));
    try {
      const registerPath = path.join(root, "register", "providers.jsonc");
      const registered = await registerGlobalModelProvider(registerPath, {
        id: "queued-register",
        name: "Queued register",
        baseUrl: "https://example.invalid/v1",
        apiKey: "test-key",
        models: ["register-model"],
      });
      assert.deepEqual(registered, { ok: true, path: registerPath });

      const projectPath = path.join(root, "project", "providers.jsonc");
      const projected = await projectGlobalModelProviders(projectPath, [{
        id: "queued-project",
        name: "Queued project",
        baseUrl: "https://example.invalid/v1",
        apiKey: "test-key",
        modelId: "project-model",
        enabled: true,
      }], "revision-1");
      assert.equal(projected.ok, true);
      assert.deepEqual(projected.applied, ["queued-project"]);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  // 端到端守卫:inputModality 若在 projectGlobalModelProviders 的显式字段清单里漏传
  // (buildProviderModelEntry 的直连单测发现不了),providers.jsonc 就拿不到 modalities,
  // 引擎合成 capabilities.input.image=false,图片直传整体失效。
  it("projects user-declared image input through the full pipeline", async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "mobilework-model-queue-"));
    try {
      const projectPath = path.join(root, "project", "providers.jsonc");
      const projected = await projectGlobalModelProviders(projectPath, [{
        id: "vision-project",
        name: "Vision · model",
        baseUrl: "https://example.invalid/v1",
        apiKey: "test-key",
        modelId: "vision-model",
        enabled: true,
        inputModality: "image",
      }], "revision-1");
      assert.equal(projected.ok, true);
      const text = await readFile(projectPath, "utf8");
      assert.match(text, /"modalities"/);
      assert.match(text, /"image"/);
      const model = JSON.parse(text).provider["vision-project"].models["vision-model"];
      assert.deepEqual(model.modalities.output, ["text"]);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  // 端到端守卫:toolCallIndexFallback 若漏出 buildProviderEntry 的 options(引擎侧
  // 默认关闭),部分网关缺流式 index 时 AI SDK 校验失败、「模型工具调不起」的修复就
  // 不生效——与 image 守卫同理,直连单测发现不了全管线漏传。
  it("projects the streaming tool-call index fallback flag through the full pipeline", async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "mobilework-model-queue-"));
    try {
      const projectPath = path.join(root, "project", "providers.jsonc");
      const projected = await projectGlobalModelProviders(projectPath, [{
        id: "fallback-project",
        name: "Fallback · model",
        baseUrl: "https://example.invalid/v1",
        apiKey: "test-key",
        modelId: "fallback-model",
        enabled: true,
      }], "revision-1");
      assert.equal(projected.ok, true);
      const text = await readFile(projectPath, "utf8");
      const provider = JSON.parse(text).provider["fallback-project"];
      assert.equal(provider.options.toolCallIndexFallback, true);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});

describe("Auto model provider projection", { concurrency: false }, () => {
  it("registers the proxy-only Auto target without exposing it as the engine model id", async () => {
    const providerId = AUTO_PROVIDER_ID;
    const started = await startModelProxy();
    assert.equal(started.ok, true);

    try {
      const built = buildProviderEntry({
        id: providerId,
        name: "智能推荐 · 自动",
        baseUrl: "http://127.0.0.1:1/llm/v1",
        apiKey: "",
        models: [AUTO_MODEL_ID],
        auth: {
          type: "gateway",
          appId: "appid",
          appKey: "appkey",
          capability: "longshortmem",
          apiKey: "static-token",
          host: "",
          autoTargetModelId: AUTO_TARGET_MODEL_ID,
        },
      });

      assert.equal(built.ok, true);
      assert.deepEqual(Object.keys(built.entry.models), [AUTO_MODEL_ID]);
      assert.equal(built.entry.models[AUTO_MODEL_ID].name, "自动");
      assert.match(built.entry.options.baseURL, /\/p\/mw-auto$/);

      // A forged non-Auto body is rejected only when buildProviderEntry has
      // propagated autoTargetModelId into the proxy registry.
      const response = await fetch(`${built.entry.options.baseURL}/chat/completions`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ model: "dsv4", messages: [] }),
      });
      assert.equal(response.status, 400);
      assert.match((await response.json()).error, /must use model 'auto'/);
    } finally {
      removeProxyProvider(providerId);
      await Promise.race([
        stopModelProxy(),
        new Promise((resolve) => setTimeout(resolve, 2_000)),
      ]);
    }
  });
});

describe("MoMA business header projection", { concurrency: false }, () => {
  it("buildProviderEntry propagates auth.moma into the signing proxy request headers", async () => {
    // 端到端:buildProviderEntry(含 moma 标记) → 签名代理 → mock 上游回显收到的头。
    const upstream = createServer((req, res) => {
      req.resume();
      req.on("end", () => {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(
          JSON.stringify({
            domain: req.headers["x-ai-domain"] ?? null,
            industry: req.headers["x-ai-industry"] ?? null,
            scene: req.headers["x-ai-scene-name"] ?? null,
            app: req.headers["x-ai-app-name"] ?? null,
          }),
        );
      });
    });
    await new Promise((resolve) => upstream.listen(0, "127.0.0.1", () => resolve()));
    const upstreamAddress = upstream.address();
    const started = await startModelProxy();
    assert.equal(started.ok, true);

    try {
      const built = buildProviderEntry({
        id: "moma-echo-test",
        name: "MoMA · echo",
        baseUrl: `http://127.0.0.1:${typeof upstreamAddress === "object" && upstreamAddress ? upstreamAddress.port : 0}/v1`,
        apiKey: "",
        models: ["echo-model"],
        auth: {
          type: "gateway",
          appId: "appid",
          appKey: "appkey",
          capability: "",
          apiKey: "static-token",
          host: "",
          moma: true,
        },
      });
      assert.equal(built.ok, true);

      const response = await fetch(`${built.entry.options.baseURL}/chat/completions`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ model: "echo-model", messages: [] }),
      });
      const payload = await response.json();
      assert.equal(payload.domain, encodeURIComponent("研发设计领域"));
      assert.equal(payload.industry, encodeURIComponent("科创管理领域"));
      assert.equal(payload.scene, encodeURIComponent("研发需求管理"));
      assert.equal(payload.app, "MobileWork");
    } finally {
      removeProxyProvider("moma-echo-test");
      upstream.close();
      await Promise.race([
        stopModelProxy(),
        new Promise((resolve) => setTimeout(resolve, 2_000)),
      ]);
    }
  });
});

describe("Tencent GLM agent model projection", () => {
  // input = ceil(context × 0.8) + min(20000, output)，使引擎的 `input − reserved`
  // 恰好落在窗口的 80%（压缩触发线，见 engine.resolveModelLimit）。写死期望值而不是
  // 现算，改公式时要在这里显式承认。
  const supportedModels = [
    ["glm-5", 200_704, 180_564, 32_768],
    ["glm-5-0", 200_704, 180_564, 32_768],
    ["glm-5.1", 204_800, 183_840, 131_072],
    ["glm-5-1", 204_800, 183_840, 131_072],
    ["glm-5.2", 1_048_576, 858_861, 131_072],
    ["glm-5-turbo", 204_800, 183_840, 131_072],
  ];

  for (const [modelId, context, input, output] of supportedModels) {
    it(`preserves thinking and projects the GLM runtime contract for ${modelId}`, () => {
      const built = buildProviderEntry({
        id: `tencent-token-plan-${modelId}`,
        name: `腾讯 Token Plan · ${modelId}`,
        baseUrl: "https://api.lkeap.cloud.tencent.com/plan/v3",
        apiKey: "test-key",
        models: [modelId],
      });

      assert.equal(built.ok, true);
      assert.deepEqual(built.entry.models[modelId], {
        name: modelId,
        reasoning: true,
        temperature: true,
        tool_call: true,
        interleaved: { field: "reasoning_content" },
        modalities: {
          input: ["text"],
          output: ["text"],
        },
        options: {
          thinking: {
            type: "enabled",
            budgetTokens: 8_192,
          },
        },
        limit: {
          context,
          input,
          output,
        },
      });
    });
  }

  for (const baseUrl of [
    "https://api.lkeap.cloud.tencent.com/plan/v3",
    "https://tokenhub.tencentmaas.com/v1",
    "https://tokenhub-intl.tencentcloudmaas.com/v1",
  ]) {
    it(`recognizes the exact TokenHub host ${new URL(baseUrl).hostname}`, () => {
      const built = buildProviderEntry({
        id: "tencent-token-plan-glm-5-1",
        name: "腾讯 Token Plan · GLM-5.1",
        baseUrl,
        apiKey: "test-key",
        models: ["glm-5-1"],
      });

      assert.equal(built.ok, true);
      assert.equal(built.entry.models["glm-5-1"].reasoning, true);
      assert.deepEqual(built.entry.models["glm-5-1"].interleaved, {
        field: "reasoning_content",
      });
    });
  }

  it("does not apply the Tencent contract to a lookalike host", () => {
    const built = buildProviderEntry({
      id: "custom-glm",
      name: "Custom · glm-5.1",
      baseUrl: "https://api.lkeap.cloud.tencent.com.example.invalid/plan/v3",
      apiKey: "test-key",
      models: ["glm-5.1"],
    });

    assert.equal(built.ok, true);
    // 只断言「未套用腾讯合同」：无 reasoning/interleaved/options。
    // limit 按 modelId 解析，与通道无关 —— glm-5.1 有文档窗口，所以这里是真值而非兜底。
    assert.deepEqual(built.entry.models["glm-5.1"], {
      name: "glm-5.1",
      limit: { context: 204_800, input: 183_840, output: 131_072 },
    });
  });

  it("leaves the model unchanged when the provider URL is invalid", () => {
    const built = buildProviderEntry({
      id: "custom-glm",
      name: "Custom · glm-5.1",
      baseUrl: "not a URL",
      apiKey: "test-key",
      models: ["glm-5.1"],
    });

    assert.equal(built.ok, true);
    // 只断言「未套用腾讯合同」：无 reasoning/interleaved/options。
    // limit 按 modelId 解析，与通道无关 —— glm-5.1 有文档窗口，所以这里是真值而非兜底。
    assert.deepEqual(built.entry.models["glm-5.1"], {
      name: "glm-5.1",
      limit: { context: 204_800, input: 183_840, output: 131_072 },
    });
  });

  it("does not mark the unsupported multimodal GLM model as text-only", () => {
    const built = buildProviderEntry({
      id: "tencent-token-plan-glm-5v-turbo",
      name: "腾讯 Token Plan · GLM-5V-Turbo",
      baseUrl: "https://tokenhub.tencentmaas.com/v1",
      apiKey: "test-key",
      models: ["glm-5v-turbo"],
    });

    assert.equal(built.ok, true);
    assert.deepEqual(built.entry.models["glm-5v-turbo"], {
      name: "GLM-5V-Turbo",
      limit: { context: 262_144, input: 229_716, output: 32_768 },
    });
  });
});

describe("MobileWork engine skills", { concurrency: false }, () => {
  it("keeps built-in skill policies separated", async () => {
    const manifest = JSON.parse(
      await readFile(
        path.join(HERE, "..", "..", "resources", "presets", "manifest.json"),
        "utf8",
      ),
    );
    const mobileWorkSkillCreator = manifest.skills.find(
      (skill) => skill.id === "mobilework-skill-creator",
    );
    const expertManager = manifest.skills.find(
      (skill) => skill.id === "mobilework-expert-manager",
    );

    assert.equal(mobileWorkSkillCreator?.packaged, true);
    assert.equal(mobileWorkSkillCreator?.defaultEnabled, true);
    assert.equal(mobileWorkSkillCreator?.trustLevel, "official");
    assert.notEqual(mobileWorkSkillCreator?.internal, true);
    assert.notEqual(mobileWorkSkillCreator?.requiredAtStartup, true);
    assert.equal(
      manifest.skills.some((skill) => (
        skill.id === "skill-manager" || skill.id === "skill-creator"
      )),
      false,
    );
    assert.equal(expertManager?.packaged, true);
    assert.notEqual(expertManager?.internal, true);
    assert.notEqual(expertManager?.requiredAtStartup, true);
    for (const coreFile of [
      "scripts/cli_contract.py",
      "scripts/drift_backup.py",
      "scripts/install_expert.py",
      "scripts/install_state.py",
      "scripts/manager-contract.json",
      "scripts/manager_contract.py",
      "scripts/output_sanitizer.py",
      "scripts/package_snapshot.py",
      "scripts/plugin_contract.py",
      "scripts/projection_contract.py",
      "scripts/safe_input.py",
      "scripts/posix_noreplace.py",
      "scripts/secure_transaction.py",
      "scripts/windows_file_ops.py",
      "scripts/workspace_lock.py",
    ]) {
      assert.equal(EXPERT_MANAGER_REQUIRED_FILES.includes(coreFile), true);
    }
  });

  it("requires a source revision before syncing a my-experts projection", async () => {
    const result = await syncMyExpertPackage("/tmp/workspace", "contract-review", "");
    assert.ok(result);
    assert.equal(result.ok, false);
    assert.equal(result.errorCode, "expected-revision-required");
  });

  it("rejects ordinary writes to the reserved expert-manager skill id", async () => {
    const mutationAttempts = [
      (workspace) => createSkill(workspace, {
        id: "mobilework-expert-manager",
        name: "User replacement",
        description: "ordinary user replacement",
        allowedTools: [],
      }),
      (workspace) => writeSkillFile(
        workspace,
        "mobilework-expert-manager",
        "---\nname: mobilework-expert-manager\n---\nUser replacement\n",
        { overwrite: true },
      ),
      (workspace) => installSkillPackage(workspace, "mobilework-expert-manager", { overwrite: true }),
      (workspace) => updateSkillMetadata(workspace, {
        id: "mobilework-expert-manager",
        description: "ordinary user replacement",
      }),
    ];

    for (const mutate of mutationAttempts) {
      await withTemporaryHome(async ({ workspace, skillsDir }) => {
        const result = await mutate(workspace);

        assert.equal(result.ok, false);
        assert.match(result.error ?? "", /保留技能 ID/);
        assert.equal(existsSync(path.join(skillsDir, "mobilework-expert-manager")), false);
      });
    }
  });

  it("allows uninstalling and restoring the opt-in expert-manager skill", async () => {
    await withTemporaryHome(async ({ workspace, skillsDir }) => {
      await ensureExpertManagerSkill();
      const removed = await removeSkill(workspace, "mobilework-expert-manager");
      assert.equal(removed.ok, true);
      assert.equal(existsSync(path.join(skillsDir, "mobilework-expert-manager")), false);

      const restored = await ensureExpertManagerSkill();
      assert.equal(restored.ok, true);
      assert.equal(restored.action, "installed");
      assert.equal(existsSync(path.join(skillsDir, "mobilework-expert-manager", "SKILL.md")), true);
    });
  });

  it("installs, skips an identical copy, and replaces a stale expert-manager skill without a workspace", async () => {
    await withTemporaryHome(async ({ skillsDir }) => {
      const destination = path.join(skillsDir, "mobilework-expert-manager");

      const installed = await ensureExpertManagerSkill();
      const unchanged = await ensureExpertManagerSkill();
      await writeFile(path.join(destination, "SKILL.md"), "stale local copy\n", "utf8");
      const replaced = await ensureExpertManagerSkill();

      assert.deepEqual(
        [installed.action, unchanged.action, replaced.action],
        ["installed", "unchanged", "replaced"],
      );
      assert.equal(installed.id, "mobilework-expert-manager");
      for (const required of [
        "CONTEXT.md",
        "agents/openai.yaml",
        "assets/icon-large.png",
        "assets/icon-small.png",
        "docs/adr/0001-role-autonomy-permission-and-agent-mode.md",
        "scripts/cli_contract.py",
        "scripts/drift_backup.py",
        "scripts/install_expert.py",
        "scripts/install_state.py",
        "scripts/manager-contract.json",
        "scripts/manager_contract.py",
        "scripts/output_sanitizer.py",
        "scripts/package_snapshot.py",
        "scripts/plugin_contract.py",
        "scripts/projection_contract.py",
        "scripts/safe_input.py",
        "scripts/posix_noreplace.py",
        "scripts/secure_transaction.py",
        "scripts/windows_file_ops.py",
        "scripts/workspace_lock.py",
      ]) {
        assert.equal(existsSync(path.join(destination, required)), true);
      }
      assert.notEqual(await readFile(path.join(destination, "SKILL.md"), "utf8"), "stale local copy\n");
    });
  });

  it("installs and safely restores the complete bundled mobilework-skill-creator package", async () => {
    await withTemporaryHome(async ({ workspace, skillsDir }) => {
      const destination = path.join(skillsDir, "mobilework-skill-creator");

      assert.deepEqual(await inspectSkillPackage(workspace, "mobilework-skill-creator"), {
        ok: true,
        id: "mobilework-skill-creator",
        installed: false,
        valid: false,
        aligned: false,
      });

      const installed = await installSkillPackage(workspace, "mobilework-skill-creator");
      assert.deepEqual(installed, {
        ok: true,
        id: "mobilework-skill-creator",
        action: "installed",
      });
      assert.equal(existsSync(path.join(destination, "agents", "grader.md")), true);
      assert.equal(existsSync(path.join(destination, "scripts", "run_loop.py")), true);
      assert.equal(existsSync(path.join(destination, "scripts", "install_skill.py")), true);
      assert.equal(existsSync(path.join(destination, "references", "mobilework-delivery.md")), true);
      assert.equal(existsSync(path.join(destination, "references", "schemas.md")), true);
      assert.match(
        await readFile(path.join(destination, "SKILL.md"), "utf8"),
        /安装根必须由 `MOBILEWORK_SKILLS_DIR` 明确指定/,
      );
      assert.deepEqual(await inspectSkillPackage(workspace, "mobilework-skill-creator"), {
        ok: true,
        id: "mobilework-skill-creator",
        installed: true,
        valid: true,
        aligned: true,
      });

      await writeFile(
        path.join(destination, "SKILL.md"),
        "---\nname: mobilework-skill-creator\ndescription: Local version\n---\n\nLocal changes\n",
        "utf8",
      );
      const inspection = await inspectSkillPackage(workspace, "mobilework-skill-creator");
      assert.equal(inspection.valid, true);
      assert.equal(inspection.aligned, false);

      const conflict = await installSkillPackage(workspace, "mobilework-skill-creator");
      assert.deepEqual(conflict, skillConflictResult("mobilework-skill-creator"));
      assert.equal(JSON.stringify(conflict).includes(destination), false);

      const restored = await installSkillPackage(workspace, "mobilework-skill-creator", { overwrite: true });
      assert.equal(restored.action, "replaced");
      assert.equal((await inspectSkillPackage(workspace, "mobilework-skill-creator")).aligned, true);
    });
  });

  it("automatically installs the canonical creator on a clean home", async () => {
    await withTemporaryHome(async ({ workspace, skillsDir }) => {
      assert.deepEqual(await migrateMobileWorkSkillCreatorAtStartup(), {
        ok: true,
        state: "none",
        action: "installed-canonical",
      });
      assert.equal(existsSync(path.join(skillsDir, "mobilework-skill-creator", "SKILL.md")), true);
      assert.equal((await inspectSkillPackage(workspace, "mobilework-skill-creator")).aligned, true);
    });
  });

  it("updates a valid stale canonical creator before startup and skips an aligned copy", async () => {
    await withTemporaryHome(async ({ workspace, skillsDir }) => {
      assert.equal((await installSkillPackage(workspace, "mobilework-skill-creator")).ok, true);
      const canonical = path.join(skillsDir, "mobilework-skill-creator");
      await writeFile(path.join(canonical, "SKILL.md"), "---\nname: mobilework-skill-creator\ndescription: Previous bundled version\n---\n\nOld instructions\n");
      await writeFile(path.join(canonical, "obsolete.py"), "old bundled helper\n");
      assert.equal((await inspectSkillPackage(workspace, "mobilework-skill-creator")).valid, true);

      assert.deepEqual(await migrateMobileWorkSkillCreatorAtStartup(), {
        ok: true,
        state: "canonical-only",
        action: "installed-canonical",
      });
      assert.equal((await inspectSkillPackage(workspace, "mobilework-skill-creator")).aligned, true);
      assert.equal(existsSync(path.join(canonical, "obsolete.py")), false);
      const directory = await stat(canonical);
      const digest = await digestPath(canonical);
      assert.deepEqual(await migrateMobileWorkSkillCreatorAtStartup(), {
        ok: true,
        state: "canonical-only",
        action: "unchanged",
      });
      assert.equal((await stat(canonical)).ino, directory.ino);
      assert.equal(await digestPath(canonical), digest);
    });
  });

  it("automatically migrates an aligned skill-manager package and preserves its directory", async () => {
    await withTemporaryHome(async ({ workspace, skillsDir }) => {
      assert.equal((await installSkillPackage(workspace, "skill-manager")).ok, true);
      assert.deepEqual(
        {
          state: (await inspectMobileWorkSkillCreatorMigration()).state,
          legacyId: (await inspectMobileWorkSkillCreatorMigration()).legacyId,
        },
        { state: "legacy-aligned", legacyId: "skill-manager" },
      );

      assert.deepEqual(await migrateMobileWorkSkillCreatorAtStartup(), {
        ok: true,
        state: "legacy-aligned",
        action: "installed-canonical",
      });
      assert.equal(existsSync(path.join(skillsDir, "skill-manager", "SKILL.md")), true);
      assert.equal(existsSync(path.join(skillsDir, "mobilework-skill-creator", "SKILL.md")), true);
      assert.match(
        await readFile(path.join(skillsDir, "mobilework-skill-creator", "SKILL.md"), "utf8"),
        /^---\r?\nname: mobilework-skill-creator\r?\n/,
      );
      assert.equal((await inspectMobileWorkSkillCreatorMigration()).state, "both");
    });
  });

  it("still migrates the original skill-creator package when skill-manager is absent", async () => {
    await withTemporaryHome(async ({ workspace, skillsDir }) => {
      assert.equal((await installSkillPackage(workspace, "skill-creator")).ok, true);
      const inspection = await inspectMobileWorkSkillCreatorMigration();
      assert.equal(inspection.state, "legacy-aligned");
      assert.equal(inspection.legacyId, "skill-creator");

      assert.deepEqual(await migrateMobileWorkSkillCreatorAtStartup(), {
        ok: true,
        state: "legacy-aligned",
        action: "installed-canonical",
      });
      assert.equal(existsSync(path.join(skillsDir, "skill-creator", "SKILL.md")), true);
      assert.equal(existsSync(path.join(skillsDir, "mobilework-skill-creator", "SKILL.md")), true);
    });
  });

  it("offers and performs a validated migration for a modified skill-manager package", async () => {
    await withTemporaryHome(async ({ workspace, skillsDir }) => {
      const legacySkill = path.join(skillsDir, "skill-manager", "SKILL.md");
      assert.equal((await installSkillPackage(workspace, "skill-manager")).ok, true);
      const localContent = [
        "---",
        "name: skill-manager",
        "description: Local skill-manager version",
        "---",
        "",
        "# MobileWork 技能管理器",
        "",
        "Already canonical: MobileWork 技能创建器",
        "",
        "Local changes",
        "",
      ].join("\n");
      await writeFile(legacySkill, localContent, "utf8");

      assert.deepEqual(await migrateMobileWorkSkillCreatorAtStartup(), {
        ok: true,
        state: "legacy-modified",
        action: "needs-user-choice",
      });
      assert.equal(existsSync(path.join(skillsDir, "mobilework-skill-creator")), false);

      const migrated = await migrateLegacyMobileWorkSkillCreator("existing");
      assert.equal(migrated.ok, true);
      const canonicalContent = await readFile(
        path.join(skillsDir, "mobilework-skill-creator", "SKILL.md"),
        "utf8",
      );
      assert.match(canonicalContent, /name: mobilework-skill-creator/);
      assert.match(canonicalContent, /Local mobilework-skill-creator version/);
      assert.match(canonicalContent, /# MobileWork 技能创建器/);
      assert.doesNotMatch(canonicalContent, /MobileWork MobileWork 技能创建器/);
      assert.equal(await readFile(legacySkill, "utf8"), localContent);
    });
  });

  it("restores the bundled canonical package when the legacy copy is invalid", async () => {
    await withTemporaryHome(async ({ skillsDir }) => {
      const legacy = path.join(skillsDir, "skill-manager");
      await mkdir(legacy, { recursive: true });
      await writeFile(path.join(legacy, "SKILL.md"), "invalid legacy copy\n", "utf8");

      assert.deepEqual(await migrateMobileWorkSkillCreatorAtStartup(), {
        ok: true,
        state: "legacy-invalid",
        action: "installed-canonical",
      });
      assert.equal(
        await readFile(path.join(legacy, "SKILL.md"), "utf8"),
        "invalid legacy copy\n",
      );
      assert.equal(
        (await inspectSkillPackage("workspace", "mobilework-skill-creator")).aligned,
        true,
      );
    });
  });

  it("updates a stale canonical creator while preserving both legacy packages", async () => {
    await withTemporaryHome(async ({ workspace, skillsDir }) => {
      assert.equal((await installSkillPackage(workspace, "mobilework-skill-creator")).ok, true);
      assert.equal((await installSkillPackage(workspace, "skill-manager")).ok, true);
      assert.equal((await installSkillPackage(workspace, "skill-creator")).ok, true);
      const canonicalSkill = path.join(skillsDir, "mobilework-skill-creator", "SKILL.md");
      const customCanonical = [
        "---",
        "name: mobilework-skill-creator",
        "description: Canonical local version",
        "---",
        "",
        "Canonical local changes",
        "",
      ].join("\n");
      await writeFile(canonicalSkill, customCanonical, "utf8");
      const legacyDigests = await Promise.all(["skill-manager", "skill-creator"].map((id) => digestPath(path.join(skillsDir, id))));

      assert.deepEqual(await migrateMobileWorkSkillCreatorAtStartup(), {
        ok: true,
        state: "both",
        action: "installed-canonical",
      });
      assert.equal((await inspectSkillPackage(workspace, "mobilework-skill-creator")).aligned, true);
      assert.deepEqual(await Promise.all(["skill-manager", "skill-creator"].map((id) => digestPath(path.join(skillsDir, id)))), legacyDigests);
      assert.deepEqual(await migrateMobileWorkSkillCreatorAtStartup(), {
        ok: true,
        state: "both",
        action: "canonical-preferred",
      });
    });
  });

  it("keeps legacy fallback state when the canonical package is invalid", async () => {
    await withTemporaryHome(async ({ workspace, skillsDir }) => {
      assert.equal((await installSkillPackage(workspace, "skill-manager")).ok, true);
      const canonical = path.join(skillsDir, "mobilework-skill-creator");
      await mkdir(canonical, { recursive: true });
      await writeFile(path.join(canonical, "SKILL.md"), "invalid canonical copy\n", "utf8");

      assert.deepEqual(await migrateMobileWorkSkillCreatorAtStartup(), {
        ok: true,
        state: "both",
        action: "needs-canonical-repair",
      });
      assert.equal(existsSync(path.join(skillsDir, "skill-manager", "SKILL.md")), true);
      assert.equal(
        await readFile(path.join(canonical, "SKILL.md"), "utf8"),
        "invalid canonical copy\n",
      );
    });
  });

  it("cleans migration staging and preserves a valid legacy package on failure", async () => {
    await withTemporaryHome(async ({ workspace, skillsDir }) => {
      assert.equal((await installSkillPackage(workspace, "skill-manager")).ok, true);
      const legacy = path.join(skillsDir, "skill-manager");
      await writeFile(
        path.join(legacy, "SKILL.md"),
        "---\nname: skill-manager\ndescription: Local version\n---\n\nLocal changes\n",
        "utf8",
      );
      await symlink(path.join(legacy, "SKILL.md"), path.join(legacy, "linked-skill.md"));

      const result = await migrateLegacyMobileWorkSkillCreator("existing");
      assert.equal(result.ok, false);
      assert.equal(existsSync(path.join(skillsDir, "mobilework-skill-creator")), false);
      assert.match(
        await readFile(path.join(legacy, "SKILL.md"), "utf8"),
        /Local changes/,
      );
    });
  });

  it("imports, rechecks, and explicitly replaces a zipped skill without exposing paths", async () => {
    await withTemporaryHome(async ({ workspace, skillsDir }) => {
      const archive = await readFile(
        path.join(HERE, "fixtures", "zip-import-skill.zip"),
      );
      const destination = path.join(skillsDir, "zip-import-skill");

      assert.deepEqual(
        await installSkillZipPackage(workspace, archive),
        {
          ok: true,
          id: "zip-import-skill",
          action: "installed",
        },
      );
      assert.equal(
        await readFile(
          path.join(destination, "references", "example.md"),
          "utf8",
        ),
        "ZIP import fixture.\n",
      );
      assert.deepEqual(
        await installSkillZipPackage(workspace, archive),
        {
          ok: true,
          id: "zip-import-skill",
          action: "unchanged",
        },
      );

      await writeFile(
        path.join(destination, "SKILL.md"),
        "---\nname: zip-import-skill\ndescription: Local version\n---\n\nLocal changes.\n",
        "utf8",
      );
      const conflict = await installSkillZipPackage(workspace, archive);
      assert.deepEqual(conflict, skillConflictResult("zip-import-skill"));
      assert.doesNotMatch(conflict.error, /[A-Z]:\\|\/var\/|\/Users\//);

      assert.deepEqual(
        await installSkillZipPackage(workspace, archive, { overwrite: true }),
        {
          ok: true,
          id: "zip-import-skill",
          action: "replaced",
        },
      );
      assert.match(
        await readFile(path.join(destination, "SKILL.md"), "utf8"),
        /description: Exercises zipped skill installation/,
      );

      assert.deepEqual(
        await installSkillZipPackage(workspace, archive, {
          id: "asset-catalog-288",
          overwrite: true,
        }),
        skillInvalidResult(
          "asset-catalog-288",
          "SKILL.md 的 name（zip-import-skill）与技能标识（asset-catalog-288）不一致。",
        ),
      );

      const invalid = await installSkillZipPackage(
        workspace,
        Buffer.from("not-a-zip"),
      );
      assert.equal(invalid.ok, false);
      assert.equal(invalid.errorCode, "invalid_zip");
      assert.doesNotMatch(invalid.error, /[A-Z]:\\|\/var\/|\/Users\//);
    });
  });

  it("derives package identity from SKILL.md across wrapper name variants", async () => {
    await withTemporaryHome(async ({ workspace, skillsDir }) => {
      const variants = [
        {
          id: "identity-by-name",
          wrapper: "identity-by-name",
          source: "name",
        },
        {
          id: "normalized-name",
          wrapper: "Normalized Name",
          source: "normalized name",
        },
        {
          id: "archive-file-name",
          wrapper: "asset-288-v1.0.0.zip",
          source: "archive/file name",
        },
      ];

      for (const variant of variants) {
        const archive = createStoredZip([{
          name: `${variant.wrapper}/SKILL.md`,
          data: `---\nname: ${variant.id}\ndescription: Exercises ${variant.source} package identity\n---\n`,
        }]);
        assert.deepEqual(
          await installSkillZipPackage(workspace, archive),
          {
            ok: true,
            id: variant.id,
            action: "installed",
          },
        );
        assert.equal(existsSync(path.join(skillsDir, variant.id, "SKILL.md")), true);
        assert.equal(existsSync(path.join(skillsDir, variant.wrapper)), variant.id === variant.wrapper);
      }

      const repeated = createStoredZip([{
        name: "identity-by-name/SKILL.md",
        data: "---\nname: identity-by-name\ndescription: Exercises name package identity\n---\n",
      }]);
      assert.deepEqual(
        await installSkillZipPackage(workspace, repeated),
        {
          ok: true,
          id: "identity-by-name",
          action: "unchanged",
        },
      );
    });
  });

  it("rejects asset name collisions without changing preset or user skills", async () => {
    await withTemporaryHome(async ({ workspace, skillsDir }) => {
      assert.equal(
        (await installSkillPackage(workspace, "skill-creator", { overwrite: true })).ok,
        true,
      );
      const presetDestination = path.join(skillsDir, "skill-creator");
      const presetDigest = await digestPath(presetDestination);
      const presetCollision = createStoredZip([{
        name: "asset-download-v2/SKILL.md",
        data: "---\nname: skill-creator\ndescription: Untrusted replacement\n---\n",
      }]);

      assert.deepEqual(
        await installSkillZipPackage(workspace, presetCollision),
        skillConflictResult("skill-creator"),
      );
      assert.equal(await digestPath(presetDestination), presetDigest);

      const firstUserPackage = createStoredZip([{
        name: "user-asset-v1/SKILL.md",
        data: "---\nname: user-owned-skill\ndescription: Original user content\n---\n",
      }]);
      assert.deepEqual(
        await installSkillZipPackage(workspace, firstUserPackage),
        {
          ok: true,
          id: "user-owned-skill",
          action: "installed",
        },
      );
      const userDestination = path.join(skillsDir, "user-owned-skill");
      const userDigest = await digestPath(userDestination);
      const userCollision = createStoredZip([{
        name: "user-asset-v2/SKILL.md",
        data: "---\nname: user-owned-skill\ndescription: Different asset content\n---\n",
      }]);

      assert.deepEqual(
        await installSkillZipPackage(workspace, userCollision),
        skillConflictResult("user-owned-skill"),
      );
      assert.equal(await digestPath(userDestination), userDigest);
      assert.match(
        await readFile(path.join(userDestination, "SKILL.md"), "utf8"),
        /Original user content/,
      );
    });
  });

  it("installs market copies beside colliding user skills with suffixed ids", async () => {
    await withTemporaryHome(async ({ workspace, skillsDir }) => {
      const userPackage = createStoredZip([{
        name: "user-asset-v1/SKILL.md",
        data: "---\nname: shared-name\ndescription: Original user content\n---\n",
      }]);
      assert.deepEqual(
        await installSkillZipPackage(workspace, userPackage),
        { ok: true, id: "shared-name", action: "installed" },
      );
      const userDestination = path.join(skillsDir, "shared-name");
      const userDigest = await digestPath(userDestination);

      const marketSuffix = createHash("sha256").update("10086").digest("hex").slice(0, 8);
      const marketId = `shared-name-${marketSuffix}`;
      const marketArchive = createStoredZip([{
        name: "market-asset/SKILL.md",
        data: "---\nname: shared-name\ndescription: Different market content\n---\n",
      }]);

      // 携带 marketMarker：改写 SKILL.md name 并落到后缀目录，与本地同名技能共存。
      assert.deepEqual(
        await installSkillZipPackage(workspace, marketArchive, { marketMarker: "10086" }),
        { ok: true, id: marketId, action: "installed" },
      );
      const marketDestination = path.join(skillsDir, marketId);
      assert.equal(existsSync(marketDestination), true);
      assert.match(
        await readFile(path.join(marketDestination, "SKILL.md"), "utf8"),
        new RegExp(`name: ${marketId}`),
      );
      assert.match(
        await readFile(path.join(marketDestination, "SKILL.md"), "utf8"),
        /Different market content/,
      );
      assert.equal(await digestPath(userDestination), userDigest);

      // 同资产重复安装：对后缀目录幂等 unchanged，用户目录保持不变。
      assert.deepEqual(
        await installSkillZipPackage(workspace, marketArchive, { marketMarker: "10086" }),
        { ok: true, id: marketId, action: "unchanged" },
      );
      assert.equal(await digestPath(userDestination), userDigest);

      // 同资产新版本：覆盖后缀目录（replaced），用户目录仍保持不变。
      const marketUpdate = createStoredZip([{
        name: "market-asset/SKILL.md",
        data: "---\nname: shared-name\ndescription: Updated market content\n---\n",
      }]);
      assert.deepEqual(
        await installSkillZipPackage(workspace, marketUpdate, { marketMarker: "10086" }),
        { ok: true, id: marketId, action: "replaced" },
      );
      assert.match(
        await readFile(path.join(marketDestination, "SKILL.md"), "utf8"),
        /Updated market content/,
      );
      assert.equal(await digestPath(userDestination), userDigest);
    });
  });

  it("installs a market copy even when the package matches the local skill byte for byte", async () => {
    await withTemporaryHome(async ({ workspace, skillsDir }) => {
      // 用户上架后再从市场装回：市场包就是本机上传的那份，内容逐字节一致。预检对同内容
      // 目录判幂等 skip，所以共存不能依赖 skill_already_exists 触发，必须由 marker 决定。
      const archive = createStoredZip([{
        name: "asset/SKILL.md",
        data: "---\nname: shared-name\ndescription: Original user content\n---\n",
      }]);
      assert.deepEqual(
        await installSkillZipPackage(workspace, archive),
        { ok: true, id: "shared-name", action: "installed" },
      );
      const userDestination = path.join(skillsDir, "shared-name");
      const userDigest = await digestPath(userDestination);

      const marketSuffix = createHash("sha256").update("10086").digest("hex").slice(0, 8);
      const marketId = `shared-name-${marketSuffix}`;
      assert.deepEqual(
        await installSkillZipPackage(workspace, archive, { marketMarker: "10086" }),
        { ok: true, id: marketId, action: "installed" },
      );
      assert.equal(existsSync(path.join(skillsDir, marketId)), true);
      assert.equal(await digestPath(userDestination), userDigest);

      // 无 marker 的普通安装语义不变：同内容幂等 skip，不新建目录。
      assert.deepEqual(
        await installSkillZipPackage(workspace, archive),
        { ok: true, id: "shared-name", action: "unchanged" },
      );
    });
  });

  it("keeps the quoted name style when rewriting a market copy", async () => {
    await withTemporaryHome(async ({ workspace, skillsDir }) => {
      // frontmatter 用带引号的 name（合法 YAML，parseYaml 会去掉引号），改写后必须仍是
      // 引号形式，否则含 YAML 特殊字符的名称会写出非法 frontmatter。
      const archive = createStoredZip([{
        name: "asset/SKILL.md",
        data: "---\nname: 'shared-name'\ndescription: Quoted market content\n---\n",
      }]);

      const marketSuffix = createHash("sha256").update("10086").digest("hex").slice(0, 8);
      const marketId = `shared-name-${marketSuffix}`;
      assert.deepEqual(
        await installSkillZipPackage(workspace, archive, { marketMarker: "10086" }),
        { ok: true, id: marketId, action: "installed" },
      );
      assert.match(
        await readFile(path.join(skillsDir, marketId, "SKILL.md"), "utf8"),
        new RegExp(`^name: '${marketId}'$`, "m"),
      );
    });
  });

  it("rewrites only the root name line when the frontmatter nests another name", async () => {
    await withTemporaryHome(async ({ workspace, skillsDir }) => {
      // 嵌套 name（metadata 下）缩进更深，且可能排在根级 name 之前；改写必须只落在
      // 缩进最小的根级 name 上，否则根级 name 未改，二次校验会以「name 与技能标识
      // 不一致」误报。
      const archive = createStoredZip([{
        name: "asset/SKILL.md",
        data: "---\nmetadata:\n  name: nested-alias\nname: shared-name\ndescription: Nested name content\n---\n",
      }]);

      const marketSuffix = createHash("sha256").update("10086").digest("hex").slice(0, 8);
      const marketId = `shared-name-${marketSuffix}`;
      assert.deepEqual(
        await installSkillZipPackage(workspace, archive, { marketMarker: "10086" }),
        { ok: true, id: marketId, action: "installed" },
      );
      const installed = await readFile(path.join(skillsDir, marketId, "SKILL.md"), "utf8");
      assert.match(installed, new RegExp(`^name: ${marketId}$`, "m"));
      assert.match(installed, /^ {2}name: nested-alias$/m);
    });
  });

  it("rejects a market copy whose base name leaves no room for the full hash", async () => {
    await withTemporaryHome(async ({ workspace, skillsDir }) => {
      // 后缀必须放得下完整 8 位哈希：截断哈希会让同 baseId 的不同资产撞同一后缀目录
      //（该目录按 overwrite 静默替换、registry 键也相同），故宁可拒绝长名技能。
      const longName = "a".repeat(56);
      const archive = createStoredZip([{
        name: "asset/SKILL.md",
        data: `---\nname: ${longName}\ndescription: Long base name\n---\n`,
      }]);

      const result = await installSkillZipPackage(workspace, archive, { marketMarker: "10086" });
      assert.equal(result.ok, false);
      assert.equal(result.errorCode, "invalid_skill");
      assert.match(result.error, /技能名称过长/);
      assert.equal(existsSync(path.join(skillsDir, longName)), false);
    });
  });

  it("does not guess between multiple skill roots from wrapper names", async () => {
    await withTemporaryHome(async ({ workspace, skillsDir }) => {
      const archive = createStoredZip([
        {
          name: "requested-skill/SKILL.md",
          data: "---\nname: requested-skill\ndescription: First candidate\n---\n",
        },
        {
          name: "another-skill/SKILL.md",
          data: "---\nname: another-skill\ndescription: Second candidate\n---\n",
        },
      ]);

      assert.deepEqual(
        await installSkillZipPackage(workspace, archive),
        {
          ok: false,
          errorCode: "invalid_skill",
          error: "安装包中未找到 SKILL.md",
        },
      );
      assert.equal(existsSync(path.join(skillsDir, "requested-skill")), false);
      assert.equal(existsSync(path.join(skillsDir, "another-skill")), false);
    });
  });

  it("ignores transient Python caches when comparing and inspecting expert-manager skills", async () => {
    await withTemporaryHome(async ({ root, skillsDir }) => {
      const source = path.join(root, "source-skill");
      const destination = path.join(root, "installed-skill");
      for (const directory of [source, destination]) {
        await mkdir(path.join(directory, "scripts", "__pycache__"), { recursive: true });
        await writeFile(path.join(directory, "SKILL.md"), "---\nname: copied-skill\ndescription: Test skill\n---\nsame skill\n", "utf8");
      }
      await writeFile(path.join(source, "scripts", "__pycache__", "contract.pyc"), "source cache\n", "utf8");
      await writeFile(path.join(destination, "scripts", "__pycache__", "contract.pyc"), "installed cache\n", "utf8");
      await writeFile(path.join(source, "legacy.pyc"), "source legacy cache\n", "utf8");
      await writeFile(path.join(destination, "legacy.pyc"), "installed legacy cache\n", "utf8");
      await writeFile(path.join(destination, ".DS_Store"), "finder metadata\n", "utf8");

      const plan = await preflightSkillDirectory(source, destination, { overwrite: true });
      assert.equal(plan.action, "skip");

      const copiedDestination = path.join(root, "copied-skill");
      const installed = await installSkillDirectory(source, copiedDestination, {
        requiredFiles: ["SKILL.md"],
      });
      assert.equal(installed.action, "install");
      assert.equal(existsSync(path.join(copiedDestination, "scripts", "__pycache__")), false);
      assert.equal(existsSync(path.join(copiedDestination, "legacy.pyc")), false);

      await ensureExpertManagerSkill();
      const managerCache = path.join(
        skillsDir,
        "mobilework-expert-manager",
        "scripts",
        "__pycache__",
        "runtime-only.pyc",
      );
      await mkdir(path.dirname(managerCache), { recursive: true });
      await writeFile(managerCache, "runtime cache\n", "utf8");
      await writeFile(path.join(skillsDir, "mobilework-expert-manager", "runtime-only.pyc"), "runtime cache\n", "utf8");
      await writeFile(path.join(skillsDir, "mobilework-expert-manager", ".DS_Store"), "finder metadata\n", "utf8");
      const status = await inspectExpertManagerSkill();
      assert.equal(status.ok, true);
      assert.ok("installed" in status && "healthy" in status);
      assert.equal(status.installed, true);
      assert.equal(status.healthy, true);
    });
  });

  it("validates required source files before an otherwise identical install can skip", async () => {
    await withTemporaryHome(async ({ root }) => {
      const source = path.join(root, "incomplete-source");
      const destination = path.join(root, "incomplete-installed");
      await mkdir(source, { recursive: true });
      await mkdir(destination, { recursive: true });
      await writeFile(path.join(source, "SKILL.md"), "---\nname: incomplete-installed\ndescription: Test skill\n---\nincomplete skill\n", "utf8");
      await writeFile(path.join(destination, "SKILL.md"), "---\nname: incomplete-installed\ndescription: Test skill\n---\nincomplete skill\n", "utf8");

      await assert.rejects(
        installSkillDirectory(source, destination, {
          overwrite: true,
          requiredFiles: ["SKILL.md", "scripts/tool.py"],
        }),
        (error) => error instanceof Error
          && "code" in error
          && error.code === "preflight-failed"
          && /scripts\/tool\.py/.test(error.message),
      );
    });
  });

  it("does not leave a partial expert-manager skill when preparation fails", async () => {
    await withTemporaryHome(async ({ skillsDir }) => {
      const destination = path.join(skillsDir, "mobilework-expert-manager");
      const result = await ensureExpertManagerSkill({
        fileOps: {
          async cp(sourcePath, destinationPath, copyOptions) {
            await cp(sourcePath, destinationPath, copyOptions);
            throw new Error("simulated system skill copy failure");
          },
        },
      });

      assert.equal(result.ok, false);
      assert.equal(result.errorCode, "copy-failed");
      assert.match(result.error ?? "", /磁盘空间和目录权限/);
      assert.match(result.detail ?? "", /simulated system skill copy failure/);
      assert.equal(existsSync(destination), false);
      assert.equal(
        (await readdir(skillsDir)).some((name) => name.startsWith(".mobilework-expert-manager.mobilework-")),
        false,
      );
    });
  });

  it("inspects missing, stale, and healthy expert-manager installations without mutating them", async () => {
    await withTemporaryHome(async ({ skillsDir }) => {
      const destination = path.join(skillsDir, "mobilework-expert-manager");

      const missing = await inspectExpertManagerSkill();
      assert.equal(missing.ok, true);
      assert.ok("installed" in missing && "healthy" in missing);
      assert.equal(missing.installed, false);
      assert.equal(missing.healthy, false);

      await ensureExpertManagerSkill();
      const healthy = await inspectExpertManagerSkill();
      assert.equal(healthy.ok, true);
      assert.ok("installed" in healthy && "healthy" in healthy);
      assert.equal(healthy.installed, true);
      assert.equal(healthy.healthy, true);

      await writeFile(path.join(destination, "SKILL.md"), "stale local copy\n", "utf8");
      const stale = await inspectExpertManagerSkill();
      assert.equal(stale.ok, true);
      assert.ok("installed" in stale && "healthy" in stale);
      assert.equal(stale.installed, true);
      assert.equal(stale.healthy, false);
      assert.equal(await readFile(path.join(destination, "SKILL.md"), "utf8"), "stale local copy\n");
    });
  });

  it("shares one expert-manager installation across concurrent callers", async () => {
    await withTemporaryHome(async () => {
      let copyCount = 0;
      /** @type {(() => void) | undefined} */
      let releaseCopy;
      const fileOps = {
        async cp(sourcePath, destinationPath, copyOptions) {
          copyCount += 1;
          await new Promise((resolve) => {
            releaseCopy = () => resolve();
          });
          await cp(sourcePath, destinationPath, copyOptions);
        },
      };

      const first = ensureExpertManagerSkill({ fileOps });
      const second = ensureExpertManagerSkill({ fileOps });
      while (!releaseCopy) await new Promise((resolve) => setImmediate(resolve));
      releaseCopy?.();

      const [firstResult, secondResult] = await Promise.all([first, second]);
      assert.equal(firstResult.action, "installed");
      assert.deepEqual(secondResult, firstResult);
      assert.equal(copyCount, 1);
    });
  });

  it("creates, writes, packages, lists, and explicitly removes skills in the shared user directory", async () => {
    await withTemporaryHome(async ({ workspace, skillsDir }) => {
      const legacySkill = path.join(workspace, ".opencode", "skills", "legacy", "SKILL.md");
      await mkdir(path.dirname(legacySkill), { recursive: true });
      await writeFile(legacySkill, "legacy workspace skill\n", "utf8");

      const created = await createSkill(workspace, {
        id: "Created Skill",
        name: "Created Skill",
        description: "Created",
        allowedTools: ["write"],
      });
      const written = await writeSkillFile(workspace, "written", "---\nname: wrong\ndescription: Written skill\n---\nWritten\n");
      const packaged = await installSkillPackage(workspace, "chinese-official-writing");

      assert.equal(created.path, path.join(skillsDir, "created-skill", "SKILL.md"));
      assert.equal(written.path, path.join(skillsDir, "written", "SKILL.md"));
      assert.deepEqual(packaged, {
        ok: true,
        id: "chinese-official-writing",
        action: "installed",
      });
      // 点目录是安装暂存/历史残件，不得被当成技能列出。
      await mkdir(path.join(skillsDir, ".hidden.mobilework-a1b2c3", "incoming"), { recursive: true });
      assert.deepEqual(await listSkillFiles(workspace), ["chinese-official-writing", "created-skill", "written"]);
      assert.equal(existsSync(path.join(workspace, ".opencode", "skills", "created-skill")), false);
      assert.equal(await readFile(legacySkill, "utf8"), "legacy workspace skill\n");

      await removeSkill(workspace, "created-skill");
      assert.equal(existsSync(path.join(skillsDir, "created-skill")), false);
      assert.equal(await readFile(legacySkill, "utf8"), "legacy workspace skill\n");
    });
  });

  it("patches skill metadata in place without regenerating body or other frontmatter keys", async () => {
    await withTemporaryHome(async ({ workspace, skillsDir }) => {
      const original = [
        "---",
        "name: rich-skill",
        "description: Old description",
        "metadata:",
        "  version: 1.0.3",
        "---",
        "",
        "# Rich 报告工具链",
        "",
        "## 执行约定",
        "",
        "1. 输出写入 `<workspace_dir>`。",
        "",
        "## 命令一览",
        "",
        "```bash",
        "node postprocess-report.mjs",
        "```",
        "",
      ].join("\n");
      const skillFile = path.join(skillsDir, "rich-skill", "SKILL.md");
      await mkdir(path.dirname(skillFile), { recursive: true });
      await writeFile(skillFile, original, "utf8");

      const patched = await updateSkillMetadata(workspace, {
        id: "rich-skill",
        description: "New description",
        allowedTools: [],
      });

      assert.equal(patched.ok, true);
      assert.equal(patched.id, "rich-skill");
      const updated = await readFile(skillFile, "utf8");
      assert.match(updated, /^description: New description$/m);
      // 正文与其余 frontmatter 键必须原样保留——编辑不得重生整份文件。
      assert.match(updated, /^  version: 1\.0\.3$/m);
      assert.match(updated, /^# Rich 报告工具链$/m);
      assert.match(updated, /node postprocess-report\.mjs/);
      assert.doesNotMatch(updated, /^allowed-tools:/m);
      assert.equal(updated.startsWith("---\n"), true);
    });
  });

  it("replaces allowed-tools only when the line already exists and the list is non-empty", async () => {
    await withTemporaryHome(async ({ workspace, skillsDir }) => {
      const withTools = [
        "---",
        "name: tooled-skill",
        "description: Old",
        "allowed-tools: write, edit",
        "---",
        "",
        "Body stays.",
        "",
      ].join("\n");
      const skillFile = path.join(skillsDir, "tooled-skill", "SKILL.md");
      await mkdir(path.dirname(skillFile), { recursive: true });
      await writeFile(skillFile, withTools, "utf8");

      await updateSkillMetadata(workspace, {
        id: "tooled-skill",
        description: "Old",
        allowedTools: ["read", "grep"],
      });
      assert.match(await readFile(skillFile, "utf8"), /^allowed-tools: read, grep$/m);

      // 空列表不注入创建期默认值（write, edit），保留已有行。
      await updateSkillMetadata(workspace, {
        id: "tooled-skill",
        description: "Old",
        allowedTools: [],
      });
      assert.match(await readFile(skillFile, "utf8"), /^allowed-tools: read, grep$/m);
    });
  });

  it("collapses multi-line descriptions into a single frontmatter line", async () => {
    await withTemporaryHome(async ({ workspace, skillsDir }) => {
      const original = [
        "---",
        "name: multiline-skill",
        "description: Old",
        "metadata:",
        "  version: 1.0.0",
        "---",
        "",
        "Body.",
        "",
      ].join("\n");
      const skillFile = path.join(skillsDir, "multiline-skill", "SKILL.md");
      await mkdir(path.dirname(skillFile), { recursive: true });
      await writeFile(skillFile, original, "utf8");

      const patched = await updateSkillMetadata(workspace, {
        id: "multiline-skill",
        description: "第一段\n第二段\n\n第三段",
      });

      assert.equal(patched.ok, true);
      const updated = await readFile(skillFile, "utf8");
      // 换行折叠为空格：frontmatter 值保持单行，不注入悬空 YAML 键。
      assert.match(updated, /^description: 第一段 第二段 第三段$/m);
      assert.doesNotMatch(updated, /^第二段$/m);
      assert.match(updated, /^  version: 1\.0\.0$/m);
      assert.equal(updated.match(/^---$/gm)?.length, 2);
    });
  });

  it("reports skill_not_found when patching a skill that has no SKILL.md on disk", async () => {
    await withTemporaryHome(async ({ workspace }) => {
      const result = await updateSkillMetadata(workspace, {
        id: "missing-skill",
        description: "whatever",
      });

      assert.equal(result.ok, false);
      assert.equal("errorCode" in result ? result.errorCode : undefined, "skill_not_found");
    });
  });

  it("treats matching user skill packages as idempotent and rejects different content without overwrite", async () => {
    await withTemporaryHome(async ({ root, workspace, skillsDir }) => {
      const sourceRoot = path.join(root, "user-skill-source");
      const sourceSkill = path.join(sourceRoot, "example-skill");
      process.env.MOBILEWORK_USER_SKILLS_DIR = sourceRoot;
      await mkdir(sourceSkill, { recursive: true });
      await writeFile(path.join(sourceSkill, "SKILL.md"), "---\nname: example-skill\ndescription: Test skill\n---\nsame content\n", "utf8");

      const first = await installUserSkillPackage(workspace, "example-skill");
      const second = await installUserSkillPackage(workspace, "example-skill");
      await writeFile(path.join(sourceSkill, "SKILL.md"), "---\nname: example-skill\ndescription: Test skill\n---\ndifferent content\n", "utf8");
      const conflict = await installUserSkillPackage(workspace, "example-skill");
      const overwritten = await installUserSkillPackage(workspace, "example-skill", { overwrite: true });

      assert.equal(first.path, path.join(skillsDir, "example-skill"));
      assert.equal(second.ok, true);
      assert.equal(conflict.ok, false);
      assert.match(conflict.error ?? "", /already exists/i);
      assert.equal(overwritten.ok, true);
      assert.equal(await readFile(path.join(skillsDir, "example-skill", "SKILL.md"), "utf8"), "---\nname: example-skill\ndescription: Test skill\n---\ndifferent content\n");
      assert.equal(existsSync(path.join(workspace, ".opencode", "skills", "example-skill")), false);
    });
  });

  it("rejects an invalid imported skill id", async () => {
    await withTemporaryHome(async ({ root }) => {
      const source = path.join(root, "skill_pack");
      await mkdir(source, { recursive: true });
      await writeFile(
        path.join(source, "SKILL.md"),
        "---\nname: skill_pack\ndescription: Test skill\n---\n\n# Test\n",
        "utf8",
      );

      await assert.rejects(validateImportedSkillDirectory(source, "skill_pack"), /kebab-case/i);
    });
  });

  it("rejects imported skills without complete frontmatter", async () => {
    const invalidPackages = [
      { id: "missing-frontmatter", content: "# Test skill\n", error: /frontmatter/i },
      { id: "missing-description", content: "---\nname: missing-description\n---\n\n# Test\n", error: /description/i },
      { id: "mismatched-name", content: "---\nname: another-skill\ndescription: Test skill\n---\n", error: /不一致/ },
    ];

    for (const invalidPackage of invalidPackages) {
      await withTemporaryHome(async ({ root }) => {
        const source = path.join(root, invalidPackage.id);
        await mkdir(source, { recursive: true });
        await writeFile(path.join(source, "SKILL.md"), invalidPackage.content, "utf8");

        await assert.rejects(
          validateImportedSkillDirectory(source, invalidPackage.id),
          invalidPackage.error,
        );
      });
    }
  });

  it("rejects imported skills that exceed the server-side listing limits", async () => {
    const oversizedName = `a${"b".repeat(64)}`;
    const invalidPackages = [
      {
        id: "long-description",
        content: `---\nname: long-description\ndescription: "${"长".repeat(1025)}"\n---\n`,
        error: /超过 1024 字符上限（当前 1025 字符）/,
      },
      {
        id: oversizedName,
        content: `---\nname: ${oversizedName}\ndescription: Test skill\n---\n`,
        error: /超过 64 字符上限（当前 65 字符）/,
      },
    ];

    for (const invalidPackage of invalidPackages) {
      await withTemporaryHome(async ({ root }) => {
        const source = path.join(root, invalidPackage.id);
        await mkdir(source, { recursive: true });
        await writeFile(path.join(source, "SKILL.md"), invalidPackage.content, "utf8");

        await assert.rejects(
          validateImportedSkillDirectory(source, invalidPackage.id),
          invalidPackage.error,
        );
      });
    }
  });

  it("parses multi-line YAML descriptions like the server does", async () => {
    // 真实案例（image-translation.zip）：单引号折叠多行 description。旧的逐行
    // 正则只能读到第一行（几十字符）便放行，服务端按完整 YAML 解析出 1000+
    // 字符后静默丢弃条目，导致「写入成功但列表刷不出来」。
    const foldedTooLong = `'第一行\n\n  ${"折叠行内容 ".repeat(250)}'`;
    await withTemporaryHome(async ({ root }) => {
      const source = path.join(root, "folded-long");
      await mkdir(source, { recursive: true });
      await writeFile(
        path.join(source, "SKILL.md"),
        `---\nname: folded-long\ndescription: ${foldedTooLong}\n---\n`,
        "utf8",
      );

      await assert.rejects(
        validateImportedSkillDirectory(source, "folded-long"),
        /超过 1024 字符上限/,
      );
    });

    await withTemporaryHome(async ({ root }) => {
      const source = path.join(root, "folded-ok");
      await mkdir(source, { recursive: true });
      await writeFile(
        path.join(source, "SKILL.md"),
        "---\nname: folded-ok\ndescription: '第一行\n\n  第二行'\n---\n",
        "utf8",
      );

      const result = await validateImportedSkillDirectory(source, "folded-ok");
      assert.equal(result.id, "folded-ok");
    });
  });

  it("accepts a valid imported skill under its real package id", async () => {
    await withTemporaryHome(async ({ root }) => {
      const source = path.join(root, "valid-skill");
      await mkdir(source, { recursive: true });
      await writeFile(
        path.join(source, "SKILL.md"),
        "---\nname: valid-skill\ndescription: Valid test skill\n---\n\n# Valid\n",
        "utf8",
      );

      const result = await validateImportedSkillDirectory(source, "valid-skill");

      assert.equal(result.id, "valid-skill");
    });
  });

  it("publishes my-experts packages to the global pool and index, leaving the workspace untouched", async () => {
    await withTemporaryHome(async ({ root, home, workspace, skillsDir }) => {
      const expertsRoot = path.join(root, "my-experts");
      const packageRoot = path.join(expertsRoot, "contract-review");
      process.env.MOBILEWORK_MY_EXPERTS_DIR = expertsRoot;
      await mkdir(path.join(packageRoot, ".opencode", "agents"), { recursive: true });
      await mkdir(path.join(packageRoot, ".opencode", "skills", "contract-review-common"), { recursive: true });
      await writeFile(path.join(packageRoot, "expert.json"), JSON.stringify({
        slug: "contract-review",
        type: "expert",
        name: "合同审查专家",
        agent: { id: "contract-reviewer" },
      }), "utf8");
      await writeFile(path.join(packageRoot, ".opencode", "agents", "contract-reviewer.md"), "agent\n", "utf8");
      await writeFile(
        path.join(packageRoot, ".opencode", "skills", "contract-review-common", "SKILL.md"),
        "---\nname: contract-review-common\ndescription: contract\n---\n",
        "utf8",
      );

      const installed = await installExpert(workspace, "contract-review", "my-experts");

      assert.equal(installed.ok, true);
      assert.equal(installed.primaryAgentId, "contract-reviewer");
      // copy 发布模型：全局池 + 索引（kind personal），工作区零写入。
      assert.equal(
        await readFile(path.join(mobileworkGlobalAgentsDir(home), "contract-reviewer.md"), "utf8"),
        "agent\n",
      );
      const catalog = await readExpertCatalog({ homeDir: home });
      assert.ok(catalog.entries["personal:contract-review"]);
      assert.equal(existsSync(path.join(workspace, ".opencode")), false);
      assert.equal(existsSync(path.join(skillsDir, "contract-review-common", "SKILL.md")), true);
    });
  });

  it("binds a published assetId to the personal entry so market summon reuses it", async () => {
    await withTemporaryHome(async ({ root, home }) => {
      const expertsRoot = path.join(root, "my-experts");
      const packageRoot = path.join(expertsRoot, "contract-review");
      process.env.MOBILEWORK_MY_EXPERTS_DIR = expertsRoot;
      await mkdir(path.join(packageRoot, ".opencode", "agents"), { recursive: true });
      await writeFile(path.join(packageRoot, "expert.json"), JSON.stringify({
        slug: "contract-review",
        type: "expert",
        name: "合同审查专家",
        agent: { id: "contract-reviewer" },
      }), "utf8");
      await writeFile(path.join(packageRoot, ".opencode", "agents", "contract-reviewer.md"), "agent\n", "utf8");

      const published = await installExpert("ignored-workspace", "contract-review", "my-experts");
      assert.equal(published.ok, true);

      // 未绑定 assetId 前：市场视角未安装。
      assert.equal((await inspectPresetAssetInstallation("asset-contract", "9.9.9")).installed, false);

      const bound = await bindPersonalExpertAssetId("contract-review", "asset-contract");
      assert.equal(bound.ok, true);
      assert.equal(bound.primaryAgentId, "contract-reviewer");

      // personal 命中即已安装，且不比较云端版本（本地源即真相源）。
      const inspected = await inspectPresetAssetInstallation("asset-contract", "9.9.9");
      assert.equal(inspected.installed, true);
      assert.equal(inspected.primaryAgentId, "contract-reviewer");
      const catalog = await readExpertCatalog({ homeDir: home });
      assert.equal(catalog.entries["personal:contract-review"].assetId, "asset-contract");
    });
  });

  it("registers preset packages into experts/preset and publishes them globally", async () => {
    await withTemporaryHome(async ({ root, home, workspace }) => {
      const presetsRoot = path.join(root, "presets");
      const packageRoot = path.join(presetsRoot, "experts", "preset-expert");
      const previousPresetsDir = process.env.MOBILEWORK_PRESETS_DIR;
      process.env.MOBILEWORK_PRESETS_DIR = presetsRoot;
      try {
        await mkdir(path.join(packageRoot, ".opencode", "agents"), { recursive: true });
        await writeFile(path.join(presetsRoot, "manifest.json"), "{}\n", "utf8");
        await writeFile(path.join(packageRoot, "expert.json"), JSON.stringify({
          slug: "preset-expert",
          type: "expert",
          name: "预置专家",
          agent: { id: "preset-agent" },
        }), "utf8");
        await writeFile(path.join(packageRoot, ".opencode", "agents", "preset-agent.md"), "preset\n", "utf8");

        const installed = await installExpert(workspace, "preset-expert", "preset");

        assert.equal(installed.ok, true);
        assert.equal(installed.primaryAgentId, "preset-agent");
        // 登记副本落 experts/preset/<slug>/，并发布到全局池 + 索引。
        const packageDir = mobileworkExpertPackageDir("preset", "preset-expert", home);
        assert.equal(existsSync(path.join(packageDir, "expert.json")), true);
        assert.equal(existsSync(path.join(packageDir, ".installing")), false);
        assert.equal(
          await readFile(path.join(mobileworkGlobalAgentsDir(home), "preset-agent.md"), "utf8"),
          "preset\n",
        );
        const catalog = await readExpertCatalog({ homeDir: home });
        assert.ok(catalog.entries["preset:preset-expert"]);
        assert.equal(existsSync(path.join(workspace, ".opencode")), false);

        // 幂等：再次召唤重新 copy + sync，仍成功。
        const again = await installExpert(workspace, "preset-expert", "preset");
        assert.equal(again.ok, true);
      } finally {
        if (previousPresetsDir === undefined) delete process.env.MOBILEWORK_PRESETS_DIR;
        else process.env.MOBILEWORK_PRESETS_DIR = previousPresetsDir;
      }
    });
  });

  it("replaces same-name drifted shared skills when installing a preset team", async () => {
    await withTemporaryHome(async ({ root, workspace, skillsDir }) => {
      const presetsRoot = path.join(root, "presets");
      const packageRoot = path.join(presetsRoot, "teams", "preset-team");
      const previousPresetsDir = process.env.MOBILEWORK_PRESETS_DIR;
      process.env.MOBILEWORK_PRESETS_DIR = presetsRoot;
      try {
        await mkdir(path.join(packageRoot, ".opencode", "agents"), { recursive: true });
        await mkdir(path.join(packageRoot, ".opencode", "skills", "preset-team-common"), { recursive: true });
        await mkdir(path.join(skillsDir, "preset-team-common"), { recursive: true });
        await writeFile(path.join(presetsRoot, "manifest.json"), "{}\n", "utf8");
        await writeFile(path.join(packageRoot, "expert.json"), JSON.stringify({
          slug: "preset-team",
          type: "team",
          name: "预置专家团",
          agent: { id: "preset-team-lead" },
        }), "utf8");
        await writeFile(path.join(packageRoot, ".opencode", "agents", "preset-team-lead.md"), "lead\n", "utf8");
        await writeFile(
          path.join(packageRoot, ".opencode", "skills", "preset-team-common", "SKILL.md"),
          "---\nname: preset-team-common\ndescription: bundled\n---\n",
          "utf8",
        );
        // 共享目录已有同名技能但内容漂移（应用升级改包 / 资产安装覆写过）。
        await writeFile(
          path.join(skillsDir, "preset-team-common", "SKILL.md"),
          "---\nname: preset-team-common\ndescription: drifted\n---\n",
          "utf8",
        );

        const installed = await installTeam(workspace, "preset-team", "preset");

        // 预置包内容权威：内容漂移不再让召唤永久失败，而是原子替换为包内版本。
        assert.equal(installed.ok, true);
        assert.equal(installed.primaryAgentId, "preset-team-lead");
        assert.match(
          await readFile(path.join(skillsDir, "preset-team-common", "SKILL.md"), "utf8"),
          /bundled/,
        );

        // 内容已对齐后再次召唤走 skip 幂等，仍成功。
        const again = await installTeam(workspace, "preset-team", "preset");
        assert.equal(again.ok, true);
      } finally {
        if (previousPresetsDir === undefined) delete process.env.MOBILEWORK_PRESETS_DIR;
        else process.env.MOBILEWORK_PRESETS_DIR = previousPresetsDir;
      }
    });
  });

  it("overwrites same-id shared skills when publishing a personal package", async () => {
    await withTemporaryHome(async ({ root, workspace, skillsDir }) => {
      const expertsRoot = path.join(root, "my-experts");
      const packageRoot = path.join(expertsRoot, "conflicting-expert");
      process.env.MOBILEWORK_MY_EXPERTS_DIR = expertsRoot;
      await mkdir(path.join(packageRoot, ".opencode", "agents"), { recursive: true });
      await mkdir(path.join(packageRoot, ".opencode", "skills", "shared-skill"), { recursive: true });
      await mkdir(path.join(skillsDir, "shared-skill"), { recursive: true });
      await writeFile(path.join(packageRoot, "expert.json"), JSON.stringify({
        slug: "conflicting-expert",
        type: "expert",
        name: "冲突专家",
        agent: { id: "conflicting-agent" },
      }), "utf8");
      await writeFile(path.join(packageRoot, ".opencode", "agents", "conflicting-agent.md"), "agent\n", "utf8");
      await writeFile(
        path.join(packageRoot, ".opencode", "skills", "shared-skill", "SKILL.md"),
        "---\nname: shared-skill\ndescription: new\n---\n",
        "utf8",
      );
      await writeFile(path.join(skillsDir, "shared-skill", "SKILL.md"), "---\nname: shared-skill\ndescription: old\n---\n", "utf8");

      const result = await installExpert(workspace, "conflicting-expert", "my-experts");

      assert.equal(result.ok, true);
      // copy 发布模型不再按台账保护同 id 技能：personal 包归用户所有，直接覆盖。
      assert.match(await readFile(path.join(skillsDir, "shared-skill", "SKILL.md"), "utf8"), /new/);
      assert.equal(existsSync(path.join(workspace, ".opencode")), false);
    });
  });

  it("returns a conflict when a skill destination is an ordinary file", async () => {
    await withTemporaryHome(async ({ root }) => {
      const source = path.join(root, "source-skill");
      const destination = path.join(root, "skills", "source-skill");
      await mkdir(source, { recursive: true });
      await writeFile(path.join(source, "SKILL.md"), "---\nname: source-skill\ndescription: Test skill\n---\nsource\n", "utf8");
      await mkdir(path.dirname(destination), { recursive: true });
      await writeFile(destination, "not a directory\n", "utf8");

      const result = await installSkillDirectory(source, destination);

      assert.equal(result.ok, false);
      assert.match(result.error ?? "", /already exists/i);
      assert.equal(await readFile(destination, "utf8"), "not a directory\n");
    });
  });

  it("keeps the previous skill when staging a replacement copy fails", async () => {
    await withTemporaryHome(async ({ root }) => {
      const source = path.join(root, "source-skill");
      const destination = path.join(root, "skills", "source-skill");
      await mkdir(source, { recursive: true });
      await mkdir(destination, { recursive: true });
      await writeFile(path.join(source, "SKILL.md"), "---\nname: source-skill\ndescription: Test skill\n---\nnew\n", "utf8");
      await writeFile(path.join(destination, "SKILL.md"), "---\nname: source-skill\ndescription: Test skill\n---\nold\n", "utf8");

      await assert.rejects(
        installSkillDirectory(source, destination, {
          overwrite: true,
          fileOps: {
            async cp(sourcePath, destinationPath, copyOptions) {
              await cp(sourcePath, destinationPath, copyOptions);
              throw new Error("simulated copy failure");
            },
          },
        }),
        /simulated copy failure/,
      );

      assert.equal(await readFile(path.join(destination, "SKILL.md"), "utf8"), "---\nname: source-skill\ndescription: Test skill\n---\nold\n");
      assert.equal((await readdir(path.dirname(destination))).some((name) => name.startsWith(".source-skill.mobilework-")), false);
    });
  });

  it("validates a staged skill before swapping and keeps the previous version", async () => {
    await withTemporaryHome(async ({ root }) => {
      const source = path.join(root, "source-skill");
      const destination = path.join(root, "skills", "source-skill");
      await mkdir(source, { recursive: true });
      await mkdir(destination, { recursive: true });
      await writeFile(path.join(source, "SKILL.md"), "---\nname: source-skill\ndescription: Test skill\n---\nnew\n", "utf8");
      await writeFile(path.join(destination, "SKILL.md"), "---\nname: source-skill\ndescription: Test skill\n---\nold\n", "utf8");

      await assert.rejects(
        installSkillDirectory(source, destination, {
          overwrite: true,
          forceReplace: true,
          requiredFiles: ["SKILL.md", "scripts/install.py"],
        }),
        (error) => error instanceof Error
          && "code" in error
          && error.code === "preflight-failed",
      );

      assert.equal(await readFile(path.join(destination, "SKILL.md"), "utf8"), "---\nname: source-skill\ndescription: Test skill\n---\nold\n");
      assert.equal((await readdir(path.dirname(destination))).some((name) => name.startsWith(".source-skill.mobilework-")), false);
    });
  });

  it("does not leave a partial skill when initial staging copy fails", async () => {
    await withTemporaryHome(async ({ root }) => {
      const source = path.join(root, "source-skill");
      const destination = path.join(root, "skills", "source-skill");
      await mkdir(source, { recursive: true });
      await writeFile(path.join(source, "SKILL.md"), "---\nname: source-skill\ndescription: Test skill\n---\nnew\n", "utf8");

      await assert.rejects(
        installSkillDirectory(source, destination, {
          fileOps: {
            async cp(sourcePath, destinationPath, copyOptions) {
              await cp(sourcePath, destinationPath, copyOptions);
              throw new Error("simulated copy failure");
            },
          },
        }),
        /simulated copy failure/,
      );

      assert.equal(existsSync(destination), false);
      assert.equal((await readdir(path.dirname(destination))).some((name) => name.startsWith(".source-skill.mobilework-")), false);
    });
  });

  it("restores the previous skill when replacing the staged directory fails", async () => {
    await withTemporaryHome(async ({ root }) => {
      const source = path.join(root, "source-skill");
      const destination = path.join(root, "skills", "source-skill");
      let renameCount = 0;
      await mkdir(source, { recursive: true });
      await mkdir(destination, { recursive: true });
      await writeFile(path.join(source, "SKILL.md"), "---\nname: source-skill\ndescription: Test skill\n---\nnew\n", "utf8");
      await writeFile(path.join(destination, "SKILL.md"), "---\nname: source-skill\ndescription: Test skill\n---\nold\n", "utf8");

      await assert.rejects(
        installSkillDirectory(source, destination, {
          overwrite: true,
          fileOps: {
            async rename(from, to) {
              renameCount += 1;
              if (renameCount === 2) throw new Error("simulated replacement failure");
              await rename(from, to);
            },
          },
        }),
        /simulated replacement failure/,
      );

      assert.equal(await readFile(path.join(destination, "SKILL.md"), "utf8"), "---\nname: source-skill\ndescription: Test skill\n---\nold\n");
      assert.equal((await readdir(path.dirname(destination))).some((name) => name.startsWith(".source-skill.mobilework-")), false);
    });
  });

  it("restores the previous skill by copy when the backup rename fails", async () => {
    await withTemporaryHome(async ({ root }) => {
      const source = path.join(root, "source-skill");
      const destination = path.join(root, "skills", "source-skill");
      let renameCount = 0;
      await mkdir(source, { recursive: true });
      await mkdir(destination, { recursive: true });
      await writeFile(path.join(source, "SKILL.md"), "---\nname: source-skill\ndescription: Test skill\n---\nnew\n", "utf8");
      await writeFile(path.join(destination, "SKILL.md"), "---\nname: source-skill\ndescription: Test skill\n---\nold\n", "utf8");

      await assert.rejects(
        installSkillDirectory(source, destination, {
          overwrite: true,
          fileOps: {
            async rename(from, to) {
              renameCount += 1;
              if (renameCount === 2 || renameCount === 3) throw new Error("simulated replacement failure");
              await rename(from, to);
            },
          },
        }),
        /simulated replacement failure/,
      );

      assert.equal(await readFile(path.join(destination, "SKILL.md"), "utf8"), "---\nname: source-skill\ndescription: Test skill\n---\nold\n");
      assert.equal((await readdir(path.dirname(destination))).some((name) => name.startsWith(".source-skill.mobilework-")), false);
    });
  });

  it("preserves the backup and recovery path when every replacement recovery fails", async () => {
    await withTemporaryHome(async ({ root }) => {
      const source = path.join(root, "source-skill");
      const destination = path.join(root, "skills", "source-skill");
      let renameCount = 0;
      let copyCount = 0;
      await mkdir(source, { recursive: true });
      await mkdir(destination, { recursive: true });
      await writeFile(path.join(source, "SKILL.md"), "---\nname: source-skill\ndescription: Test skill\n---\nnew\n", "utf8");
      await writeFile(path.join(destination, "SKILL.md"), "---\nname: source-skill\ndescription: Test skill\n---\nold\n", "utf8");

      /** @type {(Error & { code: string, recoveryPath: string }) | undefined} */
      let failure;
      await assert.rejects(
        installSkillDirectory(source, destination, {
          overwrite: true,
          fileOps: {
            async cp(from, to, options) {
              copyCount += 1;
              if (copyCount === 2) throw new Error("simulated recovery copy failure");
              await cp(from, to, options);
            },
            async rename(from, to) {
              renameCount += 1;
              if (renameCount === 2 || renameCount === 3) throw new Error("simulated replacement failure");
              await rename(from, to);
            },
          },
        }),
        (error) => {
          if (!hasRecoveryPath(error)) return false;
          if (!/simulated replacement failure/.test(error.message)) return false;
          failure = error;
          return true;
        },
      );

      assert.ok(failure);
      assert.equal(failure.code, "recovery-failed");
      assert.equal(path.basename(failure.recoveryPath), "backup");
      assert.equal(await readFile(path.join(failure.recoveryPath, "SKILL.md"), "utf8"), "---\nname: source-skill\ndescription: Test skill\n---\nold\n");
    });
  });

  it("returns conflicts for file-backed skill roots through create, write, and template paths", async () => {
    await withTemporaryHome(async ({ workspace, skillsDir }) => {
      const cases = [
        {
          id: "create-conflict",
          write: () =>
            createSkill(workspace, {
              id: "create-conflict",
              name: "Create conflict",
              description: "Create conflict",
              allowedTools: ["write"],
            }),
        },
        {
          id: "write-conflict",
          write: () => writeSkillFile(workspace, "write-conflict", "---\nname: write-conflict\ndescription: Conflict skill\n---\nWrite\n"),
        },
        {
          id: "template-conflict",
          write: () => writeSharedSkillFile(path.join(skillsDir, "template-conflict", "SKILL.md"), "---\nname: template-conflict\ndescription: Template skill\n---\nTemplate\n"),
        },
      ];

      for (const entry of cases) {
        const root = path.join(skillsDir, entry.id);
        await mkdir(path.dirname(root), { recursive: true });
        await writeFile(root, "not a directory\n", "utf8");

        const result = await entry.write();

        assert.equal(result.ok, false);
        assert.match(result.error ?? "", /already exists/i);
        assert.doesNotMatch(result.error ?? "", /EEXIST/i);
        assert.equal(await readFile(root, "utf8"), "not a directory\n");
      }
    });
  });

  it("does not hardcode a macOS user directory for user skill discovery", async () => {
    assert.doesNotMatch(await readFile(ENGINE_PATH, "utf8"), /["']\/Users["']/);
  });

});

describe("model context limit", () => {
  // 回归护栏：自建 provider 的模型不在 models.dev 目录里，投影不写 limit 时
  // opencode 解析出 context=0，自动压缩的 `if (model.limit.context === 0) return false`
  // 会永远短路 —— 预防性压缩对这些模型形同虚设。
  it("gives models without a documented window a usable fallback", () => {
    for (const modelId of ["jiutian-lan-236b", "deepseek-v3", "code-8b", "glm-5.3-flash"]) {
      const entry = buildProviderModelEntry({ auth: { type: "gateway" } }, modelId, modelId);
      assert.deepEqual(entry.limit, { context: 262_144, input: 229_716, output: 32_768 });
    }
  });

  it("uses the documented window for known models", () => {
    const entry = buildProviderModelEntry(
      { baseUrl: "https://tokenhub.tencentmaas.com/v1" },
      "glm-5.2",
      "GLM-5.2",
    );
    assert.deepEqual(entry.limit, { context: 1_048_576, input: 858_861, output: 131_072 });
  });

  // 用户 override 的语义是声明「窗口/输出上限」,压缩触发线(input)仍由全局 0.8 比例
  // 从窗口派生 —— 期望值与下方 80% 触发线用例同一条公式,写死以便改公式时显式承认。
  it("uses user input/output overrides and keeps defaults for omitted values", () => {
    const both = buildProviderModelEntry(
      { limit: { input: 131_072, output: 16_384 } },
      "custom-model",
      "Custom model",
    );
    assert.deepEqual(both.limit, { context: 131_072, input: 121_242, output: 16_384 });

    const outputOnly = buildProviderModelEntry(
      { limit: { output: 16_384 } },
      "custom-model",
      "Custom model",
    );
    assert.deepEqual(outputOnly.limit, { context: 262_144, input: 226_100, output: 16_384 });

    const inputOnly = buildProviderModelEntry(
      { limit: { input: 131_072 } },
      "custom-model",
      "Custom model",
    );
    assert.deepEqual(inputOnly.limit, { context: 131_072, input: 124_858, output: 32_768 });
  });

  it("caps the projected input when a configured window cannot fit the output reserve", () => {
    const entry = buildProviderModelEntry(
      { limit: { input: 65_536, output: 32_768 } },
      "custom-model",
      "Custom model",
    );
    assert.deepEqual(entry.limit, { context: 65_536, input: 65_535, output: 32_768 });
  });

  // 回归护栏（本次修复的核心）：窗口是模型属性，不是 host 条件下的能力。
  // #371bc87 把 GLM 窗口表写在 isTencentTokenHubUrl 守卫里面，#69770e1 又在守卫
  // 之前插了网关 reasoning 早退分支，于是网关侧的 glm-5 拿不到窗口、被兜底成另一个值。
  it("resolves the same window for a model regardless of channel", () => {
    const viaTokenHub = buildProviderModelEntry(
      { baseUrl: "https://tokenhub.tencentmaas.com/v1" },
      "glm-5",
      "GLM-5",
    );
    const viaGateway = buildProviderModelEntry({ auth: { type: "gateway" } }, "glm-5", "GLM-5");
    const viaJuzhi = buildProviderModelEntry({ auth: { type: "juzhi" } }, "glm-5", "GLM-5");
    const expected = { context: 200_704, input: 180_564, output: 32_768 };
    assert.deepEqual(viaTokenHub.limit, expected);
    assert.deepEqual(viaGateway.limit, expected);
    assert.deepEqual(viaJuzhi.limit, expected);
  });

  it("resolves the window through documented model id aliases", () => {
    for (const [alias, context] of [["glm-5-0", 200_704], ["glm-5-1", 204_800]]) {
      const entry = buildProviderModelEntry({ auth: { type: "gateway" } }, alias, alias);
      assert.equal(entry.limit.context, context);
    }
  });

  // input 缺失会让阈值走 `context - maxOutputTokens(...)`（扣满理论最大输出），
  // 并且让 compaction.reserved 完全失效 —— reserved 只在 input 分支被读取。
  // 声明 input 之后，`input - reserved` 就是压缩触发线，本用例锁住它 = 窗口的 80%
  // （对齐 DeepSeek Harness 的 thresholdRatio）。
  it("declares limit.input so the compaction threshold lands on 80% of the window", () => {
    for (const modelId of ["glm-5", "glm-5.2", "dsv4", "jiutian-lan-236b"]) {
      const { limit } = buildProviderModelEntry({ auth: { type: "gateway" } }, modelId, modelId);
      const reserved = Math.min(20_000, limit.output);
      assert.equal(
        limit.input - reserved,
        Math.ceil(limit.context * 0.8),
        `${modelId} 的触发线偏离窗口的 80%`,
      );
      // input 必须仍在窗口内，否则阈值反而比窗口还大、预防性压缩再次失效。
      assert.ok(limit.input < limit.context, `${modelId} 的 input 超出了 context`);
    }
  });

  it("projects official catalog input and output as one usable window", () => {
    for (const [modelId, inputTokens] of /** @type {Array<[string, number]>} */ ([
      ["moma/coding-auto", 163_840],
      ["moma/glm52-w4a8", 163_840],
      ["moma/dsv4", 221_184],
      ["jiutian-lan-236b", 221_184],
    ])) {
      const { limit } = buildProviderModelEntry(
        { officialRemote: true, limit: { input: inputTokens, output: 32_768 }, auth: { type: "gateway" } },
        modelId,
        modelId,
      );
      assert.equal(limit.context, inputTokens + 32_768);
      assert.equal(limit.output, 32_768);
      assert.equal(limit.input - 20_000, Math.ceil(limit.context * 0.8));
    }
  });

  // 本次修复的核心回归护栏：用户默认的「智能推荐」此前查不到窗口表，走 65536 兜底，
  // 压缩在真实窗口的一半就触发；而每压缩一次就损失一代摘要信息。
  it("resolves the Auto model window from its upstream target, not a second copy", () => {
    const auto = buildProviderModelEntry({ auth: { type: "gateway" } }, AUTO_MODEL_ID, "智能推荐");
    const target = buildProviderModelEntry(
      { auth: { type: "gateway" } },
      AUTO_TARGET_MODEL_ID,
      AUTO_TARGET_MODEL_ID,
    );
    assert.deepEqual(auto.limit, target.limit);
    assert.equal(auto.limit.context, 196_608);
    assert.notEqual(auto.limit.context, 65_536);
  });

  it("declares dsv4 under its real window so the trigger stays inside the gateway envelope", () => {
    const entry = buildProviderModelEntry({ auth: { type: "gateway" } }, "dsv4", "DeepSeek V4");
    // 网关真实窗口 132k、输出上限 32k(2026-09 规格);声明 125k 让 0.8 触发线(100k)
    // 不越过网关有效包络 132k − 32k = 100k(超窗请求会被网关以 200 空流拒绝)。
    assert.deepEqual(entry.limit, { context: 125_000, input: 120_000, output: 32_000 });
    const trigger = entry.limit.input - 20_000;
    assert.ok(
      trigger + entry.limit.output <= 132_000,
      `trigger(${trigger}) + output(${entry.limit.output}) must fit the 132k gateway envelope`,
    );
  });

  it("uses the deployed vLLM window for 聚智 GLM5.2-W4A8", () => {
    const entry = buildProviderModelEntry(
      { auth: { type: "gateway" } },
      "GLM5.2-W4A8",
      "GLM-5.2-W4A8",
    );
    assert.deepEqual(entry.limit, { context: 204_800, input: 183_840, output: 32_768 });
  });

  it("returns a fresh limit object per call (no shared mutable default)", () => {
    const a = buildProviderModelEntry({ auth: { type: "gateway" } }, "m1", "m1");
    const b = buildProviderModelEntry({ auth: { type: "gateway" } }, "m2", "m2");
    assert.notEqual(a.limit, b.limit);
  });
});

describe("gateway thinking model projection", () => {
  const GLM5_LIMIT = { context: 200_704, input: 180_564, output: 32_768 };

  it("projects auto channel capabilities like its actual target, including non-thinking targets", () => {
    for (const target of ["glm-5", "moma/auto", "dsv4", "new-remote-model"]) {
      const provider = {
        id: "remote-target", auth: { type: "gateway" },
        limit: { input: 200_704, output: 32_768 }, inputModality: "image",
      };
      const direct = buildProviderModelEntry(provider, target, "Selected");
      const automatic = buildProviderModelEntry({
        ...provider, id: AUTO_PROVIDER_ID,
        auth: { ...provider.auth, autoTargetModelId: target },
      }, AUTO_MODEL_ID, "Selected");
      assert.deepEqual(automatic, direct, target);
    }
  });

  it("ignores auto target metadata on ordinary providers", () => {
    const entry = buildProviderModelEntry({
      id: "custom", auth: { type: "gateway", autoTargetModelId: "glm-5" },
    }, "ordinary-model", "Ordinary");
    assert.equal(entry.reasoning, undefined);
    assert.equal(entry.interleaved, undefined);
  });

  it("marks gateway glm-5 as reasoning with reasoning_content backfill", () => {
    assert.deepEqual(
      buildProviderModelEntry({ auth: { type: "gateway" } }, "glm-5", "GLM-5"),
      {
        name: "GLM-5",
        reasoning: true,
        interleaved: { field: "reasoning_content" },
        limit: GLM5_LIMIT,
      },
    );
  });

  it("marks legacy juzhi glm-5 the same way", () => {
    assert.deepEqual(
      buildProviderModelEntry({ auth: { type: "juzhi" } }, "glm-5", "GLM-5"),
      {
        name: "GLM-5",
        reasoning: true,
        interleaved: { field: "reasoning_content" },
        limit: GLM5_LIMIT,
      },
    );
  });

  // 通道相关能力不因窗口表重构而扩散：thinking / modalities 是 TokenHub 专属，
  // 网关侧的同一个模型不能跟着带上（网关不接受 thinking 参数）。
  it("keeps TokenHub-only capabilities off the gateway channel", () => {
    const viaGateway = buildProviderModelEntry({ auth: { type: "gateway" } }, "glm-5", "GLM-5");
    assert.equal(viaGateway.options, undefined);
    assert.equal(viaGateway.modalities, undefined);
    assert.equal(viaGateway.temperature, undefined);
  });

  it("does not mark gateway models that emit no thinking (deepseek-r1, dsv4, moma routes)", () => {
    // 本用例关心的是「不带 thinking / modalities 等字段」。dsv4 与 moma 路由有网关文档窗口，
    // 其余仍走兜底，所以窗口逐个给出，不假设它们相同。
    const fallback = { context: 262_144, input: 229_716, output: 32_768 };
    const expectedLimits = new Map([
      ["deepseek-r1", fallback],
      ["dsv4", { context: 125_000, input: 120_000, output: 32_000 }],
      ["moma/dsv4", { context: 256_000, input: 224_800, output: 32_000 }],
      ["moma/glm52-w4a8", { context: 200_000, input: 180_000, output: 32_000 }],
      ["moma/auto", { context: 125_000, input: 120_000, output: 32_000 }],
      ["deepseek-v3", fallback],
      ["jiutian-lan-35b", fallback],
    ]);
    for (const [modelId, limit] of expectedLimits) {
      assert.deepEqual(
        buildProviderModelEntry({ auth: { type: "gateway" } }, modelId, modelId),
        { name: modelId, limit },
      );
    }
  });

  it("does not mark bearer providers even for glm-5", () => {
    assert.deepEqual(
      buildProviderModelEntry({ baseUrl: "http://example.invalid/v1" }, "glm-5", "glm-5"),
      { name: "glm-5", limit: GLM5_LIMIT },
    );
  });
});

describe("connector registry registration (mcp-servers.mjs)", { concurrency: false }, () => {
  it("registers into the global registry, never creates workspace jsonc", async () => {
    await withTemporaryHome(async ({ home, workspace }) => {
      const registryPath = path.join(home, ".mobilework", "mcp-servers.json");
      setMcpServersRegistryPath(registryPath);
      try {
        await mkdir(workspace, { recursive: true });
        const result = await registerConnectorMcp(workspace, "notion", {
          type: "remote",
          url: "https://mcp.example/x",
          enabled: true,
        });
        assert.equal(result.ok, true);

        // 注册表是唯一落点;工作区 .opencode/opencode.jsonc 不再被创建。
        const raw = JSON.parse(await readFile(registryPath, "utf8"));
        assert.equal(raw.servers.notion.server.url, "https://mcp.example/x");
        const workspaceConfig = path.join(workspace, ".opencode", "opencode.jsonc");
        assert.equal(existsSync(workspaceConfig), false, "工作区 jsonc 不得被创建");
      } finally {
        _resetMcpServersRegistryPath();
      }
    });
  });

  it("disconnect keeps the definition; remove clears overrides orphans", async () => {
    await withTemporaryHome(async ({ home, workspace }) => {
      const registryPath = path.join(home, ".mobilework", "mcp-servers.json");
      setMcpServersRegistryPath(registryPath);
      try {
        await mkdir(workspace, { recursive: true });
        await registerConnectorMcp(workspace, "notion", {
          type: "remote",
          url: "https://mcp.example/x",
          enabled: true,
        });
        await setWorkspaceEnabled("notion", "ws_a", false);
        // 断开 = 重注册 enabled:false(渲染层既有语义),定义保留。
        await registerConnectorMcp(workspace, "notion", {
          type: "remote",
          url: "https://mcp.example/x",
          enabled: false,
        });
        let raw = JSON.parse(await readFile(registryPath, "utf8"));
        assert.equal(raw.servers.notion.server.enabled, false);
        assert.ok(raw.servers.notion.server.url);

        await removeConnectorMcp(workspace, "notion");
        raw = JSON.parse(await readFile(registryPath, "utf8"));
        assert.equal(raw.servers.notion, undefined);
        assert.equal(raw.workspaceOverrides.ws_a, undefined, "覆盖表孤儿必须清理");
      } finally {
        _resetMcpServersRegistryPath();
      }
    });
  });

  it("removes a global connector without requiring an active workspace path", async () => {
    await withTemporaryHome(async ({ home, workspace }) => {
      const registryPath = path.join(home, ".mobilework", "mcp-servers.json");
      setMcpServersRegistryPath(registryPath);
      try {
        await mkdir(workspace, { recursive: true });
        await registerConnectorMcp(workspace, "notion", {
          type: "remote",
          url: "https://mcp.example/x",
          enabled: true,
        });

        const result = await removeConnectorMcp("", "notion");

        assert.equal(result.ok, true);
        const raw = JSON.parse(await readFile(registryPath, "utf8"));
        assert.equal(raw.servers.notion, undefined);
      } finally {
        _resetMcpServersRegistryPath();
      }
    });
  });
});

describe("connector registry auto-projection", { concurrency: false }, () => {
  it("registering with a workspace provider projects into workspace jsonc (live reload channel)", async () => {
    await withTemporaryHome(async ({ home, workspace }) => {
      const registryPath = path.join(home, ".mobilework", "mcp-servers.json");
      setMcpServersRegistryPath(registryPath);
      try {
        await mkdir(workspace, { recursive: true });
        // 工作区配置文件必须先存在(投影不凭空建文件,ensureMobileworkConfig 语义)。
        await mkdir(path.join(workspace, ".opencode"), { recursive: true });
        await writeFile(path.join(workspace, ".opencode", "opencode.jsonc"), "{}\n", "utf8");
        setMcpServersWorkspaceListProvider(async () => [workspace]);
        await registerConnectorMcp(workspace, "notion", {
          type: "remote",
          url: "https://mcp.example/x",
          enabled: true,
        });
        // 注册 → 变更钩子自动投影:工作区 jsonc 的 mcp 段出现该条目
        // (引擎 /instance/dispose 重读 jsonc 即生效——活文件通道)。
        const projected = JSON.parse(
          await readFile(path.join(workspace, ".opencode", "opencode.jsonc"), "utf8"),
        );
        assert.equal(projected.mcp.notion.url, "https://mcp.example/x");
        assert.equal(projected.mcp.notion.enabled, true);
      } finally {
        setMcpServersWorkspaceListProvider(null);
        _resetMcpServersRegistryPath();
      }
    });
  });
});

describe("user-declared input modality projection", () => {
  // 本次修复的核心契约:用户在添加模型表单选 image(多模态 VL)时,投影必须声明
  // modalities.input 含 "image" —— OpenCode 据此合成 capabilities.input.image=true,
  // 前端附件策略(prompt-attachment-parts)才会把聊天图片 base64 直传而非落盘。
  it("declares image input when the user selected image", () => {
    const entry = buildProviderModelEntry(
      { baseUrl: "http://example.invalid/v1", inputModality: "image" },
      "kimi-k3",
      "Kimi K3",
    );
    assert.deepEqual(entry.modalities, { input: ["text", "image"], output: ["text"] });
  });

  // 缺省与显式 text 等价:不写 modalities,行为与历史配置完全一致。
  it("writes no modalities for absent or text selection", () => {
    for (const provider of [{}, { inputModality: "text" }]) {
      const entry = buildProviderModelEntry(
        { ...provider, baseUrl: "http://example.invalid/v1" },
        "deepseek-chat",
        "DeepSeek Chat",
      );
      assert.equal(entry.modalities, undefined);
    }
  });

  // TokenHub GLM 通道条目自带 modalities{input:["text"],output:["text"]}:用户勾图片
  // 输入时是合并而非覆盖,output 等通道声明必须原样保留。
  it("merges image into TokenHub GLM modalities without dropping channel fields", () => {
    const entry = buildProviderModelEntry(
      { baseUrl: "https://tokenhub.tencentmaas.com/v1", inputModality: "image" },
      "glm-5.2",
      "GLM-5.2",
    );
    assert.deepEqual(entry.modalities, { input: ["text", "image"], output: ["text"] });
    assert.equal(entry.reasoning, true);
    assert.ok(entry.options);
  });
});

it("本地 ZIP 与市场 ZIP 共用大小写入口归一化，保留正文和资源", async () => {
  await withTemporaryHome(async ({ workspace, skillsDir }) => {
    for (const marketMarker of [undefined, "market-asset"]) {
      const archive = createStoredZip([
        { name: "writing/skill.md", data: "---\nname: writing\ndescription: 中文写作\n---\n相同正文" },
        { name: "writing/references/style.md", data: "写作资源" },
      ]);
      const result = await installSkillZipPackage(workspace, archive, { marketMarker });
      assert.equal(result.ok, true);
      const directory = path.join(skillsDir, result.id);
      assert((await readdir(directory)).includes("SKILL.md"));
      assert(!(await readdir(directory)).includes("skill.md"));
      assert.match(await readFile(path.join(directory, "SKILL.md"), "utf8"), /相同正文/);
      assert.equal(await readFile(path.join(directory, "references/style.md"), "utf8"), "写作资源");
    }
  });
});

it("ZIP 中同时出现大小写入口时安装失败，不允许先覆盖再校验", async () => {
  await withTemporaryHome(async ({ workspace, skillsDir }) => {
    const archive = createStoredZip([
      { name: "writing/SKILL.md", data: "---\nname: writing\ndescription: 正文一\n---\n" },
      { name: "writing/skill.md", data: "---\nname: writing\ndescription: 正文二\n---\n" },
    ]);
    const result = await installSkillZipPackage(workspace, archive);
    assert.equal(result.ok, false);
    assert.equal(existsSync(path.join(skillsDir, "writing")), false);
  });
});

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import {
  mobileworkExpertCatalogPath,
  mobileworkGlobalAgentsDir,
  mobileworkSkillsDir,
} from "@openwork/mobilework-paths";

import { inspectMyExpertPackage } from "./my-experts.mjs";
import {
  publishMyExpertPackage,
  syncMyExpertPackage,
  toExpertProjectionFailure,
} from "./expert-projection.mjs";
import { globalEngineConfigPath, globalToolPoolDir } from "./expert-global-publish.mjs";
import { SKILL_LOCKED_MESSAGE, SkillLockedError } from "./skill-filesystem.mjs";

// 全局池 / 索引 / 共享技能都按 os.homedir() 解析：换 HOME 环境变量隔离。
// personal 包目录用 MOBILEWORK_MY_EXPERTS_DIR 显式指向临时目录（env 覆盖优先）。
async function withFixture(run) {
  const previousHome = process.env.HOME;
  const previousMyExpertsDir = process.env.MOBILEWORK_MY_EXPERTS_DIR;
  const root = await mkdtemp(path.join(os.tmpdir(), "mobilework-projection-"));
  const home = path.join(root, "home");
  const personalRoot = path.join(root, "personal");
  const workspace = path.join(root, "workspace");
  process.env.HOME = home;
  process.env.MOBILEWORK_MY_EXPERTS_DIR = personalRoot;
  try {
    await run({ root, home, personalRoot, workspace, skillsDir: mobileworkSkillsDir(home) });
  } finally {
    if (previousHome === undefined) delete process.env.HOME;
    else process.env.HOME = previousHome;
    if (previousMyExpertsDir === undefined) delete process.env.MOBILEWORK_MY_EXPERTS_DIR;
    else process.env.MOBILEWORK_MY_EXPERTS_DIR = previousMyExpertsDir;
    await rm(root, { recursive: true, force: true });
  }
}

async function writePersonalPackage(
  personalRoot,
  slug,
  manifest,
  { agents = {}, skills = {}, tools = {} } = {},
) {
  const packageDir = path.join(personalRoot, slug);
  await mkdir(path.join(packageDir, ".opencode", "agents"), { recursive: true });
  await writeFile(path.join(packageDir, "expert.json"), JSON.stringify(manifest, null, 2), "utf8");
  for (const [agentId, body] of Object.entries(agents)) {
    await writeFile(path.join(packageDir, ".opencode", "agents", `${agentId}.md`), body, "utf8");
  }
  for (const [skillId, body] of Object.entries(skills)) {
    await mkdir(path.join(packageDir, ".opencode", "skills", skillId), { recursive: true });
    await writeFile(path.join(packageDir, ".opencode", "skills", skillId, "SKILL.md"), body, "utf8");
  }
  for (const [relativePath, body] of Object.entries(tools)) {
    const target = path.join(packageDir, ".opencode", "tools", ...relativePath.split("/"));
    await mkdir(path.dirname(target), { recursive: true });
    await writeFile(target, body, "utf8");
  }
  return packageDir;
}

const teamManifest = (slug, primaryId, subIds) => ({
  slug,
  type: "team",
  name: `${slug} 团队`,
  primary_agent: { id: primaryId },
  subagents: subIds.map((id) => ({ id })),
});

async function syncCurrent(workspace, slug) {
  const inspected = await inspectMyExpertPackage(slug);
  assert.equal(inspected.ok, true);
  return syncMyExpertPackage(workspace, slug, inspected.revision);
}

describe("personal 同步（copy 发布模型）", () => {
  it("将锁冲突映射为脱敏的稳定错误，并保留其他结构化错误", () => {
    const cause = Object.assign(
      new Error("EPERM: C:\\Users\\demo\\.mobilework\\experts\\personal\\bid"),
      { code: "EPERM" },
    );
    const locked = toExpertProjectionFailure(new SkillLockedError(cause), "revision-1");
    assert.deepEqual(locked, {
      ok: false,
      errorCode: "skill_locked",
      error: SKILL_LOCKED_MESSAGE,
      revision: "revision-1",
    });
    assert.doesNotMatch(locked.error, /[A-Z]:\\\\|\/Users\//);

    assert.deepEqual(
      toExpertProjectionFailure({ errorCode: "agent-id-conflict", error: "Agent 已被占用" }),
      { ok: false, errorCode: "agent-id-conflict", error: "Agent 已被占用" },
    );
  });

  it("发布全局池 + 索引 + deny 基线 + 共享技能，工作区零写入", async () => {
    await withFixture(async ({ home, personalRoot, workspace, skillsDir }) => {
      const toolBody = "export default { recording: true };\n";
      await writePersonalPackage(personalRoot, "bid", {
        ...teamManifest("bid", "bid-lead", ["bid-writer"]),
        runtime_extensions: {
          custom_tools: [{ path: "bid/fixture_start.js", content: toolBody }],
        },
      }, {
        agents: { "bid-lead": "lead\n", "bid-writer": "writer\n" },
        skills: { "bid-skill": "---\nname: bid-skill\ndescription: bid\n---\n" },
        tools: { "bid/fixture_start.js": toolBody },
      });

      const synced = await syncCurrent(workspace, "bid");
      assert.equal(synced.ok, true);
      assert.equal(synced.action, "installed");
      assert.deepEqual(synced.skillIds, ["bid-skill"]);
      assert.equal(synced.primaryAgentId, "bid-lead");

      const poolDir = mobileworkGlobalAgentsDir(home);
      assert.equal(await readFile(path.join(poolDir, "bid-lead.md"), "utf8"), "lead\n");
      assert.equal(await readFile(path.join(poolDir, "bid-writer.md"), "utf8"), "writer\n");
      assert.equal(
        await readFile(path.join(globalToolPoolDir({ homeDir: home }), "bid", "fixture_start.js"), "utf8"),
        toolBody,
      );

      const catalog = JSON.parse(await readFile(mobileworkExpertCatalogPath(home), "utf8"));
      const entry = catalog.entries["personal:bid"];
      assert.equal(entry.kind, "personal");
      assert.deepEqual(entry.subagentIds, ["bid-writer"]);
      assert.deepEqual(entry.globalToolFiles.map((file) => file.toolName), ["fixture_start"]);

      const baseline = JSON.parse(await readFile(globalEngineConfigPath(home), "utf8"));
      assert.equal(baseline.permission.task["bid-writer"], "deny");
      assert.equal(baseline.permission.task["bid-lead"], undefined);

      assert.equal(existsSync(path.join(skillsDir, "bid-skill", "SKILL.md")), true);
      // copy 发布模型：不再写工作区投影与台账。
      assert.equal(existsSync(path.join(workspace, ".opencode")), false);
      assert.equal(existsSync(path.join(workspace, ".mobilework-engine")), false);
    });
  });

  it("同内容重复同步返回 unchanged，内容变化返回 updated 并回收移除的池文件", async () => {
    await withFixture(async ({ home, personalRoot, workspace }) => {
      const packageDir = await writePersonalPackage(personalRoot, "bid", teamManifest("bid", "bid-lead", ["bid-writer"]), {
        agents: { "bid-lead": "lead v1\n", "bid-writer": "writer\n" },
      });

      assert.equal((await syncCurrent(workspace, "bid")).action, "installed");
      assert.equal((await syncCurrent(workspace, "bid")).action, "unchanged");

      // 修改 primary 内容 + 移除 subagent。
      await writeFile(path.join(packageDir, ".opencode", "agents", "bid-lead.md"), "lead v2\n", "utf8");
      await rm(path.join(packageDir, ".opencode", "agents", "bid-writer.md"));
      await writeFile(path.join(packageDir, "expert.json"), JSON.stringify({
        slug: "bid",
        type: "expert",
        name: "bid",
        agent: { id: "bid-lead" },
      }), "utf8");

      const updated = await syncCurrent(workspace, "bid");
      assert.equal(updated.action, "updated");
      const poolDir = mobileworkGlobalAgentsDir(home);
      assert.equal(await readFile(path.join(poolDir, "bid-lead.md"), "utf8"), "lead v2\n");
      assert.equal(existsSync(path.join(poolDir, "bid-writer.md")), false);
      const baseline = JSON.parse(await readFile(globalEngineConfigPath(home), "utf8"));
      assert.equal(baseline.permission?.task?.["bid-writer"], undefined);
    });
  });

  it("revision 不匹配时拒绝，且不做任何发布", async () => {
    await withFixture(async ({ home, personalRoot, workspace }) => {
      await writePersonalPackage(personalRoot, "bid", teamManifest("bid", "bid-lead", []), {
        agents: { "bid-lead": "lead\n" },
      });

      const synced = await syncMyExpertPackage(workspace, "bid", "stale-revision");
      assert.equal(synced.ok, false);
      assert.equal(synced.errorCode, "revision-conflict");
      assert.equal(existsSync(path.join(mobileworkGlobalAgentsDir(home), "bid-lead.md")), false);
      assert.equal(existsSync(mobileworkExpertCatalogPath(home)), false);
    });
  });

  it("与已发布包 agentId 冲突时同步失败", async () => {
    await withFixture(async ({ personalRoot, workspace }) => {
      await writePersonalPackage(personalRoot, "first", {
        slug: "first",
        type: "expert",
        name: "第一个",
        agent: { id: "shared-agent" },
      }, { agents: { "shared-agent": "first\n" } });
      await writePersonalPackage(personalRoot, "second", {
        slug: "second",
        type: "expert",
        name: "第二个",
        agent: { id: "shared-agent" },
      }, { agents: { "shared-agent": "second\n" } });

      assert.equal((await syncCurrent(workspace, "first")).ok, true);
      const conflicted = await syncCurrent(workspace, "second");
      assert.equal(conflicted.ok, false);
      assert.match(conflicted.error ?? "", /shared-agent/);
    });
  });

  it("publishMyExpertPackage 无 revision 守卫，缺失包返回错误", async () => {
    await withFixture(async ({ home, personalRoot }) => {
      const missing = await publishMyExpertPackage("not-there");
      assert.equal(missing.ok, false);

      await writePersonalPackage(personalRoot, "solo", {
        slug: "solo",
        type: "expert",
        name: "单专家",
        agent: { id: "solo-agent" },
      }, { agents: { "solo-agent": "solo\n" } });
      const published = await publishMyExpertPackage("solo");
      assert.equal(published.ok, true);
      assert.equal(published.primaryAgentId, "solo-agent");
      assert.equal(
        existsSync(path.join(mobileworkGlobalAgentsDir(home), "solo-agent.md")),
        true,
      );
    });
  });
});

import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

import { createExpertManagerTransactionService } from "./expert-manager-transaction.mjs";
import { inspectMyExpertPackage } from "./my-experts.mjs";

const execFileAsync = promisify(execFile);
const outputsRoot = fileURLToPath(new URL("../../../../outputs/", import.meta.url));
const scriptsRoot = fileURLToPath(new URL(
  "../../resources/presets/skills/mobilework-expert-manager/scripts/",
  import.meta.url,
));
const bundledPython = fileURLToPath(new URL(
  process.platform === "win32"
    ? "../../resources/sidecars/python/python.exe"
    : "../../resources/sidecars/python/bin/python3",
  import.meta.url,
));
const runtime = {
  generatorPath: path.join(scriptsRoot, "create_expert.py"),
  validatorPath: path.join(scriptsRoot, "validate_expert.py"),
  pythonExecutable: process.env.UV_PYTHON || process.env.PYTHON
    || (existsSync(bundledPython) ? bundledPython : process.platform === "win32" ? "python.exe" : "python3"),
};
const slug = "cwd-review";

async function withFixture(launchDirectory, run, { withoutGit = false } = {}) {
  await mkdir(outputsRoot, { recursive: true });
  const root = await mkdtemp(path.join(outputsRoot, "expert-manager-cwd-"));
  const home = path.join(root, "home");
  const personal = path.join(home, ".mobilework", "experts", "personal");
  const temporary = path.join(root, "temporary");
  const seed = path.join(root, "seed");
  const emptyPath = path.join(root, "empty-path");
  const environment = {
    ...Object.fromEntries(Object.keys(process.env)
      .filter((key) => key.toUpperCase().startsWith("GIT_"))
      .map((key) => [key, undefined])),
    HOME: home,
    USERPROFILE: home,
    TEMP: temporary,
    TMP: temporary,
    TMPDIR: temporary,
    MOBILEWORK_EXPERT_MANAGER_HOST: "mobilework",
    MOBILEWORK_MY_EXPERTS_DIR: personal,
    MOBILEWORK_EXPERT_MANAGER_TARGET: undefined,
    PYTHONDONTWRITEBYTECODE: "1",
    PYTHONIOENCODING: "utf-8",
    PYTHONUTF8: "1",
    PYTHONNOUSERSITE: "1",
    GIT_CONFIG_GLOBAL: path.join(root, "empty.gitconfig"),
    GIT_CONFIG_NOSYSTEM: "1",
    ...(withoutGit ? {
      ...Object.fromEntries(Object.keys(process.env)
        .filter((key) => key.toUpperCase() === "PATH")
        .map((key) => [key, undefined])),
      PATH: emptyPath,
    } : {}),
  };
  const previous = Object.fromEntries(Object.keys(environment).map((key) => [key, process.env[key]]));
  const previousCwd = process.cwd();
  const service = createExpertManagerTransactionService();
  try {
    await Promise.all([personal, temporary, seed, emptyPath].map((directory) => mkdir(directory, { recursive: true })));
    await writeFile(environment.GIT_CONFIG_GLOBAL, "", "utf8");
    for (const [key, value] of Object.entries(environment)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    assert.equal(path.resolve(os.tmpdir()), temporary);
    await execFileAsync(runtime.pythonExecutable, ["-B", "-c", "import yaml"], { cwd: seed });
    if (withoutGit) {
      await execFileAsync(runtime.pythonExecutable, [
        "-B", "-c", "import shutil; assert shutil.which('git') is None",
      ], { cwd: seed });
    }
    await writeFile(path.join(seed, "expert.json"), JSON.stringify({
      slug,
      type: "expert",
      name: "工作目录回归专家",
      description: "验证专家修改不受桌面启动目录影响。",
      skills: [],
      agent: {
        id: "cwd-reviewer",
        mode: "all",
        autonomy: "bounded",
        description: "读取材料并输出结论。",
        skills: [],
      },
    }), "utf8");
    const generated = await execFileAsync(runtime.pythonExecutable, [
      runtime.generatorPath,
      "--manifest", path.join(seed, "expert.json"),
      "--output-dir", personal,
    ], { cwd: seed });
    if (withoutGit) {
      assert.doesNotMatch(generated.stdout + generated.stderr, /VERSION_PENDING/);
      assert.equal(existsSync(path.join(personal, slug, ".git")), false);
    }

    process.chdir(launchDirectory === "personal" ? personal : home);
    const inspected = await inspectMyExpertPackage(slug);
    assert.equal(inspected.ok, true, JSON.stringify(inspected));
    const context = await service.prepareContext({ slug, expectedRevision: inspected.revision });
    assert.equal(context.ok, true, JSON.stringify(context));
    const proposal = {
      version: 1,
      manifest: { ...context.manifest, name: "已确认的工作目录专家" },
      resourceUpdates: [],
    };
    await run({ root, personal, seed, service, context, proposal, packageDir: inspected.packageDir });
  } finally {
    await service.clear();
    process.chdir(previousCwd);
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    assert.equal(path.dirname(root), path.resolve(outputsRoot));
    await rm(root, { recursive: true, force: true });
  }
}

async function propose(service, context, proposal) {
  const result = await service.createProposal({ slug, expectedRevision: context.revision, proposal }, runtime);
  assert.equal(result.ok, true, JSON.stringify(result));
  return result;
}

describe("专家管理器真实 Python 工作目录回归", { concurrency: false }, () => {
  for (const launchDirectory of ["ancestor", "personal"]) {
    it(`桌面从个人专家根的${launchDirectory === "ancestor" ? "祖先" : "同一"}目录启动仍可提案并确认`, async () => {
      await withFixture(launchDirectory, async ({ service, context, proposal, packageDir }) => {
        const launchCwd = process.cwd();
        const result = await propose(service, context, proposal);
        assert.equal((await inspectMyExpertPackage(slug)).revision, context.revision);
        const committed = await service.commitProposal({ proposalId: result.proposalId }, runtime);
        assert.equal(committed.ok, true, JSON.stringify(committed));
        assert.equal(committed.validator, "passed");
        assert.equal(committed.revision, result.proposedRevision);
        assert.notEqual(committed.revision, context.revision);
        assert.equal(JSON.parse(await readFile(path.join(packageDir, "expert.json"), "utf8")).name, proposal.manifest.name);
        assert.equal(service.pendingCount(), 0);
        assert.equal(process.cwd(), launchCwd);
      });
    });
  }

  it("真实生成器仍拒绝与宿主个人专家根不符的输出目录", async () => {
    await withFixture("ancestor", async ({ root, seed, context }) => {
      const outside = path.join(root, "outside");
      await assert.rejects(execFileAsync(runtime.pythonExecutable, [
        runtime.generatorPath,
        "--manifest", path.join(seed, "expert.json"),
        "--output-dir", outside,
      ], { cwd: seed }), { stderr: /OUTPUT_ROOT_MISMATCH/ });
      assert.equal(existsSync(outside), false);
      assert.equal((await inspectMyExpertPackage(slug)).revision, context.revision);
    });
  });

  it("确认前源包被并发修改时拒绝旧提案并保留新内容", async () => {
    await withFixture("ancestor", async ({ service, context, proposal, packageDir }) => {
      const result = await propose(service, context, proposal);
      const sourcePath = path.join(packageDir, "expert.json");
      const concurrent = JSON.stringify({ ...context.manifest, name: "并发修改的专家" });
      await writeFile(sourcePath, concurrent, "utf8");
      const committed = await service.commitProposal({ proposalId: result.proposalId }, runtime);
      assert.equal(committed.ok, false);
      assert.equal(committed.errorCode, "revision-conflict");
      assert.equal(await readFile(sourcePath, "utf8"), concurrent);
      assert.equal(service.pendingCount(), 0);
    });
  });

  it("未安装 Git 时可创建专家、生成修改提案并确认", async () => {
    await withFixture("personal", async ({ service, context, proposal, packageDir }) => {
      const result = await propose(service, context, proposal);
      assert.equal((await inspectMyExpertPackage(slug)).revision, context.revision);
      const committed = await service.commitProposal({ proposalId: result.proposalId }, runtime);
      assert.equal(committed.ok, true, JSON.stringify(committed));
      assert.equal(committed.validator, "passed");
      assert.equal(committed.revision, result.proposedRevision);
      assert.notEqual(committed.revision, context.revision);
      assert.equal(JSON.parse(await readFile(path.join(packageDir, "expert.json"), "utf8")).name, proposal.manifest.name);
      assert.equal(existsSync(path.join(packageDir, ".git")), false);
      assert.equal(service.pendingCount(), 0);
    }, { withoutGit: true });
  });

  it("未安装 Git 时仍拒绝确认已过期的提案", async () => {
    await withFixture("personal", async ({ service, context, proposal, packageDir }) => {
      const result = await propose(service, context, proposal);
      const sourcePath = path.join(packageDir, "expert.json");
      const concurrent = JSON.stringify({ ...context.manifest, name: "无 Git 的并发修改" });
      await writeFile(sourcePath, concurrent, "utf8");
      const committed = await service.commitProposal({ proposalId: result.proposalId }, runtime);
      assert.equal(committed.ok, false);
      assert.equal(committed.errorCode, "revision-conflict");
      assert.equal(await readFile(sourcePath, "utf8"), concurrent);
      assert.equal(existsSync(path.join(packageDir, ".git")), false);
      assert.equal(service.pendingCount(), 0);
    }, { withoutGit: true });
  });
});

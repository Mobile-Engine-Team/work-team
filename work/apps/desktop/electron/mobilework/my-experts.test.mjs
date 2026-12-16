import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdtemp, mkdir, readFile, readdir, rm, symlink, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

import {
  calculateMyExpertRevision,
  deleteMyExpertPackage,
  inspectMyExpertPackage,
  migrateLegacyMyExpertsDir,
  myExpertPackageDir,
  myExpertPackageLockPath,
  myExpertsDir,
  readMyExpertsManifest,
  removeLockQuarantine,
  renameLockEntry,
  resolveMyExpertsDir,
  snapshotMyExpertPackage,
  withMyExpertPackageLock,
} from "./my-experts.mjs";

const execFileAsync = promisify(execFile);
const expertGeneratorPath = fileURLToPath(new URL(
  "../../resources/presets/skills/mobilework-expert-manager/scripts/create_expert.py",
  import.meta.url,
));

async function calculatePythonRevision(packageDir) {
  const program = [
    "import importlib.util",
    "import pathlib",
    "import sys",
    "script = pathlib.Path(sys.argv[1])",
    "sys.path.insert(0, str(script.parent))",
    "spec = importlib.util.spec_from_file_location('mobilework_expert_generator', script)",
    "module = importlib.util.module_from_spec(spec)",
    "spec.loader.exec_module(module)",
    "print(module.calculate_package_revision(pathlib.Path(sys.argv[2])))",
  ].join("\n");
  const { stdout } = await execFileAsync(
    process.env.PYTHON || "python3",
    ["-c", program, expertGeneratorPath, packageDir],
    { env: { ...process.env, PYTHONDONTWRITEBYTECODE: "1" } },
  );
  return stdout.trim();
}

async function withMyExpertsDir(run) {
  const previous = process.env.MOBILEWORK_MY_EXPERTS_DIR;
  const root = await mkdtemp(path.join(os.tmpdir(), "mobilework-my-experts-"));
  process.env.MOBILEWORK_MY_EXPERTS_DIR = root;
  try {
    await run(root);
  } finally {
    if (previous === undefined) delete process.env.MOBILEWORK_MY_EXPERTS_DIR;
    else process.env.MOBILEWORK_MY_EXPERTS_DIR = previous;
    await rm(root, { recursive: true, force: true });
  }
}

async function writeJson(file, value) {
  await writeFile(file, JSON.stringify(value, null, 2), "utf8");
}

async function createPackage(root, slug, manifest) {
  const dir = path.join(root, slug);
  await mkdir(path.join(dir, "avatars"), { recursive: true });
  await mkdir(path.join(dir, ".opencode", "skills", `${slug}-common`), { recursive: true });
  await writeFile(
    path.join(dir, "avatars", `${slug}.svg`),
    `<svg xmlns="http://www.w3.org/2000/svg"><text>${slug}</text></svg>`,
    "utf8",
  );
  await writeJson(path.join(dir, "expert.json"), {
    slug,
    avatar_url: `avatars/${slug}.svg`,
    ...manifest,
  });
  return dir;
}

describe("my-experts package reader", () => {
  it("resolves the platform-specific real user roots", () => {
    assert.equal(
      resolveMyExpertsDir({ env: {}, homeDir: "/Users/alice", platform: "darwin" }),
      "/Users/alice/.mobilework/experts/personal",
    );
    assert.equal(
      resolveMyExpertsDir({ env: {}, homeDir: "/home/alice", platform: "linux" }),
      "/home/alice/.mobilework/experts/personal",
    );
    assert.equal(
      resolveMyExpertsDir({ env: {}, homeDir: "C:\\Users\\Alice", platform: "win32" }),
      "C:\\Users\\Alice\\.mobilework\\experts\\personal",
    );
  });

  it("uses the given home as-is (dev virtual HOME included) and honors the env override", () => {
    // 虚拟 home 不做真实 home 回填：personal 与 catalog/全局池同根，
    // 统一跟随运行时 home（dev=虚拟、prod=真实）。
    assert.equal(
      resolveMyExpertsDir({
        env: { USER: "testuser" },
        homeDir: "/Users/testuser/Library/Application Support/com.mobilework.app.dev/mobilework-dev-data/home",
        platform: "darwin",
      }),
      "/Users/testuser/Library/Application Support/com.mobilework.app.dev/mobilework-dev-data/home/.mobilework/experts/personal",
    );
    assert.equal(
      resolveMyExpertsDir({
        env: { MOBILEWORK_MY_EXPERTS_DIR: "/tmp/custom-my-experts", USER: "testuser" },
        homeDir: "/Users/testuser/Library/Application Support/com.mobilework.app.dev/mobilework-dev-data/home",
        platform: "darwin",
      }),
      "/tmp/custom-my-experts",
    );
    assert.equal(
      resolveMyExpertsDir({
        env: { USER: "testuser" },
        homeDir: "/Users/testuser",
        platform: "darwin",
      }),
      "/Users/testuser/.mobilework/experts/personal",
    );
    assert.throws(
      () => resolveMyExpertsDir({
        env: { MOBILEWORK_MY_EXPERTS_DIR: "relative/my-experts" },
        homeDir: "/Users/testuser",
        platform: "darwin",
      }),
      /must be an absolute path/,
    );
  });

  it("reads user experts and teams from the configured root", async () => {
    await withMyExpertsDir(async (root) => {
      const expertDir = await createPackage(root, "contract-review", {
        type: "expert",
        name: "合同审查专家",
        description: "审查合同风险并给出修改建议。",
        category_id: "legal",
        quick_prompts: ["审查这份合同"],
        default_prompt: "审查这份合同",
        agent: {
          id: "contract-reviewer",
          display_name: "合同审查专家",
          profession: "法务顾问",
        },
      });
      const teamDir = await createPackage(root, "launch-team", {
        type: "team",
        name: "上市发布专家团",
        description: "协作规划上市发布。",
        quick_prompts: ["规划上市发布"],
        default_prompt: "规划上市发布",
        primary_agent: {
          id: "launch-lead",
          display_name: "发布总监",
        },
        subagents: [
          { id: "copywriter", display_name: "文案专家" },
          { id: "media-planner", display_name: "媒介专家" },
        ],
      });
      await createPackage(root, "broken", {
        type: "expert",
        slug: "different-slug",
        name: "坏包",
      });

      const manifest = await readMyExpertsManifest();

      assert.equal(myExpertsDir(), root);
      assert.equal(myExpertPackageDir("contract-review"), expertDir);
      assert.equal(myExpertPackageDir("../contract-review"), null);
      assert.equal(manifest.version, 1);
      assert.equal(manifest.experts.length, 1);
      assert.equal(manifest.teams.length, 1);

      assert.deepEqual(
        {
          id: manifest.experts[0].id,
          name: manifest.experts[0].name,
          category: manifest.experts[0].category,
          primaryAgentId: manifest.experts[0].primaryAgentId,
          source: manifest.experts[0].source,
          packageDir: manifest.experts[0].packageDir,
          skillCount: manifest.experts[0].skillCount,
        },
        {
          id: "contract-review",
          name: "合同审查专家",
          category: "legal",
          primaryAgentId: "contract-reviewer",
          source: "my-experts",
          packageDir: expertDir,
          skillCount: 1,
        },
      );
      assert.match(manifest.experts[0].avatarSrc, /^data:image\/svg\+xml;base64,/);

      assert.deepEqual(
        {
          slug: manifest.teams[0].slug,
          name: manifest.teams[0].name,
          primaryAgentId: manifest.teams[0].primaryAgentId,
          memberCount: manifest.teams[0].memberCount,
          agentCount: manifest.teams[0].agentCount,
          source: manifest.teams[0].source,
          packageDir: manifest.teams[0].packageDir,
        },
        {
          slug: "launch-team",
          name: "上市发布专家团",
          primaryAgentId: "launch-lead",
          memberCount: 3,
          agentCount: 3,
          source: "my-experts",
          packageDir: teamDir,
        },
      );
      assert.deepEqual(manifest.teams[0].subagents, [
        { id: "copywriter", title: "文案专家", name: "文案专家", profession: "", avatar: "avatars/copywriter.png", avatarSrc: "" },
        { id: "media-planner", title: "媒介专家", name: "媒介专家", profession: "", avatar: "avatars/media-planner.png", avatarSrc: "" },
      ]);
      assert.match(manifest.experts[0].packageRevision, /^[a-f0-9]{64}$/);
      assert.match(manifest.teams[0].packageRevision, /^[a-f0-9]{64}$/);
    });
  });

  it("calculates revisions, rejects stale expectations, and snapshots one locked revision", async () => {
    await withMyExpertsDir(async (root) => {
      const packageDir = await createPackage(root, "contract-review", {
        type: "expert",
        name: "合同审查专家",
        agent: { id: "contract-reviewer" },
      });
      await writeFile(path.join(packageDir, "README.md"), "before\n", "utf8");
      const first = await calculateMyExpertRevision(packageDir);
      const inspected = await inspectMyExpertPackage("contract-review");
      assert.equal(inspected.ok, true);
      assert.equal(inspected.revision, first);

      await writeFile(path.join(packageDir, "README.md"), "after\n", "utf8");
      const stale = await snapshotMyExpertPackage("contract-review", first);
      assert.equal(stale.ok, false);
      assert.equal(stale.errorCode, "revision-conflict");

      const snapshot = await withMyExpertPackageLock("contract-review", () =>
        snapshotMyExpertPackage("contract-review"));
      assert.equal(snapshot.ok, true);
      assert.equal(await readFile(path.join(snapshot.snapshotDir, "README.md"), "utf8"), "after\n");
      assert.equal(snapshot.revision, await calculateMyExpertRevision(snapshot.snapshotDir));
      await rm(snapshot.temporaryRoot, { recursive: true, force: true });
    });
  });

  it("permanently deletes expert and team packages and treats a missing package as success", async () => {
    await withMyExpertsDir(async (root) => {
      const expertDir = await createPackage(root, "contract-review", {
        type: "expert",
        name: "合同审查专家",
        agent: { id: "contract-reviewer" },
      });
      const teamDir = await createPackage(root, "launch-team", {
        type: "team",
        name: "上市发布专家团",
        primary_agent: { id: "launch-lead" },
      });
      const before = await readMyExpertsManifest();

      const expert = await deleteMyExpertPackage({
        slug: "contract-review",
        expectedKind: "expert",
        expectedRevision: before.experts[0].packageRevision,
      });
      assert.deepEqual({ ok: expert.ok, action: expert.action }, { ok: true, action: "deleted" });
      assert.equal(existsSync(expertDir), false);

      const team = await deleteMyExpertPackage({
        slug: "launch-team",
        expectedKind: "team",
        expectedRevision: before.teams[0].packageRevision,
      });
      assert.deepEqual({ ok: team.ok, action: team.action }, { ok: true, action: "deleted" });
      assert.equal(existsSync(teamDir), false);
      assert.deepEqual(await readMyExpertsManifest(), { version: 1, experts: [], teams: [] });

      const repeated = await deleteMyExpertPackage({
        slug: "contract-review",
        expectedKind: "expert",
        expectedRevision: before.experts[0].packageRevision,
      });
      assert.deepEqual({ ok: repeated.ok, action: repeated.action }, { ok: true, action: "already-missing" });
    });
  });

  it("rejects invalid identity, stale revisions, and symlink package paths without deleting data", async () => {
    await withMyExpertsDir(async (root) => {
      const packageDir = await createPackage(root, "contract-review", {
        type: "expert",
        name: "合同审查专家",
        agent: { id: "contract-reviewer" },
      });
      const revision = await calculateMyExpertRevision(packageDir);

      const invalid = await deleteMyExpertPackage({
        slug: "../contract-review",
        expectedKind: "expert",
        expectedRevision: revision,
      });
      assert.equal(invalid.errorCode, "invalid-slug");

      const wrongKind = await deleteMyExpertPackage({
        slug: "contract-review",
        expectedKind: "team",
        expectedRevision: revision,
      });
      assert.equal(wrongKind.errorCode, "package-type-conflict");

      await writeFile(path.join(packageDir, "README.md"), "changed\n", "utf8");
      const stale = await deleteMyExpertPackage({
        slug: "contract-review",
        expectedKind: "expert",
        expectedRevision: revision,
      });
      assert.equal(stale.errorCode, "revision-conflict");
      assert.equal(existsSync(packageDir), true);

      const outsideRoot = await mkdtemp(path.join(os.tmpdir(), "mobilework-outside-expert-"));
      try {
        await createPackage(outsideRoot, "linked-expert", {
          type: "expert",
          name: "外部专家",
          agent: { id: "linked-agent" },
        });
        await symlink(path.join(outsideRoot, "linked-expert"), path.join(root, "linked-expert"), "dir");
        const linked = await deleteMyExpertPackage({
          slug: "linked-expert",
          expectedKind: "expert",
          expectedRevision: "untrusted",
        });
        assert.equal(linked.errorCode, "invalid-package-path");
        assert.equal(existsSync(path.join(outsideRoot, "linked-expert", "expert.json")), true);
      } finally {
        await rm(outsideRoot, { recursive: true, force: true });
      }
    });
  });

  it("restores the exact source revision when physical deletion fails", async () => {
    await withMyExpertsDir(async (root) => {
      const packageDir = await createPackage(root, "contract-review", {
        type: "expert",
        name: "合同审查专家",
        agent: { id: "contract-reviewer" },
      });
      const revision = await calculateMyExpertRevision(packageDir);
      let removeAttempts = 0;

      const result = await deleteMyExpertPackage({
        slug: "contract-review",
        expectedKind: "expert",
        expectedRevision: revision,
      }, {
        operations: {
          remove: async (target, options) => {
            removeAttempts += 1;
            if (removeAttempts === 1) throw new Error("injected delete failure");
            await rm(target, options);
          },
        },
      });

      assert.equal(result.errorCode, "delete-failed");
      assert.equal(await calculateMyExpertRevision(packageDir), revision);
      assert.equal((await readdir(root)).some((name) => name.includes("mobilework-deleting")), false);
    });
  });

  it("preserves a recovery snapshot when source restoration fails", async () => {
    await withMyExpertsDir(async (root) => {
      const packageDir = await createPackage(root, "contract-review", {
        type: "expert",
        name: "合同审查专家",
        agent: { id: "contract-reviewer" },
      });
      const revision = await calculateMyExpertRevision(packageDir);
      let removeAttempts = 0;

      const result = await deleteMyExpertPackage({
        slug: "contract-review",
        expectedKind: "expert",
        expectedRevision: revision,
      }, {
        operations: {
          remove: async (target, options) => {
            removeAttempts += 1;
            if (removeAttempts === 1) throw new Error("injected delete failure");
            await rm(target, options);
          },
          restore: async () => {
            throw new Error("injected restore failure");
          },
        },
      });

      assert.equal(result.errorCode, "recovery-failed");
      assert.equal(typeof result.recoveryPath, "string");
      assert.equal(existsSync(path.join(result.recoveryPath, "expert.json")), true);
      await rm(path.dirname(result.recoveryPath), { recursive: true, force: true });
    });
  });

  it("matches the Python generator revision for nested expert packages", async () => {
    await withMyExpertsDir(async (root) => {
      const packageDir = await createPackage(root, "contract-review", {
        type: "expert",
        name: "合同审查专家",
        agent: { id: "contract-reviewer" },
      });
      await mkdir(path.join(packageDir, ".opencode", "agents"), { recursive: true });
      await writeFile(
        path.join(packageDir, ".opencode", "agents", "contract-reviewer.md"),
        "# Contract reviewer\n",
        "utf8",
      );
      await writeFile(
        path.join(packageDir, ".opencode", "skills", "contract-review-common", "SKILL.md"),
        "# Common skill\n",
        "utf8",
      );
      await writeFile(path.join(packageDir, "README.md"), "# Contract review\n", "utf8");
      await mkdir(path.join(packageDir, ".git", "refs", "heads"), { recursive: true });
      await writeFile(path.join(packageDir, ".git", "HEAD"), "ref: refs/heads/main\n", "utf8");

      const desktopRevision = await calculateMyExpertRevision(packageDir);
      assert.equal(desktopRevision, await calculatePythonRevision(packageDir));

      await writeFile(path.join(packageDir, ".git", "refs", "heads", "main"), `${"a".repeat(40)}\n`, "utf8");
      assert.equal(await calculateMyExpertRevision(packageDir), desktopRevision);
      assert.equal(await calculatePythonRevision(packageDir), desktopRevision);
    });
  });

  it("serializes package readers on the generator-compatible sibling lock", async () => {
    await withMyExpertsDir(async (root) => {
      let release = () => {};
      const blocked = new Promise((resolve) => { release = () => resolve(); });
      const order = [];
      const first = withMyExpertPackageLock("contract-review", async () => {
        order.push("first-start");
        await blocked;
        order.push("first-end");
      });
      const lockPath = myExpertPackageLockPath("contract-review");
      const ownerPath = path.join(lockPath, "owner.json");
      while (!existsSync(ownerPath)) {
        await new Promise((resolve) => setTimeout(resolve, 5));
      }
      const owner = JSON.parse(await readFile(
        ownerPath,
        "utf8",
      ));
      assert.deepEqual(Object.keys(owner).sort(), [
        "createdAt",
        "heartbeatAt",
        "ownerToken",
        "pid",
        "protocolVersion",
      ]);
      assert.equal(owner.protocolVersion, 2);
      assert.equal(owner.pid, process.pid);
      assert.match(owner.ownerToken, /^[a-f0-9]{32}$/);
      assert.equal(owner.createdAt, owner.heartbeatAt);
      assert.equal(
        await readFile(
          path.join(lockPath, ".unpublished-owner"),
          "utf8",
        ),
        `${owner.ownerToken}\n`,
      );
      const second = withMyExpertPackageLock("contract-review", async () => {
        order.push("second");
      });
      await new Promise((resolve) => setTimeout(resolve, 20));
      assert.deepEqual(order, ["first-start"]);
      release();
      await Promise.all([first, second]);
      assert.deepEqual(order, ["first-start", "first-end", "second"]);
      assert.equal(existsSync(path.join(root, ".contract-review.mobilework.lock")), false);
    });
  });

  it("heartbeats protocol-v2 owners while the lock remains active", async () => {
    await withMyExpertsDir(async () => {
      const lockPath = myExpertPackageLockPath("contract-review");
      let firstHeartbeat;
      await withMyExpertPackageLock("contract-review", async () => {
        firstHeartbeat = JSON.parse(await readFile(path.join(lockPath, "owner.json"), "utf8")).heartbeatAt;
        const deadline = Date.now() + 2_000;
        let current;
        do {
          await new Promise((resolve) => setTimeout(resolve, 50));
          current = JSON.parse(await readFile(path.join(lockPath, "owner.json"), "utf8"));
        } while (current.heartbeatAt === firstHeartbeat && Date.now() < deadline);
        assert.notEqual(current.heartbeatAt, firstHeartbeat);
        assert.equal(current.protocolVersion, 2);
      }, { heartbeatMs: 5, staleAfterMs: 50 });
      assert.equal(existsSync(lockPath), false);
    });
  });

  it("retries transient Windows sharing conflicts while replacing lock entries", async () => {
    let attempts = 0;
    const delays = [];
    await renameLockEntry("source", "target", {
      platform: "win32",
      renameEntry: async () => {
        attempts += 1;
        if (attempts < 4) {
          throw Object.assign(new Error("sharing conflict"), { code: "EACCES" });
        }
      },
      sleepFor: async (delayMs) => {
        delays.push(delayMs);
      },
    });
    assert.equal(attempts, 4);
    assert.deepEqual(delays, [2, 2, 2]);
  });

  it("retries transient Windows sharing conflicts while deleting lock quarantine", async () => {
    let attempts = 0;
    const delays = [];
    await removeLockQuarantine("quarantine", {
      platform: "win32",
      removeEntry: async () => {
        attempts += 1;
        if (attempts < 4) {
          throw Object.assign(new Error("sharing conflict"), { code: "EBUSY" });
        }
      },
      sleepFor: async (delayMs) => {
        delays.push(delayMs);
      },
    });
    assert.equal(attempts, 4);
    assert.deepEqual(delays, [2, 2, 2]);
  });

  it("never steals unknown or active locks and quarantines only a stale dead owner", async () => {
    await withMyExpertsDir(async (root) => {
      const lockPath = myExpertPackageLockPath("contract-review");
      await mkdir(lockPath, { recursive: true });
      await assert.rejects(
        withMyExpertPackageLock("contract-review", async () => undefined, {
          timeoutMs: 20,
          heartbeatMs: 5,
          staleAfterMs: 10,
        }),
        /等待专家包锁超时/,
      );
      assert.equal(existsSync(lockPath), true);

      await writeJson(path.join(lockPath, "owner.json"), {
        ownerToken: "active-owner",
        pid: process.pid,
        createdAt: "2000-01-01T00:00:00.000Z",
        heartbeatAt: "2000-01-01T00:00:00.000Z",
        protocolVersion: 2,
      });
      await assert.rejects(
        withMyExpertPackageLock("contract-review", async () => undefined, {
          timeoutMs: 20,
          heartbeatMs: 5,
          staleAfterMs: 10,
        }),
        /等待专家包锁超时/,
      );
      assert.equal(
        JSON.parse(await readFile(path.join(lockPath, "owner.json"), "utf8")).ownerToken,
        "active-owner",
      );

      await writeJson(path.join(lockPath, "owner.json"), {
        ownerToken: "stale-owner",
        pid: 999_999_999,
        createdAt: "2000-01-01T00:00:00.000Z",
        heartbeatAt: "2000-01-01T00:00:00.000Z",
        protocolVersion: 2,
      });
      await withMyExpertPackageLock("contract-review", async () => undefined, {
        timeoutMs: 200,
        heartbeatMs: 5,
        staleAfterMs: 10,
      });
      assert.equal(existsSync(lockPath), false);
      assert.deepEqual(
        (await readdir(root)).filter((name) => name.includes(".mobilework.lock.stale-")),
        [],
      );
    });
  });

  it("keeps a replacement owner when release no longer owns the active lock", async () => {
    await withMyExpertsDir(async () => {
      const lockPath = myExpertPackageLockPath("contract-review");
      await assert.rejects(
        withMyExpertPackageLock("contract-review", async () => {
          await rm(lockPath, { recursive: true, force: true });
          await mkdir(lockPath);
          await writeJson(path.join(lockPath, "owner.json"), {
            ownerToken: "replacement-owner",
            pid: process.pid,
            createdAt: new Date().toISOString(),
            heartbeatAt: new Date().toISOString(),
            protocolVersion: 2,
          });
        }, { heartbeatMs: 5, staleAfterMs: 50 }),
        /所有权已变化/,
      );
      assert.equal(
        JSON.parse(await readFile(path.join(lockPath, "owner.json"), "utf8")).ownerToken,
        "replacement-owner",
      );
      await rm(lockPath, { recursive: true, force: true });
    });
  });

  it("quarantines a dead legacy Python generator owner without deleting a new lock", async () => {
    await withMyExpertsDir(async (root) => {
      const lockPath = myExpertPackageLockPath("contract-review");
      await mkdir(lockPath);
      await writeJson(path.join(lockPath, "owner.json"), {
        pid: 999_999_999,
        token: "legacy-dead",
        startedAt: "2000-01-01T00:00:00.000Z",
      });
      await withMyExpertPackageLock("contract-review", async () => undefined, {
        timeoutMs: 200,
        heartbeatMs: 5,
        staleAfterMs: 10,
      });
      assert.equal(existsSync(lockPath), false);
      assert.deepEqual(
        (await readdir(root)).filter((name) => name.includes("legacy-dead")),
        [],
      );
    });
  });

  it("serializes 1000 Python and Node acquisitions without double ownership", async () => {
    await withMyExpertsDir(async (root) => {
      const slug = "contract-review";
      const marker = path.join(root, ".critical-section");
      const pythonIterations = 500;
      const nodeIterations = 500;
      const program = [
        "import importlib.util",
        "import os",
        "import pathlib",
        "import sys",
        "import time",
        "script = pathlib.Path(sys.argv[1])",
        "root = pathlib.Path(sys.argv[2])",
        "slug = sys.argv[3]",
        "marker = pathlib.Path(sys.argv[4])",
        "iterations = int(sys.argv[5])",
        "sys.path.insert(0, str(script.parent))",
        "spec = importlib.util.spec_from_file_location('mobilework_expert_generator_lock', script)",
        "module = importlib.util.module_from_spec(spec)",
        "spec.loader.exec_module(module)",
        "for index in range(iterations):",
        "    with module.package_lock(root, slug, timeout_seconds=30, heartbeat_seconds=0.05, stale_seconds=2, poll_seconds=0.002):",
        "        descriptor = os.open(marker, os.O_CREAT | os.O_EXCL | os.O_WRONLY, 0o600)",
        "        try:",
        "            os.write(descriptor, f'python:{index}'.encode())",
        "            if index % 25 == 0:",
        "                time.sleep(0.001)",
        "        finally:",
        "            os.close(descriptor)",
        "            marker.unlink()",
        "print(f'ok {iterations}')",
      ].join("\n");

      const python = execFileAsync(
        process.env.PYTHON || "python3",
        [
          "-c",
          program,
          expertGeneratorPath,
          root,
          slug,
          marker,
          String(pythonIterations),
        ],
        { env: { ...process.env, PYTHONDONTWRITEBYTECODE: "1" }, timeout: 45_000 },
      );
      const node = (async () => {
        for (let index = 0; index < nodeIterations; index += 1) {
          await withMyExpertPackageLock(slug, async () => {
            await writeFile(marker, `node:${index}`, { encoding: "utf8", flag: "wx", mode: 0o600 });
            try {
              if (index % 25 === 0) await new Promise((resolve) => setTimeout(resolve, 1));
            } finally {
              await rm(marker, { force: false });
            }
          }, { timeoutMs: 30_000, heartbeatMs: 50, staleAfterMs: 2_000, retryMs: 2 });
        }
      })();

      const [{ stdout }] = await Promise.all([python, node]);
      assert.equal(stdout.trim(), `ok ${pythonIterations}`);
      assert.equal(existsSync(marker), false);
      assert.equal(existsSync(myExpertPackageLockPath(slug)), false);
      assert.deepEqual(
        (await readdir(root)).filter((name) => name.includes(".mobilework.lock.")),
        [],
      );
    });
  });
});

describe("legacy my-experts → experts/personal 迁移", () => {
  async function withHome(run) {
    const home = await mkdtemp(path.join(os.tmpdir(), "mobilework-my-experts-migration-"));
    try {
      await run(home);
    } finally {
      await rm(home, { recursive: true, force: true });
    }
  }

  async function writeLegacyPackage(home, slug) {
    const dir = path.join(home, ".mobilework", "my-experts", slug);
    await mkdir(dir, { recursive: true });
    await writeJson(path.join(dir, "expert.json"), { slug, type: "expert", agent: { id: `${slug}-agent` } });
    await writeFile(path.join(dir, "marker.txt"), slug, "utf8");
    return dir;
  }

  it("把旧目录的包整体搬入 experts/personal，旧目录空了即删，且幂等", async () => {
    await withHome(async (home) => {
      await writeLegacyPackage(home, "legal-reviewer");
      await writeLegacyPackage(home, "bid-team");

      const result = await migrateLegacyMyExpertsDir({ env: {}, homeDir: home });
      assert.equal(result.status, "migrated");
      assert.deepEqual(result.moved.sort(), ["bid-team", "legal-reviewer"]);
      assert.deepEqual(result.conflicts, []);

      const personal = path.join(home, ".mobilework", "experts", "personal");
      assert.equal(
        await readFile(path.join(personal, "legal-reviewer", "marker.txt"), "utf8"),
        "legal-reviewer",
      );
      assert.equal(existsSync(path.join(home, ".mobilework", "my-experts")), false);

      const again = await migrateLegacyMyExpertsDir({ env: {}, homeDir: home });
      assert.equal(again.status, "noop");
      assert.deepEqual(again.moved, []);
    });
  });

  it("跳过锁目录与无 expert.json 的目录；同 slug 冲突保留旧副本", async () => {
    await withHome(async (home) => {
      await writeLegacyPackage(home, "conflict-pack");
      const legacyRoot = path.join(home, ".mobilework", "my-experts");
      // 锁目录与删除暂存残留：跳过不搬。
      await mkdir(path.join(legacyRoot, ".conflict-pack.mobilework.lock"), { recursive: true });
      await mkdir(path.join(legacyRoot, ".half.mobilework-deleting-abc"), { recursive: true });
      // 无 expert.json 的半成品：跳过。
      await mkdir(path.join(legacyRoot, "half-written"), { recursive: true });
      // 新目录已有同名包：冲突，保留旧副本。
      const existing = path.join(home, ".mobilework", "experts", "personal", "conflict-pack");
      await mkdir(existing, { recursive: true });
      await writeJson(path.join(existing, "expert.json"), { slug: "conflict-pack", type: "expert", agent: { id: "new-agent" } });

      const result = await migrateLegacyMyExpertsDir({ env: {}, homeDir: home });
      assert.equal(result.status, "noop");
      assert.deepEqual(result.moved, []);
      assert.deepEqual(result.conflicts, ["conflict-pack"]);

      // 旧副本原样保留，新目录未被覆盖。
      assert.equal(
        await readFile(path.join(legacyRoot, "conflict-pack", "marker.txt"), "utf8"),
        "conflict-pack",
      );
      assert.equal(
        JSON.parse(await readFile(path.join(existing, "expert.json"), "utf8")).agent.id,
        "new-agent",
      );
      // 旧目录非空（有冲突包与残留），不删。
      assert.equal(existsSync(legacyRoot), true);
    });
  });

  it("env 显式覆盖 MOBILEWORK_MY_EXPERTS_DIR 时不碰默认目录", async () => {
    await withHome(async (home) => {
      await writeLegacyPackage(home, "legal-reviewer");
      const result = await migrateLegacyMyExpertsDir({
        env: { MOBILEWORK_MY_EXPERTS_DIR: path.join(home, "custom") },
        homeDir: home,
      });
      assert.equal(result.status, "noop");
      assert.equal(
        existsSync(path.join(home, ".mobilework", "my-experts", "legal-reviewer")),
        true,
      );
      assert.equal(existsSync(path.join(home, ".mobilework", "experts")), false);
    });
  });
});

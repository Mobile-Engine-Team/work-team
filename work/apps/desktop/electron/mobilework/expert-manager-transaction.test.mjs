import { createHash } from "node:crypto";
import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rename, rm, writeFile, cp } from "node:fs/promises";
import { describe, it } from "node:test";
import os from "node:os";
import path from "node:path";

import {
  createExpertManagerTransactionService,
  expertManagerGeneratorArgs,
} from "./expert-manager-transaction.mjs";
import { calculateMyExpertRevision, inspectMyExpertPackage } from "./my-experts.mjs";

function digest(value) {
  return createHash("sha256").update(value).digest("hex");
}

function clone(value) {
  return JSON.parse(JSON.stringify(value));
}

function baseManifest() {
  const text = "# Current rules\n\nKeep evidence.\n";
  const binary = Buffer.from([0, 1, 2, 3]);
  return {
    manifest: {
      slug: "contract-review",
      type: "expert",
      name: "合同审查专家",
      description: "审查合同并给出建议。",
      common_skills: [{ purpose: "delivery-quality" }],
      mcp_servers: [{
        name: "docs",
        type: "remote",
        url: "https://example.com/mcp",
        enabled: false,
      }],
      runtime_extensions: {
        commands: [{ name: "review", template: "Review the supplied contract." }],
        custom_tools: [{ path: "score.ts", content: "export default {}" }],
        plugins: { npm: ["example-plugin"] },
        instruction_files: [{
          path: ".opencode/instructions/contract-review/rule.md",
          content: "Keep workspace instructions unchanged.",
        }],
        instructions: [".opencode/instructions/contract-review/*.md"],
        lsp: { custom: { command: ["custom-lsp"], extensions: [".contract"] } },
      },
      agent: {
        id: "contract-reviewer",
        name: "合同审查专家",
        description: "审查合同条款。",
        skills: [{ purpose: "rules" }],
        workflow: ["读取合同", "输出建议"],
      },
      package_resources: [
        {
          path: ".opencode/skills/contract-review-contract-reviewer-rules/references/rules.md",
          kind: "text",
          sha256: digest(text),
        },
        {
          path: ".opencode/skills/contract-review-contract-reviewer-rules/templates/input.bin",
          kind: "binary",
          sha256: digest(binary),
        },
      ],
    },
    text,
    binary,
  };
}

async function writePackage(root) {
  const { manifest, text, binary } = baseManifest();
  const packageDir = path.join(root, manifest.slug);
  const textPath = path.join(packageDir, manifest.package_resources[0].path);
  const binaryPath = path.join(packageDir, manifest.package_resources[1].path);
  await mkdir(path.dirname(textPath), { recursive: true });
  await mkdir(path.dirname(binaryPath), { recursive: true });
  await writeFile(path.join(packageDir, "expert.json"), `${JSON.stringify(manifest, null, 2)}\n`, "utf8");
  await writeFile(textPath, text, "utf8");
  await writeFile(binaryPath, binary);
  await writeFile(path.join(packageDir, "README.md"), `# ${manifest.name}\n`, "utf8");
  return packageDir;
}

async function fakeGenerate(input) {
  const target = input.controlledTarget ?? path.join(input.outputDir, input.slug);
  const incoming = `${target}.incoming`;
  const backup = `${target}.backup`;
  await rm(incoming, { recursive: true, force: true });
  await rm(backup, { recursive: true, force: true });
  await cp(input.inputDir, incoming, { recursive: true });
  const manifest = JSON.parse(await readFile(path.join(incoming, "expert.json"), "utf8"));
  await writeFile(path.join(incoming, "README.md"), `# ${manifest.name}\n`, "utf8");
  if (input.controlledTarget) await rename(target, backup);
  await rename(incoming, target);
  await rm(backup, { recursive: true, force: true });
  return target;
}

async function withFixture(run, options = {}) {
  const previous = process.env.MOBILEWORK_MY_EXPERTS_DIR;
  const root = await mkdtemp(path.join(os.tmpdir(), "mobilework-expert-manager-test-"));
  process.env.MOBILEWORK_MY_EXPERTS_DIR = root;
  try {
    const packageDir = await writePackage(root);
    const service = createExpertManagerTransactionService({
      generatePackage: fakeGenerate,
      ...(options.proposalTtlMs ? { proposalTtlMs: options.proposalTtlMs } : {}),
    });
    await run({ root, packageDir, service });
    await service.clear();
  } finally {
    if (previous === undefined) delete process.env.MOBILEWORK_MY_EXPERTS_DIR;
    else process.env.MOBILEWORK_MY_EXPERTS_DIR = previous;
    await rm(root, { recursive: true, force: true });
  }
}

async function contextFor(service) {
  const inspected = await inspectMyExpertPackage("contract-review");
  assert.equal(inspected.ok, true);
  const context = await service.prepareContext({
    slug: "contract-review",
    expectedRevision: inspected.revision,
  });
  assert.equal(context.ok, true);
  return context;
}

function changedProposal(context) {
  const manifest = clone(context.manifest);
  manifest.name = "合同审查与谈判专家";
  manifest.agent.workflow = ["读取合同", "循环补齐未匹配条款", "输出建议"];
  return {
    version: 1,
    manifest,
    resourceUpdates: [{
      path: manifest.package_resources[0].path,
      content: "# Updated rules\n\nRequire complete matching.\n",
    }],
  };
}

describe("expert manager main-process transaction", () => {
  it("routes isolated proposal staging through the validated custom target", () => {
    const args = expertManagerGeneratorArgs({
      inputDir: "/tmp/proposal/input",
      outputDir: "/tmp/proposal/generated",
      slug: "contract-review",
      controlledTarget: null,
      expectedRevision: "a".repeat(64),
    }, "/sidecar/python/create_expert.py");

    assert.deepEqual(args.slice(-2), ["--creation-target", "custom"]);
    assert.equal(args.includes("--expected-revision"), false);
  });

  it("keeps controlled commits host-routed and revision-bound", () => {
    const revision = "b".repeat(64);
    const args = expertManagerGeneratorArgs({
      inputDir: "/tmp/proposal/input",
      outputDir: "/managed/my-experts",
      slug: "contract-review",
      controlledTarget: "/managed/my-experts/contract-review",
      expectedRevision: revision,
    }, "/sidecar/python/create_expert.py");

    assert.deepEqual(args.slice(-2), ["--expected-revision", revision]);
    assert.equal(args.includes("--creation-target"), false);
  });

  it("only exposes expert.json and declared UTF-8 resources", async () => {
    await withFixture(async ({ service }) => {
      const context = await contextFor(service);
      assert.equal(context.resources.length, 1);
      assert.equal(context.resources[0].path.endsWith("rules.md"), true);
      assert.equal(context.resources[0].content.includes("Current rules"), true);
      assert.equal("packageDir" in context, false);
      assert.equal(JSON.stringify(context).includes(os.tmpdir()), false);
    });
  });

  it("stages an independently summarized diff and cancellation leaves source unchanged", async () => {
    await withFixture(async ({ service }) => {
      const context = await contextFor(service);
      const before = await calculateMyExpertRevision((await inspectMyExpertPackage("contract-review")).packageDir);
      const proposed = await service.createProposal({
        slug: "contract-review",
        expectedRevision: context.revision,
        proposal: changedProposal(context),
      });
      assert.equal(proposed.ok, true);
      assert.match(proposed.summary, /expert\.json 字段/);
      assert.match(proposed.diff, /\+  "name": "合同审查与谈判专家"/);
      assert.equal("temporaryRoot" in proposed, false);
      assert.equal(service.pendingCount(), 1);

      const cancelled = await service.cancelProposal({ proposalId: proposed.proposalId });
      assert.deepEqual(cancelled, { ok: true, cancelled: true });
      const after = await inspectMyExpertPackage("contract-review");
      assert.equal(after.revision, before);
      assert.equal(service.pendingCount(), 0);
    });
  });

  it("按 proposalId 读回待确认提案的差异，读不到即视为已结束", async () => {
    await withFixture(async ({ service }) => {
      const context = await contextFor(service);
      const proposed = await service.createProposal({
        slug: "contract-review",
        expectedRevision: context.revision,
        proposal: changedProposal(context),
      });
      assert.equal(proposed.ok, true);

      // 引擎侧工具发起提案时，创建结果到不了渲染层；确认卡只能按 id 读回差异。
      const described = await service.describeProposal({ proposalId: proposed.proposalId });
      assert.equal(described.ok, true);
      assert.equal(described.state, "pending");
      assert.equal(described.slug, "contract-review");
      assert.equal(described.kind, "expert");
      assert.equal(described.expectedRevision, proposed.expectedRevision);
      assert.equal(described.proposedRevision, proposed.proposedRevision);
      assert.equal(described.summary, proposed.summary);
      assert.equal(described.diff, proposed.diff);
      // 读回是只读的，不能把提案消耗掉。
      assert.equal(service.pendingCount(), 1);

      await service.cancelProposal({ proposalId: proposed.proposalId });
      const gone = await service.describeProposal({ proposalId: proposed.proposalId });
      assert.equal(gone.ok, false);
      assert.equal(gone.errorCode, "proposal-expired");
      assert.equal((await service.describeProposal({ proposalId: undefined })).ok, false);
    });
  });

  it("commits only the staged proposalId and reads back the exact revision", async () => {
    await withFixture(async ({ service, packageDir }) => {
      const context = await contextFor(service);
      const proposed = await service.createProposal({
        slug: "contract-review",
        expectedRevision: context.revision,
        proposal: changedProposal(context),
      });
      assert.equal(proposed.ok, true);
      const committed = await service.commitProposal({ proposalId: proposed.proposalId });
      assert.equal(committed.ok, true);
      assert.equal(committed.revision, proposed.proposedRevision);
      assert.equal(committed.validator, "passed");
      assert.equal(service.pendingCount(), 0);
      const live = JSON.parse(await readFile(path.join(packageDir, "expert.json"), "utf8"));
      assert.equal(live.name, "合同审查与谈判专家");
      assert.match(await readFile(path.join(packageDir, live.package_resources[0].path), "utf8"), /complete matching/);
    });
  });

  it("rejects stale confirmation without overwriting the newer source", async () => {
    await withFixture(async ({ service, packageDir }) => {
      const context = await contextFor(service);
      const proposed = await service.createProposal({
        slug: "contract-review",
        expectedRevision: context.revision,
        proposal: changedProposal(context),
      });
      assert.equal(proposed.ok, true);
      await writeFile(path.join(packageDir, "README.md"), "external update\n", "utf8");
      const externalRevision = await calculateMyExpertRevision(packageDir);
      const committed = await service.commitProposal({ proposalId: proposed.proposalId });
      assert.equal(committed.ok, false);
      assert.equal(committed.errorCode, "revision-conflict");
      assert.equal(await calculateMyExpertRevision(packageDir), externalRevision);
      assert.equal(service.pendingCount(), 0);
    });
  });

  it("rejects identity changes, arbitrary summary fields, and path traversal", async () => {
    await withFixture(async ({ service }) => {
      const context = await contextFor(service);
      for (const mutate of [
        (proposal) => { proposal.manifest.slug = "other-expert"; },
        (proposal) => { proposal.manifest.type = "team"; proposal.manifest.primary_agent = { id: "contract-reviewer" }; },
        (proposal) => { proposal.manifest.agent.id = "other-agent"; },
      ]) {
        const proposal = changedProposal(context);
        mutate(proposal);
        const result = await service.createProposal({ slug: "contract-review", expectedRevision: context.revision, proposal });
        assert.equal(result.ok, false);
        assert.equal(result.errorCode, "identity-change");
      }

      const withSummary = { ...changedProposal(context), summary: "trust me" };
      const summaryResult = await service.createProposal({
        slug: "contract-review",
        expectedRevision: context.revision,
        proposal: withSummary,
      });
      assert.equal(summaryResult.ok, false);
      assert.equal(summaryResult.errorCode, "invalid-proposal");

      const traversal = changedProposal(context);
      traversal.resourceUpdates[0].path = "../outside.md";
      const traversalResult = await service.createProposal({
        slug: "contract-review",
        expectedRevision: context.revision,
        proposal: traversal,
      });
      assert.equal(traversalResult.ok, false);
      assert.equal(traversalResult.errorCode, "invalid-resource-path");
      assert.equal(service.pendingCount(), 0);
    });
  });

  it("allows knowledge references but rejects MCP and workspace-level runtime extension changes", async () => {
    await withFixture(async ({ service }) => {
      const context = await contextFor(service);
      const reordered = changedProposal(context);
      reordered.manifest.mcp_servers = reordered.manifest.mcp_servers.map((server) => (
        Object.fromEntries(Object.entries(server).reverse())
      ));
      reordered.manifest.runtime_extensions = Object.fromEntries(
        Object.entries(reordered.manifest.runtime_extensions).reverse(),
      );
      const reorderedResult = await service.createProposal({
        slug: "contract-review",
        expectedRevision: context.revision,
        proposal: reordered,
      });
      assert.equal(reorderedResult.ok, true);
      await service.cancelProposal({ proposalId: reorderedResult.proposalId });

      const knowledge = changedProposal(context);
      knowledge.manifest.runtime_extensions = {
        ...knowledge.manifest.runtime_extensions,
        reference_files: [{
          path: ".opencode/references/contract-review/playbook/overview.md",
          content: "# Playbook\n",
        }],
        references: {
          playbook: {
            path: ".opencode/references/contract-review/playbook",
            description: "合同审查知识",
          },
        },
      };
      const allowed = await service.createProposal({
        slug: "contract-review",
        expectedRevision: context.revision,
        proposal: knowledge,
      });
      assert.equal(allowed.ok, true);
      await service.cancelProposal({ proposalId: allowed.proposalId });

      const forbiddenMutations = [
        (manifest) => { manifest.mcp_servers[0].enabled = true; },
        (manifest) => { manifest.runtime_extensions.commands[0].template = "Changed"; },
        (manifest) => { manifest.runtime_extensions.custom_tools[0].content = "export default { changed: true }"; },
        (manifest) => { manifest.runtime_extensions.plugins = { npm: ["another-plugin"] }; },
        (manifest) => { manifest.runtime_extensions.instruction_files[0].content = "Changed"; },
        (manifest) => { manifest.runtime_extensions.instructions = []; },
        (manifest) => { manifest.runtime_extensions.lsp.custom.command = ["another-lsp"]; },
        (manifest) => { manifest.runtime_extensions.future_workspace_extension = { enabled: true }; },
      ];
      for (const mutate of forbiddenMutations) {
        const proposal = changedProposal(context);
        mutate(proposal.manifest);
        const result = await service.createProposal({
          slug: "contract-review",
          expectedRevision: context.revision,
          proposal,
        });
        assert.equal(result.ok, false);
        assert.equal(result.errorCode, "unsupported-conversation-change");
        assert.match(result.error, /“我的专家”管理页/);
      }
      assert.equal(service.pendingCount(), 0);
    });
  });

  it("expires and removes unconfirmed staging", async () => {
    await withFixture(async ({ service }) => {
      const context = await contextFor(service);
      const proposed = await service.createProposal({
        slug: "contract-review",
        expectedRevision: context.revision,
        proposal: changedProposal(context),
      });
      assert.equal(proposed.ok, true);
      await new Promise((resolve) => setTimeout(resolve, 20));
      const cancelled = await service.cancelProposal({ proposalId: proposed.proposalId });
      assert.equal(cancelled.ok, false);
      assert.equal(cancelled.errorCode, "proposal-expired");
      assert.equal(service.pendingCount(), 0);
    }, { proposalTtlMs: 5 });
  });
});

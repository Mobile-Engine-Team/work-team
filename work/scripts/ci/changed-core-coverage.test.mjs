import assert from "node:assert/strict";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import test from "node:test";

const script = fileURLToPath(new URL("./changed-core-coverage.mjs", import.meta.url));
const bunTestManifest = fileURLToPath(
  new URL("./changed-core-bun-tests.txt", import.meta.url),
);

function run(cwd, ...args) {
  return spawnSync(process.execPath, [script, ...args], {
    cwd,
    encoding: "utf8",
  });
}

function git(cwd, ...args) {
  const result = spawnSync("git", args, { cwd, encoding: "utf8" });
  assert.equal(result.status, 0, result.stderr);
  return result.stdout.trim();
}

async function write(root, relativePath, content = "export const value = 1;\n") {
  const destination = path.join(root, relativePath);
  await mkdir(path.dirname(destination), { recursive: true });
  await writeFile(destination, content, "utf8");
}

function lcovRecord(file, hits) {
  return [
    "TN:",
    `SF:${file}`,
    ...hits.map((count, index) => `DA:${index + 1},${count}`),
    "end_of_record",
    "",
  ].join("\n");
}

test("changed-core coverage stays fail-closed across runtimes and merged reports", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "changed-core-coverage-"));
  try {
    git(root, "init");
    git(root, "config", "user.name", "Coverage Test");
    git(root, "config", "user.email", "coverage@example.invalid");
    git(root, "commit", "--allow-empty", "-m", "base");
    const base = git(root, "rev-parse", "HEAD");

    const nodeCjs = "apps/desktop/electron/core.cjs";
    const packageMjs = "packages/handsfree/src/runtime.mjs";
    const presetPolicyMjs = "apps/desktop/scripts/build-skill-presets-policy.mjs";
    const verifierMjs = "apps/desktop/scripts/verify-p0-presets.mjs";
    const bunCore = "apps/app/src/react-app/domains/core.ts";
    const desktopBridge = "apps/app/src/app/lib/desktop.ts";
    const managerHandoffContract =
      "apps/app/src/react-app/domains/experts/manager-composer-handoff-contract.ts";
    const sessionSendController =
      "apps/app/src/react-app/domains/session/chat/session-send-controller.ts";
    const serverCore = "apps/server/src/openwork-runtime-config.ts";
    const serverShell = "apps/server/src/server.ts";
    const pythonCore =
      "apps/desktop/resources/presets/skills/mobilework-expert-manager/scripts/core.py";
    const pythonSecurity =
      "apps/desktop/resources/presets/skills/mobilework-expert-manager/scripts/safe_input.py";
    await write(root, nodeCjs);
    await write(root, packageMjs);
    await write(root, presetPolicyMjs);
    await write(root, verifierMjs);
    await write(
      root,
      bunCore,
      "export const first = 1;\nexport const second = 2;\n",
    );
    await write(root, desktopBridge);
    await write(root, managerHandoffContract);
    await write(root, serverCore);
    await write(root, serverShell);
    await write(root, pythonCore, "value = 1\n");
    await write(root, pythonSecurity, "value = 1\n");
    await write(root, "apps/desktop/electron/main.mjs");
    await write(root, "apps/desktop/electron/runtime.mjs");
    await write(root, "apps/desktop/scripts/electron-dev.mjs");
    await write(root, "apps/desktop/scripts/package-electron.mjs");
    await write(root, "apps/desktop/scripts/electron-build.mjs");
    await write(root, "apps/desktop/scripts/obfuscate-js-tree.mjs");
    await write(root, "apps/desktop/scripts/build-skill-presets.mjs");
    await write(root, "apps/desktop/scripts/prepare-sidecar.mjs");
    await write(root, "apps/app/src/i18n/locales/en.ts");
    await write(root, "apps/app/src/react-app/domains/welcome-presets.ts");
    await write(root, "apps/app/src/react-app/domains/auth/mobilework-client.ts");
    await write(root, "apps/app/src/react-app/domains/experts/asset-package-bridge.ts");
    await write(root, "apps/app/src/react-app/domains/experts/manager-composer-handoff.ts");
    await write(root, sessionSendController);
    await write(root, "apps/app/src/react-app/domains/shared/use-registry.ts");
    await write(root, "apps/app/src/react-app/shell/desktop-runtime-boot.ts");
    await write(root, "apps/server/src/cli.ts");
    await write(root, "apps/server/src/embedded.ts");
    await write(root, "apps/server/src/managed-opencode.ts");
    await write(root, serverShell);
    await write(root, "apps/desktop/resources/presets/manifest.json", "{}\n");
    git(root, "add", ".");
    git(root, "commit", "-m", "add core files");

    const nodeList = run(root, "list", "node", base);
    assert.equal(nodeList.status, 0, nodeList.stderr);
    assert.deepEqual(
      nodeList.stdout.trim().split("\n"),
      [nodeCjs, presetPolicyMjs, verifierMjs, packageMjs],
    );

    const bunList = run(root, "list", "bun", base);
    assert.equal(bunList.status, 0, bunList.stderr);
    assert.deepEqual(
      bunList.stdout.trim().split("\n"),
      [bunCore, managerHandoffContract, serverCore, serverShell],
    );

    const pythonList = run(root, "list", "python", base);
    assert.equal(pythonList.status, 0, pythonList.stderr);
    assert.deepEqual(
      pythonList.stdout.trim().split("\n"),
      [pythonCore, pythonSecurity],
    );

    const pythonReport = path.join(root, "python-coverage.json");
    await writeFile(
      pythonReport,
      JSON.stringify({
        files: {
          [pythonCore]: {
            summary: {
              covered_lines: 1,
              num_statements: 1,
              covered_branches: 0,
              num_branches: 0,
            },
          },
          [pythonSecurity]: {
            summary: {
              covered_lines: 90,
              num_statements: 100,
              covered_branches: 8,
              num_branches: 10,
            },
          },
        },
      }),
      "utf8",
    );
    const pythonPass = run(root, "check-python", "python", base, pythonReport);
    assert.equal(pythonPass.status, 0, pythonPass.stderr);
    assert.match(pythonPass.stderr, /lines 90\.00%, branches 80\.00%/);

    const pythonBranchFailReport = path.join(root, "python-branch-fail.json");
    await writeFile(
      pythonBranchFailReport,
      JSON.stringify({
        files: {
          [pythonCore]: {
            summary: {
              covered_lines: 1,
              num_statements: 1,
              covered_branches: 0,
              num_branches: 0,
            },
          },
          [pythonSecurity]: {
            summary: {
              covered_lines: 90,
              num_statements: 100,
              covered_branches: 7,
              num_branches: 10,
            },
          },
        },
      }),
      "utf8",
    );
    const pythonBranchFail = run(
      root,
      "check-python",
      "python",
      base,
      pythonBranchFailReport,
    );
    assert.equal(pythonBranchFail.status, 1);
    assert.match(pythonBranchFail.stderr, /Required security-module coverage/);

    const first = path.join(root, "first.lcov");
    const second = path.join(root, "second.lcov");
    await writeFile(
      first,
      lcovRecord(bunCore, [1, 0]) +
        lcovRecord(managerHandoffContract, [1]) +
        lcovRecord(serverCore, [1]) +
        lcovRecord(serverShell, [1]),
      "utf8",
    );
    await writeFile(second, lcovRecord(bunCore, [0, 1]), "utf8");
    const merged = run(root, "check-lcov", "bun", base, first, second);
    assert.equal(merged.status, 0, merged.stderr);
    assert.match(merged.stderr, /100\.00%/);

    const nodeReport = path.join(root, "node.lcov");
    await writeFile(
      nodeReport,
      lcovRecord(nodeCjs, [1]) +
        lcovRecord(presetPolicyMjs, [1]) +
        lcovRecord(verifierMjs, [1]) +
        lcovRecord(packageMjs, [1]),
      "utf8",
    );
    const nodeCheck = run(root, "check-lcov", "node", base, nodeReport);
    assert.equal(nodeCheck.status, 0, nodeCheck.stderr);

    const missing = run(root, "check-lcov", "bun", base, nodeReport);
    assert.equal(missing.status, 1);
    assert.match(missing.stderr, /missing from the coverage report/);

    const belowThreshold = path.join(root, "below-threshold.lcov");
    await writeFile(
      belowThreshold,
      lcovRecord(bunCore, Array.from({ length: 100 }, (_, index) => index < 79 ? 1 : 0)) +
        lcovRecord(managerHandoffContract, [0]) +
        lcovRecord(serverCore, [0]) +
        lcovRecord(serverShell, [0]),
      "utf8",
    );
    const below = run(root, "check-lcov", "bun", base, belowThreshold);
    assert.equal(below.status, 1);
    assert.match(below.stderr, /40\.00%/);

    const badBase = run(root, "list", "bun", "not-a-commit");
    assert.notEqual(badBase.status, 0);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("LCOV gate counts only changed executable lines and keeps missing reports fail-closed", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "changed-line-coverage-"));
  try {
    git(root, "init");
    git(root, "config", "user.name", "Coverage Test");
    git(root, "config", "user.email", "coverage@example.invalid");
    const serverCore = "apps/server/src/openwork-runtime-config.ts";
    const commentOnly = "apps/server/src/comment-only.ts";
    await write(
      root,
      serverCore,
      "export const changed = 1;\nexport const unchanged = 1;\n",
    );
    await write(root, commentOnly, "export const value = 1;\n// before\n");
    git(root, "add", ".");
    git(root, "commit", "-m", "base");
    const base = git(root, "rev-parse", "HEAD");

    await write(
      root,
      serverCore,
      "export const changed = 2;\nexport const unchanged = 1;\n",
    );
    git(root, "add", serverCore);
    git(root, "commit", "-m", "change executable line");
    const changedLinesReport = path.join(root, "changed-lines.lcov");
    await writeFile(
      changedLinesReport,
      lcovRecord(serverCore, [1, 0]),
      "utf8",
    );
    const changedOnly = run(root, "check-lcov", "bun", base, changedLinesReport);
    assert.equal(changedOnly.status, 0, changedOnly.stderr);
    assert.match(changedOnly.stderr, /1\/1 \(100\.00%\)/);

    const belowThresholdReport = path.join(root, "changed-lines-below.lcov");
    await writeFile(
      belowThresholdReport,
      lcovRecord(serverCore, [0, 1]),
      "utf8",
    );
    const below = run(root, "check-lcov", "bun", base, belowThresholdReport);
    assert.equal(below.status, 1);
    assert.match(below.stderr, /0\/1 \(0\.00%\)/);

    const unrelatedReport = path.join(root, "unrelated.lcov");
    await writeFile(
      unrelatedReport,
      lcovRecord("apps/server/src/unrelated.ts", [1]),
      "utf8",
    );
    const missing = run(root, "check-lcov", "bun", base, unrelatedReport);
    assert.equal(missing.status, 1);
    assert.match(missing.stderr, /missing from the coverage report/);

    const commentBase = git(root, "rev-parse", "HEAD");
    await write(root, commentOnly, "export const value = 1;\n// after\n");
    git(root, "add", commentOnly);
    git(root, "commit", "-m", "change comment only");
    const commentOnlyReport = path.join(root, "comment-only.lcov");
    await writeFile(commentOnlyReport, lcovRecord(commentOnly, [0]), "utf8");
    const commentResult = run(root, "check-lcov", "bun", commentBase, commentOnlyReport);
    assert.equal(commentResult.status, 0, commentResult.stderr);
    assert.match(commentResult.stderr, /No changed bun executable core lines/);

    const deletionOnlyBase = git(root, "rev-parse", "HEAD");
    await write(root, commentOnly, "export const value = 1;\n");
    git(root, "add", commentOnly);
    git(root, "commit", "-m", "delete comment only");
    const deletionOnlyResult = run(
      root,
      "check-lcov",
      "bun",
      deletionOnlyBase,
      unrelatedReport,
    );
    assert.equal(deletionOnlyResult.status, 0, deletionOnlyResult.stderr);
    assert.match(deletionOnlyResult.stderr, /No changed bun executable core lines/);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("Bun coverage manifest is explicit and duplicate-free", async () => {
  const entries = (await readFile(bunTestManifest, "utf8"))
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line && !line.startsWith("#"));

  assert.ok(entries.length > 0);
  assert.equal(new Set(entries).size, entries.length);
  for (const entry of entries) {
    // bun 侧核心模块规则（changed-core-coverage.mjs rules.bun）本就覆盖
    // packages/*\/src——packages 的 colocated 测试是其唯一现实的覆盖来源，
    // 与 apps 测试一样允许登记；scripts/diagnostics 的跨模块集成测试直接
    // import server/desktop 核心模块，也允许登记。
    assert.match(entry, /^(?:apps\/(?:app|server)|packages\/[^/]+|scripts\/diagnostics)\/.+\.test\.[jt]sx?$/);
  }
});

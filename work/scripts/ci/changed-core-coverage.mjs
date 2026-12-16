#!/usr/bin/env node

import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import path from "node:path";

const MINIMUM_LINES = 80;
const SECURITY_MINIMUM_LINES = 90;
const SECURITY_MINIMUM_BRANCHES = 80;
const PYTHON_SECURITY_MODULES = new Set([
  "apps/desktop/resources/presets/skills/mobilework-expert-manager/scripts/drift_backup.py",
  "apps/desktop/resources/presets/skills/mobilework-expert-manager/scripts/output_sanitizer.py",
  "apps/desktop/resources/presets/skills/mobilework-expert-manager/scripts/plugin_contract.py",
  "apps/desktop/resources/presets/skills/mobilework-expert-manager/scripts/posix_noreplace.py",
  "apps/desktop/resources/presets/skills/mobilework-expert-manager/scripts/safe_input.py",
  "apps/desktop/resources/presets/skills/mobilework-expert-manager/scripts/secure_transaction.py",
  "apps/desktop/resources/presets/skills/mobilework-expert-manager/scripts/windows_file_ops.py",
  "apps/desktop/resources/presets/skills/mobilework-expert-manager/scripts/workspace_lock.py",
]);
const [command, runtime, baseSha, ...reportPaths] = process.argv.slice(2);

// Keep the denominator on executable business/runtime modules. App JSX/TSX
// surfaces, process entry/orchestration shells, thin IPC/client/bridge/browser
// handoff + React hook adapters, and static locale/preset catalogs are covered
// by typecheck and locked-runtime integration or UI/E2E checks. Extracted
// business logic remains subject to this line gate.
const rules = {
  node: [
    /^apps\/desktop\/electron\/.*\.(?:cjs|js|mjs)$/,
    /^apps\/desktop\/scripts\/.*\.(?:cjs|js|mjs)$/,
    /^packages\/[^/]+\/.*\.(?:cjs|mjs)$/,
  ],
  bun: [
    /^apps\/app\/src\/.*\.(?:js|ts)$/,
    /^apps\/server\/src\/.*\.(?:js|jsx|ts|tsx)$/,
    /^packages\/[^/]+\/src\/.*\.(?:js|jsx|ts|tsx)$/,
  ],
  python: [
    /^apps\/desktop\/resources\/presets\/skills\/mobilework-expert-manager\/scripts\/.*\.py$/,
  ],
};

function usage() {
  console.error(
    "Usage: changed-core-coverage.mjs list <runtime> <base-sha> | " +
      "check-lcov <node|bun> <base-sha> <lcov.info> [more-lcov.info ...] | " +
      "check-python python <base-sha> <coverage.json>",
  );
  process.exit(2);
}

function normalize(value) {
  const absolute = path.isAbsolute(value) ? value : path.resolve(value);
  return path.relative(process.cwd(), absolute).split(path.sep).join("/");
}

function isExcluded(file) {
  return (
    /\.(?:test|spec)\.[^.]+$/.test(file) ||
    /\.d\.ts$/.test(file) ||
    /(?:^|\/)(?:__fixtures__|fixtures|generated|snapshots|__snapshots__)(?:\/|$)/.test(file) ||
    /\.(?:generated|stories)\.[^.]+$/.test(file) ||
    /^apps\/desktop\/electron\/main\.mjs$/.test(file) ||
    /^apps\/desktop\/electron\/runtime\.mjs$/.test(file) ||
    /^apps\/desktop\/scripts\/electron-dev\.mjs$/.test(file) ||
    // 纯编排入口：参数分流 + 依次 spawn 子脚本，行覆盖率没有判定价值。
    // 开关逻辑在 obfuscate-config.mjs（有单测），构建步骤本身由打包流程验证。
    /^apps\/desktop\/scripts\/package-electron\.mjs$/.test(file) ||
    /^apps\/desktop\/scripts\/electron-build\.mjs$/.test(file) ||
    // 编排入口：生成 electron-builder 配置并 spawn 打包；现有测试以子进程运行，
    // 无法计入父进程 LCOV。
    /^apps\/desktop\/scripts\/electron-builder-run\.mjs$/.test(file) ||
    // 构建辅助脚本：逐文件调 bun 转译 + node --check，行为由实际构建与
    // minify-server.test.mjs 验证，不参与行覆盖率门禁。
    /^apps\/desktop\/scripts\/minify-server\.mjs$/.test(file) ||
    // L2 构建辅助脚本：行为由 obfuscate-js-tree.test.mjs 与 L2 打包验证覆盖，
    // 行覆盖率不参与门禁。
    /^apps\/desktop\/scripts\/obfuscate-js-tree\.mjs$/.test(file) ||
    /^apps\/desktop\/scripts\/build-skill-presets\.mjs$/.test(file) ||
    /^apps\/desktop\/scripts\/prepare-sidecar\.mjs$/.test(file) ||
    /^apps\/app\/src\/app\/lib\/desktop\.ts$/.test(file) ||
    /^apps\/app\/src\/i18n\/locales\//.test(file) ||
    /^apps\/app\/src\/react-app\/domains\/auth\/mobilework-client\.ts$/.test(file) ||
    /^apps\/app\/src\/react-app\/domains\/experts\/asset-package-bridge\.ts$/.test(file) ||
    /^apps\/app\/src\/react-app\/domains\/experts\/manager-composer-handoff\.ts$/.test(file) ||
    /^apps\/app\/src\/react-app\/domains\/session\/chat\/session-send-controller\.ts$/.test(file) ||
    /^apps\/app\/src\/react-app\/domains\/shared\/use-registry\.ts$/.test(file) ||
    /^apps\/app\/src\/react-app\/shell\/desktop-runtime-boot\.ts$/.test(file) ||
    /^apps\/server\/src\/cli\.ts$/.test(file) ||
    /^apps\/server\/src\/embedded\.ts$/.test(file) ||
    /^apps\/server\/src\/managed-opencode\.ts$/.test(file) ||
    (
      file.startsWith("apps/app/src/") &&
      /(?:^|\/)[^/]*(?:-|\.)(?:preset|presets|catalog|catalogs|locale|locales)\.[^/]+$/.test(file)
    ) ||
    (
      file.startsWith("apps/desktop/resources/presets/") &&
      !file.startsWith(
        "apps/desktop/resources/presets/skills/mobilework-expert-manager/scripts/",
      )
    )
  );
}

function changedFiles(selectedRuntime) {
  const runtimeRules = rules[selectedRuntime];
  if (!runtimeRules || !baseSha) usage();

  const output = execFileSync(
    "git",
    ["diff", "--name-only", "--diff-filter=ACMR", `${baseSha}...HEAD`],
    { encoding: "utf8" },
  );

  return [...new Set(output.split(/\r?\n/).filter(Boolean))]
    .map((file) => file.split(path.sep).join("/"))
    .filter((file) => !isExcluded(file) && runtimeRules.some((rule) => rule.test(file)))
    .sort();
}

function assertFileCoverage(files, entries) {
  if (files.length === 0) {
    console.error(`No changed ${runtime} core modules; coverage threshold is not applicable.`);
    return;
  }

  const missing = files.filter((file) => !entries.has(file));
  if (missing.length > 0) {
    console.error("Changed core modules missing from the coverage report:");
    for (const file of missing) console.error(`- ${file}`);
    process.exit(1);
  }

  let covered = 0;
  let total = 0;
  for (const file of files) {
    const entry = entries.get(file);
    covered += entry.covered;
    total += entry.total;
  }
  const percentage = total === 0 ? 0 : (covered / total) * 100;
  console.error(
    `Changed ${runtime} core line coverage: ${covered}/${total} (${percentage.toFixed(2)}%)`,
  );
  if (percentage < MINIMUM_LINES) {
    console.error(`Required changed-core line coverage: ${MINIMUM_LINES}%`);
    process.exit(1);
  }

  if (runtime !== "python") return;
  for (const file of files.filter((candidate) => PYTHON_SECURITY_MODULES.has(candidate))) {
    const entry = entries.get(file);
    const linePercentage = entry.total === 0 ? 0 : (entry.covered / entry.total) * 100;
    const branchPercentage = entry.branchTotal === 0
      ? 100
      : (entry.branchCovered / entry.branchTotal) * 100;
    console.error(
      `Security module ${file}: lines ${linePercentage.toFixed(2)}%, ` +
        `branches ${branchPercentage.toFixed(2)}%`,
    );
    if (
      linePercentage < SECURITY_MINIMUM_LINES ||
      branchPercentage < SECURITY_MINIMUM_BRANCHES
    ) {
      console.error(
        `Required security-module coverage: ${SECURITY_MINIMUM_LINES}% lines, ` +
          `${SECURITY_MINIMUM_BRANCHES}% branches`,
      );
      process.exit(1);
    }
  }
}

function changedLineNumbers(file) {
  const output = execFileSync(
    "git",
    [
      "diff",
      "--no-ext-diff",
      "--unified=0",
      "--diff-filter=ACMR",
      `${baseSha}...HEAD`,
      "--",
      file,
    ],
    { encoding: "utf8" },
  );
  const lines = new Set();
  const hunkPattern = /^@@ -\d+(?:,\d+)? \+(\d+)(?:,(\d+))? @@/gm;
  for (const match of output.matchAll(hunkPattern)) {
    const start = Number(match[1]);
    const count = match[2] === undefined ? 1 : Number(match[2]);
    for (let offset = 0; offset < count; offset += 1) lines.add(start + offset);
  }
  return lines;
}

function assertChangedLineCoverage(files, entries) {
  if (files.length === 0) {
    console.error(`No changed ${runtime} core modules; coverage threshold is not applicable.`);
    return;
  }

  // A modified file can contain only deleted executable lines. LCOV describes
  // the post-change tree, so such a file has no new line that can be measured
  // and must not be required to appear in a report.
  const measurableFiles = files.filter((file) => changedLineNumbers(file).size > 0);
  const missing = measurableFiles.filter((file) => !entries.has(file));
  if (missing.length > 0) {
    console.error("Changed core modules missing from the coverage report:");
    for (const file of missing) console.error(`- ${file}`);
    process.exit(1);
  }

  let covered = 0;
  let total = 0;
  for (const file of measurableFiles) {
    const hitsByLine = entries.get(file);
    for (const lineNumber of changedLineNumbers(file)) {
      const hits = hitsByLine.get(lineNumber);
      if (hits === undefined) continue;
      total += 1;
      if (hits > 0) covered += 1;
    }
  }
  if (total === 0) {
    console.error(
      `No changed ${runtime} executable core lines; coverage threshold is not applicable.`,
    );
    return;
  }

  const percentage = (covered / total) * 100;
  console.error(
    `Changed ${runtime} core executable-line coverage: ${covered}/${total} (${percentage.toFixed(2)}%)`,
  );
  if (percentage < MINIMUM_LINES) {
    console.error(`Required changed-core line coverage: ${MINIMUM_LINES}%`);
    process.exit(1);
  }
}

function parseLcov(files) {
  const hitsByFile = new Map();
  let current;
  let lines = new Map();

  const finish = () => {
    if (!current) return;
    const merged = hitsByFile.get(current) ?? new Map();
    for (const [lineNumber, hits] of lines) {
      merged.set(lineNumber, Math.max(merged.get(lineNumber) ?? 0, hits));
    }
    hitsByFile.set(current, merged);
  };

  for (const file of files) {
    current = undefined;
    lines = new Map();
    for (const line of readFileSync(file, "utf8").split(/\r?\n/)) {
      if (line.startsWith("SF:")) {
        finish();
        current = normalize(line.slice(3));
        lines = new Map();
      } else if (line.startsWith("DA:") && current) {
        const [lineNumber, hits] = line.slice(3).split(",", 2).map(Number);
        lines.set(lineNumber, Math.max(lines.get(lineNumber) ?? 0, hits));
      } else if (line === "end_of_record") {
        finish();
        current = undefined;
        lines = new Map();
      }
    }
    finish();
  }

  return hitsByFile;
}

function parsePython(file) {
  const report = JSON.parse(readFileSync(file, "utf8"));
  return new Map(
    Object.entries(report.files ?? {}).map(([name, data]) => [
      normalize(name),
      {
        covered: data.summary?.covered_lines ?? 0,
        total: data.summary?.num_statements ?? 0,
        branchCovered: data.summary?.covered_branches ?? 0,
        branchTotal: data.summary?.num_branches ?? 0,
      },
    ]),
  );
}

if (command === "list") {
  const files = changedFiles(runtime);
  process.stdout.write(files.join("\n"));
  if (files.length > 0) process.stdout.write("\n");
} else if (
  command === "check-lcov" &&
  (runtime === "node" || runtime === "bun") &&
  reportPaths.length > 0
) {
  assertChangedLineCoverage(changedFiles(runtime), parseLcov(reportPaths));
} else if (command === "check-python" && runtime === "python" && reportPaths.length === 1) {
  assertFileCoverage(changedFiles(runtime), parsePython(reportPaths[0]));
} else {
  usage();
}

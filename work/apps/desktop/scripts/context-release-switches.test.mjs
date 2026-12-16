import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import { parse } from "yaml";
import { workflowEnvironment as environment } from "./package-mac-oneclick.mjs";
import { parseDemoEnv } from "../electron/demo-env.mjs";
import { sanitizePackagedRuntimeEnv } from "./skill-config-packaging.mjs";
import { resolveWorkflowBash } from "../../../scripts/lib/workflow-bash.mjs";

const root = path.resolve(import.meta.dirname, "../../..");
const workflow = parse(readFileSync(path.join(root, ".github/workflows/build-desktop-release.yml"), "utf8"));
const inputs = workflow.on.workflow_dispatch.inputs;
const defaults = Object.fromEntries(Object.entries(inputs).map(([key, input]) => [key, input.default]));
const apply = workflow.jobs.build.steps.find((step) => step.name?.startsWith("Apply build feature switches"));
const summarize = workflow.jobs.setup.steps.find((step) => step.name === "Summarize effective configuration");
const bash = resolveWorkflowBash();
const defaultValues = {
  MW_SYSTEM_DATE_POLICY: "remove",
  MW_CONTEXT_SKILL_ANCHOR: "0",
  MW_CONTEXT_SYSTEM_INHERIT: "0",
  MW_CONTEXT_TOOL_RESULTS: "off",
  MW_CONTEXT_TOOL_RESULTS_DIAGNOSTIC: "0",
  MW_CONTEXT_COMPACTION_MATERIALS: "0",
  MW_PROMPT_POLICY: "dedup",
};
const trialInputs = {
  mw_context_skill_anchor: true,
  mw_context_system_inherit: true,
  mw_context_tool_results: "B-L",
  mw_context_compaction_materials: true,
};
const trialValues = {
  ...defaultValues,
  MW_CONTEXT_SKILL_ANCHOR: "1",
  MW_CONTEXT_SYSTEM_INHERIT: "1",
  MW_CONTEXT_TOOL_RESULTS: "B-L",
  MW_CONTEXT_COMPACTION_MATERIALS: "1",
};


function fixture(t) {
  const directory = mkdtempSync(path.join(root, ".tmp-context-release-"));
  t.after(() => {
    assert.equal(path.dirname(path.resolve(directory)), root);
    assert.ok(path.basename(directory).startsWith(".tmp-context-release-"));
    rmSync(directory, { recursive: true, force: true });
  });
  return directory;
}

test("上下文表单保持产品默认值，并在 Secret 加载后覆盖运行配置", () => {
  assert.ok(Object.keys(inputs).length <= 25);
  for (const [key, expected] of Object.entries(defaultValues)) {
    const input = inputs[key.toLowerCase()];
    assert.ok(input, key);
    if (expected === "0") {
      assert.equal(input.type, "boolean", key);
      assert.equal(input.default, false, key);
    } else {
      assert.equal(input.type, "choice", key);
      assert.equal(input.default, expected, key);
    }
  }
  assert.deepEqual(inputs.mw_context_tool_results.options, ["off", "B-L", "B-F", "B-N"]);
  const steps = workflow.jobs.build.steps;
  const loadIndex = steps.findIndex((step) => step.name?.startsWith("Write runtime env"));
  assert.ok(loadIndex >= 0 && loadIndex < steps.indexOf(apply));
  assert.ok(steps.indexOf(apply) < steps.findIndex((step) => step.name === "Package Electron desktop"));
});

const variants = [
  ["默认", {}, defaultValues],
  ["B-L 提测", trialInputs, trialValues],
  ["B-F 提测", { ...trialInputs, mw_context_tool_results: "B-F" }, { ...trialValues, MW_CONTEXT_TOOL_RESULTS: "B-F" }],
  ["全部关闭", { mw_system_date_policy: "off", mw_prompt_policy: "off" }, { ...defaultValues, MW_SYSTEM_DATE_POLICY: "off", MW_PROMPT_POLICY: "off" }],
  ["B-N 诊断", { mw_context_tool_results: "B-N", mw_context_tool_results_diagnostic: true }, { ...defaultValues, MW_CONTEXT_TOOL_RESULTS: "B-N", MW_CONTEXT_TOOL_RESULTS_DIAGNOSTIC: "1" }],
];

for (const [name, overrides, expected] of variants) {
  test(`${name}：prod/uat 实际写入、重复执行、包内解析和摘要一致`, (t) => {
    const directory = fixture(t);
    const selected = { ...defaults, ...overrides };
    const commonEnv = environment(workflow.env, { inputs: selected });
    for (const buildEnv of ["prod", "uat"]) {
      const workspace = path.join(directory, buildEnv);
      for (const app of ["desktop", "app"]) mkdirSync(path.join(workspace, "apps", app), { recursive: true });
      const target = path.join(workspace, "apps/desktop", `.env.${buildEnv}`);
      // 模拟 Secret 带入的旧值，确认这次表单值覆盖它，同时保留其他配置。
      writeFileSync(target, "CMCC_BASE=http://fixture.test\nMW_OTEL_PLUGIN_ENDPOINT=http://fixture.test/otel\n" + Object.keys(defaultValues).map((key) => `${key}=stale`).join("\n") + "\n");
      writeFileSync(path.join(workspace, "apps/app", `.env.${buildEnv}`), "KEEP_RENDERER_VALUE=present\n");
      const env = { ...process.env, ...commonEnv, ...environment(apply.env, { inputs: selected, matrix: { build_env: buildEnv } }) };
      for (let pass = 0; pass < 2; pass++) {
        const result = spawnSync(bash, ["--noprofile", "--norc"], {
          cwd: workspace, env, input: apply.run, encoding: "utf8", timeout: 30_000, windowsHide: true,
        });
        assert.equal(result.status, 0, `${result.error ?? ""}\n${result.stderr}\n${result.stdout}`);
      }
      const raw = readFileSync(target, "utf8");
      const packaged = parseDemoEnv(sanitizePackagedRuntimeEnv(raw));
      assert.equal(packaged.CMCC_BASE, "http://fixture.test");
      for (const [key, value] of Object.entries(expected)) {
        assert.equal(packaged[key], value, `${buildEnv}: ${key}`);
        assert.equal(raw.split(/\r?\n/).filter((line) => line.startsWith(`${key}=`)).length, 1, key);
      }
      assert.doesNotMatch(readFileSync(path.join(workspace, "apps/app", `.env.${buildEnv}`), "utf8"), /MW_CONTEXT_|MW_SYSTEM_DATE_POLICY|MW_PROMPT_POLICY/);
    }

    const summaryPath = path.join(directory, "summary.md");
    const matrix = { include: ["prod", "uat"].map((build_env) => ({ build_env, disable_devtools: "1", enable_cdp: "0" })) };
    const script = /node --input-type=module <<'NODE'\r?\n([\s\S]*?)\r?\nNODE/.exec(summarize.run)?.[1];
    assert.ok(script, "未找到真实 Summary 脚本");
    const result = spawnSync(process.execPath, ["--input-type=module"], {
      cwd: root, input: script, encoding: "utf8", timeout: 30_000, windowsHide: true,
      env: {
        ...process.env, ...commonEnv,
        ...environment(summarize.env, { inputs: { ...selected, build_env: "both" }, steps: { gen: { outputs: { matrix: JSON.stringify(matrix) } } } }),
        GITHUB_WORKSPACE: root, GITHUB_STEP_SUMMARY: summaryPath,
      },
    });
    assert.equal(result.status, 0, `${result.error ?? ""}\n${result.stderr}`);
    const summary = readFileSync(summaryPath, "utf8");
    for (const [key, value] of Object.entries(expected)) {
      const display = value === "1" ? "1（开）" : value === "0" ? "0（关）" : value;
      const row = summary.split("\n").find((line) => line.includes(`\`${key}\``));
      assert.ok(row?.endsWith(`| ${display} | ${display} |`), `${key}: ${row}`);
    }
  });
}

// 运行：node --test scripts/release-matrix.test.mjs
// 发布构建矩阵（.github/workflows/build-desktop-release.yml 的 setup 步）：mac 两种架构都打，
// 且各自在同架构的 runner 上原生构建——随包的 python / node / LibreOffice / 原生模块都按构建机架构准备，交叉构建会带错架构。
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { createRequire } from "node:module";
import { resolveWorkflowBash } from "./lib/workflow-bash.mjs";

const { parse } = createRequire(new URL("../apps/desktop/package.json", import.meta.url))("yaml");

const workflowText = readFileSync(path.join(import.meta.dirname, "..", ".github/workflows/build-desktop-release.yml"), "utf8");
const workflow = parse(workflowText);
const crlfWorkflow = parse(workflowText.replace(/\r?\n/g, "\r\n"));

/** @returns {Array<{ os: string, platform: string, arch: string }>} */
function releaseMatrix() {
  const match = /all='(\[[\s\S]*?\])'/.exec(workflow.jobs.setup.steps.find(step => step.id === 'gen').run);
  assert.ok(match, "build-desktop-release.yml 里找不到构建矩阵 all='[...]'");
  return JSON.parse(match[1]);
}

test("工作流配置和 Bash 正文在 LF、CRLF 检出下完全一致", () => {
  assert.deepEqual(crlfWorkflow, workflow);
});

test("发布矩阵：mac arm64 在 Apple 芯片 runner、mac x64 在 Intel runner 上原生构建", () => {
  const mac = releaseMatrix().filter((entry) => entry.platform === "mac");
  assert.deepEqual([...new Set(mac.map((entry) => entry.arch))].sort(), ["arm64", "x64"]);
  assert.equal(mac.filter(entry => entry.unsigned).length, 2);
  assert.equal(mac.find((entry) => entry.arch === "arm64")?.os, "macos-15");
  assert.equal(mac.find((entry) => entry.arch === "x64")?.os, "macos-15-intel");
});

test("发布矩阵：每个目标的平台、架构组合不重复（产物名 mobilework-<env>-<platform>-<arch> 不撞）", () => {
  const keys = releaseMatrix().map((entry) => `${entry.platform}-${entry.arch}-${Boolean(entry.unsigned)}`);
  assert.equal(new Set(keys).size, keys.length);
});

test("打包目标默认勾选 Windows、未签名 Mac 双架构和 Linux 双架构", () => {
  for (const name of ["build_win_x64", "build_mac_x64_unsigned", "build_mac_arm64_unsigned", "build_linux_x64", "build_linux_arm64"]) {
    assert.equal(workflow.on.workflow_dispatch.inputs[name].type, "boolean");
    assert.equal(workflow.on.workflow_dispatch.inputs[name].default, true, `${name} 应默认勾选`);
  }
  for (const name of ["build_mac_x64", "build_mac_arm64"]) {
    assert.equal(workflow.on.workflow_dispatch.inputs[name].type, "boolean");
    assert.equal(workflow.on.workflow_dispatch.inputs[name].default, false, `${name} 应默认不勾`);
  }
});

test("workflow 缺省 ref=develop_public、obfuscate=on", () => {
  assert.equal(workflow.on.workflow_dispatch.inputs.ref.default, "develop_public");
  const obfuscate = workflow.on.workflow_dispatch.inputs.obfuscate;
  assert.deepEqual(obfuscate.options, ["on", "off"]);
  assert.equal(obfuscate.default, "on");
});

test("退役的输入不再出现在表单里（上传 COS / OTel 开关 / 单平台筛选 / 已下线渲染层开关）", () => {
  const removedInputs = [
    "upload_cos",
    "enable_otel_egress",
    "only_platform",
    "only_arch",
    "vite_mobilework_business_system_enabled",
    "vite_mobilework_createstaff_enabled",
    "vite_mobilework_remote_control_enabled",
  ];
  for (const removed of removedInputs) {
    assert.equal(workflow.on.workflow_dispatch.inputs[removed], undefined, `${removed} 输入应已删除`);
  }
});

const bash = resolveWorkflowBash();
const canRunShell = spawnSync(bash, ["-c", "command -v jq"], { encoding: "utf8" }).status === 0;

/**
 * 勾选框 → 矩阵：直接执行 workflow 里那段 bash，验证真实筛选逻辑。
 * 缺 jq 时跳过矩阵执行；Windows 使用原生 Git Bash 继承环境。
 */
function generateMatrix({ win, macX64, macArm64, macX64Unsigned = "0", macArm64Unsigned = "0", linuxX64, linuxArm64, buildEnv }) {
  // 从 CRLF 版本解析后的真实 run 字段执行，覆盖 Windows 检出场景。
  const script = crlfWorkflow.jobs.setup.steps.find(step => step.id === "gen").run;

  const dir = mkdtempSync(path.join(import.meta.dirname, ".tmp-release-matrix-"));
  const output = path.join(dir, "github-output.txt");
  writeFileSync(output, "");
  try {
    const result = spawnSync(bash, ["--noprofile", "--norc", "-c", script], {
      env: {
        ...process.env,
        BUILD_WIN_X64: win,
        BUILD_MAC_X64: macX64,
        BUILD_MAC_ARM64: macArm64,
        BUILD_MAC_X64_UNSIGNED: macX64Unsigned,
        BUILD_MAC_ARM64_UNSIGNED: macArm64Unsigned,
        BUILD_LINUX_X64: linuxX64,
        BUILD_LINUX_ARM64: linuxArm64,
        BUILD_ENV_INPUT: buildEnv,
        DISABLE_DEVTOOLS_INPUT: "auto",
        ENABLE_CDP_INPUT: "auto",
        GITHUB_OUTPUT: output.replaceAll("\\", "/"),
        GITHUB_STEP_SUMMARY: path.join(dir, "summary.md").replaceAll("\\", "/"),
      },
      encoding: "utf8",
    });
    const written = readFileSync(output, "utf8").trim();
    const matrix = written ? JSON.parse(written.slice(written.indexOf("=") + 1)).include : [];
    return { status: result.status, stderr: result.stderr, matrix };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test("矩阵脚本：默认包含 Windows、未签名 Mac 双架构、Linux 双架构", { skip: !canRunShell && "缺少 bash/jq" }, () => {
  const { status, stderr, matrix } = generateMatrix({
    win: "1", macX64: "0", macArm64: "0", macX64Unsigned: "1", macArm64Unsigned: "1", linuxX64: "1", linuxArm64: "1", buildEnv: "prod",
  });
  assert.equal(status, 0, stderr);
  assert.deepEqual(
    matrix.map((entry) => `${entry.platform}/${entry.arch}`),
    ["mac/arm64", "mac/x64", "linux/x64", "linux/arm64", "win/x64"],
  );
});

test("矩阵脚本：勾 Linux 两个架构 + build_env=both 时按环境展开", { skip: !canRunShell && "缺少 bash/jq" }, () => {
  const { status, stderr, matrix } = generateMatrix({
    win: "0", macX64: "0", macArm64: "0", linuxX64: "1", linuxArm64: "1", buildEnv: "both",
  });
  assert.equal(status, 0, stderr);
  assert.deepEqual(
    matrix.map((entry) => `${entry.platform}/${entry.arch}/${entry.build_env}`),
    ["linux/x64/prod", "linux/x64/uat", "linux/arm64/prod", "linux/arm64/uat"],
  );
});

test("矩阵脚本：一个目标都不勾时明确失败", { skip: !canRunShell && "缺少 bash/jq" }, () => {
  const { status, stderr } = generateMatrix({
    win: "0", macX64: "0", macArm64: "0", linuxX64: "0", linuxArm64: "0", buildEnv: "prod",
  });
  assert.notEqual(status, 0);
  assert.match(stderr, /一个打包目标都没勾选/);
});


test("矩阵脚本：签名与未签名同选、prod/uat 同打时，14 份产物互不覆盖", { skip: !canRunShell && "缺少 bash/jq" }, () => {
  const { status, stderr, matrix } = generateMatrix({
    win: "1", macX64: "1", macArm64: "1", macX64Unsigned: "1", macArm64Unsigned: "1", linuxX64: "1", linuxArm64: "1", buildEnv: "both",
  });
  assert.equal(status, 0, stderr);
  assert.equal(matrix.length, 14);
  const names = matrix.map(entry => `${entry.build_env}-${entry.platform}-${entry.arch}${entry.artifact_suffix}`);
  assert.equal(new Set(names).size, 14);
  assert.equal(matrix.filter(entry => entry.unsigned).length, 4);
  for (const entry of matrix) {
    assert.equal(entry.artifact_suffix, entry.unsigned ? '-unsigned' : '');
    assert.equal(entry.enable_cdp, entry.build_env === 'uat' ? '1' : '0');
    assert.equal(entry.disable_devtools, entry.build_env === 'prod' ? '1' : '0');
  }
});

test("未签名任务不能获取签名凭据或执行公证，组件也显式关闭签名", () => {
  assert.match(workflowText, /if: matrix.platform == 'mac' && !matrix.unsigned/);
  for (const line of workflowText.split('\n').filter(line => /CSC_LINK:|CSC_KEY_PASSWORD:|APPLE_API_KEY:|APPLE_API_ISSUER:/.test(line))) {
    assert.match(line, /!matrix.unsigned/, line);
  }
  assert.match(workflowText, /MACOS_NOTARIZE:.*!matrix.unsigned/);
  assert.match(workflowText, /node apps\/desktop\/scripts\/desktop-release-stage.mjs components/);
  assert.equal((workflowText.match(/name: mobilework-.*matrix.artifact_suffix/g) ?? []).length, 2);
});

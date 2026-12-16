import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, dirname, join, resolve } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import {
  BUNDLED_PYTHON_CANDIDATES,
  BUNDLED_PYTHON_PACKAGES,
  MINIMUM_VERIFICATION_PYTHON,
  TSINGHUA_PYPI_SIMPLE_INDEX,
  ensureBundledPythonPackages,
  requirementSpecifier,
  resolveBundledPython,
  resolvePipIndexInstallArgs,
  resolveVerificationPython,
  supportsPythonVerification,
} from "./python-sidecar-dependencies.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));

// 安装流程用独立夹具；业务清单变化不应要求维护第二份包名、版本或平台范围。
const TEST_PACKAGES = Object.freeze([
  Object.freeze({
    distribution: "core-fixture",
    importName: "core_fixture",
    version: "1.2.3",
  }),
  Object.freeze({
    distribution: "document-fixture",
    importName: "document_fixture",
    version: "4.5.6",
    extras: Object.freeze(["pdf", "docx"]),
  }),
]);
const EXPECTED_REQUIREMENTS = [
  "core-fixture==1.2.3",
  "document-fixture[pdf,docx]==4.5.6",
];
const VERIFY_SUCCESS_OUTPUT = `${EXPECTED_REQUIREMENTS.join("\n")}\n`;
/** 不继承 process.env，避免 oneclick 脚本注入的 PIP_INDEX_URL 污染断言。 */
const TEST_ENV = Object.freeze({});
/** 灵畿 CI / 内网一键打包使用的 Artifactory PyPI simple 索引。 */
const LINGJI_PYPI_SIMPLE_INDEX =
  "http://artifact.nc.rdcloud.4c.hq.cmcc:80/artifactory/api/pypi/pypi-aliyun/simple/";

const success = (stdout = "") => ({
  status: 0,
  stdout,
  stderr: "",
});

const failure = (stderr) => ({
  status: 1,
  stdout: "",
  stderr,
});

/**
 * 校验片段只用随包解释器跑。宿主 `python3`（PATH 上的那个）在本机是 3.8，但在 UOS 20 上
 * 是 3.7.3、没有 importlib.metadata；用宿主解释器跑出来的结果不代表包内环境。没有随包
 * python 时按版本 skip，并在用例里打印原因，不算失败。
 */
const verificationPython = resolveVerificationPython();
if (verificationPython.executable) {
  console.log(`[python-sidecar-dependencies] 校验解释器：${verificationPython.executable} `
    + `(${verificationPython.version.join(".")})`);
} else {
  console.log(`[python-sidecar-dependencies] skip：${verificationPython.skipReason}`);
}

const PLATFORM_TEST_PACKAGE = Object.freeze({
  distribution: "platform-fixture",
  importName: "platform_fixture",
  version: "1.0.0",
  platforms: Object.freeze(["linux"]),
});

test("generates platform markers without changing unconditional requirements or extras", () => {
  assert.equal(requirementSpecifier(PLATFORM_TEST_PACKAGE),
    'platform-fixture==1.0.0 ; sys_platform == "linux"');
  assert.equal(requirementSpecifier({
    ...PLATFORM_TEST_PACKAGE, extras: ["pdf"], platforms: ["darwin", "win32"],
  }), 'platform-fixture[pdf]==1.0.0 ; sys_platform == "darwin" or sys_platform == "win32"');
});

test("rejects invalid platform declarations before the verification fast path", () => {
  for (const platforms of [[], ["windows"], ["Linux"], "linux", null]) {
    assert.throws(() => ensureBundledPythonPackages({
      pythonExecutable: "unused",
      packages: [{ ...PLATFORM_TEST_PACKAGE, platforms }],
      run: () => assert.fail("invalid declarations must not execute Python"),
    }), /Invalid platforms for platform-fixture/);
  }
});

for (const uvExecutable of [undefined, "/sidecars/uv"]) {
  test(`preserves a complete conditional requirement in ${uvExecutable ? "uv" : "pip"} argv`, () => {
    const calls = [];
    const results = [failure("missing"), success(), success()];
    ensureBundledPythonPackages({
      pythonExecutable: "/sidecars/python/bin/python3",
      uvExecutable,
      packages: [PLATFORM_TEST_PACKAGE],
      env: TEST_ENV,
      run: (command, args) => {
        calls.push({ command, args });
        return results.shift();
      },
    });
    assert.equal(calls[1].args.at(-1), 'platform-fixture==1.0.0 ; sys_platform == "linux"');
    assert.deepEqual(JSON.parse(calls[0].args.at(-1)), [PLATFORM_TEST_PACKAGE]);
    assert.deepEqual(calls[2].args, calls[0].args);
  });
}

for (const platform of ["linux", "darwin", "win32"]) {
  test(`Python verification applies platform scope on ${platform}`, (t) => {
    if (!verificationPython.executable) {
      t.skip(verificationPython.skipReason);
      return;
    }
    let verification;
    const packages = [
      { distribution: "common-fixture", importName: "common_fixture", version: "1.0.0" },
      PLATFORM_TEST_PACKAGE,
      { ...PLATFORM_TEST_PACKAGE, distribution: "desktop-fixture", importName: "desktop_fixture", platforms: ["darwin", "win32"] },
    ];
    ensureBundledPythonPackages({
      pythonExecutable: "unused",
      packages,
      env: TEST_ENV,
      run: (_command, args) => { verification = args; return success(); },
    });
    const harness = `
import importlib
import importlib.metadata
import sys
sys.platform = "${platform}"
importlib.import_module = lambda name: print("import:" + name)
importlib.metadata.version = lambda name: "1.0.0"
`;
    const result = spawnSync(verificationPython.executable,
      ["-B", "-I", "-c", harness + verification[3], verification[4]], { encoding: "utf8" });
    assert.equal(result.status, 0, result.error?.message || result.stderr);
    assert.match(result.stdout, /import:common_fixture/);
    assert.equal(result.stdout.includes("import:platform_fixture"), platform === "linux");
    assert.equal(result.stdout.includes("import:desktop_fixture"), platform !== "linux");

    const mismatch = spawnSync(verificationPython.executable, ["-B", "-I", "-c",
      harness.replace('lambda name: "1.0.0"', 'lambda name: "0.0.0"') + verification[3],
      JSON.stringify([PLATFORM_TEST_PACKAGE]),
    ], { encoding: "utf8" });
    assert.equal(mismatch.status, platform === "linux" ? 1 : 0, mismatch.stderr);
    if (platform === "linux") assert.match(mismatch.stderr, /version mismatch/);
  });
}

test("bundled python resolution only looks at bundled trees, never PATH", () => {
  const home = mkdtempSync(join(tmpdir(), "mw-python-home-"));
  const repoRoot = mkdtempSync(join(tmpdir(), "mw-python-repo-"));
  try {
    // PATH 上有个 python3 也不该被采纳：resolveBundledPython 只按候选路径找文件。
    const pathDir = join(home, "bin");
    mkdirSync(pathDir, { recursive: true });
    writeFileSync(join(pathDir, "python3"), "#!/bin/sh\nexit 1\n");
    const previousPath = process.env.PATH;
    process.env.PATH = `${pathDir}${delimiter}${previousPath ?? ""}`;
    try {
      assert.equal(resolveBundledPython({ home, repoRoot }), null);
    } finally {
      process.env.PATH = previousPath;
    }

    const repoPython = join(repoRoot, "apps/desktop/resources/sidecars/python/bin/python3");
    mkdirSync(dirname(repoPython), { recursive: true });
    writeFileSync(repoPython, "stub");
    assert.deepEqual(resolveBundledPython({ home, repoRoot }), {
      executable: repoPython,
      candidate: "apps/desktop/resources/sidecars/python/bin/python3",
    });

    const homePython = join(home, "cmcc/.mobilework_uat/components/python/bin/python3");
    mkdirSync(dirname(homePython), { recursive: true });
    writeFileSync(homePython, "stub");
    assert.equal(resolveBundledPython({ home, repoRoot }).executable, homePython,
      "已解压的用户数据优先于构建树");
    assert.equal(BUNDLED_PYTHON_CANDIDATES[0].path, "cmcc/.mobilework_uat/components/python/bin/python3");
  } finally {
    rmSync(home, { recursive: true, force: true });
    rmSync(repoRoot, { recursive: true, force: true });
  }
});

test("verification skips with a printed reason when no bundled python exists", () => {
  const home = mkdtempSync(join(tmpdir(), "mw-python-home-"));
  const repoRoot = mkdtempSync(join(tmpdir(), "mw-python-repo-"));
  try {
    const resolved = resolveVerificationPython({
      home,
      repoRoot,
      run: () => assert.fail("没有随包 python 时不得执行任何解释器（含宿主 python3）"),
    });
    assert.equal(resolved.executable, null);
    assert.match(resolved.skipReason, /未找到随包 python/);
    assert.match(resolved.skipReason, /不会改用宿主 python3/);
  } finally {
    rmSync(home, { recursive: true, force: true });
    rmSync(repoRoot, { recursive: true, force: true });
  }
});

test("verification skips a bundled python below 3.8 and accepts 3.8+", () => {
  const home = mkdtempSync(join(tmpdir(), "mw-python-home-"));
  const repoRoot = mkdtempSync(join(tmpdir(), "mw-python-repo-"));
  const homePython = join(home, "cmcc/.mobilework_uat/components/python/bin/python3");
  try {
    mkdirSync(dirname(homePython), { recursive: true });
    writeFileSync(homePython, "stub");
    const stale = resolveVerificationPython({
      home,
      repoRoot,
      run: () => ({ status: 0, stdout: "3.7\n", stderr: "" }),
    });
    assert.equal(stale.executable, null);
    assert.match(stale.skipReason, /3\.7 低于 3\.8/);
    assert.match(stale.skipReason, /importlib\.metadata/);

    const usable = resolveVerificationPython({
      home,
      repoRoot,
      run: () => ({ status: 0, stdout: "3.13\n", stderr: "" }),
    });
    assert.equal(usable.executable, homePython);
    assert.deepEqual(usable.version, [3, 13]);
    assert.equal(supportsPythonVerification(usable.version), true);
    assert.equal(supportsPythonVerification(MINIMUM_VERIFICATION_PYTHON), true);
    assert.equal(supportsPythonVerification([3, 7]), false);
    assert.equal(supportsPythonVerification(null), false);
  } finally {
    rmSync(home, { recursive: true, force: true });
    rmSync(repoRoot, { recursive: true, force: true });
  }
});

test("offline and normal builds share the Python runtime preparation and contract", () => {
  const source = readFileSync(resolve(HERE, "../../../scripts/lingji/prepare-sidecar-tarball.sh"), "utf8");
  const prepare = readFileSync(resolve(HERE, "prepare-sidecar.mjs"), "utf8");
  assert.match(source, /node "\$REPO_ROOT\/apps\/desktop\/scripts\/cmit-browser-runtime\.mjs" "\$PYTHON_DIR"/);
  assert.match(source, /cmit-browser-runtime\.mjs" --contract/);
  assert.match(prepare, /const packageContract = pythonPackageContract\(\)/);
  assert.match(prepare, /ensureBundledCmitBrowser\(/);
  assert.ok(prepare.indexOf('writeFileSync(pyMarker, wantMarker') > prepare.indexOf('const browserRuntime = ensureBundledCmitBrowser'));
});

test("离线脚本原样传递特殊路径和目标平台，并在安装失败时停止", (t) => {
  const bash = process.platform === "win32"
    ? ["C:\\Program Files\\Git\\bin\\bash.exe", "C:\\Program Files (x86)\\Git\\bin\\bash.exe"].find(existsSync) ?? "bash"
    : "bash";
  const probe = spawnSync(bash, ["-lc", "command -v node >/dev/null"], { encoding: "utf8" });
  if (probe.status !== 0) return t.skip("需要可调用 Node 的 Bash 验证离线脚本参数");
  const root = mkdtempSync(join(HERE, "安装 路径's #tarball-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const scripts = join(root, "apps/desktop/scripts");
  mkdirSync(scripts, { recursive: true });
  const runtime = join(scripts, "cmit-browser-runtime.mjs");
  writeFileSync(runtime, `
import assert from "node:assert/strict";
if (process.argv[2] === "--contract") console.log("fixture-contract");
else {
  assert.deepEqual(process.argv.slice(2), [process.env.PYTHON_DIR, process.env.PLATFORM]);
  console.log("fixture-runtime");
}
`);
  const source = readFileSync(resolve(HERE, "../../../scripts/lingji/prepare-sidecar-tarball.sh"), "utf8");
  const start = source.indexOf('node "$REPO_ROOT/apps/desktop/scripts/cmit-browser-runtime.mjs" "$PYTHON_DIR"');
  const end = source.indexOf('# 版本标记', start);
  assert.ok(start >= 0 && end > start);
  const fragment = source.slice(start, end).replace(/\r\n/g, "\n") + '\nprintf "%s" "$PKG_HASH"';
  const env = { ...process.env, REPO_ROOT: root, PYTHON_DIR: join(root, "Python 目录's #sidecar"), PLATFORM: "win32" };
  const result = spawnSync(bash, ["-euc", fragment], { env, encoding: "utf8" });
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stdout, "fixture-runtime\nfixture-contract");
  writeFileSync(runtime, "process.exit(7);\n");
  const failed = spawnSync(bash, ["-euc", fragment], { env, encoding: "utf8" });
  assert.equal(failed.status, 7, failed.stderr);
  assert.equal(failed.stdout, "");
});

test("passes the current business manifest to verification and keeps installed packages", () => {
  const calls = [];
  const run = (command, args, options) => {
    calls.push({ command, args, options });
    return success(VERIFY_SUCCESS_OUTPUT);
  };

  const result = ensureBundledPythonPackages({
    pythonExecutable: "/sidecars/python/bin/python3",
    env: TEST_ENV,
    run,
  });

  assert.deepEqual(JSON.parse(calls[0].args.at(-1)), BUNDLED_PYTHON_PACKAGES);
  assert.deepEqual(result, { installed: false });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].command, "/sidecars/python/bin/python3");
  assert.deepEqual(calls[0].args.slice(0, 3), ["-B", "-I", "-c"]);
});

test("falls back to bundled pip when uv is unavailable", () => {
  const calls = [];
  const results = [
    failure("ModuleNotFoundError"),
    success(),
    success(VERIFY_SUCCESS_OUTPUT),
  ];
  const result = ensureBundledPythonPackages({
    pythonExecutable: "/sidecars/python/bin/python3",
    packages: TEST_PACKAGES,
    env: TEST_ENV,
    run: (command, args, options) => {
      calls.push({ command, args, options });
      return results.shift();
    },
  });

  assert.deepEqual(result, { installed: true });
  assert.equal(calls.length, 3);
  assert.equal(calls[1].command, "/sidecars/python/bin/python3");
  assert.deepEqual(calls[1].args, [
    "-B",
    "-I",
    "-m",
    "pip",
    "install",
    "--disable-pip-version-check",
    "--no-input",
    "--no-cache-dir",
    "--isolated",
    "--only-binary",
    ":all:",
    ...EXPECTED_REQUIREMENTS,
  ]);
  assert.equal(calls[2].command, "/sidecars/python/bin/python3");
});

test("installs the exact pinned package and verifies the bundled interpreter again", () => {
  const calls = [];
  const results = [
    failure("ModuleNotFoundError: No module named 'core_fixture'"),
    success(),
    success(VERIFY_SUCCESS_OUTPUT),
  ];
  const run = (command, args, options) => {
    calls.push({ command, args, options });
    return results.shift();
  };

  const result = ensureBundledPythonPackages({
    pythonExecutable: "C:\\sidecars\\python\\python.exe",
    uvExecutable: "C:\\sidecars\\uv.exe",
    packages: TEST_PACKAGES,
    env: TEST_ENV,
    run,
  });

  assert.deepEqual(result, { installed: true });
  assert.equal(calls.length, 3);
  assert.equal(calls[1].command, "C:\\sidecars\\uv.exe");
  assert.deepEqual(calls[1].args, [
    "pip",
    "install",
    "--python",
    "C:\\sidecars\\python\\python.exe",
    "--system",
    "--no-cache",
    "--no-config",
    "--only-binary",
    ":all:",
    ...EXPECTED_REQUIREMENTS,
  ]);
  assert.equal(calls[1].options.env.UV_PYTHON_DOWNLOADS, "never");
  assert.equal(calls[2].command, "C:\\sidecars\\python\\python.exe");
});

test("passes Tsinghua PyPI mirror args when PIP_INDEX_URL is set", () => {
  const mirrorEnv = Object.freeze({
    PIP_INDEX_URL: TSINGHUA_PYPI_SIMPLE_INDEX,
  });
  const { pipIndexArgs, uvIndexArgs } = resolvePipIndexInstallArgs(mirrorEnv);
  const calls = [];
  const results = [
    failure("ModuleNotFoundError"),
    success(),
    success(VERIFY_SUCCESS_OUTPUT),
  ];

  const result = ensureBundledPythonPackages({
    pythonExecutable: "/sidecars/python/bin/python3",
    packages: TEST_PACKAGES,
    env: mirrorEnv,
    run: (command, args, options) => {
      calls.push({ command, args, options });
      return results.shift();
    },
  });

  assert.deepEqual(result, { installed: true });
  assert.deepEqual(calls[1].args, [
    "-B",
    "-I",
    "-m",
    "pip",
    "install",
    "--disable-pip-version-check",
    "--no-input",
    "--no-cache-dir",
    "--isolated",
    "--only-binary",
    ":all:",
    ...pipIndexArgs,
    ...EXPECTED_REQUIREMENTS,
  ]);
  assert.equal(TSINGHUA_PYPI_SIMPLE_INDEX, "https://pypi.tuna.tsinghua.edu.cn/simple");
  assert.deepEqual(uvIndexArgs, [
    "--index-url",
    TSINGHUA_PYPI_SIMPLE_INDEX,
    "--allow-insecure-host",
    "pypi.tuna.tsinghua.edu.cn",
  ]);
});

test("injects Artifactory PyPI mirror args when PIP_INDEX_URL is set (pip)", () => {
  const mirrorEnv = Object.freeze({
    PIP_INDEX_URL: LINGJI_PYPI_SIMPLE_INDEX,
  });
  const { pipIndexArgs } = resolvePipIndexInstallArgs(mirrorEnv);
  const calls = [];
  const results = [
    failure("ModuleNotFoundError"),
    success(),
    success(VERIFY_SUCCESS_OUTPUT),
  ];

  const result = ensureBundledPythonPackages({
    pythonExecutable: "/sidecars/python/bin/python3",
    packages: TEST_PACKAGES,
    env: mirrorEnv,
    run: (command, args, options) => {
      calls.push({ command, args, options });
      return results.shift();
    },
  });

  assert.deepEqual(result, { installed: true });
  assert.deepEqual(calls[1].args, [
    "-B",
    "-I",
    "-m",
    "pip",
    "install",
    "--disable-pip-version-check",
    "--no-input",
    "--no-cache-dir",
    "--isolated",
    "--only-binary",
    ":all:",
    ...pipIndexArgs,
    ...EXPECTED_REQUIREMENTS,
  ]);
});

test("injects Artifactory PyPI mirror args when PIP_INDEX_URL is set (uv)", () => {
  const mirrorEnv = Object.freeze({
    PIP_INDEX_URL: LINGJI_PYPI_SIMPLE_INDEX,
  });
  const { uvIndexArgs } = resolvePipIndexInstallArgs(mirrorEnv);
  const calls = [];
  const results = [
    failure("ModuleNotFoundError"),
    success(),
    success(VERIFY_SUCCESS_OUTPUT),
  ];

  const result = ensureBundledPythonPackages({
    pythonExecutable: "C:\\sidecars\\python\\python.exe",
    uvExecutable: "C:\\sidecars\\uv.exe",
    packages: TEST_PACKAGES,
    env: mirrorEnv,
    run: (command, args, options) => {
      calls.push({ command, args, options });
      return results.shift();
    },
  });

  assert.deepEqual(result, { installed: true });
  assert.deepEqual(calls[1].args, [
    "pip",
    "install",
    "--python",
    "C:\\sidecars\\python\\python.exe",
    "--system",
    "--no-cache",
    "--no-config",
    "--only-binary",
    ":all:",
    ...uvIndexArgs,
    ...EXPECTED_REQUIREMENTS,
  ]);
});

test("fails packaging when the pinned package cannot be installed", () => {
  const results = [
    failure("core-fixture version mismatch"),
    failure("wheel unavailable"),
  ];

  assert.throws(
    () =>
      ensureBundledPythonPackages({
        pythonExecutable: "/sidecars/python/bin/python3",
        uvExecutable: "/sidecars/uv",
        packages: TEST_PACKAGES,
        env: TEST_ENV,
        run: () => results.shift(),
      }),
    /failed to install bundled Python packages.*wheel unavailable/s,
  );
});

test("fails packaging when post-install verification still fails", () => {
  const results = [
    failure("ModuleNotFoundError"),
    success(),
    failure("core-fixture version mismatch"),
  ];

  assert.throws(
    () =>
      ensureBundledPythonPackages({
        pythonExecutable: "/sidecars/python/bin/python3",
        uvExecutable: "/sidecars/uv",
        packages: TEST_PACKAGES,
        env: TEST_ENV,
        run: () => results.shift(),
      }),
    /bundled Python package verification failed.*core-fixture version mismatch/s,
  );
});

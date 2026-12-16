import { spawnSync } from "node:child_process";
import { readdirSync, rmSync, statSync } from "node:fs";
import { createRequire } from "node:module";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";


/** 与 apps/server knowledge-conversion-service.ts MARKITDOWN_DOCUMENT_EXTRAS 保持同步。 */
export const MARKITDOWN_DOCUMENT_EXTRAS = Object.freeze([
  "pptx",
  "docx",
  "xlsx",
  "xls",
  "pdf",
  "outlook",
]);

/**
 * 业务依赖唯一入口；可选 platforms: ["linux"] / ["darwin"] / ["win32"]，省略时全平台。
 * 安装与校验均按内置 Python 的 sys.platform 判断。配置示例见
 * docs/operation-runbooks/bundled-python-dependencies.md。
 */
export const BUNDLED_PYTHON_PACKAGES = Object.freeze([
  Object.freeze({
    distribution: "PyYAML",
    importName: "yaml",
    version: "6.0.3",
  }),
  // 知识中心 document_parser（resources/script/document_parser）的解析依赖，
  // 与 apps/server knowledge-conversion-service 的 REQUIRED_MARKITDOWN_VERSION
  // 口径一致。仅装文档格式 extras（pdf/docx/pptx/xlsx/xls/outlook），不用 [all]：
  // audio-transcription 会拉 SpeechRecognition 及其不可公证的 flac-mac（macOS
  // notary Invalid — SDK < 10.9）；youtube/azure extras 亦非本地解析所需。
  Object.freeze({
    distribution: "markitdown",
    importName: "markitdown",
    version: "0.1.6",
    extras: MARKITDOWN_DOCUMENT_EXTRAS,
  }),
  Object.freeze({
    distribution: "pydantic",
    importName: "pydantic",
    version: "2.12.5",
  }),
  Object.freeze({
    distribution: "cryptography",
    importName: "cryptography",
    version: "50.0.1",
    platforms: Object.freeze(["linux"]),
  }),
]);

/**
 * 删除 Python 字节码缓存（__pycache__），返回释放的 MB。bundled 解释器被构建期调用
 * （依赖校验、解析冒烟）会生成它们：白占几十 MB，也会破坏 macOS 的签名封印。
 * 运行期由 PYTHONPYCACHEPREFIX 在用户目录重建，删掉不影响功能。
 */
export function removePythonBytecodeCaches(roots) {
  let bytes = 0;
  const walk = (dir) => {
    let entries;
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      const full = join(dir, entry.name);
      if (entry.name === "__pycache__") {
        bytes += directoryBytes(full);
        rmSync(full, { recursive: true, force: true });
        continue;
      }
      walk(full);
    }
  };
  for (const root of roots) walk(root);
  return bytes / 1048576;
}

function directoryBytes(dir) {
  let total = 0;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) total += directoryBytes(full);
    else if (entry.isFile()) total += statSync(full).size;
  }
  return total;
}

/** pip/uv 安装规格串，平台限制转为 PEP 508 sys_platform marker。 */
export function requirementSpecifier(packageInfo) {
  const extras = packageInfo.extras?.length
    ? `[${packageInfo.extras.join(",")}]`
    : "";
  const requirement = `${packageInfo.distribution}${extras}==${packageInfo.version}`;
  if (packageInfo.platforms === undefined) return requirement;
  if (
    !Array.isArray(packageInfo.platforms) ||
    packageInfo.platforms.length === 0 ||
    packageInfo.platforms.some((platform) => !["linux", "darwin", "win32"].includes(platform))
  ) {
    throw new Error(`Invalid platforms for ${packageInfo.distribution}: expected a non-empty array of linux, darwin, win32`);
  }
  const marker = packageInfo.platforms
    .map((platform) => `sys_platform == "${platform}"`)
    .join(" or ");
  return `${requirement} ; ${marker}`;
}

const { UAT_IDENTITY, DEV_IDENTITY, PROD_IDENTITY } = createRequire(import.meta.url)("../electron/app-identity.cjs");
const SCRIPT_DIR = dirname(fileURLToPath(import.meta.url));
const DEFAULT_REPO_ROOT = resolve(SCRIPT_DIR, "../../..");

/**
 * 校验用 Python 的候选位置，只认随包解释器（已解压的用户数据目录 → 构建树），
 * 不查询 PATH。UOS 20 宿主的 `/usr/bin/python3` 是 3.7.3，没有 `importlib.metadata`
 * （3.8+）：用宿主解释器跑校验既不代表包内环境，也会让出包第一步就失败
 * 随包解释器缺失时按版本 skip，不算失败。
 */
export const BUNDLED_PYTHON_CANDIDATES = Object.freeze([
  ...[UAT_IDENTITY, DEV_IDENTITY, PROD_IDENTITY].map((identity) =>
    Object.freeze({ base: "home", path: `${identity.dataDirName}/components/python/bin/python3` })),
  Object.freeze({ base: "repo", path: "apps/desktop/resources/sidecars/python/bin/python3" }),
  Object.freeze({ base: "repo", path: "apps/desktop/resources/sidecars/python/python3" }),
  Object.freeze({ base: "repo", path: "apps/desktop/resources/sidecars/python/python.exe" }),
]);

/** 校验脚本用到 `importlib.metadata`，Python 3.8 起才有。 */
export const MINIMUM_VERIFICATION_PYTHON = Object.freeze([3, 8]);

function isFile(candidate) {
  try {
    return statSync(candidate).isFile();
  } catch {
    return false;
  }
}

/** 按候选顺序返回随包解释器；找不到返回 null，绝不回落到宿主 python3。 */
export function resolveBundledPython({ home = homedir(), repoRoot = DEFAULT_REPO_ROOT } = {}) {
  for (const candidate of BUNDLED_PYTHON_CANDIDATES) {
    const root = candidate.base === "home" ? home : repoRoot;
    if (!root) continue;
    const executable = join(root, candidate.path);
    if (isFile(executable)) return { executable, candidate: candidate.path };
  }
  return null;
}

/** 读取解释器版本（[major, minor]）；解释器不可执行时返回 null。 */
export function readBundledPythonVersion(pythonExecutable, { run = spawnSync } = {}) {
  const result = run(
    pythonExecutable,
    ["-I", "-c", "import sys; print('%d.%d' % sys.version_info[:2])"],
    { encoding: "utf8" },
  );
  if (result.status !== 0) return null;
  const match = /^(\d+)\.(\d+)$/.exec(String(result.stdout ?? "").trim());
  return match ? [Number(match[1]), Number(match[2])] : null;
}

/** 版本是否满足校验脚本（`importlib.metadata`）。 */
export function supportsPythonVerification(version) {
  if (!Array.isArray(version) || version.length < 2) return false;
  const [major, minor] = version;
  const [requiredMajor, requiredMinor] = MINIMUM_VERIFICATION_PYTHON;
  return major > requiredMajor || (major === requiredMajor && minor >= requiredMinor);
}

/**
 * 依赖校验入口用：返回可执行的随包 Python，或给出 skip 原因。
 * 返回 `{ executable: null, skipReason }` 时调用方应打印原因并跳过，不算失败。
 */
export function resolveVerificationPython({
  home = homedir(),
  repoRoot = DEFAULT_REPO_ROOT,
  run = spawnSync,
} = {}) {
  const bundled = resolveBundledPython({ home, repoRoot });
  if (!bundled) {
    return {
      executable: null,
      skipReason: `未找到随包 python（查找 ${BUNDLED_PYTHON_CANDIDATES.map((item) => item.path).join("、")}），`
        + "跳过依赖校验；不会改用宿主 python3",
    };
  }
  const version = readBundledPythonVersion(bundled.executable, { run });
  if (!version) {
    return {
      executable: null,
      skipReason: `随包 python 无法执行：${bundled.executable}，跳过依赖校验`,
    };
  }
  if (!supportsPythonVerification(version)) {
    return {
      executable: null,
      skipReason: `随包 python ${version.join(".")} 低于 3.8（缺 importlib.metadata）：${bundled.executable}，跳过依赖校验`,
    };
  }
  return { executable: bundled.executable, version };
}

const VERIFY_SCRIPT = String.raw`
import importlib
import importlib.metadata
import json
import sys

packages = json.loads(sys.argv[1])
for package in packages:
    if "platforms" in package and sys.platform not in package["platforms"]:
        continue
    importlib.import_module(package["importName"])
    actual = importlib.metadata.version(package["distribution"])
    expected = package["version"]
    if actual != expected:
        raise RuntimeError(
            f'{package["distribution"]} version mismatch: expected {expected}, got {actual}'
        )
    print(f'{package["distribution"]}=={actual}')
`;

function commandOutput(result) {
  const details = [result.error?.message, result.stdout, result.stderr]
    .filter(Boolean)
    .join("\n")
    .trim();
  return details || `process exited with status ${result.status ?? "unknown"}`;
}

function verificationArgs(packages) {
  return [
    "-B",
    "-I",
    "-c",
    VERIFY_SCRIPT,
    JSON.stringify(packages),
  ];
}

/** 国内默认 PyPI 镜像（清华 TUNA simple），与 knowledge-conversion-service / oneclick 打包脚本一致。 */
export const TSINGHUA_PYPI_SIMPLE_INDEX =
  "https://pypi.tuna.tsinghua.edu.cn/simple";

/** 从 env 解析 pip/uv 安装命令所需的 index 参数（--isolated / --no-config 不读环境变量，须显式传入）。 */
export function resolvePipIndexInstallArgs(env) {
  const pipIndexUrl = env.PIP_INDEX_URL?.trim() || "";
  if (!pipIndexUrl) {
    return { pipIndexArgs: [], uvIndexArgs: [] };
  }
  const hostname = new URL(pipIndexUrl).hostname;
  return {
    pipIndexArgs: ["--index-url", pipIndexUrl, "--trusted-host", hostname],
    uvIndexArgs: ["--index-url", pipIndexUrl, "--allow-insecure-host", hostname],
  };
}

export function ensureBundledPythonPackages({
  pythonExecutable,
  // 没给 uv 时走 pip 分支（见下方 installation 的三元判定），默认值必须显式给，
  // 否则解构出的类型是「必填」。
  uvExecutable = null,
  packages = BUNDLED_PYTHON_PACKAGES,
  env = process.env,
  run = spawnSync,
}) {
  // 先验证声明，避免已安装依赖的快速路径掩盖平台配置错误。
  const requirements = packages.map(requirementSpecifier);
  const runEnv = {
    ...env,
    PYTHONDONTWRITEBYTECODE: "1",
    UV_PYTHON_DOWNLOADS: "never",
  };
  /** @type {{ encoding: "utf8", env: NodeJS.ProcessEnv }} */
  const options = {
    encoding: "utf8",
    env: runEnv,
  };
  const verify = () => run(pythonExecutable, verificationArgs(packages), options);
  const initialVerification = verify();
  if (initialVerification.status === 0) {
    return { installed: false };
  }

  const { pipIndexArgs, uvIndexArgs } = resolvePipIndexInstallArgs(env);
  const installation = uvExecutable
    ? run(
        uvExecutable,
        [
          "pip",
          "install",
          "--python",
          pythonExecutable,
          "--system",
          "--no-cache",
          "--no-config",
          "--only-binary",
          ":all:",
          ...uvIndexArgs,
          ...requirements,
        ],
        options,
      )
    : run(
        pythonExecutable,
        [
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
          ...requirements,
        ],
        options,
      );
  if (installation.status !== 0) {
    throw new Error(
      `failed to install bundled Python packages: ${commandOutput(installation)}`,
    );
  }

  const finalVerification = verify();
  if (finalVerification.status !== 0) {
    throw new Error(
      `bundled Python package verification failed: ${commandOutput(finalVerification)}`,
    );
  }
  return { installed: true };
}

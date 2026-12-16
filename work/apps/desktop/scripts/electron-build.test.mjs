import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url));
const DESKTOP_ROOT = path.resolve(SCRIPT_DIR, "..");
const BUILD_SCRIPT = path.join(SCRIPT_DIR, "electron-build.mjs");
const BUILD_INFO_PATH = path.join(DESKTOP_ROOT, "resources", "build-info.json");
const PACKAGED_ENV_PATH = path.join(DESKTOP_ROOT, "resources", ".env.demo.local");
// electron-before-pack.test.mjs temporarily rewrites the same gitignored
// build-info.json; serialize access so parallel `node --test` files cannot race.
const BUILD_INFO_LOCK_DIR = path.join(DESKTOP_ROOT, "resources", ".build-info.test-lock");

async function acquireBuildInfoLock(timeoutMs = 20000) {
  const startedAt = Date.now();
  for (;;) {
    try {
      await mkdir(BUILD_INFO_LOCK_DIR);
      return;
    } catch (error) {
      if (error?.code !== "EEXIST") throw error;
      if (Date.now() - startedAt > timeoutMs) {
        throw new Error(`Timed out waiting for ${BUILD_INFO_LOCK_DIR}`);
      }
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
  }
}

function runBuild(environment) {
  // 损坏的构建元数据必须在资源复制及构建子进程之前失败。
  return spawnSync(
    process.execPath,
    [BUILD_SCRIPT, "--strict-env", "--keep-build-info"],
    {
      encoding: "utf8",
      timeout: 120_000,
      env: { ...process.env, MOBILEWORK_ENV: environment },
    },
  );
}

test("strict-env build 在两环境都拒绝损坏的 stamp，且不覆盖旧产物", async () => {
  await acquireBuildInfoLock();
  // Both paths are gitignored build artifacts; restore them exactly as found.
  // The checked-in UAT/PROD payloads are deliberately never mutated by this test.
  const previousBuildInfo = await readFile(BUILD_INFO_PATH).catch(() => null);
  const previousPackagedEnv = await readFile(PACKAGED_ENV_PATH).catch(() => null);
  try {
    for (const environment of ["uat", "prod"]) {
      for (const info of ["{invalid build info"]) {
        await writeFile(BUILD_INFO_PATH, info);
        const result = runBuild(environment);
        assert.equal(result.status, 1, result.stderr);
        assert.match(result.stderr, /SyntaxError/);
        // 打包入口第一步是换行符守卫（check-lf），它先打印一行自身结果；把它摘掉后 stdout 必须仍为空，
        // 以保证 stamp 校验失败发生在任何构建输出之前。守卫那一行单独正向断言，避免顺带掩盖其它输出。
        assert.match(result.stdout, /^换行符检查/);
        assert.equal(result.stdout.replace(/^换行符检查[^\n]*\n?/mu, ""), "");
        assert.equal(await readFile(BUILD_INFO_PATH, "utf8"), info);
        assert.deepEqual(await readFile(PACKAGED_ENV_PATH).catch(() => null), previousPackagedEnv);
      }
    }
  } finally {
    if (previousBuildInfo === null) await rm(BUILD_INFO_PATH, { force: true });
    else await writeFile(BUILD_INFO_PATH, previousBuildInfo);
    if (previousPackagedEnv === null) await rm(PACKAGED_ENV_PATH, { force: true });
    else await writeFile(PACKAGED_ENV_PATH, previousPackagedEnv);
    await rm(BUILD_INFO_LOCK_DIR, { recursive: true, force: true });
  }
});

test("prepare-sidecar skips --force only when MOBILEWORK_REUSE_SIDECARS=1", async () => {
  const source = await readFile(BUILD_SCRIPT, "utf8");
  assert.match(source, /MOBILEWORK_REUSE_SIDECARS !== "1"/);
  assert.match(source, /sidecarPrepareArgs\.push\("--force"\)/);
});

test("Linux 目标默认把归档格式钉为 7z，显式 MOBILEWORK_ARCHIVE_FORMAT 优先", async () => {
  const source = await readFile(BUILD_SCRIPT, "utf8");
  const start = source.indexOf('if (buildTarget.platform === "linux") {');
  assert.ok(start >= 0, "缺少 linux 归档格式缺省逻辑");
  const block = source.slice(start, source.indexOf("\n}", start) + 2);
  assert.match(block, /MOBILEWORK_ARCHIVE_FORMAT = "7z"/, "缺省必须写 7z");
  assert.match(block, /MOBILEWORK_ARCHIVE_FORMAT\?\.trim\(\)/, "显式环境变量必须被识别");
  assert.ok(
    block.indexOf("requestedFormat") < block.indexOf('MOBILEWORK_ARCHIVE_FORMAT = "7z"'),
    "显式值判断必须在写缺省之前，否则覆盖不生效",
  );
});


test("先物化当前工作区依赖，再验证打包服务端，避免上次构建的实体副本被复用", async () => {
  const source = await readFile(BUILD_SCRIPT, "utf8");
  const materialize = source.indexOf("for (const { scope, name, dir } of MATERIALIZED_WORKSPACE_PACKAGES)");
  const verify = source.indexOf('[build] verify-node-runtime:');
  assert.ok(materialize >= 0, "必须物化工作区依赖");
  assert.ok(verify > materialize, "验证必须读取本次构建物化的依赖");
  assert.equal(source.indexOf("for (const { scope, name, dir } of MATERIALIZED_WORKSPACE_PACKAGES)", materialize + 1), -1);
});

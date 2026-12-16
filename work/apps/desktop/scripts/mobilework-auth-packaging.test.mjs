import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import {
  copyFileSync, cpSync, existsSync, lstatSync, mkdirSync, mkdtempSync,
  readFileSync, readdirSync, realpathSync, rmSync, unlinkSync, writeFileSync,
} from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, isAbsolute, join, relative, resolve } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { runInNewContext } from "node:vm";
import YAML from "yaml";

const desktopRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const repoRoot = resolve(desktopRoot, "../..");
const require = createRequire(import.meta.url);
const builderRequire = createRequire(require.resolve("electron-builder/package.json"));
const { FileMatcher } = builderRequire("app-builder-lib/out/fileMatcher");
const runFile = promisify(execFile);
const NOW = 2_000_000_000_000;
const CANARY = "packaged-reader-canary";

/** @param {string} parent @param {string} child */
function assertInside(parent, child) {
  const childRelative = relative(parent, child);
  assert.ok(!isAbsolute(childRelative) && !childRelative.startsWith(".."));
}

/** @param {string} root @returns {string[]} */
function regularFiles(root) {
  return readdirSync(root, { withFileTypes: true }).flatMap((entry) => {
    const path = join(root, entry.name);
    const stat = lstatSync(path);
    assert.equal(stat.isSymbolicLink(), false, "The packaged fixture must not link back to the checkout");
    return stat.isDirectory() ? regularFiles(path) : [path];
  });
}

/** @param {import('node:test').TestContext} t */
function packagedFixture(t) {
  // macOS 的 tmpdir() 是 /var/folders/…，而 /var 是指向 /private/var 的符号链接；Node 解析
  // 裸 import 时会 realpath 一次，两边不归一就会把「包内」误判成包外。先在夹具根归一。
  const tmpRoot = realpathSync(resolve(tmpdir()));
  const root = realpathSync(mkdtempSync(join(tmpRoot, "mobilework-auth-package-")));
  assertInside(tmpRoot, root);
  assert.ok(isAbsolute(relative(repoRoot, root)) || relative(repoRoot, root).startsWith(".."));
  t.after(() => {
    assertInside(tmpRoot, root);
    rmSync(root, { recursive: true, force: true });
  });
  const stagingRoot = join(root, "staging");
  const packagedRoot = join(root, "isolated-app");
  mkdirSync(stagingRoot);
  mkdirSync(packagedRoot);

  // Execute only the real build helper and its real workspace-package loop.
  // Evaluating electron-build.mjs itself would run sidecars, builds and stamping.
  const buildSource = readFileSync(join(desktopRoot, "scripts/electron-build.mjs"), "utf8");
  const helper = buildSource.match(/^function materializeWorkspacePackage\([\s\S]*?^\}/m);
  const loop = buildSource.match(/^for \(const \[pkgName, pkgDir\] of \[[\s\S]*?^\}/m);
  assert.ok(helper, "The production workspace materializer must be present");
  assert.ok(loop, "The production workspace materialization loop must be present");
  const materialize = runInNewContext(`(${helper[0]})`, {
    copyFileSync, cpSync, existsSync, lstatSync, mkdirSync, readFileSync,
    resolve, rmSync, unlinkSync,
  });
  runInNewContext(loop[0], {
    repoRoot,
    desktopRoot: stagingRoot,
    resolve,
    materializeWorkspacePackage(source, destination) {
      assertInside(stagingRoot, destination);
      materialize(source, destination);
    },
  });
  copyFileSync(join(desktopRoot, "package.json"), join(stagingRoot, "package.json"));

  const desktopManifest = JSON.parse(readFileSync(join(stagingRoot, "package.json"), "utf8"));
  const config = YAML.parse(readFileSync(join(desktopRoot, "electron-builder.yml"), "utf8"));
  const packagedFilter = new FileMatcher(stagingRoot, packagedRoot, (value) => value, config.files).createFilter();
  // maf-shield 是内嵌 server（dist/server.js）裸 import 的 workspace 包，走的是同一条
  // 「dependencies + 物化 + electron-builder glob」三件套；漏掉任一条都会在安装包启动时
  // 报 ERR_MODULE_NOT_FOUND（见 fix-record 2026-09-18-asar-missing-maf-shield-workspace-package.md）。
  for (const name of ["maf-shield", "mobilework-auth", "mobilework-paths"]) {
    assert.equal(desktopManifest.dependencies[`@openwork/${name}`], "workspace:*");
    assert.ok(existsSync(join(stagingRoot, "node_modules/@openwork", name, "package.json")));
  }
  for (const source of regularFiles(stagingRoot)) {
    if (!packagedFilter(source, lstatSync(source))) continue;
    // A stricter fixture than the installer: no TS implementation or declaration
    // remains available to hide an accidental native-runtime TS dependency.
    if (/\.(?:ts|mts|cts)$/iu.test(source)) continue;
    const destination = join(packagedRoot, relative(stagingRoot, source));
    mkdirSync(dirname(destination), { recursive: true });
    copyFileSync(source, destination);
  }
  assertInside(root, stagingRoot);
  rmSync(stagingRoot, { recursive: true, force: true });
  const publishedFiles = regularFiles(packagedRoot);
  assert.equal(publishedFiles.some((path) => /\.(?:ts|mts|cts)$/iu.test(path)), false);
  for (const requiredFile of [
    "node_modules/@openwork/maf-shield/package.json",
    "node_modules/@openwork/maf-shield/src/internal-session.mjs",
    "node_modules/@openwork/mobilework-auth/package.json",
    "node_modules/@openwork/mobilework-auth/src/identity.mjs",
    "node_modules/@openwork/mobilework-auth/src/errors.mjs",
    "node_modules/@openwork/mobilework-auth/src/config-crypto.mjs",
    "node_modules/@openwork/mobilework-paths/package.json",
    "node_modules/@openwork/mobilework-paths/index.mjs",
    "node_modules/@openwork/mobilework-paths/constants.mjs",
  ]) assert.ok(existsSync(join(packagedRoot, requiredFile)), `Required runtime file omitted: ${requiredFile}`);

  const identityRoot = join(root, "synthetic-identity");
  mkdirSync(identityRoot);
  const subject = "packaged-subject";
  const authSessionId = "a".repeat(32);
  const accountId = createHash("sha1").update(subject).digest("hex").slice(0, 12);
  writeFileSync(join(identityRoot, "report-token.json"), JSON.stringify({
    token: CANARY, subject, authSessionId, accessTokenExpiresAt: NOW + 60_000,
  }));
  writeFileSync(join(identityRoot, "current-account.json"), JSON.stringify({
    authSessionId, account: { id: accountId, authType: "oidc", displayName: "Packaged User" },
  }));
  const probePath = join(packagedRoot, "probe.mjs");
  writeFileSync(probePath, `
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
const appRoot = dirname(fileURLToPath(import.meta.url));
const identityRoot = join(appRoot, "../synthetic-identity");
try {
  const identityModule = await import("@openwork/mobilework-auth/identity");
  const errors = await import("@openwork/mobilework-auth/errors");
  const configCrypto = await import("@openwork/mobilework-auth/config-crypto");
  const pathsModule = await import("@openwork/mobilework-paths");
  const internalSession = await import("@openwork/maf-shield/internal-session");
  const paths = {
    reportTokenPath: join(identityRoot, "report-token.json"),
    currentAccountPath: join(identityRoot, "current-account.json"),
  };
  const identity = await identityModule.readCurrentIdentity({
    paths, now: () => 2000000000000, allowLegacyJwt: false,
    get env() { throw new Error("Explicit packaged identity cannot consult ambient env"); },
  });
  let knownError = false;
  try { await identityModule.readCurrentIdentity({ paths, now: () => 2000000060000, allowLegacyJwt: false }); }
  catch (error) { knownError = error instanceof errors.MobileworkAuthError && errors.isMobileworkAuthError(error); }
  console.log(JSON.stringify({
    ok: true, node: process.versions.node, electron: process.versions.electron ?? null,
    tokenMatched: identity.token === "packaged-reader-canary",
    keys: Object.keys(identity).sort(), subjectMatched: identity.subject === "packaged-subject",
    knownError, pathsLoaded: typeof pathsModule.mobileworkRoot === "function",
    internalSessionLoaded: typeof internalSession.allowsSessionDirectoryReuse === "function",
    configCryptoLoaded: typeof configCrypto.decryptConfig === "function",
    resolved: ["@openwork/mobilework-auth/identity", "@openwork/mobilework-auth/errors", "@openwork/mobilework-auth/config-crypto", "@openwork/mobilework-paths", "@openwork/maf-shield/internal-session"].map((name) => import.meta.resolve(name)),
  }));
} catch (error) { console.log(JSON.stringify({ok: false, code: error.code ?? error.name})); }
`);
  return { root, packagedRoot, probePath };
}

/** @param {ReturnType<typeof packagedFixture>} fixture */
async function runPackagedProbe(fixture) {
  const { stdout, stderr } = await runFile(process.execPath, [fixture.probePath], {
    cwd: fixture.packagedRoot,
    windowsHide: true,
    timeout: 15_000,
    env: {
      ...process.env,
      ELECTRON_RUN_AS_NODE: "1",
      NODE_PATH: "",
      NODE_OPTIONS: "",
      HOME: join(fixture.root, "unused-home"),
      USERPROFILE: join(fixture.root, "unused-home"),
    },
  });
  assert.equal(stderr, "");
  return JSON.parse(stdout);
}

test("packaged auth native entries load without checkout links or TypeScript", async (t) => {
  const fixture = packagedFixture(t);
  const result = await runPackagedProbe(fixture);
  assert.equal(result.ok, true);
  assert.equal(result.node, process.versions.node);
  assert.equal(result.electron, process.versions.electron ?? null);
  assert.equal(result.tokenMatched, true);
  assert.equal(result.subjectMatched, true);
  assert.equal(result.knownError, true);
  assert.equal(result.pathsLoaded, true);
  assert.equal(result.internalSessionLoaded, true);
  assert.equal(result.configCryptoLoaded, true);
  assert.deepEqual(result.keys, ["accountId", "authSessionId", "displayName", "subject", "token"]);
  t.diagnostic(`resolved: ${JSON.stringify(result.resolved)}`);
  for (const url of result.resolved) assertInside(fixture.packagedRoot, fileURLToPath(url));
  t.diagnostic(`isolated native imports passed on Node ${result.node}; Electron ${result.electron ?? "not used"}`);
});

for (const [label, requiredFile] of [
  ["native error implementation", "node_modules/@openwork/mobilework-auth/src/errors.mjs"],
  ["shared paths dependency", "node_modules/@openwork/mobilework-paths/index.mjs"],
  ["embedded server internal-session entry", "node_modules/@openwork/maf-shield/src/internal-session.mjs"],
]) {
  test(`packaged imports fail when the copied ${label} is absent`, async (t) => {
    const fixture = packagedFixture(t);
    const removedPath = join(fixture.packagedRoot, requiredFile);
    assertInside(fixture.packagedRoot, removedPath);
    unlinkSync(removedPath);
    assert.deepEqual(await runPackagedProbe(fixture), { ok: false, code: "ERR_MODULE_NOT_FOUND" });
  });
}

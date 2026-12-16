#!/usr/bin/env node
import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

import {
  bumpVersionState,
  loadVersionSnapshot,
  parseProductVersion,
  resolveCustomReleaseSequence,
  snapshotFromProductVersion,
  writeVersionSnapshot,
} from "../../../scripts/lib/mobilework-version.mjs";

const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(SCRIPT_DIR, "..");
const REPO_ROOT = path.resolve(ROOT, "../..");
const CONSTANTS_PATH = path.join(REPO_ROOT, "constants.json");
const args = process.argv.slice(2);

const usage = () => {
  console.log(`Usage:
  node scripts/bump-version.mjs fix|major|minor
  node scripts/bump-version.mjs --set MW-V1.0.1 [--release-sequence=<n>]
  node scripts/bump-version.mjs --dry-run [fix|major|minor|--set ...]`);
};

const isDryRun = args.includes("--dry-run");
const releaseSequenceArg = args
  .find((arg) => arg.startsWith("--release-sequence="))
  ?.slice("--release-sequence=".length);
const filtered = args.filter(
  (arg) => arg !== "--dry-run" && arg !== "--" && !arg.startsWith("--release-sequence="),
);

if (!filtered.length) {
  usage();
  process.exit(1);
}

let mode = filtered[0];
let explicit = null;

if (mode === "--set") {
  explicit = filtered[1] ?? null;
  if (!explicit) {
    console.error("--set requires a product version like MW-V1.0.1");
    process.exit(1);
  }
}

const readJson = async (filePath) =>
  JSON.parse(await readFile(filePath, "utf8"));

const updatePackageJson = async (semverVersion) => {
  const uiPath = path.join(ROOT, "package.json");
  const tauriPath = path.join(REPO_ROOT, "apps", "desktop", "package.json");
  const serverPath = path.join(REPO_ROOT, "apps", "server", "package.json");
  const uiData = await readJson(uiPath);
  const tauriData = await readJson(tauriPath);
  const serverData = await readJson(serverPath);
  uiData.version = semverVersion;
  tauriData.version = semverVersion;
  serverData.version = semverVersion;
  if (!isDryRun) {
    await writeFile(uiPath, JSON.stringify(uiData, null, 2) + "\n");
    await writeFile(tauriPath, JSON.stringify(tauriData, null, 2) + "\n");
    await writeFile(serverPath, JSON.stringify(serverData, null, 2) + "\n");
  }
};

const targetSnapshot = async () => {
  if (explicit) {
    // releaseSequence（build-info 的 versionCode）必须继续变大（bump:major/minor/fix 也都是 +1），
    // 否则安装包 / OTA 会把新包当旧包；版本号本身允许回退，序号不允许。
    const current = await loadVersionSnapshot(CONSTANTS_PATH);
    const sequence = resolveCustomReleaseSequence(current.state, releaseSequenceArg);
    return snapshotFromProductVersion(explicit, sequence);
  }
  const current = await loadVersionSnapshot(CONSTANTS_PATH);
  if (mode === "fix" || mode === "major" || mode === "minor") {
    return bumpVersionState(current.state, mode);
  }
  throw new Error(`Unknown mode: ${mode}`);
};

const main = async () => {
  if (releaseSequenceArg !== undefined && !explicit) {
    throw new Error("--release-sequence 只配合 --set 使用（fix/major/minor 的序号自动 +1）");
  }
  if (explicit) {
    parseProductVersion(explicit);
  } else if (!["fix", "major", "minor"].includes(mode)) {
    throw new Error(`Unknown mode: ${mode}`);
  }

  const snapshot = await targetSnapshot();
  await writeVersionSnapshot(CONSTANTS_PATH, snapshot, isDryRun);
  await updatePackageJson(snapshot.semverVersion);

  console.log(
    JSON.stringify(
      {
        ok: true,
        productVersion: snapshot.productVersion,
        semverVersion: snapshot.semverVersion,
        dryRun: isDryRun,
        files: [
          "constants.json",
          "apps/app/package.json",
          "apps/desktop/package.json",
          "apps/server/package.json",
        ],
      },
      null,
      2,
    ),
  );
};

main().catch((error) => {
  const message = error instanceof Error ? error.message : String(error);
  console.error(JSON.stringify({ ok: false, error: message }));
  process.exit(1);
});

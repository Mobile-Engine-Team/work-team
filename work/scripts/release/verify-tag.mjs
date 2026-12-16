import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

import {
  loadVersionSnapshot,
  parseReleaseTag,
} from "../lib/mobilework-version.mjs";

const root = resolve(fileURLToPath(new URL("../..", import.meta.url)));
const args = process.argv.slice(2);
const tagIndex = args.indexOf("--tag");
const tagArg = tagIndex >= 0 ? args[tagIndex + 1] : null;
const tag = (tagArg || process.env.RELEASE_TAG || "").trim();

if (!tag) {
  console.error("Release tag missing. Provide --tag or set RELEASE_TAG.");
  process.exit(1);
}

const readJson = (path) => JSON.parse(readFileSync(path, "utf8"));

const constantsPath = resolve(root, "constants.json");
const snapshot = await loadVersionSnapshot(constantsPath);
const expectedProductVersion = snapshot.productVersion;
const expectedSemver = snapshot.semverVersion;

let tagProductVersion = null;
if (tag.startsWith("release/MW-V")) {
  try {
    tagProductVersion = parseReleaseTag(tag).productVersion;
  } catch {
    tagProductVersion = null;
  }
} else if (tag.startsWith("MW-V")) {
  // 一键发版（scripts/release/one-click-release.mjs）打的 tag 就是 productVersion 本身。
  tagProductVersion = tag;
}

const appVersion = readJson(resolve(root, "apps", "app", "package.json")).version ?? null;
const desktopVersion = readJson(resolve(root, "apps", "desktop", "package.json")).version ?? null;
const serverVersion = readJson(resolve(root, "apps", "server", "package.json")).version ?? null;

const mismatches = [];
const check = (label, actual) => {
  if (!actual) {
    mismatches.push(`${label} missing`);
    return;
  }
  if (actual !== expectedSemver) {
    mismatches.push(`${label}=${actual} (expected semver ${expectedSemver})`);
  }
};

check("app", appVersion);
check("desktop", desktopVersion);
check("openwork-server", serverVersion);

if (tagProductVersion && tagProductVersion !== expectedProductVersion) {
  mismatches.push(
    `tag productVersion=${tagProductVersion} (expected ${expectedProductVersion})`,
  );
}

if (mismatches.length) {
  console.error(`Release tag ${tag} does not match repository versions:`);
  for (const mismatch of mismatches) {
    console.error(`- ${mismatch}`);
  }
  process.exit(1);
}

console.log(
  `Release tag ${tag} matches productVersion ${expectedProductVersion} and semver ${expectedSemver}.`,
);

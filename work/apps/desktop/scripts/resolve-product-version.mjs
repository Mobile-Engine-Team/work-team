import { existsSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { readVersionFromConstants } from "../../../scripts/lib/mobilework-version.mjs";

const scriptDir = dirname(fileURLToPath(import.meta.url));
const desktopRoot = resolve(scriptDir, "..");
const repoRoot = resolve(desktopRoot, "../..");

/** @param {string | undefined} desktopRootOverride */
export function resolveProductVersionSnapshot(desktopRootOverride) {
  const root = desktopRootOverride ?? desktopRoot;
  const buildInfoPath = resolve(root, "resources", "build-info.json");
  if (existsSync(buildInfoPath)) {
    try {
      const info = JSON.parse(readFileSync(buildInfoPath, "utf8"));
      const productVersion = info.productVersion?.trim();
      const semverVersion = info.version?.trim();
      if (productVersion) {
        const constants = JSON.parse(
          readFileSync(resolve(repoRoot, "constants.json"), "utf8"),
        );
        return {
          productVersion,
          semverVersion: semverVersion || null,
          releaseSequence:
            typeof info.releaseSequence === "number"
              ? info.releaseSequence
              : constants.mobileworkVersion?.releaseSequence ?? null,
          mobileworkVersion: constants.mobileworkVersion ?? null,
        };
      }
    } catch {
      /* fall through */
    }
  }

  const constants = JSON.parse(readFileSync(resolve(repoRoot, "constants.json"), "utf8"));
  const snapshot = readVersionFromConstants(constants);
  return {
    productVersion: snapshot.productVersion,
    semverVersion: snapshot.semverVersion,
    releaseSequence: snapshot.state.releaseSequence,
    mobileworkVersion: snapshot.state,
  };
}

/** Windows PE FileVersion — four numeric segments. */
export function toWindowsBuildVersion(snapshot) {
  const state = snapshot.mobileworkVersion;
  if (
    Number.isInteger(state?.major) &&
    Number.isInteger(state?.minor) &&
    Number.isInteger(state?.patch)
  ) {
    return `${state.major}.${state.minor}.${state.patch}.${state.releaseSequence ?? 0}`;
  }
  const semver = snapshot.semverVersion ?? "";
  const match = semver.match(/^(\d+)\.(\d+)\.(\d+)(?:-(\d+))?$/);
  if (match) {
    return `${match[1]}.${match[2]}.${match[3]}.${match[4] ?? 0}`;
  }
  return "1.0.1.0";
}

/**
 * Debian/RPM control `Version` — must start with a digit.
 * dpkg rejects MW-V* (「版本号没有以数字开头」), so metadata uses semver.
 * Installers still use productVersion in artifactName; only metadata uses this.
 */
export function toLinuxPackageVersion(snapshot) {
  const semver = snapshot.semverVersion?.trim();
  if (semver && /^\d/.test(semver)) {
    return semver;
  }
  return toWindowsBuildVersion(snapshot);
}

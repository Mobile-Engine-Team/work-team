import assert from "node:assert/strict";
import test from "node:test";

import {
  resolveProductVersionSnapshot,
  toLinuxPackageVersion,
  toWindowsBuildVersion,
} from "./resolve-product-version.mjs";

test("resolve product version from constants.json", () => {
  const snapshot = resolveProductVersionSnapshot();
  assert.match(snapshot.productVersion, /^MW-V\d+\.\d+\.\d+$/);
  assert.match(snapshot.semverVersion ?? "", /^\d+\.\d+\.\d+$/);
});

test("windows build version is four numeric segments", () => {
  const snapshot = resolveProductVersionSnapshot();
  const buildVersion = toWindowsBuildVersion(snapshot);
  assert.match(buildVersion, /^\d+\.\d+\.\d+\.\d+$/);
});

test("MW-V product version maps to numeric windows build version", () => {
  const buildVersion = toWindowsBuildVersion({
    productVersion: "MW-V1.0.1",
    semverVersion: "1.0.1",
    releaseSequence: 2,
    mobileworkVersion: { major: 1, minor: 0, patch: 1, releaseSequence: 2 },
  });
  assert.equal(buildVersion, "1.0.1.2");
});

test("linux deb/rpm control version starts with a digit", () => {
  const snapshot = {
    productVersion: "MW-V1.0.2",
    semverVersion: "1.0.2",
    releaseSequence: 3,
    mobileworkVersion: { major: 1, minor: 0, patch: 2, releaseSequence: 3 },
  };
  const linuxVersion = toLinuxPackageVersion(snapshot);
  assert.match(linuxVersion, /^\d/);
  assert.doesNotMatch(linuxVersion, /^MW-V/);
  assert.equal(linuxVersion, "1.0.2");
});

test("installer artifact name uses product version", () => {
  const snapshot = resolveProductVersionSnapshot();
  const winSetup = `MobileWork-Setup-${snapshot.productVersion}.exe`;
  const linuxDeb = `mobilework-linux-x64-${snapshot.productVersion}.deb`;
  assert.match(winSetup, /^MobileWork-Setup-MW-V\d+\.\d+\.\d+\.exe$/);
  assert.match(linuxDeb, /^mobilework-linux-x64-MW-V\d+\.\d+\.\d+\.deb$/);
});

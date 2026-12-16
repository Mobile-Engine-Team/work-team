import { describe, expect, test } from "bun:test";

import { comparePresetVersions, parsePresetVersion } from "./preset-version";

describe("parsePresetVersion", () => {
  test("parses full versions and strips a leading V/v", () => {
    expect(parsePresetVersion("1.2.3")).toEqual({
      major: 1,
      minor: 2,
      patch: 3,
      prerelease: null,
    });
    expect(parsePresetVersion("V1.2.3")).toEqual(parsePresetVersion("1.2.3"));
    expect(parsePresetVersion("v1.2.3")).toEqual(parsePresetVersion("1.2.3"));
    expect(parsePresetVersion(" 1.2.3 ")).toEqual(parsePresetVersion("1.2.3"));
  });

  test("pads missing segments with zeros and keeps prerelease identifiers", () => {
    expect(parsePresetVersion("1.2")).toEqual({ major: 1, minor: 2, patch: 0, prerelease: null });
    expect(parsePresetVersion("1")).toEqual({ major: 1, minor: 0, patch: 0, prerelease: null });
    expect(parsePresetVersion("1.2.3-alpha.1")).toEqual({
      major: 1,
      minor: 2,
      patch: 3,
      prerelease: ["alpha", "1"],
    });
  });

  test("treats unparseable input as 0.0.0 (legacy installs)", () => {
    expect(parsePresetVersion("")).toEqual({ major: 0, minor: 0, patch: 0, prerelease: null });
    expect(parsePresetVersion("garbage")).toEqual(
      parsePresetVersion("0.0.0"),
    );
  });
});

describe("comparePresetVersions", () => {
  test("compares major, minor, patch numerically", () => {
    expect(comparePresetVersions("1.0.0", "2.0.0")).toBe(-1);
    expect(comparePresetVersions("1.2.0", "1.10.0")).toBe(-1);
    expect(comparePresetVersions("1.0.3", "1.0.10")).toBe(-1);
    expect(comparePresetVersions("2.0.0", "1.9.9")).toBe(1);
  });

  test("equal versions regardless of V prefix, padding, and build metadata", () => {
    expect(comparePresetVersions("V1.0.0", "1.0.0")).toBe(0);
    expect(comparePresetVersions("1.2", "1.2.0")).toBe(0);
    expect(comparePresetVersions("1.0.0+build.1", "1.0.0")).toBe(0);
  });

  test("release outranks prerelease", () => {
    expect(comparePresetVersions("1.0.0-alpha", "1.0.0")).toBe(-1);
    expect(comparePresetVersions("1.0.0", "1.0.0-alpha")).toBe(1);
  });

  test("compares prerelease identifiers numerically-aware (semver ordering)", () => {
    expect(comparePresetVersions("1.0.0-alpha.2", "1.0.0-alpha.10")).toBe(-1);
    expect(comparePresetVersions("1.0.0-alpha.1", "1.0.0-alpha.1")).toBe(0);
    expect(comparePresetVersions("1.0.0-alpha", "1.0.0-alpha.1")).toBe(-1);
    expect(comparePresetVersions("1.0.0-2", "1.0.0-alpha")).toBe(-1);
  });

  test("invalid local versions degrade to 0.0.0 and lose to anything newer", () => {
    expect(comparePresetVersions("", "0.0.1")).toBe(-1);
    expect(comparePresetVersions("bad", "0.0.1")).toBe(-1);
    expect(comparePresetVersions("bad", "bad")).toBe(0);
  });
});

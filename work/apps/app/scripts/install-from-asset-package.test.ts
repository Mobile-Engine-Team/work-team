import { beforeEach, describe, expect, mock, test } from "bun:test";

type SkillZipInstallCall = {
  projectDir: string;
  zipBytes: Uint8Array;
  options?: { id?: string; overwrite?: boolean };
};

const skillZipInstallCalls: SkillZipInstallCall[] = [];
const downloadCalls: Array<{ assetId: string; options?: { version: string } }> = [];
const presetInstallCalls: Array<{
  options: { overwrite: boolean; assetId?: string; packageVersion?: string };
}> = [];

mock.module("../src/react-app/domains/experts/asset-package-bridge", () => ({
  assetPackageBridge: {
    downloadAssetInstallPackage: async (
      assetId: string,
      options?: { version: string },
    ) => {
      downloadCalls.push({ assetId, options });
      return { zipBytes: new Uint8Array([0x50, 0x4b, 0x03, 0x04]) };
    },
    engineInstallPresetZipPackage: async (
      _projectDir: string,
      _zipBytes: Uint8Array,
      options: { overwrite: boolean; assetId?: string; packageVersion?: string },
    ) => {
      presetInstallCalls.push({ options });
      return { ok: true, primaryAgentId: "preset-agent" };
    },
    engineInstallSkillZipPackage: async (
      projectDir: string,
      zipBytes: Uint8Array,
      options?: { id?: string; overwrite?: boolean },
    ) => {
      skillZipInstallCalls.push({ projectDir, zipBytes, options });
      return { ok: true, id: "package-skill", action: "installed" };
    },
  },
}));

const {
  installExpertOrTeamFromAssetPackage,
  installSkillFromAssetPackageWithProgress,
  UNKNOWN_ASSET_PACKAGE_VERSION,
} = await import(
  "../src/react-app/domains/experts/install-from-asset-package"
);

beforeEach(() => {
  skillZipInstallCalls.length = 0;
  downloadCalls.length = 0;
  presetInstallCalls.length = 0;
});

test("keeps the unknown version in the receipt but omits it from the download", async () => {
  await installExpertOrTeamFromAssetPackage(
    "asset-without-version",
    "/workspace",
    UNKNOWN_ASSET_PACKAGE_VERSION,
  );

  expect(downloadCalls).toEqual([{ assetId: "asset-without-version", options: undefined }]);
  expect(presetInstallCalls).toEqual([{
    options: {
      overwrite: true,
      assetId: "asset-without-version",
      packageVersion: UNKNOWN_ASSET_PACKAGE_VERSION,
    },
  }]);
});

describe("asset skill package installation", () => {
  test("derives the installed id from the package instead of the asset catalog id", async () => {
    const skill: {
      id: string;
      name: string;
      category: string;
      source: string;
      description: string;
      trustLevel: string;
      allowedTools: string[];
      defaultEnabled: boolean;
      packaged: boolean;
    } = {
      id: "asset-catalog-288",
      name: "Issue 288 fixture",
      category: "test",
      source: "资产平台",
      description: "Valid package whose internal id differs from the catalog id",
      trustLevel: "official",
      allowedTools: [],
      defaultEnabled: false,
      packaged: true,
    };
    const installedId = await installSkillFromAssetPackageWithProgress(
      "asset-288",
      "/workspace",
      skill,
    );

    expect(installedId).toBe("package-skill");
    expect(skillZipInstallCalls).toHaveLength(1);
    expect(skillZipInstallCalls[0]?.projectDir).toBe("/workspace");
    expect(skillZipInstallCalls[0]?.options).toEqual({ overwrite: false });
  });

  test("preset dynamic update installs with overwrite:true and the cloud package version", async () => {
    await installSkillFromAssetPackageWithProgress(
      "asset-288",
      "/workspace",
      { id: "asset-catalog-288" },
      undefined,
      { version: "1.3.0", overwrite: true },
    );

    expect(downloadCalls).toEqual([
      { assetId: "asset-288", options: { version: "1.3.0" } },
    ]);
    expect(skillZipInstallCalls).toHaveLength(1);
    expect(skillZipInstallCalls[0]?.options).toEqual({ overwrite: true });
  });
});

import { describe, it } from "node:test";
import assert from "node:assert/strict";

import { buildUpdateRequest, OS_ARCH_MAP, resolveUpdateIdentity } from "./identity.mjs";

const PACKAGED_BUILD_INFO = {
  productVersion: "MW-V1.0.2",
  versionCode: 20260812000,
  appCode: "mobilework",
  os: "win32",
  arch: "x64",
  packageType: "exe",
  buildEnv: "uat",
};

const FAKE_CONSTANTS = {
  productVersion: "MW-V1.0.1",
  mobileworkVersion: { major: 1, minor: 0, patch: 1, releaseSequence: 7 },
};

/** 平台无关的包型桩：identity 测试聚焦身份字段，包型解析单独测 package-type.test.mjs。 */
const FIXED_PACKAGE_TYPE = () => "dmg";

describe("update identity", () => {
  it("resolves packaged identity from build-info.json（mac/win 包型走平台固定映射，不依赖注入）", async () => {
    const identity = await resolveUpdateIdentity({
      dev: false,
      readBuildInfoFile: async () => ({ ...PACKAGED_BUILD_INFO }),
    });
    assert.deepEqual(identity, {
      appCode: "mobilework",
      productVersion: "MW-V1.0.2",
      versionCode: 20260812000,
      platform: "win32",
      arch: "x64",
      packageType: "exe",
      env: "uat",
    });
  });

  it("falls back to prod env when buildEnv is missing from build-info", async () => {
    const { buildEnv: _buildEnv, ...withoutBuildEnv } = PACKAGED_BUILD_INFO;
    const identity = await resolveUpdateIdentity({
      dev: false,
      readBuildInfoFile: async () => ({ ...withoutBuildEnv }),
    });
    assert.equal(identity.env, "prod");
    assert.equal(identity.packageType, "exe");
  });

  it("passes baked packageType（缺省 null）to resolver in packaged mode", async () => {
    const { packageType: _packageType, ...withoutPackageType } = PACKAGED_BUILD_INFO;
    const seen = [];
    await resolveUpdateIdentity({
      dev: false,
      readBuildInfoFile: async () => ({ ...withoutPackageType }),
      resolvePackageType: (platform, baked) => {
        seen.push([platform, baked]);
        return "deb";
      },
    });
    await resolveUpdateIdentity({
      dev: false,
      readBuildInfoFile: async () => ({ ...PACKAGED_BUILD_INFO }),
      resolvePackageType: (platform, baked) => {
        seen.push([platform, baked]);
        return "deb";
      },
    });
    assert.deepEqual(seen, [["win32", null], ["win32", "exe"]]);
  });

  it("rejects when build-info.json is missing in packaged mode", async () => {
    await assert.rejects(
      resolveUpdateIdentity({ dev: false, readBuildInfoFile: async () => null }),
      /build-info\.json missing in packaged mode/,
    );
  });

  it("rejects when packaged build-info misses required fields", async () => {
    await assert.rejects(
      resolveUpdateIdentity({
        dev: false,
        readBuildInfoFile: async () => ({ productVersion: "x" }),
      }),
      /misses appCode\/productVersion\/versionCode\/os\/arch/,
    );
  });

  it("resolves dev identity from constants.json + MOBILEWORK_ENV", async (t) => {
    const previous = process.env.MOBILEWORK_ENV;
    process.env.MOBILEWORK_ENV = "uat";
    t.after(() => {
      if (previous === undefined) delete process.env.MOBILEWORK_ENV;
      else process.env.MOBILEWORK_ENV = previous;
    });
    const identity = await resolveUpdateIdentity({
      dev: true,
      readConstantsFile: async () => ({ ...FAKE_CONSTANTS }),
      resolvePackageType: FIXED_PACKAGE_TYPE,
    });
    assert.deepEqual(identity, {
      appCode: "mobilework-public-uat",
      productVersion: "MW-V1.0.1",
      versionCode: 7,
      platform: process.platform,
      arch: process.arch,
      packageType: "dmg",
      env: "dev",
    });
  });

  it("dev identity defaults appCode to prod packageName without MOBILEWORK_ENV", async (t) => {
    const previous = process.env.MOBILEWORK_ENV;
    delete process.env.MOBILEWORK_ENV;
    t.after(() => {
      if (previous === undefined) return;
      process.env.MOBILEWORK_ENV = previous;
    });
    const identity = await resolveUpdateIdentity({
      dev: true,
      readConstantsFile: async () => ({ ...FAKE_CONSTANTS }),
      resolvePackageType: FIXED_PACKAGE_TYPE,
    });
    assert.equal(identity.appCode, "mobilework-public");
  });

  it("rejects when dev constants miss productVersion or releaseSequence", async () => {
    await assert.rejects(
      resolveUpdateIdentity({
        dev: true,
        readConstantsFile: async () => ({}),
        resolvePackageType: FIXED_PACKAGE_TYPE,
      }),
      /productVersion is empty/,
    );
    await assert.rejects(
      resolveUpdateIdentity({
        dev: true,
        readConstantsFile: async () => ({ productVersion: "v1", mobileworkVersion: {} }),
        resolvePackageType: FIXED_PACKAGE_TYPE,
      }),
      /releaseSequence is invalid/,
    );
  });

  it("default dev constants reader resolves the repo-root constants.json (dev 全链路用)", async () => {
    // 走默认读取函数:仓库根 constants.json 必须能被定位(曾因层级少算一级指向
    // apps/constants.json 导致 dev 下 setupUpdateCoordinator 直接失败)。
    const identity = await resolveUpdateIdentity({ dev: true });
    assert.ok(identity.productVersion);
    assert.ok(identity.versionCode > 0);
    assert.ok(identity.packageType);
  });
});

describe("buildUpdateRequest（最新云端协议请求体）", () => {
  const IDENTITY = {
    appCode: "mobilework",
    productVersion: "MW-V1.0.1",
    versionCode: 7,
    platform: "darwin",
    arch: "arm64",
    packageType: "dmg",
    env: "uat",
  };

  it("组装协议请求体：osPlatform 映射 + osArch + osVersion + packageType + currentVersion", () => {
    const request = buildUpdateRequest(IDENTITY, {
      userId: "U10001",
      deviceId: "DEV-1",
      osVersion: "15.6.0",
    });
    assert.deepEqual(request, {
      userId: "U10001",
      deviceId: "DEV-1",
      appType: "pc_client",
      osPlatform: "macOS",
      osArch: "arm64",
      osVersion: "15.6.0",
      packageType: "dmg",
      currentVersion: "MW-V1.0.1",
    });
  });

  it("x64 映射为协议 amd64，其余架构按映射表", () => {
    assert.equal(
      buildUpdateRequest({ ...IDENTITY, platform: "win32", arch: "x64", packageType: "exe" }, { userId: "u", deviceId: "d" }).osArch,
      "amd64",
    );
    assert.equal(
      buildUpdateRequest({ ...IDENTITY, arch: "arm64" }, { userId: "u", deviceId: "d" }).osArch,
      "arm64",
    );
  });

  it("osPlatform 映射 darwin/win32/linux → macOS/Windows/Linux", () => {
    assert.equal(buildUpdateRequest({ ...IDENTITY, platform: "darwin" }, { userId: "u", deviceId: "d" }).osPlatform, "macOS");
    assert.equal(buildUpdateRequest({ ...IDENTITY, platform: "win32" }, { userId: "u", deviceId: "d" }).osPlatform, "Windows");
    assert.equal(buildUpdateRequest({ ...IDENTITY, platform: "linux" }, { userId: "u", deviceId: "d" }).osPlatform, "Linux");
  });

  it("未知平台/架构回落为原始值，osVersion 缺省 null", () => {
    const request = buildUpdateRequest(
      { ...IDENTITY, platform: "freebsd", arch: "sparc", packageType: "bin" },
      { userId: "u", deviceId: "d" },
    );
    assert.equal(request.osPlatform, "freebsd");
    assert.equal(request.osArch, "sparc");
    assert.equal(request.osVersion, null);
  });

  it("userId/deviceId 允许为 null（未登录/未生成时）", () => {
    const request = buildUpdateRequest(IDENTITY, { userId: null, deviceId: null });
    assert.equal(request.userId, null);
    assert.equal(request.deviceId, null);
  });

  it("OS_ARCH_MAP 覆盖 node 架构", () => {
    assert.equal(OS_ARCH_MAP.x64, "amd64");
    assert.equal(OS_ARCH_MAP.arm64, "arm64");
    assert.equal(OS_ARCH_MAP.ia32, "386");
    assert.equal(OS_ARCH_MAP.arm, "arm");
  });
});

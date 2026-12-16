import { describe, it } from "node:test";
import assert from "node:assert/strict";

import {
  detectLinuxPackageType,
  LINUX_PACKAGE_TYPES,
  PACKAGE_TYPE_BY_PLATFORM,
  resolvePackageType,
} from "./package-type.mjs";

describe("PACKAGE_TYPE_BY_PLATFORM", () => {
  it("mac/win 平台固定包型（linux 不在此映射，走运行时探测）", () => {
    assert.equal(PACKAGE_TYPE_BY_PLATFORM.darwin, "dmg");
    assert.equal(PACKAGE_TYPE_BY_PLATFORM.win32, "exe");
    assert.ok(!("linux" in PACKAGE_TYPE_BY_PLATFORM));
  });

  it("linux 三种包型即协议允许值", () => {
    assert.deepEqual(LINUX_PACKAGE_TYPES, ["deb", "rpm", "AppImage"]);
  });
});

describe("resolvePackageType", () => {
  it("mac/win 恒为平台固定值，忽略 baked/env 覆盖", () => {
    assert.equal(resolvePackageType("darwin", { baked: "zip", env: {} }), "dmg");
    assert.equal(resolvePackageType("win32", { baked: "msi", env: {} }), "exe");
  });

  it("linux:env 覆盖优先（联调用），非法值忽略", () => {
    assert.equal(
      resolvePackageType("linux", { env: { MOBILEWORK_UPDATE_PACKAGE_TYPE: "AppImage" }, existsImpl: () => true }),
      "AppImage",
    );
    assert.equal(
      resolvePackageType("linux", { env: { MOBILEWORK_UPDATE_PACKAGE_TYPE: "tar" }, existsImpl: () => false }),
      "deb", // 非法覆盖忽略 → 探测不到 → 回落 deb
    );
  });

  it("linux:打包期 baked 值次之（预留按包型分构建）", () => {
    assert.equal(resolvePackageType("linux", { baked: "rpm", env: {}, existsImpl: () => false }), "rpm");
  });

  it("linux:运行时探测优先级 AppImage 环境变量 > dpkg > rpm", () => {
    assert.equal(
      resolvePackageType("linux", { env: { APPIMAGE: "/tmp/mobilework.AppImage" }, existsImpl: () => true }),
      "AppImage",
    );
    assert.equal(resolvePackageType("linux", { env: {}, existsImpl: (p) => p === "/var/lib/dpkg/status" }), "deb");
    assert.equal(resolvePackageType("linux", { env: {}, existsImpl: (p) => p === "/var/lib/rpm" }), "rpm");
  });

  it("linux:都探测不到回落 deb", () => {
    assert.equal(resolvePackageType("linux", { env: {}, existsImpl: () => false }), "deb");
  });
});

describe("detectLinuxPackageType", () => {
  it("APPIMAGE 环境变量 → AppImage", () => {
    assert.equal(detectLinuxPackageType({ env: { APPIMAGE: "/opt/app/mobilework.AppImage" }, existsImpl: () => false }), "AppImage");
  });

  it("dpkg 数据库存在 → deb；rpm 数据库存在 → rpm", () => {
    assert.equal(
      detectLinuxPackageType({ env: {}, existsImpl: (p) => p === "/var/lib/dpkg/status" }),
      "deb",
    );
    assert.equal(
      detectLinuxPackageType({ env: {}, existsImpl: (p) => p === "/var/lib/rpm" }),
      "rpm",
    );
  });

  it("无任何信号 → null（回落由 resolvePackageType 决定）", () => {
    assert.equal(detectLinuxPackageType({ env: {}, existsImpl: () => false }), null);
  });
});

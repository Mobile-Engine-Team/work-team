import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  compareProductVersions,
  formatProductVersion,
  isProductVersionNewer,
  parseProductVersion,
} from "./product-version.mjs";

describe("product version", () => {
  it("解析 MW-Vx.y.z：MW-V / MV-V / V / 裸 x.y.z 等价", () => {
    for (const value of ["MW-V1.0.1", "MV-V1.0.1", "V1.0.1", "1.0.1", "  MW-V1.0.1  "]) {
      assert.deepEqual(
        parseProductVersion(value),
        { major: 1, minor: 0, patch: 1 },
        `应解析 ${String(value)}`,
      );
    }
    assert.deepEqual(parseProductVersion("MW-V2.10.30"), { major: 2, minor: 10, patch: 30 });
    assert.deepEqual(parseProductVersion("MW-V0.0.1"), { major: 0, minor: 0, patch: 1 });
    assert.equal(
      compareProductVersions("MV-V1.0.1", "MW-V1.0.1"),
      0,
      "MW- 与 MV- 前缀手误互认，指向同一版本",
    );
  });

  it("格式化后统一为 MW-Vx.y.z", () => {
    assert.equal(formatProductVersion({ major: 1, minor: 0, patch: 1 }), "MW-V1.0.1");
    assert.equal(formatProductVersion({ major: 2, minor: 3, patch: 4 }), "MW-V2.3.4");
  });

  it("格式非法或非字符串 → null（不能用大小比较兜底）", () => {
    for (const value of [
      "",
      "1.0",
      "1.0.1.1",
      "1.0.x",
      "mw-v1.0.1",
      "MW-1.0.1",
      "MV-1.0.1",
      "MW-V 1.0.1",
      "JZA-MW-2026.01.02",
      "MW-V1.0.1-0803fix",
      null,
      undefined,
      42,
    ]) {
      assert.equal(parseProductVersion(value), null, `应拒绝 ${String(value)}`);
    }
    assert.equal(compareProductVersions("MW-V1.0.1", "bad"), null);
    assert.equal(compareProductVersions("bad", "MW-V1.0.1"), null);
    assert.equal(compareProductVersions(null, null), null);
  });

  it("按 major/minor/patch 数值排序", () => {
    assert.equal(compareProductVersions("MW-V1.0.2", "MW-V1.0.1"), 1);
    assert.equal(compareProductVersions("MW-V1.1.0", "MW-V1.0.9"), 1);
    assert.equal(compareProductVersions("MW-V2.0.0", "MW-V1.9.9"), 1);
    assert.equal(compareProductVersions("MW-V0.0.1", "MW-V1.0.1"), -1);
    assert.equal(compareProductVersions("MW-V1.0.1", "1.0.1"), 0);
    assert.equal(compareProductVersions("MW-V1.10.0", "MW-V1.9.0"), 1);
    assert.equal(compareProductVersions("MW-V1.0.1", "MW-V1.0.1"), 0);
  });

  it("isProductVersionNewer 只在严格更新时为 true", () => {
    assert.equal(isProductVersionNewer("MW-V1.0.2", "MW-V1.0.1"), true);
    assert.equal(isProductVersionNewer("MW-V1.0.2", "MW-V1.0.2"), false);
    assert.equal(isProductVersionNewer("MW-V1.0.1", "MW-V1.0.2"), false);
    assert.equal(isProductVersionNewer("MW-V2.0.0", "MW-V1.9.9"), true);
    assert.equal(isProductVersionNewer("bad", "MW-V1.0.1"), null);
  });

  it("旧 JZA-MW 版本线不再兼容", () => {
    for (const value of [
      "JZA-MW-2026.01.02",
      "JZA-MW-2026.01.02-0803fix",
      "JZA-MW-2026.01.02-sp01",
    ]) {
      assert.equal(parseProductVersion(value), null, `应拒绝旧版本号 ${value}`);
    }
  });
});

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";

import { readBuildIdSync, readProductVersionSync } from "./build-info.mjs";

function withTempDir(fn) {
  const dir = mkdtempSync(path.join(os.tmpdir(), "build-info-test-"));
  try {
    return fn(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

describe("readProductVersionSync", () => {
  it("returns productVersion from the first readable build-info.json candidate", () => {
    withTempDir((dir) => {
      const missing = path.join(dir, "missing", "build-info.json");
      const stamped = path.join(dir, "build-info.json");
      writeFileSync(stamped, JSON.stringify({ productVersion: "MW-V1.0.5" }));
      assert.equal(
        readProductVersionSync({ candidates: [missing, stamped], constantsPath: missing }),
        "MW-V1.0.5",
      );
    });
  });

  it("skips candidates with invalid JSON or blank productVersion", () => {
    withTempDir((dir) => {
      const corrupt = path.join(dir, "corrupt.json");
      const blank = path.join(dir, "blank.json");
      const valid = path.join(dir, "valid.json");
      writeFileSync(corrupt, "{ not json");
      writeFileSync(blank, JSON.stringify({ productVersion: "  " }));
      writeFileSync(valid, JSON.stringify({ productVersion: "MW-V1.0.4" }));
      assert.equal(
        readProductVersionSync({ candidates: [corrupt, blank, valid], constantsPath: corrupt }),
        "MW-V1.0.4",
      );
    });
  });

  it("falls back to constants.json when no candidate yields a version", () => {
    withTempDir((dir) => {
      const missing = path.join(dir, "missing.json");
      const constants = path.join(dir, "constants.json");
      writeFileSync(constants, JSON.stringify({ productVersion: "MW-V1.0.7" }));
      assert.equal(
        readProductVersionSync({ candidates: [missing], constantsPath: constants }),
        "MW-V1.0.7",
      );
    });
  });

  it("returns null when every source is unreadable", () => {
    withTempDir((dir) => {
      const missing = path.join(dir, "missing.json");
      assert.equal(
        readProductVersionSync({ candidates: [missing], constantsPath: missing }),
        null,
      );
    });
  });

  it("resolves the real repo constants.json with default options (dev fallback)", () => {
    // 不打 build-info.json stamp 的 dev checkout 下，默认路径必须回落到仓库根
    // constants.json 并给出 MW-V* 版本。
    const version = readProductVersionSync({ candidates: [] });
    assert.match(version, /^MW-V/);
  });
});

describe("readProductVersionSync 默认打包态推断", () => {
  /** process.resourcesPath 在 node --test 下不存在；逐用例注入并在退出时还原。 */
  function withResourcesPath(dir, fn) {
    const prev = Object.getOwnPropertyDescriptor(process, "resourcesPath");
    Object.defineProperty(process, "resourcesPath", { configurable: true, value: dir });
    try {
      return fn();
    } finally {
      if (prev === undefined) Reflect.deleteProperty(process, "resourcesPath");
      else Object.defineProperty(process, "resourcesPath", prev);
    }
  }

  it("resourcesPath 下存在 app.asar（打包态）→ 读包内 stamp", () => {
    // 回归：打包态曾按 resourcesPath 字符串包含 "app.asar" 推断，恒为 false，
    // 候选落到 asar 内不存在路径，MW_REPORT_APP_VERSION 注入空串 → 上报 appVersion 恒 N/A。
    withTempDir((dir) => {
      writeFileSync(path.join(dir, "app.asar"), "");
      writeFileSync(
        path.join(dir, "build-info.json"),
        JSON.stringify({ productVersion: "MW-V1.0.7" }),
      );
      withResourcesPath(dir, () => {
        assert.equal(readProductVersionSync(), "MW-V1.0.7");
      });
    });
  });

  it("resourcesPath 下无 app.asar（dev）→ 不读该目录的 build-info.json", () => {
    withTempDir((dir) => {
      writeFileSync(
        path.join(dir, "build-info.json"),
        JSON.stringify({ productVersion: "JZA-DEV-SHOULD-NOT-BE-READ" }),
      );
      withResourcesPath(dir, () => {
        assert.notEqual(readProductVersionSync(), "JZA-DEV-SHOULD-NOT-BE-READ");
      });
    });
  });
});

describe("readBuildIdSync", () => {
  it("returns buildId from the first candidate that has one", () => {
    withTempDir((dir) => {
      const blank = path.join(dir, "blank.json");
      const stamped = path.join(dir, "build-info.json");
      writeFileSync(blank, JSON.stringify({ productVersion: "MW-V1.0.5" }));
      writeFileSync(
        stamped,
        JSON.stringify({ productVersion: "MW-V1.0.5", buildId: "MW-V1.0.5-abc1234" }),
      );
      assert.equal(readBuildIdSync({ candidates: [blank, stamped] }), "MW-V1.0.5-abc1234");
    });
  });

  it("returns null on an unstamped checkout instead of falling back to constants.json", () => {
    // constants.json 里没有构建身份可言,刻意不回落 —— 由调用方降级到 productVersion。
    withTempDir((dir) => {
      const missing = path.join(dir, "missing.json");
      assert.equal(readBuildIdSync({ candidates: [missing] }), null);
      assert.equal(readBuildIdSync({ candidates: [] }), null);
    });
  });
});

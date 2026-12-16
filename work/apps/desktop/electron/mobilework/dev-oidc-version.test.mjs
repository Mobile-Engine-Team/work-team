// Unit tests for resolveDevOidcVersion / isDisabledDevOidcVersion —
// dev 启动期 OIDC 版本覆盖解析（默认启用）。
//
// 覆盖：
// - env 未设置 → 内置默认高版本号（默认启用，无需传参）
// - MOBILEWORK_DEV_OIDC_VERSION 注入自定义值 → 原样使用（验证通道）
// - off/false/0（不区分大小写）→ 空串（关闭覆盖，用真实版本）

import { describe, it } from "node:test";
import assert from "node:assert/strict";

import {
  isDisabledDevOidcVersion,
  MOBILEWORK_DEV_OIDC_VERSION_DEFAULT,
  MOBILEWORK_DEV_OIDC_VERSION_ENV,
  resolveDevOidcVersion,
} from "./dev-oidc-version.mjs";

describe("isDisabledDevOidcVersion", () => {
  it("recognizes off/false/0 case-insensitively with surrounding whitespace", () => {
    for (const value of ["off", "OFF", "Off", "false", "FALSE", "0", " off ", "\t0\n"]) {
      assert.equal(isDisabledDevOidcVersion(value), true, `value=${JSON.stringify(value)} must be disabled`);
    }
  });

  it("treats version strings, empty and missing values as not disabled", () => {
    for (const value of ["MW-V9.99.99", "dev-test", "", "   ", undefined]) {
      assert.equal(isDisabledDevOidcVersion(value), false, `value=${JSON.stringify(value)} must not be disabled`);
    }
  });
});

describe("resolveDevOidcVersion", () => {
  it("defaults to the built-in high version when the env is not set", () => {
    assert.equal(resolveDevOidcVersion({}), MOBILEWORK_DEV_OIDC_VERSION_DEFAULT);
  });

  it("uses the injected env version when set (verification channel)", () => {
    const env = { [MOBILEWORK_DEV_OIDC_VERSION_ENV]: "MW-V9.99.99" };
    assert.equal(resolveDevOidcVersion(env), "MW-V9.99.99");
  });

  it("trims surrounding whitespace from the injected env value", () => {
    const env = { [MOBILEWORK_DEV_OIDC_VERSION_ENV]: "  MW-V9.99.99  " };
    assert.equal(resolveDevOidcVersion(env), "MW-V9.99.99");
  });

  it("falls back to the default when the env value is blank", () => {
    const env = { [MOBILEWORK_DEV_OIDC_VERSION_ENV]: "   " };
    assert.equal(resolveDevOidcVersion(env), MOBILEWORK_DEV_OIDC_VERSION_DEFAULT);
  });

  it("disables the override with off/false/0 (case-insensitive)", () => {
    for (const value of ["off", "OFF", "false", "FALSE", "0"]) {
      const env = { [MOBILEWORK_DEV_OIDC_VERSION_ENV]: value };
      assert.equal(resolveDevOidcVersion(env), "", `env=${value} must disable the override`);
    }
  });

  it("passes other values through as a literal version (no hidden semantics)", () => {
    const env = { [MOBILEWORK_DEV_OIDC_VERSION_ENV]: "dev-test" };
    assert.equal(resolveDevOidcVersion(env), "dev-test");
  });
});

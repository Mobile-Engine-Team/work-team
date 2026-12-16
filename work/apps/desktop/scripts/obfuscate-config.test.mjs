import assert from "node:assert/strict";
import test from "node:test";

import {
  DEFAULT_OBFUSCATE_LEVEL,
  OBFUSCATE_LEVELS,
  OBFUSCATE_SEED,
  resolveObfuscateConfig,
} from "./obfuscate-config.mjs";

test("缺省为 on，显式 off 仍保留 L0 清理", () => {
  const config = resolveObfuscateConfig({});
  assert.equal(config.level, DEFAULT_OBFUSCATE_LEVEL);
  assert.equal(config.enabled, true);
  assert.equal(config.seed, OBFUSCATE_SEED);
  assert.match(config.description, /全部开启/);
  assert.match(resolveObfuscateConfig({ MOBILEWORK_OBFUSCATE: "off" }).description, /L0/);
});

test("空字符串按缺省处理", () => {
  assert.equal(resolveObfuscateConfig({ MOBILEWORK_OBFUSCATE: "   " }).level, "on");
});

test("大小写与空白不敏感", () => {
  const config = resolveObfuscateConfig({ MOBILEWORK_OBFUSCATE: " ON " });
  assert.equal(config.level, "on");
  assert.equal(config.enabled, true);
});

test("on 一次开启完整链路并给出可读说明", () => {
  const config = resolveObfuscateConfig({ MOBILEWORK_OBFUSCATE: "on" });
  assert.equal(config.enabled, true);
  assert.match(config.description, /压缩/);
  assert.match(config.description, /字符串/);
});

test("显式 off 关闭混淆", () => {
  const config = resolveObfuscateConfig({ MOBILEWORK_OBFUSCATE: "off" });
  assert.equal(config.level, "off");
  assert.equal(config.enabled, false);
});

test("l1 / l2 旧档位直接失败，不再保留中间态", () => {
  for (const legacy of ["l1", "l2"]) {
    assert.throws(
      () => resolveObfuscateConfig({ MOBILEWORK_OBFUSCATE: legacy }),
      /已不再支持；开关只有 off \| on/,
    );
  }
});

test("非法值直接失败，不静默回落", () => {
  assert.throws(
    () => resolveObfuscateConfig({ MOBILEWORK_OBFUSCATE: "l3" }),
    /MOBILEWORK_OBFUSCATE="l3" 不支持/,
  );
});

test("开关清单与默认值保持稳定", () => {
  assert.deepEqual(OBFUSCATE_LEVELS, ["off", "on"]);
  assert.equal(DEFAULT_OBFUSCATE_LEVEL, "on");
});

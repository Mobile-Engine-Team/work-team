// 组件版本解析与比较（需求 4.1/4.2 的「本地版本与云端版本比对」）。
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import {
  COMPONENT_VERSION_FILE,
  compareVersions,
  isVersionOutdated,
  normalizeVersion,
  readInstalledVersion,
  writeInstalledVersion,
} from "./component-version.mjs";

test("normalizeVersion 接受常见写法并拒绝脏数据", () => {
  assert.equal(normalizeVersion("25.2.1.2"), "25.2.1.2");
  assert.equal(normalizeVersion("  v25.2.1 "), "25.2.1");
  assert.equal(normalizeVersion("25.2.1-2"), "25.2.1-2");
  assert.equal(normalizeVersion(""), null);
  assert.equal(normalizeVersion("   "), null);
  assert.equal(normalizeVersion(null), null);
  assert.equal(normalizeVersion(25), null);
  assert.equal(normalizeVersion("版本25"), null);
  assert.equal(normalizeVersion("25.2.1/../../etc"), null);
});

test("compareVersions 按段比较，缺段补 0", () => {
  assert.equal(compareVersions("25.2.1", "25.2.1"), 0);
  assert.equal(compareVersions("25.2", "25.2.0"), 0);
  assert.equal(compareVersions("25.2.2", "25.2.1"), 1);
  assert.equal(compareVersions("25.2.1", "25.10.1"), -1);
  assert.equal(compareVersions("24.8.4.2", "25.2.1.2"), -1);
  assert.equal(compareVersions("", "25.2.1"), null);
  assert.equal(compareVersions("25.2.1", null), null);
});

test("isVersionOutdated 只在两侧都能解析且本地更低时为真", () => {
  assert.equal(isVersionOutdated("24.8.4.2", "25.2.1.2"), true);
  assert.equal(isVersionOutdated("25.2.1.2", "25.2.1.2"), false);
  assert.equal(isVersionOutdated("25.2.2", "25.2.1"), false);
  // 本地版本未知（一阶段随包解压出来的旧组件）不催促更新。
  assert.equal(isVersionOutdated(null, "25.2.1.2"), false);
  // 云端没版本 → 没有比对依据。
  assert.equal(isVersionOutdated("24.8.4.2", ""), false);
});

test("版本文件读写：无文件返回 null，写后可读回，脏内容不外泄", async () => {
  const dir = await mkdtemp(join(tmpdir(), "mw-component-version-"));
  try {
    assert.equal(await readInstalledVersion(dir), null);

    assert.equal(await writeInstalledVersion(dir, "v25.2.1.2"), "25.2.1.2");
    assert.match(await readFile(join(dir, COMPONENT_VERSION_FILE), "utf8"), /^25\.2\.1\.2\n$/);
    assert.equal(await readInstalledVersion(dir), "25.2.1.2");

    await writeFile(join(dir, COMPONENT_VERSION_FILE), "not-a-version\n", "utf8");
    assert.equal(await readInstalledVersion(dir), null);

    // 版本不可解析时不写文件（不落假版本）。
    const emptyDir = await mkdtemp(join(tmpdir(), "mw-component-version-empty-"));
    try {
      assert.equal(await writeInstalledVersion(emptyDir, ""), null);
      assert.equal(await readInstalledVersion(emptyDir), null);
    } finally {
      await rm(emptyDir, { recursive: true, force: true });
    }
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

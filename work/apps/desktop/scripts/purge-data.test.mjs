import test from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { publicDataTargets } from "./purge-data.mjs";

for (const platform of ["darwin", "linux", "win32"]) {
  test(`${platform} 清理目标覆盖三个渠道，不包含独立引擎目录`, () => {
    const paths = platform === "win32" ? path.win32 : path.posix;
    const home = platform === "win32" ? "C:\\Users\\用户 名" : "/users/用户 名";
    const targets = publicDataTargets({ home, platform });
    for (const name of ["cmcc/.mobilework", "cmcc/.mobilework_uat", "cmcc/.mobilework_dev", "cmcc/MobileWork", "cmcc/MobileWork_uat", "cmcc/MobileWork_dev"]) {
      assert.ok(targets.includes(paths.join(home, name)), name);
    }
    for (const target of targets) {
      assert.ok(![".opencode", ".openwork", ".mobilework", "opencode"].includes(paths.basename(target)) || target.includes("cmcc"));
      assert.notEqual(target, paths.join(home, "cmcc"));
    }
    assert.equal(new Set(targets).size, targets.length);
    assert.ok(targets.some(target => paths.basename(target) === "MobileWork_UAT"));
  });
}

test("平台配置根可覆盖，但不把配置根本身加入删除范围", () => {
  const targets = publicDataTargets({ home: "/home/test", platform: "linux", env: { XDG_CONFIG_HOME: "/custom/config", XDG_CACHE_HOME: "/custom/cache" } });
  assert.ok(targets.includes("/custom/config/com.chinamobile.mobilework"));
  assert.ok(targets.includes("/custom/cache/MobileWork"));
  assert.ok(!targets.includes("/custom/config"));
  assert.ok(!targets.includes("/custom/cache"));
});

import { describe, it } from "node:test";
import assert from "node:assert/strict";

import { detectUpgradedBuild } from "./upgrade-restart.mjs";

const running = { buildIdentity: "MW-V1.0.4-abc1234", productVersion: "MW-V1.0.4" };

describe("detectUpgradedBuild", () => {
  it("reports the version pair when the second instance carries a different build", () => {
    assert.deepEqual(
      detectUpgradedBuild(running, {
        buildIdentity: "MW-V1.0.5-def5678",
        productVersion: "MW-V1.0.5",
      }),
      { runningVersion: "MW-V1.0.4", incomingVersion: "MW-V1.0.5" },
    );
  });

  it("detects a same-version reinstall via the buildId shortSha", () => {
    // 同版本号重新出包:productVersion 一样,只有 buildId 的 shortSha 变了。
    assert.deepEqual(
      detectUpgradedBuild(running, {
        buildIdentity: "MW-V1.0.4-999ffff",
        productVersion: "MW-V1.0.4",
      }),
      { runningVersion: "MW-V1.0.4", incomingVersion: "MW-V1.0.4" },
    );
  });

  it("returns null for the same build (普通的重复双击图标)", () => {
    assert.equal(detectUpgradedBuild(running, { ...running }), null);
  });

  it("returns null when either side has no identity", () => {
    // dev / 未 stamp 的 checkout,以及不带 additionalData 的旧版本第二实例。
    assert.equal(detectUpgradedBuild(running, {}), null);
    assert.equal(detectUpgradedBuild(running, undefined), null);
    assert.equal(detectUpgradedBuild(running, { buildIdentity: "   " }), null);
    assert.equal(detectUpgradedBuild({}, { buildIdentity: "MW-V1.0.5-def5678" }), null);
  });

  it("ignores non-string payloads instead of throwing", () => {
    // additionalData 来自另一个进程,不可信。
    assert.equal(detectUpgradedBuild(running, "MW-V1.0.5"), null);
    assert.equal(detectUpgradedBuild(running, { buildIdentity: 42 }), null);
  });

  it("falls back to the identity when productVersion is absent", () => {
    assert.deepEqual(
      detectUpgradedBuild({ buildIdentity: "old-build" }, { buildIdentity: "new-build" }),
      { runningVersion: "old-build", incomingVersion: "new-build" },
    );
  });
});

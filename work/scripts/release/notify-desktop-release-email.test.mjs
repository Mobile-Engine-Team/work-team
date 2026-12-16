import assert from "node:assert/strict";
import test from "node:test";

import { buildReleaseEmail, formatBuildEnvLabel } from "./notify-desktop-release-email.mjs";

test("formatBuildEnvLabel includes PROD or UAT suffix", () => {
  assert.equal(formatBuildEnvLabel("prod"), "PROD");
  assert.equal(formatBuildEnvLabel("uat"), "UAT");
  assert.equal(formatBuildEnvLabel(" UAT "), "UAT");
  assert.throws(() => formatBuildEnvLabel("sit"), /Invalid build env/);
});

test("buildReleaseEmail points at the Actions run artifacts", () => {
  const email = buildReleaseEmail({
    productVersion: "MW-V1.0.1",
    buildEnv: "prod",
    runUrl: "https://github.com/org/repo/actions/runs/1",
    tag: "release/MW-V1.0.1-20260805143022-abc1234",
  });
  assert.match(email.subject, /PROD/);
  assert.match(email.text, /GitHub Actions Artifacts/);
  assert.match(email.text, /actions\/runs\/1/);
  assert.doesNotMatch(email.text, /腾讯云 COS/);
});

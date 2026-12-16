import assert from "node:assert/strict";
import test from "node:test";

import { normalizeEmbeddedBrowserUserAgent } from "./browser-user-agent.mjs";

const USER_AGENT_PREFIX =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko)";
const USER_AGENT_SUFFIX =
  "Chrome/134.0.6998.205 Electron/35.7.5 Safari/537.36";

for (const { applicationName, applicationProduct } of [
  { applicationName: "MobileWork", applicationProduct: "MobileWork/2026.1.3-10" },
  { applicationName: "MobileWork UAT", applicationProduct: "MobileWorkUAT/2026.1.3-10" },
  { applicationName: "MobileWork - Dev", applicationProduct: "MobileWork-Dev/2026.1.3-10" },
]) {
  test(`normalizes the ${applicationName} product token without changing the browser UA`, () => {
    const result = normalizeEmbeddedBrowserUserAgent(
      `${USER_AGENT_PREFIX} ${applicationProduct} ${USER_AGENT_SUFFIX}`,
      applicationName,
    );

    assert.equal(
      result,
      `${USER_AGENT_PREFIX} MWDesktop/2026.1.3-10 ${USER_AGENT_SUFFIX}`,
    );
    assert.equal(/Mobile/i.test(result), false);
  });
}

test("normalization is idempotent", () => {
  const userAgent = `${USER_AGENT_PREFIX} MWDesktop/2026.1.3-10 ${USER_AGENT_SUFFIX}`;

  assert.equal(
    normalizeEmbeddedBrowserUserAgent(userAgent, "MobileWork UAT"),
    userAgent,
  );
});

test("an unexpected mobile marker fails instead of silently restoring the CAPTCHA bug", () => {
  assert.throws(
    () => normalizeEmbeddedBrowserUserAgent(
      `${USER_AGENT_PREFIX} Mobile Safari/537.36`,
      "MobileWork UAT",
    ),
    /still identifies as mobile/,
  );
});

import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import { resolveTrustedMobileworkContext } from "./trusted-mobilework-context.mjs";

test("pins packaged context to build-info and derives the gateway from trusted config", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "mobilework-packaged-defaults-"));
  try {
    const resources = path.join(root, "resources");
    await mkdir(resources, { recursive: true });
    await writeFile(path.join(resources, "build-info.json"), JSON.stringify({ buildEnv: "prod" }));
    const context = resolveTrustedMobileworkContext({
      resourcesPath: resources,
      environmentHint: "uat",
      trustedDemoEnv: { CMCC_BASE: "https://trusted.example.test/api" },
    });
    assert.deepEqual(context, {
      MOBILEWORK_ENV_NAME: "prod",
      MOBILEWORK_GATEWAY_BASE: "https://trusted.example.test",
    });
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("uses the explicit development selector when no packaged build-info exists", () => {
  assert.deepEqual(
    resolveTrustedMobileworkContext({
      environmentHint: "UAT",
      trustedDemoEnv: { OIDC_BASE_URL: "http://uat.example.test/oidc" },
    }),
    {
      MOBILEWORK_ENV_NAME: "uat",
      MOBILEWORK_GATEWAY_BASE: "http://uat.example.test",
    },
  );
});

test("preserves the shared gateway precedence and returns only canonical context values", () => {
  assert.deepEqual(resolveTrustedMobileworkContext({
    environmentHint: "uat",
    trustedDemoEnv: {
      MOBILEWORK_GATEWAY_BASE: "https://canonical.example.test/",
      CMCC_BASE: "https://cmcc.example.test",
      OIDC_BASE_URL: "https://oidc.example.test/oidc",
      JWT: "opaque-token-canary",
    },
  }), {
    MOBILEWORK_ENV_NAME: "uat",
    MOBILEWORK_GATEWAY_BASE: "https://canonical.example.test",
  });
});

test("does not invent a gateway or a supported environment from missing configuration", () => {
  assert.deepEqual(resolveTrustedMobileworkContext(), {});
  assert.deepEqual(resolveTrustedMobileworkContext({ environmentHint: "uat" }), {
    MOBILEWORK_ENV_NAME: "uat",
  });
  assert.deepEqual(resolveTrustedMobileworkContext({ environmentHint: "staging" }), {});
  assert.deepEqual(resolveTrustedMobileworkContext({
    environmentHint: "uat",
    requireBuildInfo: true,
    trustedDemoEnv: { CMCC_BASE: "https://trusted.example.test" },
  }), { MOBILEWORK_GATEWAY_BASE: "https://trusted.example.test" });
});

test("rejects known deployment conflicts before distributing context to any consumer", () => {
  for (const [environmentHint, CMCC_BASE] of [
    ["uat", "https://172.16.251.159"],
    ["prod", "https://172.21.159.16"],
  ]) {
    assert.deepEqual(resolveTrustedMobileworkContext({ environmentHint, trustedDemoEnv: { CMCC_BASE } }), {});
  }
});

test("does not fall back to an ambient selector when packaged build-info is invalid", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "mobilework-packaged-defaults-"));
  try {
    const resources = path.join(root, "resources");
    await mkdir(resources, { recursive: true });
    await writeFile(path.join(resources, "build-info.json"), "{ invalid");
    assert.deepEqual(
      resolveTrustedMobileworkContext({
        resourcesPath: resources,
        environmentHint: "uat",
        requireBuildInfo: true,
        trustedDemoEnv: { CMCC_BASE: "https://trusted.example.test" },
      }),
      { MOBILEWORK_GATEWAY_BASE: "https://trusted.example.test" },
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

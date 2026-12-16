import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { AUTH_BOOTSTRAP_SCRUB_NAMES } from "@openwork/types/skill-auth-env";

import {
  MOBILEWORK_AUTH_INTERNAL_ENV_KEYS,
  MOBILEWORK_AUTH_MANAGED_ENV_KEYS,
  isMobileworkAuthManagedEnvKey,
  parseDemoEnv,
  stripMobileworkAuthManagedEnv,
} from "./demo-env.mjs";

describe("demo env auth boundary", () => {
  it("uses the shared bootstrap cleanup names, not a cloud allowlist", () => {
    assert.equal(MOBILEWORK_AUTH_MANAGED_ENV_KEYS, AUTH_BOOTSTRAP_SCRUB_NAMES);
    assert.equal(
      new Set(MOBILEWORK_AUTH_MANAGED_ENV_KEYS.map((key) => key.toUpperCase())).size,
      MOBILEWORK_AUTH_MANAGED_ENV_KEYS.length,
    );
    assert.equal(isMobileworkAuthManagedEnvKey("jwt"), true);
    assert.equal(isMobileworkAuthManagedEnvKey("MoBiLeWoRk_StAfF_uId"), true);
    assert.equal(MOBILEWORK_AUTH_INTERNAL_ENV_KEYS.length, 4);
    assert.equal(isMobileworkAuthManagedEnvKey("mobilework_skill_cloud_config_enabled"), true);
    assert.equal(
      isMobileworkAuthManagedEnvKey("mobilework_packaged_defaults_payload_path"),
      true,
    );
    assert.equal(
      isMobileworkAuthManagedEnvKey("mobilework_call_assistant_pid_aes_key_hex"),
      true,
    );
    // 登录代次标记：内部键（store 写 process.env，managed-opencode 回填引擎）。
    assert.equal(isMobileworkAuthManagedEnvKey("MOBILEWORK_AUTH_IDENTITY_GENERATION"), true);
  });

  it("filters managed and reserved values without dropping ordinary config", () => {
    assert.deepEqual(
      parseDemoEnv([
        "JWT=ambient-jwt",
        "mkt_rcmd_token=ambient-token",
        "ocr_url=https://untrusted.example.test/ocr",
        "transcribe_base_url=https://untrusted.example.test",
        "mobilework_staff_uid=retired-alias",
        "MOBILEWORK_PACKAGED_DEFAULTS_PAYLOAD_PATH=C:\\untrusted\\defaults.bin",
        "MOBILEWORK_CALL_ASSISTANT_PID_AES_KEY_HEX=00112233445566778899aabbccddeeff",
        "mobilework_token=internal",
        "MOBILEWORK_HOST_TOKEN=internal",
        "MOBILEWORK_DIR_NAME=untrusted-root",
        "MOBILEWORK_AUTH_IDENTITY_GENERATION=forged",
        "MOBILEWORK_DEPUTY_NUMBER=forged",
        "OPENCODE_CONFIG_CONTENT=untrusted-config",
        "mobile_coder_server_password=untrusted-password",
        "MOBILEWORK_ENV=uat",
        "CMCC_BASE=https://gateway.example.test",
      ].join("\n")),
      {
        CMCC_BASE: "https://gateway.example.test",
      },
    );
  });

  it("应用配置保留业务地址和关闭值，但不放行同前缀的宿主变量", () => {
    const config = {
      MOBILEWORK_DOMAIN_NAME: "https://portal.example.test",
      MOBILEWORK_CLOUD_WEB_ORIGIN: "https://feedback.example.test",
      MOBILEWORK_UPDATE_DOWNLOAD_HOSTS: "downloads.example.test",
      MOBILEWORK_KNOWLEDGE_SYNC_ENABLED: "0",
      MOBILEWORK_KNOWLEDGE_SYNC_INTERVAL_MS: "12345",
      MOBILEWORK_ENABLE_CUSTOM_MODELS: "0",
      MOBILEWORK_OFFICIAL_MODELS_URL: "https://models.example.test/list",
      MOBILEWORK_ASSETS_API_BASE: "https://assets.example.test",
      MOBILEWORK_UPDATE_API_BASE: "https://updates.example.test",
      MOBILEWORK_UPDATE_PRELOGIN_CHECK_URL: "https://updates.example.test/prelogin",
      MOBILEWORK_UPDATE_AVAILABLE_VERSIONS_URL: "https://updates.example.test/available",
      MOBILEWORK_FEEDBACK_SUBMIT_URL: "https://feedback.example.test/submit",
      MOBILEWORK_CLOUD_CONFIG_API_BASE: "https://config.example.test/resolve",
      MOBILEWORK_VENUSGUARD_API_BASE: "https://guard.example.test",
      MOBILEWORK_VL_CREDENTIALS_INTERVAL_MS: "54321",
    };
    const raw = Object.entries(config).map(([key, value]) => `${key}="${value}"`).join("\n");
    assert.deepEqual(parseDemoEnv(`${raw}\nMOBILEWORK_TOKEN=forged\nMOBILE_CODER_CONFIG_DIR=/untrusted`), config);
  });

  it("cleans a final merged child environment case-insensitively", () => {
    const env = {
      PATH: "kept",
      JWT: "ambient-jwt",
      mKt_RcMd_ToKeN: "ambient-token",
      oCr_Url: "https://untrusted.example.test/ocr",
      transcribe_base_url: "https://untrusted.example.test",
      mobilework_staff_uid: "retired-alias",
      mobilework_packaged_defaults_payload_path: "C:\\untrusted\\defaults.bin",
      mobilework_call_assistant_pid_aes_key_hex: "ambient-key",
    };
    assert.equal(stripMobileworkAuthManagedEnv(env), env);
    assert.deepEqual(env, { PATH: "kept" });
  });
});

import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { AUTH_BOOTSTRAP_SCRUB_NAMES } from "@openwork/types/skill-auth-env";

import {
  EnvService,
  EnvStoreReadError,
  MOBILEWORK_AUTH_INTERNAL_ENV_KEYS,
  MOBILEWORK_AUTH_MANAGED_ENV_KEYS,
  isMobileworkAuthManagedEnvKey,
  isReservedEnvKey,
  isValidEnvKey,
} from "./env-file.js";

describe("env-file", () => {
  let dir: string;
  let path: string;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "openwork-env-"));
    path = join(dir, "env.json");
  });

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  function writeStoreFile(variables: Array<{ key: string; value: string }>) {
    writeFileSync(path, JSON.stringify({ schemaVersion: 1, updatedAt: Date.now(), variables }));
  }

  test("isValidEnvKey accepts POSIX names, rejects garbage", () => {
    expect(isValidEnvKey("ANTHROPIC_API_KEY")).toBe(true);
    expect(isValidEnvKey("_x")).toBe(true);
    expect(isValidEnvKey("GCLOUD_PROJECT")).toBe(true);
    expect(isValidEnvKey("1BAD")).toBe(false);
    expect(isValidEnvKey("has space")).toBe(false);
    expect(isValidEnvKey("has-dash")).toBe(false);
    expect(isValidEnvKey("")).toBe(false);
  });

  test("isReservedEnvKey blocks internal prefixes and auth-managed names case-insensitively", () => {
    expect(isReservedEnvKey("MOBILEWORK_TOKEN")).toBe(true);
    expect(isReservedEnvKey("mobilework_token")).toBe(true);
    expect(isReservedEnvKey("MOBILE_CODER_SERVER_PASSWORD")).toBe(true);
    expect(isReservedEnvKey("MOBILE_CODER_CONFIG_DIR")).toBe(true);
    expect(isReservedEnvKey("mobile_coder_config_content")).toBe(true);
    expect(isReservedEnvKey("jwt")).toBe(true);
    expect(isReservedEnvKey("ocr_url")).toBe(true);
    expect(isReservedEnvKey("transcribe_base_url")).toBe(true);
    expect(isReservedEnvKey("mobilework_staff_uid")).toBe(true);
    expect(isReservedEnvKey("mobilework_packaged_defaults_payload_path")).toBe(true);
    expect(isReservedEnvKey("mobilework_call_assistant_pid_aes_key_hex")).toBe(true);
    expect(isReservedEnvKey("ANTHROPIC_API_KEY")).toBe(false);
    expect(isReservedEnvKey("GCLOUD_PROJECT")).toBe(false);
  });

  test("bootstrap cleanup uses shared local and historical names, not a cloud allowlist", () => {
    expect(MOBILEWORK_AUTH_MANAGED_ENV_KEYS).toBe(AUTH_BOOTSTRAP_SCRUB_NAMES);
    expect(new Set(MOBILEWORK_AUTH_MANAGED_ENV_KEYS.map((key) => key.toUpperCase())).size).toBe(MOBILEWORK_AUTH_MANAGED_ENV_KEYS.length);
    expect(MOBILEWORK_AUTH_MANAGED_ENV_KEYS).toContain("MOBILEWORK_STAFF_UID");
    expect(MOBILEWORK_AUTH_INTERNAL_ENV_KEYS).toHaveLength(4);
    expect(isMobileworkAuthManagedEnvKey("mobilework_skill_cloud_config_enabled")).toBe(true);
    expect(isMobileworkAuthManagedEnvKey("MoBiLeWoRk_StAfF_uId")).toBe(true);
    expect(isMobileworkAuthManagedEnvKey("mobilework_packaged_defaults_payload_path")).toBe(true);
    expect(isMobileworkAuthManagedEnvKey("mobilework_call_assistant_pid_aes_key_hex")).toBe(true);
    // 登录代次标记：内部键，env.json 拒写、注入前剥离（managed-opencode 回填）。
    expect(isMobileworkAuthManagedEnvKey("MOBILEWORK_AUTH_IDENTITY_GENERATION")).toBe(true);
    expect(MOBILEWORK_AUTH_INTERNAL_ENV_KEYS).toContain("MOBILEWORK_AUTH_IDENTITY_GENERATION");
  });

  test("readForInjection returns a plain key/value map", async () => {
    writeStoreFile([
      { key: "A", value: "1" },
      { key: "B", value: "2" },
    ]);
    const injected = await EnvService.readForInjection(path);
    expect(injected).toEqual({ A: "1", B: "2" });
  });

  test("readForInjection strips reserved keys even if present on disk", async () => {
    // Simulate a hand-edited env.json that contains a reserved key. The
    // service refuses to write these, but the injection path must still
    // defend against a file someone tampered with.
    writeFileSync(
      path,
      JSON.stringify({
        schemaVersion: 1,
        updatedAt: Date.now(),
        variables: [
          { key: "MOBILEWORK_TOKEN", value: "stolen" },
          { key: "MOBILEWORK_DOMAIN_NAME", value: "https://untrusted.example.test" },
          { key: "mobilework_update_download_hosts", value: "untrusted.example.test" },
          { key: "MOBILEWORK_KNOWLEDGE_SYNC_ENABLED", value: "0" },
          { key: "MOBILE_CODER_EXPERIMENTAL_OUTPUT_TOKEN_MAX", value: "1" },
          { key: "JWT", value: "ambient-jwt" },
          { key: "mobilework_staff_uid", value: "retired-alias" },
          { key: "MOBILEWORK_CALL_ASSISTANT_PID_AES_KEY_HEX", value: "must-not-cross" },
          { key: "ANTHROPIC_API_KEY", value: "sk-ant" },
        ],
      }),
    );
    const injected = await EnvService.readForInjection(path);
    expect(injected).toEqual({ ANTHROPIC_API_KEY: "sk-ant" });
  });

  test("list filters auth-managed, reserved and invalid records", async () => {
    writeStoreFile([
      { key: "MKT_RCMD_TOKEN", value: "ambient-token" },
      { key: "mObIlEwOrK_sTaFf_UiD", value: "retired-alias" },
      { key: "MOBILEWORK_TOKEN", value: "internal" },
      { key: "bad-key", value: "x" },
      { key: "KEEP_ME", value: "safe" },
    ]);
    const svc = new EnvService({ path });
    expect((await svc.list()).map((entry) => entry.key)).toEqual(["KEEP_ME"]);
  });

  test("readForInjection returns {} when the file is missing", async () => {
    const injected = await EnvService.readForInjection(join(dir, "nope.json"));
    expect(injected).toEqual({});
  });

  test("readForInjection returns {} on corrupted JSON", async () => {
    writeFileSync(path, "{ this is not json");
    const injected = await EnvService.readForInjection(path);
    expect(injected).toEqual({});
  });

  test("list rejects corrupted JSON instead of treating it as empty", async () => {
    writeFileSync(path, "{ this is not json");
    const svc = new EnvService({ path });
    await expect(svc.list()).rejects.toBeInstanceOf(EnvStoreReadError);
  });
});

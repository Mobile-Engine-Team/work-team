import { describe, expect, test } from "bun:test";
import {
  DEFAULT_MAF_SCREENING, MAF_CONFIG_KEYS, MAF_RETIRED_CONFIG_KEYS, MAF_SCREENING_CONFIG_KEYS,
  parseMafScreening, readMafFacets, stripMafCloudEnv,
} from "./host-contract.mjs";

describe("MAF 四类云端策略", () => {
  test("缺省全开；四类开关独立；输入/工具/终稿非法值不静默关闭审核", () => {
    expect(parseMafScreening({})).toEqual(DEFAULT_MAF_SCREENING);
    for (const [facet, key] of Object.entries(MAF_SCREENING_CONFIG_KEYS)) {
      for (const value of ["0", "false", "FALSE"]) {
        expect(parseMafScreening({ [key]: value })).toEqual({ ...DEFAULT_MAF_SCREENING, [facet]: false });
      }
      for (const value of ["1", "true", "TRUE"]) {
        expect(parseMafScreening({ [key]: value })).toEqual(DEFAULT_MAF_SCREENING);
      }
      if (facet === "streamOutput") continue;
      expect(parseMafScreening({ [key]: "off" })).toBeNull();
    }
  });

  test("流式输出已不送检：MAF_STREAM_OUTPUT_ENABLED 放宽解析，非法值不拖垮整份配置", () => {
    const key = MAF_SCREENING_CONFIG_KEYS.streamOutput;
    expect(parseMafScreening({ [key]: "off" })).toEqual({ ...DEFAULT_MAF_SCREENING, streamOutput: false });
    expect(parseMafScreening({ [key]: "" })).toEqual({ ...DEFAULT_MAF_SCREENING, streamOutput: false });
    expect(parseMafScreening({ [key]: undefined })).toEqual(DEFAULT_MAF_SCREENING);
  });

  test("流式控制正文和思维链，工具控制入参与结果，旧面开关仍可限制", () => {
    expect(readMafFacets(() => undefined, { ...DEFAULT_MAF_SCREENING, streamOutput: false, tool: false }))
      .toEqual({ input: true, streamOutput: false, reasoning: false, tool: false, toolOutput: false, output: true });
    expect(readMafFacets(name => name === "MAF_FACET_OUTPUT" ? "0" : undefined))
      .toEqual({ input: true, streamOutput: false, reasoning: true, tool: true, toolOutput: true, output: false });
  });

  test("云端必填键只剩总开关与完整 MAF_URL；旧凭据键退役但仍从环境边界剔除", () => {
    expect([...MAF_CONFIG_KEYS]).toEqual(["MAF_ENABLED", "MAF_URL", ...Object.values(MAF_SCREENING_CONFIG_KEYS)]);
    for (const key of ["MAF_APP_ID", "MAF_API_KEY"]) {
      expect(MAF_CONFIG_KEYS).not.toContain(key);
      expect(MAF_RETIRED_CONFIG_KEYS).toContain(key);
    }
    const env: Record<string, string | undefined> = {
      MAF_ENABLED: "0", MAF_URL: "https://maf.test/maf/chat/completions", MAF_APP_ID: "stale", maf_api_key: "stale",
      MAF_FACET_OUTPUT: "0",
    };
    for (const key of Object.values(MAF_SCREENING_CONFIG_KEYS)) env[key.toLowerCase()] = "0";
    expect(stripMafCloudEnv(env)).toEqual({ MAF_FACET_OUTPUT: "0" });
  });

  test("同名 env 不参与四类开关解析", () => {
    expect(readMafFacets(name => Object.values(MAF_SCREENING_CONFIG_KEYS).includes(name) ? "0" : undefined))
      .toEqual(readMafFacets(() => undefined));
  });
});

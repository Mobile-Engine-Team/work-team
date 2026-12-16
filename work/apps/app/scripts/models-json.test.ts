import { describe, expect, it } from "bun:test";

import {
  modelConfigToEngineProvider,
  type ModelConfig,
} from "../src/react-app/domains/auth/mobilework-client";
import {
  mergeUserModels,
  parseModelsJson,
  toModelsJsonText,
} from "../src/react-app/domains/settings/mobilework/lib/models-json";

const BUILTIN_IDS = ["moma-jiutian-lan-35b", "juzhi-dsv4"];

function userModel(overrides: Partial<ModelConfig> = {}): ModelConfig {
  return {
    id: "my-qwen",
    name: "我的 Qwen",
    baseUrl: "https://dashscope.aliyuncs.com/compatible-mode/v1",
    apiKey: "sk-test",
    modelId: "qwen-max",
    enabled: true,
    builtin: false,
    ...overrides,
  };
}

function builtinModel(overrides: Partial<ModelConfig> = {}): ModelConfig {
  return {
    id: "moma-jiutian-lan-35b",
    name: "MoMA · jiutian-lan-35b",
    baseUrl: "https://gateway.invalid/v1",
    apiKey: "",
    modelId: "jiutian-lan-35b",
    enabled: true,
    builtin: true,
    ...overrides,
  };
}

const parse = (text: string) => parseModelsJson(text, { builtinIds: BUILTIN_IDS });

/** 断言解析失败并返回指定的 i18n key（尾段）。 */
function expectFail(text: string, keySuffix: string) {
  const result = parse(text);
  expect(result.ok).toBe(false);
  if (result.ok) return;
  expect(result.error.key).toBe(`mw_settings.models.${keySuffix}`);
  return result.error;
}

describe("toModelsJsonText", () => {
  it("只输出用户自建模型，内置模型不出现", () => {
    const text = toModelsJsonText([builtinModel(), userModel()]);
    const parsed = JSON.parse(text) as ModelConfig[];
    expect(parsed).toHaveLength(1);
    expect(parsed[0]!.id).toBe("my-qwen");
  });

  it("剥掉瞬态的 builtin 字段（落盘时本来就会被 strip，展示出来只会诱导用户去改）", () => {
    const text = toModelsJsonText([userModel()]);
    expect(text).not.toContain("builtin");
    expect(Object.keys(JSON.parse(text)[0] as object)).not.toContain("builtin");
  });

  it("没有自建模型时输出空数组而不是空串", () => {
    expect(JSON.parse(toModelsJsonText([builtinModel()]))).toEqual([]);
    expect(JSON.parse(toModelsJsonText([]))).toEqual([]);
  });
});

describe("modelConfigToEngineProvider", () => {
  it("把 models.json 的输入/输出限制带到所有引擎注册支线", () => {
    expect(modelConfigToEngineProvider(userModel({
      limit: { input: 262_144, output: 65_536 },
    }))).toMatchObject({
      models: ["qwen-max"],
      limit: { input: 262_144, output: 65_536 },
    });
  });
});

describe("parseModelsJson 校验", () => {
  it("非法 JSON", () => {
    expectFail("{ nope", "json_invalid");
  });

  it("顶层不是数组", () => {
    expectFail('{"id":"x"}', "json_array_required");
  });

  it("数组元素不是对象", () => {
    const error = expectFail('["just-a-string"]', "json_entry_invalid");
    expect(error?.params?.index).toBe(1);
  });

  it("数组元素是嵌套数组也算非法", () => {
    expectFail("[[]]", "json_entry_invalid");
  });

  it("缺必填字段（逐个字段）", () => {
    for (const field of ["id", "name", "baseUrl", "modelId"] as const) {
      const entry = { ...userModel(), [field]: "" };
      const error = expectFail(JSON.stringify([entry]), "json_missing_field");
      expect(error?.params?.field).toBe(field);
    }
  });

  it("必填字段只有空白同样算缺失", () => {
    expectFail(JSON.stringify([{ ...userModel(), modelId: "   " }]), "json_missing_field");
  });

  it("id 与内置模型冲突", () => {
    // 必须拦：saveModels 按 id 判定内置，撞名的条目会被当成「内置开关」吞掉。
    const error = expectFail(
      JSON.stringify([{ ...userModel(), id: "juzhi-dsv4" }]),
      "json_builtin_id",
    );
    expect(error?.params?.id).toBe("juzhi-dsv4");
  });

  it("id 在数组内重复", () => {
    const error = expectFail(
      JSON.stringify([userModel(), userModel({ name: "另一个" })]),
      "json_duplicate_id",
    );
    expect(error?.params?.index).toBe(2);
  });

  it("bearer 模型缺 apiKey", () => {
    expectFail(JSON.stringify([{ ...userModel(), apiKey: "" }]), "json_missing_creds");
  });

  it("juzhi 模型缺 apiSecret", () => {
    const entry = {
      ...userModel(),
      apiKey: "",
      auth: { type: "juzhi", apiKey: "k", apiSecret: "", modelId: "m", modelSource: "s" },
    };
    expectFail(JSON.stringify([entry]), "json_missing_creds");
  });

  it("凭据在 auth 里的模型不因 apiKey 为空被拦（panzhi / gateway）", () => {
    const panzhi = {
      ...userModel(),
      apiKey: "",
      auth: { type: "panzhi", appId: "a", appKey: "b" },
    };
    const gateway = {
      ...userModel(),
      id: "my-gw",
      apiKey: "",
      auth: { type: "gateway", appId: "a", appKey: "b", capability: "c", apiKey: "", host: "h" },
    };
    const result = parse(JSON.stringify([panzhi, gateway]));
    expect(result.ok).toBe(true);
  });

  it("拒绝非正整数或未暴露字段的 token limit", () => {
    for (const limit of [
      { input: 0 },
      { output: 1.5 },
      { input: "32768" },
      { context: 65_536 },
    ]) {
      expectFail(JSON.stringify([{ ...userModel(), limit }]), "json_invalid_limit");
    }
  });
});

describe("parseModelsJson 归一化", () => {
  it("trim 四个字符串字段并补上 builtin: false", () => {
    const entry = {
      ...userModel(),
      id: "  my-qwen  ",
      name: "  我的 Qwen  ",
      baseUrl: "  https://x/v1  ",
      modelId: "  qwen-max  ",
    };
    const result = parse(JSON.stringify([entry]));
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.models[0]).toMatchObject({
      id: "my-qwen",
      name: "我的 Qwen",
      baseUrl: "https://x/v1",
      modelId: "qwen-max",
      builtin: false,
    });
  });

  it("enabled 缺省视为开，显式 false 保留", () => {
    const { enabled: _drop, ...noEnabled } = userModel();
    const result = parse(JSON.stringify([noEnabled, userModel({ id: "b", enabled: false })]));
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.models[0]!.enabled).toBe(true);
    expect(result.models[1]!.enabled).toBe(false);
  });

  it("保留 mafEnabled 等未知/可选字段", () => {
    const result = parse(JSON.stringify([userModel({ mafEnabled: false })]));
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.models[0]!.mafEnabled).toBe(false);
  });

  it("保留并归一化可选的输入/输出 token limit", () => {
    const result = parse(JSON.stringify([userModel({ limit: { input: 131_072, output: 16_384 } })]));
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.models[0]!.limit).toEqual({ input: 131_072, output: 16_384 });
  });

  it("空数组是合法输入（用户删光了自建模型）", () => {
    const result = parse("[]");
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.models).toEqual([]);
  });
});

describe("mergeUserModels", () => {
  it("内置项全部保留，用户项被整体替换", () => {
    const current = [builtinModel(), builtinModel({ id: "juzhi-dsv4" }), userModel({ id: "old" })];
    const merged = mergeUserModels(current, [userModel({ id: "new" })]);
    expect(merged.map((m) => m.id)).toEqual(["moma-jiutian-lan-35b", "juzhi-dsv4", "new"]);
  });

  it("保留内置项的 enabled: false —— saveModels 靠它重建 defaultDisabled", () => {
    const current = [builtinModel({ enabled: false }), userModel()];
    const merged = mergeUserModels(current, []);

    // 复刻 store.mjs saveModels 的分流逻辑：内置项只贡献 enabled，用户项原样落盘。
    const builtinIds = new Set(BUILTIN_IDS);
    const defaultDisabled = merged.filter((m) => builtinIds.has(m.id) && m.enabled === false);
    expect(defaultDisabled.map((m) => m.id)).toEqual(["moma-jiutian-lan-35b"]);
  });

  it("只传用户模型（不合并）会丢掉 defaultDisabled —— 这正是必须 merge 的原因", () => {
    const builtinIds = new Set(BUILTIN_IDS);
    const withoutMerge = [userModel()];
    expect(withoutMerge.filter((m) => builtinIds.has(m.id) && m.enabled === false)).toEqual([]);
  });
});

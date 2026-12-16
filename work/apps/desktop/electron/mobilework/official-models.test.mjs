import assert from "node:assert/strict";
import test from "node:test";
import { buildProviderModelEntry } from "./engine.mjs";

import {
  clearOfficialModelsForTest,
  getOfficialModels,
  refreshOfficialModels,
  setOfficialModelsAuthResolver,
} from "./official-models.mjs";

test('missing remote token limits default independently and reach compaction projection', async () => {
  const previousFetch = globalThis.fetch;
  const previousUrl = process.env.MOBILEWORK_OFFICIAL_MODELS_URL;
  process.env.MOBILEWORK_OFFICIAL_MODELS_URL = 'http://catalog.test/models';
  const make = (modelName, limits) => ({
    modelName, authType: 'PANZHI', appId: 'test-app', appKey: 'test-key',
    status: 1, supportImageInput: false, ...limits,
  });
  try {
    clearOfficialModelsForTest();
    setOfficialModelsAuthResolver(async () => ({accessToken: 'test-token', isVip: false, redFlag: false}));
    globalThis.fetch = async () => Response.json({code: 0, data: [
      make('dsv4', {}),
      make('null-limits', {inputTokens: null, outputTokens: null}),
      make('empty-limits', {inputTokens: '', outputTokens: '  '}),
      make('input-only', {inputTokens: 131072}),
      make('output-only', {outputTokens: 16384}),
      make('configured', {inputTokens: 200704, outputTokens: 32768}),
      make('invalid-zero', {inputTokens: 0}),
      make('invalid-text', {outputTokens: 'invalid'}),
      make('invalid-range', {inputTokens: 65536, outputTokens: 65536}),
      make('invalid-sum', {inputTokens: Number.MAX_SAFE_INTEGER, outputTokens: 8192}),
    ]});
    const result = await refreshOfficialModels();
    assert.equal(result.ok, true);
    assert.equal(result.models.length, 6);
    assert.deepEqual(result.models.map(m => m.limit), [
      {input: 229376, output: 32768}, {input: 229376, output: 32768},
      {input: 229376, output: 32768}, {input: 131072, output: 32768},
      {input: 229376, output: 16384}, {input: 200704, output: 32768},
    ]);
    const expectedThresholds = [209716, 209716, 209716, 129072, 196608, 186778];
    for (const [index, model] of result.models.entries()) {
      const projected = buildProviderModelEntry(model, model.modelId, model.name);
      assert.equal(projected.limit.context, model.limit.input + model.limit.output);
      assert.equal(projected.limit.output, model.limit.output);
      assert.equal(projected.limit.input - Math.min(20000, projected.limit.output), expectedThresholds[index]);
    }
    const customDefault = buildProviderModelEntry({}, "unknown-custom-model", "自定义模型");
    const officialDefault = buildProviderModelEntry(result.models[0], result.models[0].modelId, result.models[0].name);
    assert.deepEqual(customDefault.limit, { context: 262144, input: 229716, output: 32768 });
    assert.deepEqual(officialDefault.limit, customDefault.limit);
  } finally {
    clearOfficialModelsForTest();
    globalThis.fetch = previousFetch;
    if (previousUrl === undefined) delete process.env.MOBILEWORK_OFFICIAL_MODELS_URL;
    else process.env.MOBILEWORK_OFFICIAL_MODELS_URL = previousUrl;
  }
});

test("missing official output preserves small inputs and explicit invalid limits remain rejected", async (t) => {
  const previousFetch = globalThis.fetch;
  const previousUrl = process.env.MOBILEWORK_OFFICIAL_MODELS_URL;
  const warnings = t.mock.method(console, "warn", () => {});
  process.env.MOBILEWORK_OFFICIAL_MODELS_URL = "http://catalog.test/models";
  const smallInputs = [16384, 32768].flatMap((inputTokens) =>
    [{}, { outputTokens: null }, { outputTokens: "" }, { outputTokens: "  " }].map((output, index) => ({
      modelName: `small-${inputTokens}-${index}`, inputTokens, ...output,
    })),
  );
  const rejected = [
    { modelName: "old-invalid-input8k", inputTokens: 8192 },
    { modelName: "explicit-output-equal", inputTokens: 16384, outputTokens: 16384 },
    { modelName: "explicit-output-larger", inputTokens: 16384, outputTokens: 32768 },
    { modelName: "explicit-output-zero", inputTokens: 16384, outputTokens: 0 },
    { modelName: "explicit-output-invalid", inputTokens: 16384, outputTokens: "invalid" },
  ];
  try {
    clearOfficialModelsForTest();
    setOfficialModelsAuthResolver(async () => ({ accessToken: "test-token", isVip: false, redFlag: false }));
    globalThis.fetch = async () => Response.json({ code: 0, data: [
      ...smallInputs,
      { modelName: "large-input64k", inputTokens: 65536 },
      { modelName: "explicit-output4k", inputTokens: 16384, outputTokens: 4096 },
      ...rejected,
    ].map((model) => ({ ...model, authType: "BEARER_TOKEN", status: 1, supportImageInput: false })) });
    const result = await refreshOfficialModels();
    assert.equal(result.ok, true);
    assert.deepEqual(result.models.map((model) => ({ modelName: model.modelId, ...model.limit })), [
      ...smallInputs.map((model) => ({ modelName: model.modelName, input: model.inputTokens, output: 8192 })),
      { modelName: "large-input64k", input: 65536, output: 32768 },
      { modelName: "explicit-output4k", input: 16384, output: 4096 },
    ]);
    const skipped = warnings.mock.calls
      .filter((call) => call.arguments[0] === "[models] catalog model skipped")
      .map((call) => call.arguments[1]);
    assert.deepEqual(skipped.map((entry) => entry.modelId), rejected.map((model) => model.modelName));
    assert.ok(skipped.every((entry) => entry.requestId === result.requestId && entry.reason === "invalid-token-limits"));
  } finally {
    globalThis.fetch = previousFetch;
    if (previousUrl === undefined) delete process.env.MOBILEWORK_OFFICIAL_MODELS_URL;
    else process.env.MOBILEWORK_OFFICIAL_MODELS_URL = previousUrl;
    clearOfficialModelsForTest();
  }
});

test("catalog POST carries login token and preserves snapshot on failed refresh", async () => {
  const previousUrl = process.env.MOBILEWORK_OFFICIAL_MODELS_URL;
  const previousFetch = globalThis.fetch;
  process.env.MOBILEWORK_OFFICIAL_MODELS_URL = "http://127.0.0.1:8765/management/api/v1/model/listEnabled";
  const model = {
    id: 123, providerName: "MOMA系列", authType: "BEARER_TOKEN", modelName: "MoMA/TEST",
    requestModelId: "must-not-be-used", appId: null, appKey: "test-key",
    inputTokens: 131072, outputTokens: 32768, supportImageInput: true, status: 1,
  };
  try {
    clearOfficialModelsForTest();
    let calls = 0;
    globalThis.fetch = async (url, options) => {
      calls += 1;
      assert.equal(url.pathname, "/management/api/v1/model/listEnabled");
      assert.equal(options.method, "POST");
      assert.equal(options.headers.Authorization, "Bearer test-token");
      assert.equal(options.headers["Content-Type"], "application/json");
      assert.deepEqual(JSON.parse(options.body), { isVip: false, redFlag: false });
      return Response.json({ code: 0, message: "success", data: [
        model, { ...model, status: 0 }, { ...model, authType: "JUZHI_HMAC" },
      ] });
    };
    assert.equal((await refreshOfficialModels()).ok, false);
    assert.equal(calls, 0);
    setOfficialModelsAuthResolver(async () => ({ accessToken: "test-token", isVip: false, redFlag: false }));
    assert.equal((await refreshOfficialModels()).ok, true);
    const snapshot = getOfficialModels();
    assert.equal(snapshot.length, 1);
    assert.equal(snapshot[0].modelId, "MoMA/TEST");
    assert.equal(snapshot[0].inputModality, "image");
    assert.equal(snapshot[0].auth.type, "gateway");
    assert.equal(snapshot[0].auth.moma, true);
    for (const response of [
      new Response(null, { status: 401 }),
      Response.json({ code: 500, data: [] }),
      Response.json({ code: 0, data: {} }),
    ]) {
      globalThis.fetch = async () => response;
      assert.equal((await refreshOfficialModels()).ok, false);
      assert.deepEqual(getOfficialModels(), snapshot);
    }
  } finally {
    clearOfficialModelsForTest();
    globalThis.fetch = previousFetch;
    if (previousUrl === undefined) delete process.env.MOBILEWORK_OFFICIAL_MODELS_URL;
    else process.env.MOBILEWORK_OFFICIAL_MODELS_URL = previousUrl;
  }
});

test("official catalog accepts MoMA without app credentials and requires PANZHI credentials", async () => {
  const previousMode = process.env.MOBILEWORK_DEV_MODE;
  const previousFetch = globalThis.fetch;
  process.env.MOBILEWORK_DEV_MODE = "1";
  const models = ["BEARER_TOKEN", "PANZHI"].flatMap((authType) =>
    [undefined, null, "", "   ", "test-app"].flatMap((appId, index) =>
      [undefined, null, "", "   ", "test-key"].map((appKey, keyIndex) => ({
        authType,
        modelName: `model-${index}-${keyIndex}`,
        appId,
        appKey,
        inputTokens: 131072,
        outputTokens: 32768,
        status: 1,
        supportImageInput: false,
      })),
    ),
  );
  globalThis.fetch = async () => new Response(JSON.stringify({ code: 0, data: models }));
  try {
    clearOfficialModelsForTest();
    setOfficialModelsAuthResolver(async () => ({ accessToken: "test-oidc-token", isVip: false, redFlag: false }));
    const result = await refreshOfficialModels();
    assert.equal(result.ok, true);
    const accepted = getOfficialModels();
    assert.equal(accepted.length, 26);
    const moma = accepted.filter((model) => model.auth.moma === true);
    const panzhi = accepted.filter((model) => model.auth.moma !== true);
    assert.equal(moma.length, 25);
    assert.equal(panzhi.length, 1);
    assert.ok(moma.every((model) => !Object.hasOwn(model.auth, "appId")));
    assert.ok(moma.every((model) => !Object.hasOwn(model.auth, "appKey")));
    assert.equal(panzhi[0].id, "juzhi-model-4-4");
    assert.equal(panzhi[0].auth.appId, "test-app");
    assert.equal(panzhi[0].auth.appKey, "test-key");
  } finally {
    clearOfficialModelsForTest();
    globalThis.fetch = previousFetch;
    if (previousMode === undefined) delete process.env.MOBILEWORK_DEV_MODE;
    else process.env.MOBILEWORK_DEV_MODE = previousMode;
  }
});

test("official catalog derives the client id from provider and gateway model id", async () => {
  const previousMode = process.env.MOBILEWORK_DEV_MODE;
  const previousFetch = globalThis.fetch;
  process.env.MOBILEWORK_DEV_MODE = "1";
  globalThis.fetch = async () => new Response(JSON.stringify({ code: 0,
    revision: "rev-test",
    data: [
      {
        authType: "PANZHI",
        displayName: "Remote GLM",
        modelName: "GLM5.2-W4A8",
        appId: "test-app",
        appKey: "test-key",
        inputTokens: 204800,
        outputTokens: 32768,
        status: 1,
        supportImageInput: false,
      },
      { id: "missing-credentials", authType: "PANZHI", displayName: "No key", modelName: "x" },
    ]
  }), { status: 200 });
  try {
    clearOfficialModelsForTest();
    setOfficialModelsAuthResolver(async () => ({ accessToken: "test-oidc-token", isVip: false, redFlag: false }));
    const result = await refreshOfficialModels();
    assert.equal(result.ok, true);
    const [model] = getOfficialModels();
    assert.equal(model.id, "juzhi-glm52-w4a8");
    assert.equal(model.name, "聚智 · Remote GLM");
    assert.equal(model.modelId, "GLM5.2-W4A8");
    assert.deepEqual(model.limit, { input: 204800, output: 32768 });
    assert.equal(model.auth.appKey, "test-key");
  } finally {
    clearOfficialModelsForTest();
    globalThis.fetch = previousFetch;
    if (previousMode === undefined) delete process.env.MOBILEWORK_DEV_MODE;
    else process.env.MOBILEWORK_DEV_MODE = previousMode;
  }
});

test("official catalog allocates a stable suffix when an id is already reserved", async () => {
  const previousMode = process.env.MOBILEWORK_DEV_MODE;
  const previousFetch = globalThis.fetch;
  process.env.MOBILEWORK_DEV_MODE = "1";
  globalThis.fetch = async () => new Response(JSON.stringify({ code: 0,
    revision: "rev-collision",
    data: [{
      id: "server-owned-id-is-ignored",
      authType: "BEARER_TOKEN",
      displayName: "Jiutian test",
      modelName: "jiutian-lan-35b",
      appId: "test-app",
      appKey: "test-key",
      inputTokens: 131072,
      outputTokens: 32768,
      status: 1,
      supportImageInput: false,
    }],
  }), { status: 200 });
  try {
    clearOfficialModelsForTest();
    setOfficialModelsAuthResolver(async () => ({ accessToken: "test-oidc-token", isVip: false, redFlag: false }));
    const result = await refreshOfficialModels({
      reservedIds: new Set(["moma-jiutian-lan-35b"]),
    });
    assert.equal(result.ok, true);
    assert.equal(getOfficialModels()[0].id, "moma-jiutian-lan-35b-2");
    assert.equal(getOfficialModels()[0].modelId, "jiutian-lan-35b");
  } finally {
    clearOfficialModelsForTest();
    globalThis.fetch = previousFetch;
    if (previousMode === undefined) delete process.env.MOBILEWORK_DEV_MODE;
    else process.env.MOBILEWORK_DEV_MODE = previousMode;
  }
});

test("official catalog keeps the provider prefix only once when modelId already contains it", async () => {
  const previousMode = process.env.MOBILEWORK_DEV_MODE;
  const previousFetch = globalThis.fetch;
  process.env.MOBILEWORK_DEV_MODE = "1";
  globalThis.fetch = async () => new Response(JSON.stringify({ code: 0,
    data: [{
      authType: "BEARER_TOKEN",
      displayName: "DeepSeek V4",
      modelName: "MoMA/dsv4",
      appId: "test-app",
      appKey: "test-key",
      inputTokens: 131072,
      outputTokens: 32768,
      status: 1,
      supportImageInput: false,
    }],
  }), { status: 200 });
  try {
    clearOfficialModelsForTest();
    setOfficialModelsAuthResolver(async () => ({ accessToken: "test-oidc-token", isVip: false, redFlag: false }));
    const result = await refreshOfficialModels();
    assert.equal(result.ok, true);
    assert.equal(getOfficialModels()[0].id, "moma-dsv4");
    assert.equal(getOfficialModels()[0].modelId, "MoMA/dsv4");
  } finally {
    clearOfficialModelsForTest();
    globalThis.fetch = previousFetch;
    if (previousMode === undefined) delete process.env.MOBILEWORK_DEV_MODE;
    else process.env.MOBILEWORK_DEV_MODE = previousMode;
  }
});

test("official catalog uses and disambiguates the remote displayName", async () => {
  const previousMode = process.env.MOBILEWORK_DEV_MODE;
  const previousFetch = globalThis.fetch;
  process.env.MOBILEWORK_DEV_MODE = "1";
  globalThis.fetch = async () => new Response(JSON.stringify({ code: 0,
    data: [{
      displayName: "Remote GLM",
      authType: "PANZHI",
      modelName: "GLM5.2-W4A8",
      appId: "test-app",
      appKey: "test-key",
      inputTokens: 204800,
      outputTokens: 32768,
      status: 1,
      supportImageInput: false,
    }],
  }), { status: 200 });
  try {
    clearOfficialModelsForTest();
    setOfficialModelsAuthResolver(async () => ({ accessToken: "test-oidc-token", isVip: false, redFlag: false }));
    const result = await refreshOfficialModels({
      reservedNames: new Set(["聚智 · Remote GLM"]),
    });
    assert.equal(result.ok, true);
    assert.equal(getOfficialModels()[0].name, "聚智 · Remote GLM（2）");
  } finally {
    clearOfficialModelsForTest();
    globalThis.fetch = previousFetch;
    if (previousMode === undefined) delete process.env.MOBILEWORK_DEV_MODE;
    else process.env.MOBILEWORK_DEV_MODE = previousMode;
  }
});

test("official catalog prefers clientModelName and exposes non-empty featureDesc", async () => {
  const previousMode = process.env.MOBILEWORK_DEV_MODE;
  const previousFetch = globalThis.fetch;
  process.env.MOBILEWORK_DEV_MODE = "1";
  globalThis.fetch = async () => Response.json({ code: 0, data: [
    {
      authType: "BEARER_TOKEN",
      modelName: "jiutian-lan-236b",
      clientModelName: "九天·智思 236B",
      displayName: "旧展示名称",
      featureDesc: " 擅长长文本理解与复杂推理 ",
      inputTokens: 131072,
      outputTokens: 32768,
      status: 1,
      supportImageInput: false,
      isVip: true,
      isFallback: true,
    },
    {
      authType: "BEARER_TOKEN",
      modelName: "fallback-name",
      clientModelName: " ",
      displayName: "兼容展示名称",
      featureDesc: null,
      inputTokens: 65536,
      outputTokens: 8192,
      status: 1,
      supportImageInput: false,
      isVip: false,
      isFallback: false,
    },
  ] });
  try {
    clearOfficialModelsForTest();
    setOfficialModelsAuthResolver(async () => ({ accessToken: "test-token", isVip: true, redFlag: false }));
    assert.equal((await refreshOfficialModels()).ok, true);
    const [vip, ordinary] = getOfficialModels();
    assert.equal(vip.name, "MoMA · 九天·智思 236B");
    assert.equal(vip.featureDesc, "擅长长文本理解与复杂推理");
    assert.equal(vip.isFallback, true);
    assert.equal(vip.isVipModel, true);
    assert.equal(ordinary.name, "MoMA · 兼容展示名称");
    assert.equal(Object.hasOwn(ordinary, "featureDesc"), false);
  } finally {
    clearOfficialModelsForTest();
    globalThis.fetch = previousFetch;
    if (previousMode === undefined) delete process.env.MOBILEWORK_DEV_MODE;
    else process.env.MOBILEWORK_DEV_MODE = previousMode;
  }
});

test("remote catalog uses current gateway and preserves boolean VIP/red-list request", async () => {
  const previousFetch = globalThis.fetch;
  const previousBase = process.env.CMCC_BASE;
  const previousUrl = process.env.MOBILEWORK_OFFICIAL_MODELS_URL;
  delete process.env.MOBILEWORK_OFFICIAL_MODELS_URL;
  process.env.CMCC_BASE = "https://uat.example.test";
  try {
    clearOfficialModelsForTest();
    let calls = 0;
    let expected = { isVip: true, redFlag: false };
    globalThis.fetch = async (url, options) => {
      calls++;
      assert.equal(url.href, "https://uat.example.test/ota/management/api/v1/model/listEnabled");
      assert.deepEqual(JSON.parse(options.body), expected);
      return Response.json({code:0,data:[]});
    };
    for (const flags of [
      {isVip: true, redFlag: true}, {isVip: true, redFlag: false},
      {isVip: false, redFlag: true}, {isVip: false, redFlag: false},
    ]) {
      expected = flags;
      setOfficialModelsAuthResolver(async () => ({accessToken:"test", ...flags}));
      assert.equal((await refreshOfficialModels()).ok, true);
    }
    // 任一维度非布尔都拒绝请求：目录服务对缺省 redFlag 不做身份回退，
    // 客户端不能带着不确定的红名单身份发请求。
    for (const invalid of [
      {isVip: undefined}, {isVip: null}, {isVip: "false"}, {isVip: 0},
      {redFlag: undefined}, {redFlag: null}, {redFlag: "true"}, {redFlag: 1},
    ]) {
      setOfficialModelsAuthResolver(async () => ({accessToken:"test", isVip: false, redFlag: false, ...invalid}));
      assert.equal((await refreshOfficialModels()).ok, false);
    }
    assert.equal(calls, 4);
  } finally {
    globalThis.fetch = previousFetch;
    clearOfficialModelsForTest();
    if (previousBase === undefined) delete process.env.CMCC_BASE; else process.env.CMCC_BASE = previousBase;
    if (previousUrl === undefined) delete process.env.MOBILEWORK_OFFICIAL_MODELS_URL; else process.env.MOBILEWORK_OFFICIAL_MODELS_URL = previousUrl;
  }
});

test("red-list identity carries redFlag and marks red-list models without touching the VIP auto policy", async () => {
  const previousMode = process.env.MOBILEWORK_DEV_MODE;
  const previousFetch = globalThis.fetch;
  const previousUrl = process.env.MOBILEWORK_OFFICIAL_MODELS_URL;
  process.env.MOBILEWORK_DEV_MODE = "1";
  process.env.MOBILEWORK_OFFICIAL_MODELS_URL = "http://127.0.0.1:8765/management/api/v1/model/listEnabled";
  const make = (modelName, extra = {}) => ({
    authType: "BEARER_TOKEN", modelName, appId: null, appKey: "test-key",
    inputTokens: 131072, outputTokens: 32768, supportImageInput: false, status: 1, ...extra,
  });
  let requestBody = null;
  try {
    clearOfficialModelsForTest();
    globalThis.fetch = async (url, options) => {
      assert.equal(url.pathname, "/management/api/v1/model/listEnabled");
      requestBody = JSON.parse(options.body);
      return Response.json({ code: 0, data: [
        make("ordinary-model"),
        make("red-model", { redFlag: true }),
        make("red-vip-model", { redFlag: true, isVip: true }),
      ] });
    };
    setOfficialModelsAuthResolver(async () => ({ accessToken: "test-token", isVip: false, redFlag: true }));
    assert.equal((await refreshOfficialModels()).ok, true);
    assert.deepEqual(requestBody, { isVip: false, redFlag: true });
    const byModelId = Object.fromEntries(getOfficialModels().map((model) => [model.modelId, model]));
    // 模型级 redFlag 缺省按非红名单解析，出现时如实透传。
    assert.equal(byModelId["ordinary-model"].redFlagModel, false);
    assert.equal(byModelId["red-model"].redFlagModel, true);
    assert.equal(byModelId["red-vip-model"].redFlagModel, true);
    // 红名单与 VIP 相互独立：非 VIP 账号即便看到红名单模型也不产生 VIP auto 候选。
    assert.equal(byModelId["red-model"].preferredForAuto, false);
    assert.equal(byModelId["red-vip-model"].preferredForAuto, false);
  } finally {
    clearOfficialModelsForTest();
    globalThis.fetch = previousFetch;
    if (previousMode === undefined) delete process.env.MOBILEWORK_DEV_MODE;
    else process.env.MOBILEWORK_DEV_MODE = previousMode;
    if (previousUrl === undefined) delete process.env.MOBILEWORK_OFFICIAL_MODELS_URL;
    else process.env.MOBILEWORK_OFFICIAL_MODELS_URL = previousUrl;
  }
});
test("official catalog parses modelRatio as display-only field and never drops the model on bad values", async () => {
  const previousMode = process.env.MOBILEWORK_DEV_MODE;
  const previousFetch = globalThis.fetch;
  process.env.MOBILEWORK_DEV_MODE = "1";
  const base = {
    authType: "BEARER_TOKEN",
    inputTokens: 131072,
    outputTokens: 32768,
    status: 1,
    supportImageInput: false,
    isVip: false,
    isFallback: false,
  };
  globalThis.fetch = async () => Response.json({ code: 0, data: [
    { ...base, modelName: "ratio-number", modelRatio: 0.31 },
    { ...base, modelName: "ratio-string", modelRatio: "0.6" },
    { ...base, modelName: "ratio-zero", modelRatio: 0 },
    { ...base, modelName: "ratio-negative", modelRatio: -1.5 },
    { ...base, modelName: "ratio-garbage", modelRatio: "abc" },
    { ...base, modelName: "ratio-null", modelRatio: null },
    { ...base, modelName: "ratio-missing" },
  ] });
  try {
    clearOfficialModelsForTest();
    setOfficialModelsAuthResolver(async () => ({ accessToken: "test-token", isVip: false, redFlag: false }));
    assert.equal((await refreshOfficialModels()).ok, true);
    const byId = new Map(getOfficialModels().map((model) => [model.modelId, model]));
    // 倍率是展示字段：坏值只丢字段，模型条目必须全部入库。
    assert.equal(byId.size, 7);
    assert.equal(byId.get("ratio-number").modelRatio, 0.31);
    assert.equal(byId.get("ratio-string").modelRatio, 0.6);
    for (const modelId of ["ratio-zero", "ratio-negative", "ratio-garbage", "ratio-null", "ratio-missing"]) {
      assert.equal(Object.hasOwn(byId.get(modelId), "modelRatio"), false, `${modelId} 不应携带 modelRatio`);
    }
  } finally {
    clearOfficialModelsForTest();
    globalThis.fetch = previousFetch;
    if (previousMode === undefined) delete process.env.MOBILEWORK_DEV_MODE;
    else process.env.MOBILEWORK_DEV_MODE = previousMode;
  }
});

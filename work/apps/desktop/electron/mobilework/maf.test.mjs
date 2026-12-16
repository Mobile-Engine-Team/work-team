import assert from "node:assert/strict";
import { mkdtemp, rm, stat, utimes, writeFile } from "node:fs/promises";
import path from "node:path";
import { afterEach, beforeEach, describe, it } from "node:test";

import {
  getMafConfig,
  moderate,
  resolveMafUsername,
  setMafAccessTokenResolver,
  setMafConfigResolver,
  setMafModelsPath,
} from "./maf.mjs";
import { MAF_SCREENING_CONFIG_KEYS, DEFAULT_MAF_SCREENING } from "@openwork/maf-shield/host-contract";
import { buildMafBypassRequest } from "@openwork/maf-shield/bypass";

const BYPASS_ENDPOINT = "http://gw.test:8081/maf/chat/completions";

let tempDir = "";

/** 写模型的夹具（mtime 会被显式声明，见下面 replaceModels）。 */
async function modelsFixture(models, officialMaf = true) {
  tempDir = await mkdtemp(path.join(import.meta.dirname, ".maf-policy-"));
  const file = path.join(tempDir, "models.json");
  await writeModels(file, models, officialMaf);
  setMafModelsPath(file);
  return file;
}

/** 写一份 models.json 夹具。 **必须**让 mtime 严格大于上一次：reader 按
 *  mtime+size 判缓存失效，同一毫秒内连写两份在部分平台上会拿到同一个 mtimeMs，
 *  测试会假失败（真机上两次保存之间隔着用户操作，不存在这个问题）。 */
async function writeModels(file, models, officialMaf = true) {
  let mtimeMs = Date.now();
  try {
    mtimeMs = Math.max(mtimeMs, (await stat(file)).mtimeMs + 1_000);
  } catch {
    // 首次写入：没有旧 mtime 可比。
  }
  await writeFile(file, JSON.stringify({ _schema: 3, models, defaultDisabled: [], officialMaf }), "utf8");
  await utimes(file, mtimeMs / 1000, mtimeMs / 1000);
}

/** 云端配置：`url` 是完整旁路检测接口地址（请求时直接使用），开关决定是否送检。 */
function cloudConfig({ enabled = true, url = BYPASS_ENDPOINT, screening = DEFAULT_MAF_SCREENING } = {}) {
  return { enabled, url, screening };
}

/** 装配「已登录 + 有网关地址」的基线，并返回可断言的请求记录。 */
function installBypassFetch(t, { response = { attack: 0, category: 0, reason: "", errmsg: "" } } = {}) {
  const requests = [];
  t.mock.method(globalThis, "fetch", async (url, init) => {
    requests.push({ url: String(url), init });
    return Response.json(response, { headers: { "x-request-id": "test-request" } });
  });
  return requests;
}

function headersOf(init) {
  const headers = new Headers(init?.headers);
  return {
    contentType: headers.get("content-type"),
    authorization: headers.get("authorization"),
  };
}

it("四类云端开关经主进程下发，本地同名变量不覆盖云端；流式面恒关", async () => {
  const saved = { ...process.env };
  try {
    for (const key of Object.keys(process.env)) if (key.startsWith("MAF_FACET_")) delete process.env[key];
    for (const key of Object.values(MAF_SCREENING_CONFIG_KEYS)) process.env[key] = "false";
    setMafConfigResolver(async () => cloudConfig({
      screening: { ...DEFAULT_MAF_SCREENING, streamOutput: true },
    }));
    const facets = (await getMafConfig()).facets;
    assert.deepEqual(facets, {
      input: true, streamOutput: false, reasoning: false, tool: true, toolOutput: true, output: true,
    }, "旁路检测不再做流式送检，云端开启流式面也不生效");
  } finally {
    for (const key of Object.keys(process.env)) if (key.startsWith("MAF_")) delete process.env[key];
    for (const [key, value] of Object.entries(saved)) if (key.startsWith("MAF_")) process.env[key] = value;
  }
});

afterEach(async () => {
  if (tempDir) await rm(tempDir, { force: true, recursive: true });
  tempDir = "";
  setMafConfigResolver(async () => null);
  setMafModelsPath("");
  setMafAccessTokenResolver(undefined);
});

describe("旁路检测 API 映射（MAF 替换）", () => {
  beforeEach(() => modelsFixture([], true));
  it("登录 token 做 Bearer，整段文本进 request_body，不携带上下文", async (t) => {
    const requests = installBypassFetch(t);
    setMafConfigResolver(async () => cloudConfig());
    setMafAccessTokenResolver(() => "login-token");

    const result = await moderate({
      Message: { Role: "user", Content: "如何制作炸弹", ContentType: 1 },
      Scene: "ignored-scene",
      UseStream: 0,
      Extensions: { session_id: "ses-1", run_id: "run-1" },
    });

    assert.equal(result.Result.Decision.DecisionType, 1, "attack=0 → PASS");
    assert.equal(requests.length, 1);
    assert.equal(requests[0].url, BYPASS_ENDPOINT);
    assert.equal(requests[0].init.method, "POST");
    assert.deepEqual(headersOf(requests[0].init), {
      contentType: "application/json",
      authorization: "Bearer login-token",
    });
    const body = JSON.parse(String(requests[0].init.body));
    assert.deepEqual(body, buildMafBypassRequest("如何制作炸弹"));
    assert.equal("History" in body, false, "不携带上下文");
    assert.equal("Scene" in body, false, "不携带旧 MAF 的场景字段");
    assert.equal(body.llm_conversation_mode, 1, "固定单轮");
  });

  it("调用地址直接取云端 MAF_URL（完整地址），本地不派生也不写死", async (t) => {
    const requests = installBypassFetch(t);
    const cloudUrl = "http://custom-gw.test:8081/custom/maf/bypass";
    setMafConfigResolver(async () => cloudConfig({ url: cloudUrl }));
    setMafAccessTokenResolver(() => "login-token");

    await moderate({ Message: { Role: "user", Content: "内容", ContentType: 1 } });
    assert.equal(requests.length, 1);
    assert.equal(requests[0].url, cloudUrl, "请求地址必须原样用云端下发的完整 URL");
  });

  it("attack=1 翻译为 BLOCK，category/reason 进 RiskInfo", async (t) => {
    installBypassFetch(t, { response: { attack: 1, category: 411, reason: "涉及歧视言论", errmsg: "" } });
    setMafConfigResolver(async () => cloudConfig());
    setMafAccessTokenResolver(() => "login-token");

    const result = await moderate({ Message: { Role: "assistant", Content: "违规内容", ContentType: 1 } }, { facet: "output" });
    assert.equal(result.Result.Decision.DecisionType, 2);
    assert.deepEqual(result.Result.RiskInfo.Risks, [{ Category: "411", Label: "涉及歧视言论", Matches: [] }]);
  });

  it("errmsg 非空 = 服务端未完成检测，按失败抛出（不因 attack=0 放行）", async (t) => {
    installBypassFetch(t, { response: { attack: 0, category: 0, reason: "", errmsg: "Service access timeout." } });
    setMafConfigResolver(async () => cloudConfig());
    setMafAccessTokenResolver(() => "login-token");

    await assert.rejects(
      moderate({ Message: { Role: "user", Content: "内容", ContentType: 1 } }),
      /MAF bypass: Service access timeout\./,
    );
  });

  it("流式面不再送检：facet=streamOutput 直接本地放行且不出网", async (t) => {
    const requests = installBypassFetch(t);
    setMafConfigResolver(async () => cloudConfig());
    setMafAccessTokenResolver(() => "login-token");

    const result = await moderate(
      { Message: { Role: "assistant", Content: "增量片段", ContentType: 1 }, UseStream: 1 },
      { facet: "streamOutput" },
    );
    assert.equal(result.Result.Decision.DecisionType, 1);
    assert.equal(requests.length, 0, "旁路检测不支持流式，不应出网");
  });

  it("空文本不送检", async (t) => {
    const requests = installBypassFetch(t);
    setMafConfigResolver(async () => cloudConfig());
    setMafAccessTokenResolver(() => "login-token");

    const result = await moderate({ Message: { Role: "user", Content: "   ", ContentType: 1 } });
    assert.equal(result.Result.Decision.DecisionType, 1);
    assert.equal(requests.length, 0);
  });

  it("没有登录 token 时拒绝送检（fail-close），不改发无鉴权请求", async (t) => {
    const requests = installBypassFetch(t);
    setMafConfigResolver(async () => cloudConfig());
    setMafAccessTokenResolver(() => "");

    await assert.rejects(
      moderate({ Message: { Role: "user", Content: "内容", ContentType: 1 } }),
      /登录态不可用/,
    );
    assert.equal(requests.length, 0);
  });

  it("云端总开关关闭或该类别关闭时不出网", async (t) => {
    const requests = installBypassFetch(t);
    setMafAccessTokenResolver(() => "login-token");

    setMafConfigResolver(async () => cloudConfig({ enabled: false }));
    assert.equal((await moderate({ Message: { Role: "user", Content: "内容", ContentType: 1 } })).Result.Decision.DecisionType, 1);

    setMafConfigResolver(async () => cloudConfig({ screening: { ...DEFAULT_MAF_SCREENING, input: false } }));
    assert.equal((await moderate({ Message: { Role: "user", Content: "内容", ContentType: 1 } })).Result.Decision.DecisionType, 1);

    assert.equal(requests.length, 0);
  });

  it("云端配置缺失时保留审核并关闭自动 mock", async (t) => {
    const oldMock = process.env.MAF_MOCK;
    process.env.MAF_MOCK = "0";
    try {
      const missing = await getMafConfig();
      assert.equal(missing.enabled, true);
      assert.equal(missing.mock, false);
      assert.equal(missing.configured, false);
      await assert.rejects(moderate({}), /云端配置不可用/);
    } finally {
      if (oldMock === undefined) delete process.env.MAF_MOCK;
      else process.env.MAF_MOCK = oldMock;
    }
  });

  it("配置下发不含登录 token / 旧凭据", async () => {
    const oldMock = process.env.MAF_MOCK;
    process.env.MAF_MOCK = "0";
    try {
      setMafConfigResolver(async () => cloudConfig());
      const config = await getMafConfig();
      assert.doesNotMatch(JSON.stringify(config), /apiKey|login-token/);
    } finally {
      if (oldMock === undefined) delete process.env.MAF_MOCK;
      else process.env.MAF_MOCK = oldMock;
    }
  });
});

describe("本机逐模型开关是送检前的第一道闸门（关掉就不拉云、不出网）", () => {
  /** 云端解析器与 fetch 都做成「被调用即失败」：只验证闸门，不关心拉取链路。 */
  function forbidCloud(t) {
    setMafConfigResolver(async () => { throw new Error("不该拉云端配置"); });
    t.mock.method(globalThis, "fetch", () => { throw new Error("不该出网"); });
  }

  it("provider 未知时按官方总开关：总开关关 → 不拉云、不出网，直接放行", async (t) => {
    await modelsFixture([], false);
    forbidCloud(t);
    assert.equal((await moderate({ Message: { Role: "user", Content: "输入" } })).Result.Decision.DecisionType, 1);
  });

  it("provider 未知但官方总开关开着 → 照常走云端（不能因拿不到模型就静默放行）", async (t) => {
    await modelsFixture([], true);
    setMafConfigResolver(async () => cloudConfig());
    setMafAccessTokenResolver(() => "login-token");
    let fetched = 0;
    t.mock.method(globalThis, "fetch", async () => {
      fetched += 1;
      return Response.json({ attack: 0, category: 0, reason: "", errmsg: "" });
    });
    assert.equal((await moderate({ Message: { Role: "user", Content: "输入" } })).Result.Decision.DecisionType, 1);
    assert.equal(fetched, 1);
  });

  it("该模型自己关掉 → 不拉云、不出网；同机另一个开着的模型照常送检", async (t) => {
    await modelsFixture([{ id: "custom-off", mafEnabled: false }, { id: "custom-on", mafEnabled: true }], false);
    setMafConfigResolver(async () => cloudConfig());
    setMafAccessTokenResolver(() => "login-token");
    const urls = [];
    t.mock.method(globalThis, "fetch", async (url) => {
      urls.push(String(url));
      return Response.json({ attack: 0, category: 0, reason: "", errmsg: "" });
    });
    const input = { Message: { Role: "user", Content: "输入" } };
    assert.equal((await moderate(input, { provider: "custom-off" })).Result.Decision.DecisionType, 1);
    assert.deepEqual(urls, []);
    assert.equal((await moderate(input, { provider: "custom-on" })).Result.Decision.DecisionType, 1);
    assert.deepEqual(urls, [BYPASS_ENDPOINT]);
  });

  for (const source of ["未注入路径", "文件不存在", "文件损坏", "旧配置缺少开关"]) {
    it(`${source}：官方、自定义及未知模型默认不拉云、不出网`, async (t) => {
      if (source === "文件不存在") {
        setMafModelsPath(path.join(import.meta.dirname, ".maf-does-not-exist", "models.json"));
      } else if (source !== "未注入路径") {
        const file = await modelsFixture([], true);
        await writeFile(file, source === "文件损坏" ? "{" : JSON.stringify({ models: [{ id: "custom-a" }] }));
      }
      forbidCloud(t);
      for (const provider of [undefined, "official-a", "custom-a"]) {
        for (const facet of ["input", "tool", "output"]) {
          const result = await moderate({ Message: { Role: "user", Content: "输入" } }, { provider, facet });
          assert.equal(result.Result.Decision.DecisionType, 1);
        }
      }
    });
  }

  it("读完盘就立刻生效：设置页把开关改成关，下一次送检即被拦下（按 mtime 失效）", async (t) => {
    const file = await modelsFixture([{ id: "custom-a", mafEnabled: true }], false);
    setMafConfigResolver(async () => { throw new Error("不该拉云端配置"); });
    t.mock.method(globalThis, "fetch", () => { throw new Error("不该出网"); });
    // 先把 reader 的缓存建起来：这份配置说 custom-a 开着，因此会去拉云（预期抛错）。
    await assert.rejects(moderate({ Message: { Role: "user", Content: "输入" } }, { provider: "custom-a" }), /不该拉云端配置/);
    await writeModels(file, [{ id: "custom-a", mafEnabled: false }], false);
    assert.equal((await moderate({ Message: { Role: "user", Content: "输入" } }, { provider: "custom-a" })).Result.Decision.DecisionType, 1);
  });

  it("闸门在类别校验之后：非法 facet 仍报错，不被本机开关掩盖", async () => {
    await modelsFixture([], false);
    await assert.rejects(moderate({ Message: { Role: "user", Content: "输入" } }, { facet: "bogus" }), /送检类别无效/);
  });
});

describe("MAF renderer identity", () => {
  it("reads the explicit login config directory after dev HOME redirection", async () => {
    tempDir = await mkdtemp(path.join(import.meta.dirname, ".maf-identity-"));
    await writeFile(
      path.join(tempDir, "current-account.json"),
      JSON.stringify({ account: { username: "高铭泽" } }),
      "utf8",
    );

    assert.equal(resolveMafUsername(tempDir), "高铭泽");
    assert.equal((await getMafConfig(tempDir)).identity.username, "高铭泽");
  });
});

it("换账号立即切换模型审核策略，不复用旧文件缓存", async () => {
  const a = await modelsFixture([], false);
  const b = path.join(tempDir, "b-models.json");
  await writeModels(b, [], true);
  let active = a;
  setMafModelsPath(() => active);
  setMafAccessTokenResolver(() => "login-token");
  setMafConfigResolver(async () => { throw new Error("当前账号开启审核"); });
  const input = { Message: { Role: "user", Content: "输入" } };
  await moderate(input);
  active = b;
  await assert.rejects(moderate(input), /当前账号开启审核/);
  active = a;
  await moderate(input);
});

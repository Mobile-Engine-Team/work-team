import { describe, expect, test } from "bun:test";
import { createSkillCatalogDedupPolicy, LEGACY_SKILL_DESCRIPTION,
  locateGeneratedSkillCatalog, projectSkillCatalogRequest } from "./skill-catalog-dedup-core.js";

const guidance = "Skills provide specialized instructions and workflows for specific tasks.\n"
  + "Use the skill tool to load a skill when a task matches its description.\n";
const catalog = "<available_skills>\n  <skill>\n    <name>office</name>\n    <description>中文办公描述\n第二行</description>\n"
  + "    <location>file:///example/office/SKILL.md</location>\n  </skill>\n</available_skills>";
const base = `engine rules\n${guidance}${catalog}`;
const toolCatalog = "## Available Skills\n- **office**: 中文办公描述\n第二行";
const projection = { original: `${base}\n专家指令`, optimized: "engine rules\n专家指令", toolCatalog, skillCount: 1 };
const payload = () => ({ model: "fixture", messages: [{ role: "system", content: projection.original },
  { role: "user", content: catalog }], tools: [{ type: "function", function: { name: "skill",
    description: `${LEGACY_SKILL_DESCRIPTION}\n${toolCatalog}`, parameters: { type: "object", properties: { name: { type: "string" } } } } }], max_tokens: 512 });
const model = { providerID: "fixture", api: { id: "fixture", npm: "@ai-sdk/openai-compatible" },
  limit: { context: 100_000, output: 512 } };

describe("阶段一生成目录定位", () => {
  test("只移除完整生成块，其他段及换行原样保留", () => {
    expect(locateGeneratedSkillCatalog(`${base}\n任务自定义规则`)).toMatchObject({
      withoutCatalog: "engine rules\n任务自定义规则", toolCatalog, skillCount: 1,
    });
  });
  test("相似标签、多个完整边界与缺失导语均回退", () => {
    expect(locateGeneratedSkillCatalog(catalog).reason).toBe("generated_catalog_absent");
    expect(locateGeneratedSkillCatalog(`${base}\n${catalog}`).reason).toBe("ambiguous_catalog");
    expect(locateGeneratedSkillCatalog(base.replace("</available_skills>", "")).reason).toBe("ambiguous_catalog");
    expect(locateGeneratedSkillCatalog(base.replace("file:///example", "https://example")).reason).toBe("invalid_catalog_location");
    expect(locateGeneratedSkillCatalog(base.replace("</name>", "</name>垃圾")).reason).toBe("invalid_catalog_format");
  });
});

describe("最终请求技能目录核对", () => {
  test("目录仅留工具中的一份，用户文本、工具 schema 与原请求对象保持原样", () => {
    const original = payload();
    const snapshot = JSON.stringify(original);
    const result = projectSkillCatalogRequest(original, projection);
    expect(result.reason).toBe("deduplicated");
    expect(result.payload.messages).toEqual([{ role: "system", content: projection.optimized }, original.messages[1]]);
    expect(result.payload.tools).toMatchObject([{ function: { parameters: original.tools[0].function.parameters } }]);
    expect(JSON.stringify(result.payload.tools)).not.toContain("skills listed in the system prompt.");
    expect(JSON.stringify(original)).toBe(snapshot);
  });
  test("skill 不可用、目录变化与后续 system 变更均保留原对象", () => {
    const absent = { ...payload(), tools: [] };
    expect(projectSkillCatalogRequest(absent, projection)).toEqual({ payload: absent, reason: "skill_tool_unavailable" });
    const mismatch = payload();
    mismatch.tools[0].function.description += "\n- **extra**: 新技能";
    expect(projectSkillCatalogRequest(mismatch, projection)).toEqual({ payload: mismatch, reason: "tool_catalog_mismatch" });
    const changed = payload();
    changed.messages[0].content += "后续插件";
    expect(projectSkillCatalogRequest(changed, projection)).toEqual({ payload: changed, reason: "system_changed" });
    const custom = payload();
    custom.tools[0].function.description = toolCatalog;
    expect(projectSkillCatalogRequest(custom, projection)).toEqual({ payload: custom, reason: "skill_instructions_unverified" });
  });
});

test("真实发送链：按会话隔离；off、未知版本与接管步不移除目录", async () => {
  for (const [mode, version] of [["dedup", "1.16.2"], ["off", "1.16.2"], ["dedup", "unknown"]]) {
    const sent: string[] = [];
    const evidence: string[] = [];
    const options: Record<string, unknown> = { fetch: async (_url: RequestInfo | URL, init?: RequestInit) => {
      sent.push(String(init?.body)); return new Response("OK");
    } };
    const config = { provider: { fixture: { npm: model.api.npm, options } } };
    const policy = createSkillCatalogDedupPolicy(async () => version, mode, item => evidence.push(item.reason));
    await policy.config(config);
    policy.remember({ sessionID: "a", model }, base, projection.original, false);
    const send = config.provider.fixture.options.fetch;
    expect(typeof send).toBe("function");
    if (typeof send !== "function") throw new Error("配置 fetch 未接线");
    await send("https://fixture.test/chat/completions", { body: JSON.stringify(payload()), headers: { "x-session-affinity": "a" } });
    const expected = mode === "dedup" && version === "1.16.2";
    expect(JSON.parse(sent[0]).messages[0].content).toBe(expected ? projection.optimized : projection.original);
    policy.remember({ sessionID: "a", model }, "标题请求", "标题请求", false);
    await send("https://fixture.test/chat/completions", { body: JSON.stringify(payload()), headers: { "x-session-affinity": "a" } });
    expect(JSON.parse(sent[1]).messages[0].content).toBe(expected ? projection.optimized : projection.original);
    await send("https://fixture.test/chat/completions", { body: JSON.stringify(payload()), headers: { "x-session-affinity": "b" } });
    expect(JSON.parse(sent[2]).messages[0].content).toBe(projection.original);
    policy.remember({ sessionID: "a", model }, base, projection.original, true);
    await send("https://fixture.test/chat/completions", { body: JSON.stringify(payload()), headers: { "x-session-affinity": "a" } });
    expect(JSON.parse(sent[3]).messages[0].content).toBe(projection.original);
    policy.dispose();
  }
});

async function sendingPolicy(mode: string, rememberedModel: unknown = model, response = new Response("OK")) {
  const sent: { url: RequestInfo | URL; init?: RequestInit }[] = [];
  const config = { provider: { fixture: { npm: model.api.npm, options: {
    fetch: async (url: RequestInfo | URL, init?: RequestInit) => { sent.push({ url, init }); return response; },
  } } } };
  const policy = createSkillCatalogDedupPolicy(async () => "1.16.2", mode, () => {});
  await policy.config(config);
  policy.remember({ sessionID: "a", model: rememberedModel }, base, projection.original, false);
  return { send: config.provider.fixture.options.fetch, sent, response };
}

const url = "https://fixture.test/chat/completions";
const headers = { "x-session-affinity": "a", "x-request-id": "request-fixture" };

for (const mode of ["dedup", "off"]) {
  describe(`${mode} 不承担容量准入`, () => {
    for (const [name, limit] of [
      ["小窗口", { context: 1200, output: 512 }],
      ["未知窗口", { context: 0, output: 512 }],
      ["未知输入上限", { context: 100_000, input: 0, output: 512 }],
      ["缺少容量声明", undefined],
    ]) {
      test(`${name} 仍发送，去重仅取决于目录核对`, async () => {
        const fixture = await sendingPolicy(mode, { ...model, limit });
        const result = await fixture.send(url, { body: JSON.stringify(payload()), headers });
        expect(result).toBe(fixture.response);
        expect(fixture.sent).toHaveLength(1);
        const body = JSON.parse(String(fixture.sent[0].init?.body));
        expect(body.messages[0].content).toBe(mode === "dedup" ? projection.optimized : projection.original);
        expect(body.messages[1]).toEqual(payload().messages[1]);
        expect(body.tools[0].function.description).toContain(toolCatalog);
        expect(body.tools[0].function.parameters).toEqual(payload().tools[0].function.parameters);
      });
    }

    test("超大文本及输出预留原样转发，保留后续链路的错误响应", async () => {
      const upstream = Response.json({ error: { code: "context_length_exceeded", message: "prompt is too long" } },
        { status: 400, headers: { "x-trace-id": "upstream-fixture" } });
      const fixture = await sendingPolicy(mode, model, upstream);
      const body = JSON.stringify({ ...payload(), tools: [], max_tokens: 120_000,
        messages: [payload().messages[0], { role: "user", content: "模".repeat(92_000) }] });
      const init = { body, headers, signal: new AbortController().signal };
      const result = await fixture.send(url, init);
      expect(fixture.sent).toEqual([{ url, init }]);
      expect(result).toBe(upstream);
      expect(result.status).toBe(400);
      expect(result.headers.get("x-trace-id")).toBe("upstream-fixture");
      expect(await result.json()).toEqual({ error: { code: "context_length_exceeded", message: "prompt is too long" } });
    });

    test("媒体内容原样保留，已核对的技能目录仍可去重", async () => {
      const fixture = await sendingPolicy(mode);
      const media = { role: "user", content: [{ type: "text", text: "请描述图片" },
        { type: "image_url", image_url: { url: "https://fixture.test/image" } }] };
      const result = await fixture.send(url, { headers,
        body: JSON.stringify({ ...payload(), messages: [payload().messages[0], media] }) });
      expect(result).toBe(fixture.response);
      expect(fixture.sent).toHaveLength(1);
      const body = JSON.parse(String(fixture.sent[0].init?.body));
      expect(body.messages[0].content).toBe(mode === "dedup" ? projection.optimized : projection.original);
      expect(body.messages[1]).toEqual(media);
    });

    test("没有模型记忆时不拒绝请求", async () => {
      const fixture = await sendingPolicy(mode, null);
      const init = { body: JSON.stringify({ ...payload(), model: "unregistered" }), headers };
      expect(await fixture.send(url, init)).toBe(fixture.response);
      expect(fixture.sent).toEqual([{ url, init }]);
    });

    test("无法解析或不支持的请求体原样交回发送函数", async () => {
      const fixture = await sendingPolicy(mode);
      for (const body of [undefined, "not-json", "null", "[]", "{}", new Uint8Array([1, 2, 3])]) {
        const init = { body, headers };
        expect(await fixture.send(url, init)).toBe(fixture.response);
        expect(fixture.sent.at(-1)?.init).toBe(init);
      }
      expect(fixture.sent).toHaveLength(6);
    });
  });
}

import { describe, expect, test } from "bun:test";
import { createEngineSystemDatePolicy, locateEngineDate } from "./engine-system-projection-core.js";
import { createSkillCatalogDedupPolicy, LEGACY_SKILL_DESCRIPTION } from "./skill-catalog-dedup-core.js";

const instance = { directory: "D:\\工作区\\任务", worktree: "D:\\工作区", project: { vcs: "git" } };
const model = { providerID: "fixture", api: { id: "model-a", npm: "@ai-sdk/openai-compatible" } };
const prompt = "你是 MobileWork。\n保留所有业务指令。";
const userSystem = "请使用中文。\n示例 Today's date: Mon Oct 19 2026 不可删。";
const dateLine = "  Today's date: Mon Oct 19 2026\n";
function environment(date = "Mon Oct 19 2026") {
  return `You are powered by the model named model-a. The exact model ID is fixture/model-a\n`
    + "Here is some useful information about the environment you are running in:\n<env>\n"
    + `  Working directory: ${instance.directory}\n  Workspace root folder: ${instance.worktree}\n`
    + `  Is directory a git repo: yes\n  Platform: ${process.platform}\n  Today's date: ${date}\n</env>`;
}
const catalog = "Skills provide specialized instructions and workflows for specific tasks.\n"
  + "Use the skill tool to load a skill when a task matches its description.\n"
  + "<available_skills>\n  <skill>\n    <name>office</name>\n    <description>办公</description>\n"
  + "    <location>file:///example/office/SKILL.md</location>\n  </skill>\n</available_skills>";
const base = `${prompt}\n${environment()}\n${catalog}\n${userSystem}`;
const merged = `${base}\n插件静态段\n半静态约束\n尾锚`;
const skill = { type: "function", function: { name: "skill", description: `${LEGACY_SKILL_DESCRIPTION}\n## Available Skills\n- **office**: 办公`,
  parameters: { type: "object", properties: { name: { type: "string" } } } } };
const user = { role: "user", content: [{ type: "text", text: `请保留 ${dateLine}` },
  { type: "image_url", image_url: { url: "https://fixture.test/image" } }] };
const url = "https://fixture.test/chat/completions";
const message = { id: "msg-1", system: userSystem };
const call = { sessionID: "ses-1", agent: "mobilework", model, message };
function headers() { return { headers: { "x-session-affinity": call.sessionID, "x-msg-id": message.id } }; }
function payload(system = merged) { return { model: model.api.id, messages: [{ role: "system", content: system }, user], tools: [skill], max_tokens: 512 }; }

async function fixture(mode = "dedup", version = "1.16.2") {
  const sent: { url: RequestInfo | URL; init?: RequestInit }[] = [];
  const evidence: { reason: string; dateReason?: string }[] = [];
  const response = Response.json({ error: "upstream" }, { status: 400 });
  const config = { agent: { mobilework: { prompt, mode: "primary" } },
    provider: { fixture: { npm: model.api.npm, options: { fetch: async (url: RequestInfo | URL, init?: RequestInit) => {
      sent.push({ url, init }); return response;
    } } } } };
  const policy = createSkillCatalogDedupPolicy(async () => version, mode, item => evidence.push(item), instance);
  await policy.config(config);
  policy.remember(call, base, merged, false);
  const output = headers();
  policy.headers(call, output);
  const send = async (body: unknown = payload(), requestHeaders: HeadersInit = output.headers) => {
    const sentIndex = sent.length;
    const result = await config.provider.fixture.options.fetch(url, { body: JSON.stringify(body), headers: requestHeaders });
    expect(result).toBe(response);
    return JSON.parse(String(sent[sentIndex]?.init?.body));
  };
  return { policy, config, sent, evidence, response, output, send };
}

describe("D2 引擎环境日期定位", () => {
  test("完整模板定位一行，保留用户 system 内的业务日期", () => {
    const result = locateEngineDate(base, { model, prompt, userSystem }, instance);
    expect(result.reason).toBe("candidate");
    expect(base.slice(result.start, result.end)).toBe(dateLine);
  });
  for (const [label, changed] of [
    ["伪造 agent 前缀", base.replace(prompt, "文件中引用的示例")],
    ["目录不一致", base.replace(instance.directory, "D:\\other")],
    ["模型不一致", base.replace("fixture/model-a", "fixture/model-b")],
    ["Git 标记不一致", base.replace("git repo: yes", "git repo: no")],
    ["字段缺失", base.replace(`  Workspace root folder: ${instance.worktree}\n`, "")],
    ["新增字段", base.replace(dateLine, `  Current time: 12:00\n${dateLine}`)],
    ["重复环境", `${base}\n${environment()}`],
    ["嵌套标签", base.replace("请使用中文。", "<env>请使用中文。</env>")],
    ["未知日期格式", base.replace(dateLine, "  Today's date: 2026-10-19\n")],
    ["换行变更", base.replaceAll("\n", "\r\n")],
    ["用户 system 已变", base.replace(userSystem, "新的用户要求")],
  ]) {
    test(`${label} 不猜删`, () => {
      expect(locateEngineDate(changed, { model, prompt, userSystem }, instance).reason).not.toBe("candidate");
    });
  }
  test("缺实例字段、未知平台及未配置 prompt 均旁路", () => {
    expect(locateEngineDate(base, { model, prompt }, {}).reason).toBe("unverified_instance");
    expect(locateEngineDate(base, { model, prompt }, instance, "freebsd").reason).toBe("unverified_instance");
    expect(locateEngineDate(base, { model, prompt: "" }, instance).reason).not.toBe("candidate");
  });
});

describe("D2 与既有目录去重统一发送", () => {
  for (const mode of ["dedup", "off"]) {
    test(`${mode}：只删自动日期，不加时间规则或改历史；私有头不出网`, async () => {
      const f = await fixture(mode);
      const original = payload();
      const before = JSON.stringify(original);
      const body = await f.send(original);
      const expected = (mode === "dedup" ? merged.replace(`\n${catalog}`, "") : merged).replace(dateLine, "");
      expect(body.messages[0].content).toBe(expected);
      expect(body.messages[1]).toEqual(user);
      expect(body.max_tokens).toBe(original.max_tokens);
      expect(body.tools[0].function.parameters).toEqual(skill.function.parameters);
      expect(JSON.stringify(original)).toBe(before);
      expect(f.sent).toHaveLength(1);
      expect([...new Headers(f.sent[0].init?.headers).keys()]).not.toContain("x-mobilework-system-projection");
      expect(f.evidence.at(-1)?.dateReason).toBe("date_removed");
    });
  }
  test("目录核对失败仍删除日期，工具说明保持原样", async () => {
    const f = await fixture();
    const changedSkill = { ...skill, function: { ...skill.function, description: "自定义目录" } };
    const body = await f.send({ ...payload(), tools: [changedSkill] });
    expect(body.messages[0].content).toBe(merged.replace(dateLine, ""));
    expect(body.tools).toEqual([changedSkill]);
  });
  test("日期核验失败保留完整去重结果，两个投影均失败则原样", async () => {
    for (const mode of ["dedup", "off"]) {
      const f = await fixture(mode);
      const invalidBase = base.replace("  Platform:", "  Other platform:");
      const invalidMerged = `${invalidBase}\n插件静态段`;
      f.policy.remember(call, invalidBase, invalidMerged, false);
      const body = await f.send(payload(invalidMerged));
      expect(body.messages[0].content).toBe(mode === "dedup" ? invalidMerged.replace(`\n${catalog}`, "") : invalidMerged);
      expect(body.tools[0].function.description.includes("listed in the system prompt.")).toBe(mode === "off");
    }
  });
  test("没有 skill/time 工具、禁用或工具结果报错均不回填日期", async () => {
    const f = await fixture();
    for (const tools of [undefined, [], [{ type: "function", function: { name: "local_time", parameters: {} } }]]) {
      const body = await f.send({ ...payload(), tools, tool_choice: "none",
        messages: [...payload().messages, { role: "tool", tool_call_id: "clock", content: "time tool failed" }] });
      expect(body.messages[0].content).toBe(merged.replace(dateLine, ""));
      expect(body.tools).toEqual(tools);
      expect(body.tool_choice).toBe("none");
      expect(body.messages.at(-1).content).toBe("time tool failed");
    }
  });
});

describe("D2 请求与生命周期隔离", () => {
  test("同一消息的主请求、摘要并发以及重复发送互不借用", async () => {
    const f = await fixture();
    const auxiliary = headers();
    f.policy.headers({ ...call, agent: "compaction" }, auxiliary);
    const [main, summary] = await Promise.all([f.send(), f.send(payload(), auxiliary.headers)]);
    expect(main.messages[0].content).not.toContain(dateLine);
    expect(summary.messages[0].content).toContain(dateLine);
    expect((await f.send()).messages[0].content).toBe(main.messages[0].content);
  });
  test("跨日、续跑新消息和重建插件都重新删除本次生成日期", async () => {
    for (const day of ["Mon Oct 19 2026", "Tue Oct 20 2026"]) {
      const f = await fixture();
      const nextBase = `${prompt}\n${environment(day)}`;
      f.policy.remember(call, nextBase, nextBase, false);
      const output = headers();
      const nextID = `continue-${day}`;
      output.headers["x-msg-id"] = nextID;
      f.policy.headers({ ...call, message: { id: nextID } }, output);
      expect((await f.send(payload(nextBase), output.headers)).messages[0].content)
        .toBe(nextBase.replace(`  Today's date: ${day}\n`, ""));
    }
  });
  test("未知版本、未知调用、缺头、模型与会话不匹配不改日期", async () => {
    expect((await (await fixture("dedup", "1.17.0")).send()).messages[0].content).toBe(merged);
    const f = await fixture();
    for (const h of [{ ...f.output.headers, "x-session-affinity": "other" },
      { ...f.output.headers, "x-msg-id": "other" }, headers().headers, {}]) {
      expect((await f.send(payload(), h)).messages[0].content).toContain(dateLine);
    }
    expect((await f.send({ ...payload(), model: "other-model" })).messages[0].content).toContain(dateLine);
    expect((await f.send(payload(`${merged}\n晚期插件改写`))).messages[0].content).toContain(dateLine);
  });
  test("withhold、上下文淘汰和 dispose 都不能补回或借用日期变换", async () => {
    const f = await fixture();
    f.policy.remember(call, base, merged, true);
    expect((await f.send()).messages[0].content).toBe(merged);
    f.policy.remember(call, base, merged, false);
    for (let i = 0; i < 129; i++) f.policy.headers({ ...call, message: { id: `msg-${i}` } }, headers());
    expect((await f.send()).messages[0].content).toContain(dateLine);
    f.policy.dispose();
    expect((await f.send()).messages[0].content).toBe(merged);
  });
  test("回退开关不生成任何时间规则或私有头", () => {
    const policy = createEngineSystemDatePolicy(instance, "off");
    policy.configure({ agent: { mobilework: { prompt, mode: "primary" } } }, "1.16.2");
    const output = headers();
    policy.headers(call, output);
    expect(output).toEqual(headers());
  });
  test("未能包装的提供方不产生私有头，配置重载清除旧关联", async () => {
    const f = await fixture();
    await f.policy.config({ agent: f.config.agent,
      provider: { fixture: { npm: model.api.npm, options: { fetch: "unsupported" } } } });
    const output = headers();
    f.policy.headers(call, output);
    expect(output).toEqual(headers());
    expect((await f.send()).messages[0].content).toBe(merged);
  });
  test("非 JSON 或非聊天端点也剥离内部关联头，错误响应原样透传", async () => {
    const f = await fixture();
    for (const endpoint of [url, "https://fixture.test/other"]) {
      const result = await f.config.provider.fixture.options.fetch(endpoint, { body: "invalid", headers: f.output.headers });
      expect(result).toBe(f.response);
      expect(f.sent.at(-1)?.init?.body).toBe("invalid");
      expect(new Headers(f.sent.at(-1)?.init?.headers).has("x-mobilework-system-projection")).toBe(false);
    }
  });
});

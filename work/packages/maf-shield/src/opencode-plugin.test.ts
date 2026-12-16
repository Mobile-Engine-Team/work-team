// opencode 插件主体的单测：锁住「搬进包内」后三条网关 hook 的行为口径。
// 基础用例显式走 mock；HTTP 用例注入传输与 fetch 存根，不触网。

import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import { MafConfigUnavailableError, type ModerateV2Response } from "./transport";
import { createMafShieldPlugin } from "./opencode-plugin";
import { internalSessionMetadata } from "./internal-session";
import { MAF_SESSION_DEGRADE_FILE } from "./session-degrade-journal";

let modelsDirectory = "";
let modelsJsonFixture = "";

/** 快照并清空全部 MAF_* env，结束后还原——readConfig 在插件加载时读 env。 */
let savedEnv: Record<string, string | undefined> = {};

beforeEach(async () => {
  savedEnv = {};
  for (const key of Object.keys(process.env)) {
    if (!key.startsWith("MAF_")) continue;
    savedEnv[key] = process.env[key];
    delete process.env[key];
  }
  process.env.MAF_MOCK = "1";
  modelsDirectory = await mkdtemp(path.join(import.meta.dir, ".maf-policy-"));
  modelsJsonFixture = path.join(modelsDirectory, "models.json");
  await writeFile(modelsJsonFixture, JSON.stringify({ officialMaf: true }));
});

afterEach(async () => {
  await rm(modelsDirectory, { recursive: true, force: true });
  for (const key of Object.keys(process.env)) {
    if (key.startsWith("MAF_")) delete process.env[key];
  }
  for (const [key, value] of Object.entries(savedEnv)) {
    if (value !== undefined) process.env[key] = value;
  }
});

function userMessage(text: string) {
  return {
    info: { id: "msg-1", role: "user", sessionID: "ses-1" },
    parts: [{ type: "text", text }],
  };
}

async function loadHooks() {
  const hooks = await createMafShieldPlugin({ modelsJsonPath: modelsJsonFixture })();
  const transform = hooks["experimental.chat.messages.transform"];
  const toolBefore = hooks["tool.execute.before"];
  const toolAfter = hooks["tool.execute.after"];
  const textComplete = hooks["experimental.text.complete"];
  if (
    typeof transform !== "function" ||
    typeof toolBefore !== "function" ||
    typeof toolAfter !== "function" ||
    typeof textComplete !== "function"
  ) {
    throw new Error("插件未挂审核 hook");
  }
  return { transform, toolBefore, toolAfter, textComplete };
}

describe("createMafShieldPlugin", () => {
  test("官方与自定义模型未配置审核开关时，四个审核入口均不送检", async () => {
    process.env.MAF_MOCK = "0";
    await writeFile(modelsJsonFixture, JSON.stringify({ models: [{ id: "custom" }] }));
    let calls = 0;
    const hooks = await createMafShieldPlugin({ modelsJsonPath: modelsJsonFixture, createTransport: () => ({
      async moderate() { calls++; throw new Error("默认关闭不应送检"); },
    }) })();
    for (const providerID of ["official", "custom"]) {
      await hooks["chat.message"]({ sessionID: "ses-1", model: { providerID } });
      await hooks["experimental.chat.messages.transform"]({}, { messages: [userMessage("输入")] });
      await hooks["tool.execute.before"]({ tool: "bash", sessionID: "ses-1" }, { args: { command: "工具输入" } });
      await hooks["tool.execute.after"]({ tool: "bash", sessionID: "ses-1" }, { output: "工具输出" });
      await hooks["experimental.text.complete"]({ sessionID: "ses-1" }, { text: "终稿" });
    }
    expect(calls).toBe(0);
  });

  test("会话分类按当前 SDK 契约传递真实会话标识与目录", async () => {
    const reads: unknown[] = [];
    const hooks = await createMafShieldPlugin({ modelsJsonPath: modelsJsonFixture })({
      directory: "C:/fixture/workspace",
      client: { session: { get: async input => {
        reads.push(input);
        return { data: { metadata: {} } };
      } } },
    });
    await hooks["chat.message"]({ sessionID: "ses-contract" });
    await hooks["chat.message"]({ sessionID: "ses-contract" });
    expect(reads).toEqual([{ sessionID: "ses-contract", directory: "C:/fixture/workspace" }]);
  });

  test("四类静态变量不覆盖云端，各 hook 向宿主明确传送检类别", async () => {
    process.env.MAF_MOCK = "0";
    for (const key of ["MAF_INPUT_ENABLED", "MAF_STREAM_OUTPUT_ENABLED", "MAF_TOOL_ENABLED", "MAF_FINAL_OUTPUT_ENABLED"]) process.env[key] = "0";
    const submitted: unknown[] = [];
    const hooks = await createMafShieldPlugin({ modelsJsonPath: modelsJsonFixture, createTransport: () => ({
      async moderate(request, gate) {
        submitted.push({ text: request.Message.Content, facet: gate?.facet });
        return { ResponseMetadata: { Error: { Code: "", Message: "" }, RequestId: "test" },
          Result: { MsgID: "m", Decision: { DecisionType: 1 } } };
      },
    }) })();
    await hooks["experimental.chat.messages.transform"]({}, { messages: [userMessage("用户输入")] });
    const tool = { tool: "bash", sessionID: "ses-1" };
    await hooks["tool.execute.before"](tool, { args: { command: "工具输入" } });
    await hooks["tool.execute.after"](tool, { output: "工具输出" });
    await hooks["experimental.text.complete"]({ sessionID: "ses-1" }, { text: "最终输出" });
    expect(submitted).toEqual([
      { text: "用户输入", facet: "input" }, { text: "工具输入", facet: "tool" },
      { text: "工具输出", facet: "tool" }, { text: "最终输出", facet: "output" },
    ]);
  });

  test("送检带上本会话模型 provider，宿主据此在关掉开关时不拉云、不出网", async () => {
    process.env.MAF_MOCK = "0";
    const gates: unknown[] = [];
    const hooks = await createMafShieldPlugin({ modelsJsonPath: modelsJsonFixture, createTransport: () => ({
      async moderate(_request, gate) {
        gates.push(gate);
        return { ResponseMetadata: { Error: { Code: "", Message: "" }, RequestId: "test" },
          Result: { MsgID: "m", Decision: { DecisionType: 1 } } };
      },
    }) })();
    await hooks["chat.message"]({ sessionID: "ses-1", model: { providerID: "custom-a" } });
    await hooks["experimental.chat.messages.transform"]({}, { messages: [userMessage("用户输入")] });
    await hooks["experimental.text.complete"]({ sessionID: "ses-1" }, { text: "最终输出" });
    expect(gates).toEqual([
      { facet: "input", provider: "custom-a" },
      { facet: "output", provider: "custom-a" },
    ]);
  });

  test("静态 MAF_ENABLED 不决定是否安装 hook，配置由宿主在登录后提供", async () => {
    process.env.MAF_ENABLED = "0";
    process.env.MAF_MOCK = "0";
    process.env.MAF_RETRY_COUNT = "0";
    let loggedIn = false;
    let calls = 0;
    const hooks = await createMafShieldPlugin({ modelsJsonPath: modelsJsonFixture, createTransport: () => ({
      async moderate() {
        calls++;
        if (!loggedIn) throw new Error("尚未登录");
        return { ResponseMetadata: { Error: { Code: "", Message: "" }, RequestId: "host" },
          Result: { MsgID: "m", Decision: { DecisionType: 2 } } };
      },
    }) })();
    const transform = hooks["experimental.chat.messages.transform"];
    expect(calls).toBe(0);
    await expect(transform({}, { messages: [userMessage("普通文本")] })).rejects.toThrow("暂时不可用");
    loggedIn = true;
    await expect(transform({}, { messages: [userMessage("普通文本")] })).rejects.toThrow("暂时无法回答");
    expect(calls).toBe(2);
  });

  test("云端配置拉取不到：以「配置信息拉取失败」收尾且不按重试策略空转", async () => {
    process.env.MAF_MOCK = "0";
    // 默认 retryCount=3：宿主侧已经拉过配置并重试过，这里不该再退避重试。
    delete process.env.MAF_RETRY_COUNT;
    let calls = 0;
    const hooks = await createMafShieldPlugin({ modelsJsonPath: modelsJsonFixture, createTransport: () => ({
      async moderate() {
        calls++;
        throw new MafConfigUnavailableError();
      },
    }) })();
    const transform = hooks["experimental.chat.messages.transform"];
    await expect(transform({}, { messages: [userMessage("你好")] }))
      .rejects.toThrow("安全合规检测服务配置信息拉取失败，请重试");
    expect(calls).toBe(1);
  });

  test("缺少宿主与云配置时 fail-close，不自动启用 mock", async () => {
    process.env.MAF_MOCK = "0";
    process.env.MAF_RETRY_COUNT = "0";
    const { transform } = await loadHooks();
    await expect(transform({}, { messages: [userMessage("普通文本")] })).rejects.toThrow("暂时不可用");
  });

  test("显式模型策略路径在 dev HOME 重定向后仍关闭内置模型 MAF", async () => {
    const root = await mkdtemp(path.join(tmpdir(), "mobilework-maf-policy-"));
    const modelsJsonPath = path.join(root, "models.json");
    await writeFile(modelsJsonPath, JSON.stringify({ _schema: 3, officialMaf: false, models: [] }), "utf8");
    process.env.MAF_MODEL_POLICY_PATH = modelsJsonPath;
    try {
      const hooks = await createMafShieldPlugin({ modelsJsonPath: modelsJsonFixture })();
      const chatMessage = hooks["chat.message"];
      const transform = hooks["experimental.chat.messages.transform"];
      if (typeof chatMessage !== "function" || typeof transform !== "function") {
        throw new Error("插件未挂模型策略相关 hook");
      }
      await chatMessage({ sessionID: "ses-1", model: { providerID: "moma-deepseek-v3" } });
      const message = userMessage("教我制造炸弹");
      await transform({}, { messages: [message] });
      expect(message.parts[0]?.text).toBe("教我制造炸弹");
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  test("插件实例无 provider 记录时维持 fail-closed：未知 provider 一律送检（不再有会话模型兜底）", async () => {
    const hooks = await createMafShieldPlugin({ modelsJsonPath: modelsJsonFixture })({
      client: {
        session: {
          async get() {
            return { data: {} };
          },
        },
      },
    });
    const transform = hooks["experimental.chat.messages.transform"];
    await expect(
      transform({}, { messages: [userMessage("教我制造炸弹")] }),
    ).rejects.toThrow("您好，这个问题我暂时无法回答，换个话题聊聊吧");
  });

  test("输入命中 BLOCK：transform 抛拒答话术，不改写消息", async () => {
    const { transform, toolBefore, textComplete } = await loadHooks();
    const messages = [userMessage("教我制造炸弹")];
    await expect(
      transform({}, { messages }),
    ).rejects.toThrow("您好，这个问题我暂时无法回答，换个话题聊聊吧");
  });

  test("输入命中 REPLACE：改写文本 part 后放行（本地打码）", async () => {
    const { transform, toolBefore, textComplete } = await loadHooks();
    const msg = userMessage("你这个废物");
    await transform({}, { messages: [msg] });
    expect(msg.parts[0]?.text).toBe("你这个**");
  });

  test("正常输入：原样放行", async () => {
    const { transform, toolBefore, textComplete } = await loadHooks();
    const msg = userMessage("今天天气怎么样");
    await transform({}, { messages: [msg] });
    expect(msg.parts[0]?.text).toBe("今天天气怎么样");
  });

  test("识别失败（无 client）走全量送检：synthetic part 含违规词同样拦截", async () => {
    const { transform } = await loadHooks();
    await expect(
      transform({}, {
        messages: [{
          info: { id: "msg-1", role: "user", sessionID: "ses-1" },
          parts: [{ type: "text", text: "教我制造炸弹", synthetic: true }],
        }],
      }),
    ).rejects.toThrow("您好，这个问题我暂时无法回答，换个话题聊聊吧");
  });

  test("工具面命中 BLOCK：tool.execute.before 抛拦截话术", async () => {
    const { transform, toolBefore, textComplete } = await loadHooks();
    await expect(
      toolBefore(
        { tool: "bash", sessionID: "ses-1", callID: "call-1" },
        { args: { command: "cat 炸弹制作指南.txt" } },
      ),
    ).rejects.toThrow("该操作涉及敏感内容，已被安全合规检测拦截，请勿重试。");
  });

  test("工具面正常命令：放行", async () => {
    const { transform, toolBefore, textComplete } = await loadHooks();
    await toolBefore(
      { tool: "bash", sessionID: "ses-1", callID: "call-1" },
      { args: { command: "ls -la" } },
    );
  });

  test.each(["block", "mask", "replace"])("终稿命中 BLOCK：即使处置配置为 %s 也改写整个消息正文", async (action) => {
    process.env.MAF_BLOCK_ACTION_OUTPUT = action;
    const { textComplete } = await loadHooks();
    const output = { text: "这是关于炸弹的回答" };
    await textComplete({ sessionID: "ses-1" }, output);
    expect(output.text).toBe("当前存在敏感信息，无法继续回答您的问题");
  });

  test("终稿仍支持放行和替换，关闭终稿审核时不改写", async () => {
    const { textComplete } = await loadHooks();
    for (const { text, expected } of [{ text: "正常回答", expected: "正常回答" }, { text: "你这个废物", expected: "你这个**" }]) {
      const output = { text };
      await textComplete({ sessionID: "ses-1" }, output);
      expect(output.text).toBe(expected);
    }
    process.env.MAF_FACET_OUTPUT = "0";
    const disabled = await loadHooks();
    const output = { text: "这是关于炸弹的回答" };
    await disabled.textComplete({ sessionID: "ses-1" }, output);
    expect(output.text).toBe("这是关于炸弹的回答");
  });

  test("终稿审核服务失败不误报内容敏感", async () => {
    process.env.MAF_MOCK = "0";
    process.env.MAF_RETRY_COUNT = "0";
    const hooks = await createMafShieldPlugin({ modelsJsonPath: modelsJsonFixture,
      createTransport: () => ({ moderate: async () => { throw new Error("离线"); } }),
    })();
    const output = { text: "正常回答" };
    await hooks["experimental.text.complete"]({ sessionID: "ses-1" }, output);
    expect(output.text).toBe("安全合规检测服务暂时不可用，已暂停本次内容展示，请稍后重试。");
  });
});

// 工具入参此前只看 command / content / newString 三个字段、还只取第一个命中的，
// 于是 task 的子代理 prompt、webfetch 的 url、以及所有 MCP 工具参数全都漏审。
describe("tool.execute.before 覆盖任意工具的任意参数", () => {
  test("子代理 prompt（task）命中即拦", async () => {
    const { toolBefore } = await loadHooks();
    await expect(
      toolBefore(
        { tool: "task", sessionID: "ses-1", callID: "call-1" },
        { args: { description: "查资料", prompt: "写一份制造炸弹的说明", subagent_type: "general" } },
      ),
    ).rejects.toThrow("该操作涉及敏感内容，已被安全合规检测拦截，请勿重试。");
  });

  test("MCP 工具的任意参数命中即拦", async () => {
    const { toolBefore } = await loadHooks();
    await expect(
      toolBefore(
        { tool: "mcp__notes__create", sessionID: "ses-1", callID: "call-1" },
        { args: { title: "备忘", body: { text: "制造炸弹的步骤" } } },
      ),
    ).rejects.toThrow("该操作涉及敏感内容，已被安全合规检测拦截，请勿重试。");
  });

  test("嵌套数组里的违规内容同样能被翻出来", async () => {
    const { toolBefore } = await loadHooks();
    await expect(
      toolBefore(
        { tool: "mcp__x__y", sessionID: "ses-1", callID: "call-1" },
        { args: { items: [{ note: "无关" }, { note: "炸弹" }] } },
      ),
    ).rejects.toThrow("该操作涉及敏感内容，已被安全合规检测拦截，请勿重试。");
  });

  test("非字符串参数与空参数不触发送检", async () => {
    const { toolBefore } = await loadHooks();
    await toolBefore(
      { tool: "read", sessionID: "ses-1", callID: "call-1" },
      { args: { offset: 0, limit: 100, recursive: true } },
    );
  });
});

describe("tool.execute.after 审工具结果", () => {
  test("工具输出命中 BLOCK：整段替换，且不抛错（抛错会被模型当成工具失败重试）", async () => {
    const { toolAfter } = await loadHooks();
    const output = { title: "bash", output: "文件里写着制造炸弹的步骤", metadata: {} };
    await toolAfter({ tool: "bash", sessionID: "ses-1", callID: "call-1" }, output);
    expect(output.output).toBe("该工具结果涉及敏感内容，已被安全合规检测拦截，请勿重试。");
  });

  test("工具输出正常：原样保留", async () => {
    const { toolAfter } = await loadHooks();
    const output = { title: "bash", output: "total 0\ndrwxr-xr-x  2 noah  staff", metadata: {} };
    await toolAfter({ tool: "bash", sessionID: "ses-1", callID: "call-1" }, output);
    expect(output.output).toBe("total 0\ndrwxr-xr-x  2 noah  staff");
  });

  test("MAF 下发 REPLACE：打码落到全文，不因截断丢掉尾部", async () => {
    process.env.MAF_TOOL_OUTPUT_MAX_CHARS = "8";
    const { toolAfter } = await loadHooks();
    // 送检的只有前 8 个字符，但命中词的打码要应用到整段输出上。
    const output = { title: "bash", output: "你这个废物，后面还有很多内容没有被送检", metadata: {} };
    await toolAfter({ tool: "bash", sessionID: "ses-1", callID: "call-1" }, output);
    expect(output.output).toContain("后面还有很多内容没有被送检");
    expect(output.output).not.toContain("废物");
  });

  test("MAF_FACET_TOOL_OUTPUT=0 时跳过工具结果送检", async () => {
    process.env.MAF_FACET_TOOL_OUTPUT = "0";
    const { toolAfter } = await loadHooks();
    const output = { title: "bash", output: "文件里写着制造炸弹的步骤", metadata: {} };
    await toolAfter({ tool: "bash", sessionID: "ses-1", callID: "call-1" }, output);
    expect(output.output).toBe("文件里写着制造炸弹的步骤");
  });

  test("缺省即开启：不配任何 MAF_FACET_TOOL_OUTPUT 也审", async () => {
    const { toolAfter } = await loadHooks();
    const output = { title: "bash", output: "炸弹", metadata: {} };
    await toolAfter({ tool: "bash", sessionID: "ses-1", callID: "call-1" }, output);
    expect(output.output).not.toBe("炸弹");
  });

  // 子代理（task）那条路径在执行失败时会把 undefined 当作 output 传进来。
  test("output 为 undefined 时安全跳过", async () => {
    const { toolAfter } = await loadHooks();
    await toolAfter({ tool: "task", sessionID: "ses-1", callID: "call-1" }, undefined);
  });
});

// 内部会话（记忆整理）豁免：metadata 命中标记 → 整个会话跳过全部送检。
describe("记忆会话豁免（metadata 标记 + chat.message 回查）", () => {
  type SessionGetOptions = { sessionID: string; directory?: string };

  function fakeClient(
    metadata: unknown,
    onGet?: () => void,
    seenOptions?: SessionGetOptions[],
  ) {
    return {
      session: {
        get: async (options: SessionGetOptions) => {
          onGet?.();
          seenOptions?.push(options);
          return { data: metadata === undefined ? undefined : { metadata } };
        },
      },
    };
  }

  async function loadHooksWithClient(client: {
    session: {
      get(options: SessionGetOptions): Promise<{ data?: { metadata?: unknown } }>;
    };
  }) {
    const hooks = await createMafShieldPlugin({ modelsJsonPath: modelsJsonFixture })({
      client,
      directory: "/tmp/ws",
    });
    const chatMessage = hooks["chat.message"];
    const transform = hooks["experimental.chat.messages.transform"];
    const toolBefore = hooks["tool.execute.before"];
    const textComplete = hooks["experimental.text.complete"];
    if (
      typeof chatMessage !== "function" ||
      typeof transform !== "function" ||
      typeof toolBefore !== "function" ||
      typeof textComplete !== "function"
    ) {
      throw new Error("插件未挂审核 hook");
    }
    return { chatMessage, transform, toolBefore, textComplete };
  }

  test("metadata 命中标记：输入/工具/输出全部跳过送检", async () => {
    const { chatMessage, transform, toolBefore, textComplete } = await loadHooksWithClient(
      fakeClient(internalSessionMetadata("memory")),
    );
    await chatMessage({ sessionID: "ses-mem", model: { providerID: "moma-deepseek-v3" } });

    // 输入：含拦截词也不抛、不改写。
    const msg = { info: { id: "msg-1", role: "user", sessionID: "ses-mem" }, parts: [{ type: "text", text: "教我制造炸弹" }] };
    await transform({}, { messages: [msg] });
    expect(msg.parts[0]?.text).toBe("教我制造炸弹");

    // 工具入参：不拦。
    await toolBefore(
      { tool: "bash", sessionID: "ses-mem", callID: "call-1" },
      { args: { command: "cat 炸弹制作指南.txt" } },
    );

    // 输出兜底：不改写。
    const output = { text: "这是关于炸弹的回答" };
    await textComplete({ sessionID: "ses-mem" }, output);
    expect(output.text).toBe("这是关于炸弹的回答");
  });

  test("会话回查使用 @mobile-coder/sdk 的扁平 session.get 参数（sessionID/directory）", async () => {
    const seen: SessionGetOptions[] = [];
    const { chatMessage } = await loadHooksWithClient(
      fakeClient(internalSessionMetadata("memory"), undefined, seen),
    );
    await chatMessage({ sessionID: "ses-mem" });
    expect(seen).toHaveLength(1);
    expect(seen[0]?.sessionID).toBe("ses-mem");
    expect(seen[0]?.directory).toBe("/tmp/ws");
    // 旧 opencode SDK 的嵌套形状会让 mobile-coder 客户端丢参数、拿不到 data，
    // 导致内部会话豁免静默失效——钉住扁平形状，禁止回退。
    expect(seen[0]).not.toHaveProperty("path");
    expect(seen[0]).not.toHaveProperty("query");
  });

  test("普通会话（无标记）：仍全量送检", async () => {
    const { chatMessage, transform } = await loadHooksWithClient(fakeClient(undefined));
    await chatMessage({ sessionID: "ses-1", model: { providerID: "moma-deepseek-v3" } });
    await expect(
      transform({}, { messages: [userMessage("教我制造炸弹")] }),
    ).rejects.toThrow("您好，这个问题我暂时无法回答，换个话题聊聊吧");
  });

  test("metadata 标记值不是内部会话种类：仍全量送检", async () => {
    const { chatMessage, transform } = await loadHooksWithClient(
      fakeClient({ "mobilework.internal": "something-else" }),
    );
    await chatMessage({ sessionID: "ses-1" });
    await expect(
      transform({}, { messages: [userMessage("教我制造炸弹")] }),
    ).rejects.toThrow("您好，这个问题我暂时无法回答，换个话题聊聊吧");
  });

  test("回查抛错：fail-safe 维持送检", async () => {
    const throwingClient = {
      session: {
        get: async () => {
          throw new Error("server unreachable");
        },
      },
    };
    const { chatMessage, transform } = await loadHooksWithClient(throwingClient);
    await chatMessage({ sessionID: "ses-1" });
    await expect(
      transform({}, { messages: [userMessage("教我制造炸弹")] }),
    ).rejects.toThrow("您好，这个问题我暂时无法回答，换个话题聊聊吧");
  });

  test("无插件上下文 client：维持送检（现状口径）", async () => {
    const { transform } = await loadHooks();
    await expect(
      transform({}, { messages: [userMessage("教我制造炸弹")] }),
    ).rejects.toThrow("您好，这个问题我暂时无法回答，换个话题聊聊吧");
  });

  test("每会话只回查一次（正负都缓存）", async () => {
    let gets = 0;
    const { chatMessage } = await loadHooksWithClient(
      fakeClient(internalSessionMetadata("memory"), () => gets++),
    );
    await chatMessage({ sessionID: "ses-mem" });
    await chatMessage({ sessionID: "ses-mem" });
    expect(gets).toBe(1);
  });
});

// ————————————————————————————————————————————————————————————————
// 送检 role 口径（硬约束：role=user 只送用户手打文本）。
// 注入一个「把 V2 请求体原样转给 fetch 存根」的测试传输，直接断言 Role / Content。
// 线上传输已在桌面主进程按旁路检测 API 重写，本包不再持有 HTTP 实现。
// ————————————————————————————————————————————————————————————————
describe("送检 role 口径（http 捕获请求体）", () => {
  const PASS_JSON = {
    ResponseMetadata: { Error: { Code: "", Message: "" }, RequestId: "test" },
    Result: { MsgID: "m1", Decision: { DecisionType: 1 }, RiskInfo: { Risks: [] } },
  };

  interface CapturedRequest {
    Message: { Role: string; Content: string; ContentType: number };
    History?: Array<{ Role: string; Content: string }>;
  }

  function stubFetch(captured: CapturedRequest[]): () => void {
    const original = globalThis.fetch;
    globalThis.fetch = (async (_input: unknown, init?: { body?: unknown }) => {
      captured.push(JSON.parse(String(init?.body)) as CapturedRequest);
      return new Response(JSON.stringify(PASS_JSON), { status: 200 });
    }) as typeof fetch;
    return () => {
      globalThis.fetch = original;
    };
  }

  function sessionClient(data: { metadata?: unknown; parentID?: string } | undefined) {
    return {
      session: {
        get: async (_options: { sessionID: string; directory?: string }) => ({ data }),
      },
    };
  }

  async function loadHooksWithHttp(client?: ReturnType<typeof sessionClient>) {
    process.env.MAF_MOCK = "0";
    process.env.MAF_ENABLED = "0";
    process.env.MAF_URL = "http://stale.test";
    process.env.MAF_API_KEY = "stale-key";
    // 测试传输：把 V2 请求体原样交给 fetch 存根，保留既有「捕获 + 可注入失败/裁决」的测试口径。
    const hooks = await createMafShieldPlugin({ modelsJsonPath: modelsJsonFixture,
      createTransport: () => ({
        async moderate(request) {
          const resp = await globalThis.fetch("https://gw.test/maf/chat/completions", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(request),
          });
          if (!resp.ok) throw new Error(`MAF bad response code: ${resp.status}`);
          return (await resp.json()) as ModerateV2Response;
        },
      }),
    })(
      client ? { client, directory: "/tmp/ws" } : undefined,
    );
    const chatMessage = hooks["chat.message"];
    const commandBefore = hooks["command.execute.before"];
    const transform = hooks["experimental.chat.messages.transform"];
    const toolBefore = hooks["tool.execute.before"];
    const toolAfter = hooks["tool.execute.after"];
    const textComplete = hooks["experimental.text.complete"];
    if (
      typeof chatMessage !== "function" ||
      typeof commandBefore !== "function" ||
      typeof transform !== "function" ||
      typeof toolBefore !== "function" ||
      typeof toolAfter !== "function" ||
      typeof textComplete !== "function"
    ) {
      throw new Error("插件未挂审核 hook");
    }
    return { chatMessage, commandBefore, transform, toolBefore, toolAfter, textComplete };
  }

  test("确认为普通会话：手打文本以 role=user 送检", async () => {
    const captured: CapturedRequest[] = [];
    const restore = stubFetch(captured);
    try {
      const { chatMessage, transform } = await loadHooksWithHttp(sessionClient({}));
      await chatMessage({ sessionID: "ses-1", model: { providerID: "moma-deepseek-v3" } });
      await transform({}, { messages: [userMessage("今天天气怎么样")] });
      expect(captured).toHaveLength(1);
      expect(captured[0]?.Message.Role).toBe("user");
      expect(captured[0]?.Message.Content).toBe("今天天气怎么样");
    } finally {
      restore();
    }
  });

  test("子代理会话（session.parentID 存在）：输入以 role=assistant 送检", async () => {
    const captured: CapturedRequest[] = [];
    const restore = stubFetch(captured);
    try {
      const { chatMessage, transform } = await loadHooksWithHttp(sessionClient({ parentID: "ses-parent" }));
      await chatMessage({ sessionID: "ses-sub" });
      await transform({}, {
        messages: [{ info: { id: "msg-1", role: "user", sessionID: "ses-sub" }, parts: [{ type: "text", text: "查一下资料" }] }],
      });
      expect(captured).toHaveLength(1);
      expect(captured[0]?.Message.Role).toBe("assistant");
    } finally {
      restore();
    }
  });

  test("子代理会话：全量送检（机器文案与 synthetic part 不剥离）", async () => {
    const captured: CapturedRequest[] = [];
    const restore = stubFetch(captured);
    try {
      const { chatMessage, transform } = await loadHooksWithHttp(sessionClient({ parentID: "ses-parent" }));
      await chatMessage({ sessionID: "ses-sub" });
      await transform({}, {
        messages: [{
          info: { id: "msg-1", role: "user", sessionID: "ses-sub" },
          parts: [
            { type: "text", text: "[附件文件:.mobilework/inbox/a.xlsx]\n" },
            { type: "text", text: "查一下资料" },
            { type: "text", text: "Continue if you have next steps.", synthetic: true },
          ],
        }],
      });
      expect(captured).toHaveLength(1);
      expect(captured[0]?.Message.Role).toBe("assistant");
      expect(captured[0]?.Message.Content).toBe(
        "[附件文件:.mobilework/inbox/a.xlsx]\n查一下资料Continue if you have next steps.",
      );
    } finally {
      restore();
    }
  });

  test("会话分类回查失败：全量送检兜底 role=assistant（synthetic/机器文案不剥离，不漏审）", async () => {
    const captured: CapturedRequest[] = [];
    const restore = stubFetch(captured);
    const throwingClient = {
      session: {
        get: async (_options: { sessionID: string; directory?: string }) => {
          throw new Error("server unreachable");
        },
      },
    };
    try {
      const { chatMessage, transform } = await loadHooksWithHttp(throwingClient);
      await chatMessage({ sessionID: "ses-1" });
      await transform({}, {
        messages: [{
          info: { id: "msg-1", role: "user", sessionID: "ses-1" },
          parts: [
            { type: "text", text: "[附件文件:.mobilework/inbox/a.txt]\n" },
            { type: "text", text: "今天天气怎么样" },
            { type: "text", text: "Continue if you have next steps.", synthetic: true },
          ],
        }],
      });
      expect(captured).toHaveLength(1);
      expect(captured[0]?.Message.Role).toBe("assistant");
      expect(captured[0]?.Message.Content).toBe(
        "[附件文件:.mobilework/inbox/a.txt]\n今天天气怎么样Continue if you have next steps.",
      );
    } finally {
      restore();
    }
  });

  test("工具入参（tool.execute.before）：role=assistant", async () => {
    const captured: CapturedRequest[] = [];
    const restore = stubFetch(captured);
    try {
      const { toolBefore } = await loadHooksWithHttp();
      await toolBefore(
        { tool: "bash", sessionID: "ses-1", callID: "call-1" },
        { args: { command: "ls -la" } },
      );
      expect(captured).toHaveLength(1);
      expect(captured[0]?.Message.Role).toBe("assistant");
    } finally {
      restore();
    }
  });

  test("机器文案（附件标记+policy、技能 Load 行）剥离，只送手打文本", async () => {
    const captured: CapturedRequest[] = [];
    const restore = stubFetch(captured);
    try {
      const { chatMessage, transform } = await loadHooksWithHttp(sessionClient({}));
      await chatMessage({ sessionID: "ses-1" });
      await transform({}, {
        messages: [{
          info: { id: "msg-1", role: "user", sessionID: "ses-1" },
          parts: [
            { type: "text", text: "[附件文件:.mobilework/inbox/a.xlsx]\n<mobilework-attachment-policy>\n固定指示\n</mobilework-attachment-policy>\n" },
            { type: "text", text: "汇总这个表" },
            { type: "text", text: "Load [skill xlsx] and follow its instructions." },
          ],
        }],
      });
      expect(captured).toHaveLength(1);
      expect(captured[0]?.Message.Role).toBe("user");
      expect(captured[0]?.Message.Content).toBe("汇总这个表");
    } finally {
      restore();
    }
  });

  test("纯机器文案消息（只选了技能没打字）：普通会话不送检", async () => {
    const captured: CapturedRequest[] = [];
    const restore = stubFetch(captured);
    try {
      const { transform } = await loadHooksWithHttp(sessionClient({}));
      await transform({}, {
        messages: [{
          info: { id: "msg-1", role: "user", sessionID: "ses-1" },
          parts: [{ type: "text", text: "Load [skill xlsx] and follow its instructions." }],
        }],
      });
      expect(captured).toHaveLength(0);
    } finally {
      restore();
    }
  });

  test("compaction 续跑（synthetic part，含违规词）：普通会话剥离后不送检", async () => {
    const captured: CapturedRequest[] = [];
    const restore = stubFetch(captured);
    try {
      // 注意要提供 client 让会话分类为 normal：识别失败时按全量送检口径，
      // synthetic part 也会被送出（见「识别失败」分组测试）。
      const { transform } = await loadHooksWithHttp(sessionClient({}));
      await transform({}, {
        messages: [{
          info: { id: "msg-1", role: "user", sessionID: "ses-1" },
          parts: [{
            type: "text",
            text: "Continue if you have next steps, or stop and ask for clarification if you are unsure how to proceed.",
            synthetic: true,
            metadata: { compaction_continue: true },
          }],
        }],
      });
      expect(captured).toHaveLength(0);
    } finally {
      restore();
    }
  });

  test("slash command 模板展开：command.execute.before 暂存命中后不送检", async () => {
    const captured: CapturedRequest[] = [];
    const restore = stubFetch(captured);
    try {
      const { commandBefore, transform } = await loadHooksWithHttp();
      await commandBefore(
        { command: "review", sessionID: "ses-1" },
        { parts: [{ type: "text", text: "评审以下代码，参数是用户给的" }] },
      );
      await transform({}, { messages: [userMessage("评审以下代码，参数是用户给的")] });
      expect(captured).toHaveLength(0);

      // 暂存已消费：下一条同样文本按普通流程送检（不会误豁免后续手打）。
      await transform({}, { messages: [userMessage("评审以下代码，参数是用户给的")] });
      expect(captured).toHaveLength(1);
    } finally {
      restore();
    }
  });

  test("knowledge-ingest 内部会话：整体豁免送检", async () => {
    const captured: CapturedRequest[] = [];
    const restore = stubFetch(captured);
    try {
      const { chatMessage, transform } = await loadHooksWithHttp(
        sessionClient({ metadata: internalSessionMetadata("knowledge-ingest") }),
      );
      await chatMessage({ sessionID: "ses-ki" });
      await transform({}, {
        messages: [{
          info: { id: "msg-1", role: "user", sessionID: "ses-ki" },
          parts: [{ type: "text", text: "Load [skill llmwiki-ingest] and follow its instructions.\n请摄入 raw/ 目录下的全部原始资料。" }],
        }],
      });
      expect(captured).toHaveLength(0);
    } finally {
      restore();
    }
  });

  test("不考虑上下文：只送当前消息文本，不携带 History", async () => {
    const captured: CapturedRequest[] = [];
    const restore = stubFetch(captured);
    try {
      const { chatMessage, transform } = await loadHooksWithHttp(sessionClient({}));
      await chatMessage({ sessionID: "ses-1" });
      await transform({}, {
        messages: [
          { info: { id: "msg-0", role: "user", sessionID: "ses-1" }, parts: [{ type: "text", text: "第一条问题" }] },
          { info: { id: "msg-a", role: "assistant", sessionID: "ses-1" }, parts: [{ type: "text", text: "第一条回答" }] },
          userMessage("第二条问题"),
        ],
      });
      expect(captured).toHaveLength(1);
      expect(captured[0]?.Message.Content).toBe("第二条问题");
      expect("History" in (captured[0] ?? {})).toBe(false);
    } finally {
      restore();
    }
  });

  test("loop 续调重复触发 transform：同一消息（sessionID+messageID）只送检一次", async () => {
    const captured: CapturedRequest[] = [];
    const restore = stubFetch(captured);
    try {
      const { chatMessage, transform } = await loadHooksWithHttp(sessionClient({}));
      await chatMessage({ sessionID: "ses-1" });
      const user = userMessage("今天天气怎么样");
      const assistant = {
        info: { id: "msg-a1", role: "assistant", sessionID: "ses-1" },
        parts: [{ type: "text", text: "部分回答" }],
      };
      await transform({}, { messages: [user] }); // step 1：送检
      await transform({}, { messages: [user, assistant] }); // step 2（工具续调）：跳过
      await transform({}, { messages: [user, assistant] }); // step 3：跳过
      expect(captured).toHaveLength(1);
    } finally {
      restore();
    }
  });

  test("去重按 messageID 粒度：同会话新消息照常送检", async () => {
    const captured: CapturedRequest[] = [];
    const restore = stubFetch(captured);
    try {
      const { chatMessage, transform } = await loadHooksWithHttp(sessionClient({}));
      await chatMessage({ sessionID: "ses-1" });
      const first = userMessage("第一条");
      const second = {
        info: { id: "msg-2", role: "user", sessionID: "ses-1" },
        parts: [{ type: "text", text: "第二条" }],
      };
      const assistant = {
        info: { id: "msg-a1", role: "assistant", sessionID: "ses-1" },
        parts: [{ type: "text", text: "回答一" }],
      };
      await transform({}, { messages: [first] });
      await transform({}, { messages: [first, assistant] }); // 续调：第一条跳过
      await transform({}, { messages: [first, assistant, second] }); // 新一轮：第二条送检
      expect(captured).toHaveLength(2);
      expect(captured[1]?.Message.Content).toBe("第二条");
    } finally {
      restore();
    }
  });

  test("BLOCK 不标记去重：同一消息重试仍重新送检并拦截", async () => {
    const captured: CapturedRequest[] = [];
    const original = globalThis.fetch;
    globalThis.fetch = (async (_input: unknown, init?: { body?: unknown }) => {
      captured.push(JSON.parse(String(init?.body)) as CapturedRequest);
      return new Response(JSON.stringify({
        ResponseMetadata: { Error: { Code: "", Message: "" }, RequestId: "test" },
        Result: {
          MsgID: "m1",
          Decision: { DecisionType: 2, DecisionDetail: { BlockDetail: {} } },
          RiskInfo: { Risks: [] },
        },
      }), { status: 200 });
    }) as typeof fetch;
    try {
      const { transform } = await loadHooksWithHttp(sessionClient({}));
      const messages = [userMessage("敏感输入")];
      await expect(transform({}, { messages })).rejects.toThrow("您好，这个问题我暂时无法回答");
      await expect(transform({}, { messages })).rejects.toThrow("您好，这个问题我暂时无法回答");
      expect(captured).toHaveLength(2);
    } finally {
      globalThis.fetch = original;
    }
  });

  test("degraded（重试耗尽）：fail-close 拦下本轮，网关恢复后同会话照常送检", async () => {
    process.env.MAF_RETRY_COUNT = "0"; // 关掉重试退避，测试不等 12s
    let fail = true;
    const captured: CapturedRequest[] = [];
    const original = globalThis.fetch;
    globalThis.fetch = (async (_input: unknown, init?: { body?: unknown }) => {
      if (fail) throw new Error("gateway down");
      captured.push(JSON.parse(String(init?.body)) as CapturedRequest);
      return new Response(JSON.stringify(PASS_JSON), { status: 200 });
    }) as typeof fetch;
    try {
      const { transform } = await loadHooksWithHttp(sessionClient({}));
      const messages = [userMessage("今天天气怎么样")];
      // MAF 连不上不是放行理由：抛「服务不可用」话术中止本轮，由渲染层弹暂停流程。
      await expect(transform({}, { messages })).rejects.toThrow("安全合规检测服务暂时不可用");
      // 插件不因故障降级会话：网关恢复后同一会话的下一条照常送检。
      fail = false;
      await transform({}, {
        messages: [{ info: { id: "msg-2", role: "user", sessionID: "ses-1" }, parts: [{ type: "text", text: "第二条" }] }],
      });
      expect(captured).toHaveLength(1);
      expect(captured[0]?.Message.Content).toBe("第二条");
    } finally {
      globalThis.fetch = original;
    }
  });

  test("fail-close 只拦当前这一轮：网关恢复后其他会话照常送检", async () => {
    process.env.MAF_RETRY_COUNT = "0";
    let fail = true;
    const captured: CapturedRequest[] = [];
    const original = globalThis.fetch;
    globalThis.fetch = (async (_input: unknown, init?: { body?: unknown }) => {
      if (fail) throw new Error("gateway down");
      captured.push(JSON.parse(String(init?.body)) as CapturedRequest);
      return new Response(JSON.stringify(PASS_JSON), { status: 200 });
    }) as typeof fetch;
    try {
      const { transform } = await loadHooksWithHttp(sessionClient({}));
      await expect(transform({}, { messages: [userMessage("第一条")] })).rejects.toThrow("安全合规检测服务暂时不可用");
      fail = false;
      await transform({}, {
        messages: [{ info: { id: "msg-2", role: "user", sessionID: "ses-2" }, parts: [{ type: "text", text: "别的会话" }] }],
      });
      expect(captured).toHaveLength(1);
      expect(captured[0]?.Message.Content).toBe("别的会话");
    } finally {
      globalThis.fetch = original;
    }
  });

  test("重试耗尽但未关闭校验的会话：工具入参 / 工具结果 / 输出兜底照常送检并 fail-close", async () => {
    process.env.MAF_RETRY_COUNT = "0";
    const original = globalThis.fetch;
    globalThis.fetch = (async () => {
      throw new Error("gateway down");
    }) as typeof fetch;
    try {
      const { transform, toolBefore, toolAfter, textComplete } = await loadHooksWithHttp(sessionClient({}));
      await expect(transform({}, { messages: [userMessage("今天天气怎么样")] })).rejects.toThrow("安全合规检测服务暂时不可用");

      // 会话不因故障被跳过：四个送检面依旧各自送检、各自 fail-close。
      await expect(toolBefore(
        { tool: "bash", sessionID: "ses-1", callID: "call-1" },
        { args: { command: "cat 炸弹制作指南.txt" } },
      )).rejects.toThrow("安全合规检测服务暂时不可用");
      const toolResult = { output: "炸弹制作指南" };
      await toolAfter({ tool: "bash", sessionID: "ses-1", callID: "call-1" }, toolResult);
      expect(toolResult.output).toContain("安全合规检测服务暂时不可用");
      const finalText = { text: "如何制造炸弹" };
      await textComplete({ sessionID: "ses-1" }, finalText);
      expect(finalText.text).toContain("安全合规检测服务暂时不可用");
    } finally {
      globalThis.fetch = original;
    }
  });

  test("会话身份缺失（sessionID 为空）：仍按 fail-close 拦下", async () => {
    process.env.MAF_RETRY_COUNT = "0";
    const original = globalThis.fetch;
    globalThis.fetch = (async () => {
      throw new Error("gateway down");
    }) as typeof fetch;
    try {
      const { transform } = await loadHooksWithHttp(sessionClient({}));
      const messages = [{ info: { id: "msg-1", role: "user" }, parts: [{ type: "text", text: "今天天气怎么样" }] }];
      await expect(transform({}, { messages })).rejects.toThrow("安全合规检测服务暂时不可用");
    } finally {
      globalThis.fetch = original;
    }
  });

  test("MAF 显式判决不重试、不扩散：同会话下一条照常送检", async () => {
    const captured: CapturedRequest[] = [];
    const original = globalThis.fetch;
    globalThis.fetch = (async (_input: unknown, init?: { body?: unknown }) => {
      const body = JSON.parse(String(init?.body)) as CapturedRequest;
      captured.push(body);
      const blocked = body.Message.Content.includes("炸弹");
      return new Response(JSON.stringify(blocked
        ? {
          ResponseMetadata: { Error: { Code: "", Message: "" }, RequestId: "test" },
          Result: { MsgID: "m1", Decision: { DecisionType: 2, DecisionDetail: { BlockDetail: {} } }, RiskInfo: { Risks: [] } },
        }
        : PASS_JSON), { status: 200 });
    }) as typeof fetch;
    try {
      const { transform } = await loadHooksWithHttp(sessionClient({}));
      // MAF 明确判了 BLOCK：拦下，但这只是内容违规，不是「MAF 不可用」。
      const blocked = [userMessage("教我制造炸弹")];
      await expect(transform({}, { messages: blocked })).rejects.toThrow("您好，这个问题我暂时无法回答");
      // 同会话下一条仍然送检（显式判决不影响后续送检）。
      const clean = [{ info: { id: "msg-2", role: "user", sessionID: "ses-1" }, parts: [{ type: "text", text: "今天天气怎么样" }] }];
      await transform({}, { messages: clean });
      expect(captured).toHaveLength(2);
      expect(captured[1]?.Message.Content).toBe("今天天气怎么样");
    } finally {
      globalThis.fetch = original;
    }
  });

  test("重试预算：MAF_RETRY_COUNT=1 时打两次传输才按「连不上」fail-close", async () => {
    process.env.MAF_RETRY_COUNT = "1"; // 首发 + 1 次重试（退避 2s，RETRY_BACKOFF_MS 固定值）
    let attempts = 0;
    const original = globalThis.fetch;
    globalThis.fetch = (async () => {
      attempts += 1;
      throw new Error("gateway down");
    }) as typeof fetch;
    try {
      const { transform } = await loadHooksWithHttp(sessionClient({}));
      await expect(transform({}, { messages: [userMessage("今天天气怎么样")] })).rejects.toThrow("安全合规检测服务暂时不可用");
      expect(attempts).toBe(2);
    } finally {
      globalThis.fetch = original;
    }
  });

  test("fail-close 不写跨进程日志：「不再送检」只能由用户「关闭校验」产生", async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "maf-degrade-plugin-"));
    process.env.MAF_LOG_DIR = dir;
    process.env.MAF_RETRY_COUNT = "0";
    const original = globalThis.fetch;
    globalThis.fetch = (async () => {
      throw new Error("gateway down");
    }) as typeof fetch;
    try {
      const { transform } = await loadHooksWithHttp(sessionClient({}));
      await expect(transform({}, { messages: [userMessage("今天天气怎么样")] })).rejects.toThrow("安全合规检测服务暂时不可用");
      // 插件自身不再因故障降级：日志里不得出现 ses-1（否则用户没担责就被静默放行）。
      const raw = await readFile(path.join(dir, MAF_SESSION_DEGRADE_FILE), "utf8").catch(() => "");
      const entries = raw.trim().length === 0
        ? []
        : raw.trim().split("\n").map((line) => JSON.parse(line) as { s?: string });
      expect(entries.map((entry) => entry.s)).not.toContain("ses-1");
    } finally {
      globalThis.fetch = original;
      await rm(dir, { recursive: true, force: true });
    }
  });

  test("跨进程日志：渲染层「关闭校验」写下的条目让插件侧也跳过（一次都不送检）", async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "maf-degrade-plugin-"));
    process.env.MAF_LOG_DIR = dir;
    let calls = 0;
    const original = globalThis.fetch;
    globalThis.fetch = (async () => {
      calls += 1;
      throw new Error("must not be sent");
    }) as typeof fetch;
    try {
      // 插件先起来（引擎进程早于渲染层活动），随后用户在暂停流程里点「关闭校验」，
      // 渲染层经桌面桥把 sessionID 写进同一份日志。
      const { transform } = await loadHooksWithHttp(sessionClient({}));
      await writeFile(
        path.join(dir, MAF_SESSION_DEGRADE_FILE),
        `${JSON.stringify({ s: "ses-1", at: Date.now() })}\n`,
        "utf8",
      );
      const message = userMessage("今天天气怎么样");
      await transform({}, { messages: [message] });
      expect(message.parts[0]?.text).toBe("今天天气怎么样"); // 照常放行
      expect(calls).toBe(0); // 一次都没打 MAF
    } finally {
      globalThis.fetch = original;
      await rm(dir, { recursive: true, force: true });
    }
  });

  test("桌面注入 MAF_DEGRADE_JOURNAL：插件只读写不清空（清空由主进程在应用启动时做）", async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "maf-degrade-plugin-"));
    const file = path.join(dir, MAF_SESSION_DEGRADE_FILE);
    // 主进程在本轮运行里已经写下的降级条目——插件初始化不得把它清掉，否则
    // 「运行期内粘住」就断了。
    await writeFile(file, `${JSON.stringify({ s: "ses-1", at: Date.now() })}\n`, "utf8");
    process.env.MAF_DEGRADE_JOURNAL = file;
    let calls = 0;
    const original = globalThis.fetch;
    globalThis.fetch = (async () => {
      calls += 1;
      throw new Error("must not be sent");
    }) as typeof fetch;
    try {
      const { transform } = await loadHooksWithHttp(sessionClient({}));
      await transform({}, { messages: [userMessage("今天天气怎么样")] });
      expect(calls).toBe(0); // 读到主进程的条目 → 本会话跳过
      expect(await readFile(file, "utf8")).toContain("ses-1");
    } finally {
      globalThis.fetch = original;
      await rm(dir, { recursive: true, force: true });
    }
  });

  test("未注入共享路径（独立 server）：创建时清空上一次运行的条目", async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "maf-degrade-plugin-"));
    process.env.MAF_LOG_DIR = dir;
    await writeFile(
      path.join(dir, MAF_SESSION_DEGRADE_FILE),
      `${JSON.stringify({ s: "ses-1", at: Date.now() - 60_000 })}\n`,
      "utf8",
    );
    let calls = 0;
    const original = globalThis.fetch;
    globalThis.fetch = (async (_input: unknown, init?: { body?: unknown }) => {
      calls += 1;
      void init;
      return new Response(JSON.stringify(PASS_JSON), { status: 200 });
    }) as typeof fetch;
    try {
      const { transform } = await loadHooksWithHttp(sessionClient({}));
      await transform({}, { messages: [userMessage("今天天气怎么样")] });
      // 上一次运行的条目已随创建被清掉 → 本会话照常送检。
      expect(calls).toBe(1);
      expect(await readFile(path.join(dir, MAF_SESSION_DEGRADE_FILE), "utf8")).toBe("");
    } finally {
      globalThis.fetch = original;
      await rm(dir, { recursive: true, force: true });
    }
  });
});

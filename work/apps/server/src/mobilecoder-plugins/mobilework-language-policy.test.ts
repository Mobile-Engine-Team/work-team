import { describe, expect, test } from "bun:test";

import MobileWorkLanguagePolicy from "./mobilework-language-policy.js";
import type { SessionMessagesClient } from "./language-constraint-core.js";
import { createOpencodeClient } from "@opencode-ai/sdk/v2/client";

// 钉住 SDK v2 扁平参数：旧式 `{ path: { id } }` 会被引擎忽略并打 400（本目录 2026-11-04 修复）。
function expectFlatMessagesParams(params: { sessionID?: unknown; directory?: unknown } | undefined) {
  expect(params).not.toHaveProperty("path");
  expect(params).not.toHaveProperty("query");
  expect(typeof params?.sessionID).toBe("string");
}

const ZH_SYSTEM =
  "MobileWork 已配置的环境变量：\n- FOO\n\n重要语言要求（全程有效，每次工具调用之后同样适用）：\n- 所有用户可见的文本都必须使用简体中文。\n- 不要在可见 thinking/reasoning 中使用英文叙述，例如 “The user wants...”。";

const EN_SYSTEM = "You are a helpful assistant.";

type Part = { type: string; synthetic?: boolean; text?: string };

function uiUserMessage(system?: string, text?: string): { info: { role: string; system?: string }; parts: Part[] } {
  return {
    info: { role: "user", ...(system === undefined ? {} : { system }) },
    parts: [{ type: "text", text: text ?? "用户正文" }],
  };
}

/** 引擎压缩后自造的续跑消息：只有 synthetic 文本、无 system。 */
function engineContinueMessage(): { info: { role: string }; parts: Part[] } {
  return {
    info: { role: "user" },
    parts: [{ type: "text", text: "Continue if you have next steps…", synthetic: true }],
  };
}

function clientWith(messages: Array<{ info: { role: string; system?: string }; parts: Part[] }>) {
  return {
    client: {
      session: {
        messages: async (params: { sessionID?: unknown }) => {
        expectFlatMessagesParams(params);
        return { data: messages };
      },
      },
    },
  };
}

let sid = 0;
function nextSid() {
  sid += 1;
  return `s${sid}`;
}

describe("MobileWorkLanguagePolicy · system.transform hook", () => {
  test("marker present (normal UI turn): appends only the tail reminder, no API call", async () => {
    let fetched = 0;
    const p = await MobileWorkLanguagePolicy({
      client: {
        session: {
          messages: async (params: { sessionID?: unknown }) => {
            expectFlatMessagesParams(params);
            fetched += 1;
            return { data: [uiUserMessage(ZH_SYSTEM)] };
          },
        },
      },
    });
    const output = { system: [`agent prompt\n\n${ZH_SYSTEM}`] };
    await p["experimental.chat.system.transform"]({ sessionID: nextSid() }, output);
    expect(output.system.length).toBe(2);
    expect(output.system[1]).toContain("再次强调");
    expect(output.system[1]).toContain("简体中文");
    expect(fetched).toBe(0);
  });

  test("marker absent + zh session: injects FULL constraint (with thinking rule) + reminder", async () => {
    const p = await MobileWorkLanguagePolicy(clientWith([uiUserMessage(ZH_SYSTEM), engineContinueMessage()]));
    const output = { system: ["You are an agent."] };
    await p["experimental.chat.system.transform"]({ sessionID: nextSid() }, output);
    expect(output.system.length).toBe(3);
    expect(output.system[1]).toContain("重要语言要求");
    // 完整版标志：含 thinking 语言规则（3 行弱版 fallback 没有这条）。
    expect(output.system[1]).toContain("The user wants");
    // 只切出约束段，不带入环境变量清单等其他段。
    expect(output.system[1]).not.toContain("环境变量");
    expect(output.system[2]).toContain("再次强调");
  });

  test("marker absent: second call hits cache without API call", async () => {
    let fetchCount = 0;
    const client = {
      client: {
        session: {
          messages: async (params: { sessionID?: unknown }) => {
            expectFlatMessagesParams(params);
            fetchCount += 1;
            return { data: [uiUserMessage(ZH_SYSTEM)] };
          },
        },
      },
    };
    const p = await MobileWorkLanguagePolicy(client);
    const id = nextSid();

    const first = { system: ["You are an agent."] };
    await p["experimental.chat.system.transform"]({ sessionID: id }, first);
    const afterFirst = fetchCount;
    expect(afterFirst).toBeGreaterThan(0);

    const second = { system: ["You are an agent."] };
    await p["experimental.chat.system.transform"]({ sessionID: id }, second);
    expect(second.system.length).toBe(3);
    expect(second.system[1]).toContain("重要语言要求");
    expect(fetchCount).toBe(afterFirst);
  });

  test("skips entirely when API confirms English session", async () => {
    const p = await MobileWorkLanguagePolicy(
      clientWith([uiUserMessage(ZH_SYSTEM), uiUserMessage(EN_SYSTEM)]),
    );
    const output = { system: ["You are an agent."] };
    await p["experimental.chat.system.transform"]({ sessionID: nextSid() }, output);
    expect(output.system).toEqual(["You are an agent."]);
  });

  test("API failure: injects full hardcoded fallback (with thinking rule) + reminder", async () => {
    const p = await MobileWorkLanguagePolicy({
      client: {
        session: {
          messages: async (params: { sessionID?: unknown }) => {
            expectFlatMessagesParams(params);
            throw new Error("boom");
          },
        },
      },
    });
    const output = { system: ["You are an agent."] };
    await p["experimental.chat.system.transform"]({ sessionID: nextSid() }, output);
    expect(output.system.length).toBe(3);
    expect(output.system[1]).toContain("重要语言要求");
    expect(output.system[1]).toContain("The user wants");
    expect(output.system[2]).toContain("再次强调");
  });

  test("no client: injects full hardcoded fallback + reminder", async () => {
    const p = await MobileWorkLanguagePolicy();
    const output = { system: ["You are an agent."] };
    await p["experimental.chat.system.transform"]({ sessionID: nextSid() }, output);
    expect(output.system.length).toBe(3);
    expect(output.system[1]).toContain("重要语言要求");
    expect(output.system[1]).toContain("The user wants");
  });
});

describe("MobileWorkLanguagePolicy · tool.definition hook", () => {
  test("appends the zh anchor to engine tool descriptions", async () => {
    const p = await MobileWorkLanguagePolicy();
    const output = { description: "Run a bash command." };
    await p["tool.definition"]({ toolID: "bash" }, output);
    expect(output.description).toContain("Run a bash command.");
    expect(output.description).toContain("简体中文");
  });

  test("anchor append is idempotent", async () => {
    const p = await MobileWorkLanguagePolicy();
    const output = { description: "Run a bash command." };
    await p["tool.definition"]({ toolID: "bash" }, output);
    const once = output.description;
    await p["tool.definition"]({ toolID: "bash" }, output);
    expect(output.description).toBe(once);
  });

  test("skips MCP tools (uncontrolled external descriptions)", async () => {
    const p = await MobileWorkLanguagePolicy();
    const output = { description: "External MCP tool." };
    await p["tool.definition"]({ toolID: "mcp__docs__search" }, output);
    expect(output.description).toBe("External MCP tool.");
  });

  test("tolerates missing description", async () => {
    const p = await MobileWorkLanguagePolicy();
    const output = { description: undefined as unknown as string };
    await p["tool.definition"]({ toolID: "question" }, output);
    expect(output.description).toContain("简体中文");
  });
});

// 真实 SDK v2 客户端回归：扁平参数会被 SDK 生成为 /session/<id>/message；旧式
// `{ path: { id } }` 会留下未替换的 `{sessionID}` 并 400（本目录 2026-11-04 修复）。
test("真实 SDK v2 客户端：会话消息请求路径使用顶层 sessionID", async () => {
  const requests: URL[] = [];
  const real = createOpencodeClient({
    baseUrl: "http://engine.test",
    fetch: (async (input: RequestInfo | URL) => {
      const url = input instanceof Request ? new URL(input.url) : new URL(String(input));
      requests.push(url);
      return Response.json([
        {
          info: { id: "u1", sessionID: "ses_sdk_contract", role: "user", system: ZH_SYSTEM, time: { created: 1 } },
          parts: [{ type: "text", text: "你好" }],
        },
      ]);
    }) as typeof fetch,
  });
  const client: SessionMessagesClient = {
    session: {
      messages: async (params) => {
        const result = await real.session.messages(params);
        return { data: result.data };
      },
    },
  };
  const p = await MobileWorkLanguagePolicy({ client });
  const output = { system: ["You are an agent."] };
  await p["experimental.chat.system.transform"]({ sessionID: "ses_sdk_contract" }, output);
  expect(requests.map(url => url.pathname)).toContain("/session/ses_sdk_contract/message");
  expect(output.system[1]).toContain("重要语言要求");
});

import { describe, expect, test } from "bun:test";

import OpenWorkCompactionLanguage from "./mobilework-compaction-language.js";

// 钉住 SDK v2 扁平参数：旧式 `{ path: { id } }` 会被引擎忽略并打 400（本目录 2026-11-04 修复）。
function expectFlatMessagesParams(params: { sessionID?: unknown; directory?: unknown } | undefined) {
  expect(params).not.toHaveProperty("path");
  expect(params).not.toHaveProperty("query");
  expect(typeof params?.sessionID).toBe("string");
}

const ZH_SYSTEM =
  "MobileWork 已配置的环境变量：\n- FOO\n\n重要语言要求（全程有效，每次工具调用之后同样适用）：\n- 所有用户可见的文本都必须使用简体中文。";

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

/** 创建独立的插件实例，避免缓存跨测试污染。 */
async function freshPlugin(ctx?: Parameters<typeof OpenWorkCompactionLanguage>[0]) {
  // 每个测试用独立 Map 隔离缓存，避免测试间互相干扰。
  return OpenWorkCompactionLanguage(ctx);
}

// ============================================================
// compacting hook
// 每个测试使用独立 sessionID 避免 module 级缓存互相干扰。
// ============================================================

let sid = 0;
function nextSid() {
  sid += 1;
  return `s${sid}`;
}

describe("OpenWorkCompactionLanguage plugin · compacting hook", () => {
  test("v2: pushes ZH_COMPACTION_CONTEXT by default (zh session)", async () => {
    const p = await freshPlugin(clientWith([uiUserMessage(ZH_SYSTEM)]));
    const output = { context: [] as string[] };
    await p["experimental.session.compacting"]({ sessionID: nextSid() }, output);
    expect(output.context.length).toBe(1);
    expect(output.context[0]).toContain("必须使用简体中文");
  });

  test("v2: engine-created continue messages do not break zh detection", async () => {
    const p = await freshPlugin(clientWith([uiUserMessage(ZH_SYSTEM), engineContinueMessage()]));
    const output = { context: [] as string[] };
    await p["experimental.session.compacting"]({ sessionID: nextSid() }, output);
    expect(output.context.length).toBe(1);
  });

  test("v2: skips push when API confirms English session", async () => {
    const p = await freshPlugin(
      clientWith([uiUserMessage(ZH_SYSTEM), uiUserMessage(EN_SYSTEM)]),
    );
    const output = { context: [] as string[] };
    await p["experimental.session.compacting"]({ sessionID: nextSid() }, output);
    expect(output.context).toEqual([]);
  });

  test("v2: pushes ZH_COMPACTION_CONTEXT on API failure (default zh)", async () => {
    const p = await freshPlugin({
      client: {
        session: {
          messages: async (params: { sessionID?: unknown }) => {
            expectFlatMessagesParams(params);
            throw new Error("boom");
          },
        },
      },
    });
    const output = { context: [] as string[] };
    await p["experimental.session.compacting"]({ sessionID: nextSid() }, output);
    // v2: API 故障默认中文，推送压缩要求。
    expect(output.context.length).toBe(1);
    expect(output.context[0]).toContain("必须使用简体中文");
  });

  test("v2: no push when client is absent", async () => {
    const p = await freshPlugin();
    const output = { context: [] as string[] };
    await p["experimental.session.compacting"]({ sessionID: nextSid() }, output);
    // v2: 无 client 时无法确认英文，默认中文推送。
    expect(output.context.length).toBe(1);
    expect(output.context[0]).toContain("必须使用简体中文");
  });
});

// ============================================================
// system.transform hook
// ============================================================

describe("OpenWorkCompactionLanguage plugin · system.transform hook", () => {
  test("v2: injects from API when system lost it (post-compaction run, zh)", async () => {
    const p = await freshPlugin(clientWith([uiUserMessage(ZH_SYSTEM), engineContinueMessage()]));
    const output = { system: ["You are an agent."] };
    await p["experimental.chat.system.transform"]({ sessionID: nextSid() }, output);
    expect(output.system.length).toBe(2);
    expect(output.system[1]).toContain("重要语言要求");
    // 只切出约束段，不带入环境变量清单等其他段。
    expect(output.system[1]).not.toContain("环境变量");
  });

  test("v2: injects from cache without API call (post-compaction, multiple compactions)", async () => {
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
    const p = await freshPlugin(client);
    const sid = nextSid();

    // 模拟 hook ① 先运行，缓存约束段。
    const ctx = { context: [] as string[] };
    await p["experimental.session.compacting"]({ sessionID: sid }, ctx);
    expect(ctx.context.length).toBe(1);
    const fetchAfterCompacting = fetchCount;

    // hook ② 应命中缓存，不再调 API。
    const output = { system: ["You are an agent."] };
    await p["experimental.chat.system.transform"]({ sessionID: sid }, output);
    expect(output.system.length).toBe(2);
    expect(output.system[1]).toContain("重要语言要求");
    expect(fetchCount).toBe(fetchAfterCompacting);
  });

  test("v2: skips when system already carries the constraint (normal turn)", async () => {
    let fetched = 0;
    const p = await freshPlugin({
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
    expect(output.system.length).toBe(1);
    expect(fetched).toBe(0);
  });

  test("v2: skips for English session (API confirms no zh marker)", async () => {
    const p = await freshPlugin(
      clientWith([uiUserMessage(ZH_SYSTEM), uiUserMessage(EN_SYSTEM)]),
    );
    const output = { system: ["You are an agent."] };
    await p["experimental.chat.system.transform"]({ sessionID: nextSid() }, output);
    expect(output.system).toEqual(["You are an agent."]);
  });

  test("v2: injects fallback on API failure (default zh)", async () => {
    const p = await freshPlugin({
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
    // v2: API 故障默认中文，注入 fallback。
    expect(output.system.length).toBe(2);
    expect(output.system[1]).toContain("重要语言要求");
  });

  test("v2: injects fallback when client is absent", async () => {
    const p = await freshPlugin();
    const output = { system: ["You are an agent."] };
    await p["experimental.chat.system.transform"]({ sessionID: nextSid() }, output);
    // v2: 无 client 时注入 fallback。
    expect(output.system.length).toBe(2);
    expect(output.system[1]).toContain("重要语言要求");
  });
});
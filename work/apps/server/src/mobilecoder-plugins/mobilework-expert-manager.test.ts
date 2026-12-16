import { describe, expect, it } from "bun:test";

import { createMobileWorkExpertManagerPlugin } from "./mobilework-expert-manager-core.js";

type BridgeCall = { path: string; body: Record<string, unknown> };

async function tools(response: unknown = { ok: true }) {
  const calls: BridgeCall[] = [];
  const plugin = await createMobileWorkExpertManagerPlugin({
    async request(path, body) {
      calls.push({ path, body });
      return response;
    },
  })();
  return { calls, ...plugin.tool };
}

/** 带可控时钟与按路径分派响应的插件实例，用于 system 注入相关断言。 */
async function pluginWith(responses: Record<string, unknown>) {
  const calls: BridgeCall[] = [];
  let clock = 0;
  const instance = await createMobileWorkExpertManagerPlugin({
    async request(path, body) {
      calls.push({ path, body });
      return responses[path] ?? { ok: true };
    },
    now: () => clock,
  })();
  return {
    calls,
    instance,
    advance(ms: number) {
      clock += ms;
    },
    async systemFor(sessionID?: string) {
      const output = { system: [] as string[] };
      await instance["experimental.chat.system.transform"]({ sessionID }, output);
      return output.system;
    },
  };
}

const context = { sessionID: " ses_1 " };

describe("MobileWork 专家管理工具", () => {
  it("read_source 不吃任何入参 —— 目标包由会话解析，模型无从指定", async () => {
    const { mobilework_expert_read_source: readSource } = await tools();
    expect(Object.keys(readSource.args)).toEqual([]);
  });

  it("propose 的入参里没有 slug/包路径这类可被诱导的字段", async () => {
    const { mobilework_expert_propose_change: propose } = await tools();
    const keys = Object.keys(propose.args);
    expect(keys).toEqual(["expected_revision", "manifest", "resource_updates"]);
    expect(keys).not.toContain("slug");
    expect(keys).not.toContain("path");
  });

  it("read_source 打到 /expert-manager/read-source 并带上会话标识", async () => {
    const { calls, mobilework_expert_read_source: readSource } = await tools({
      ok: true,
      expert: { slug: "finance-analyst", revision: "rev-1" },
    });
    const raw = await readSource.execute({}, context);
    expect(calls).toEqual([{ path: "/expert-manager/read-source", body: { sessionId: "ses_1" } }]);
    expect(JSON.parse(raw).expert.revision).toBe("rev-1");
  });

  it("propose 把 snake_case 入参映射成桥的字段，并补齐空的资源更新", async () => {
    const { calls, mobilework_expert_propose_change: propose } = await tools({
      ok: true,
      proposalId: "prop_1",
      summary: "expert.json 字段：agents",
    });
    await propose.execute(
      { expected_revision: "rev-1", manifest: { name: "财务分析师" } },
      context,
    );
    expect(calls).toEqual([{
      path: "/expert-manager/propose",
      body: {
        sessionId: "ses_1",
        expectedRevision: "rev-1",
        manifest: { name: "财务分析师" },
        resourceUpdates: [],
      },
    }]);
  });

  it("提案成功后明确告知模型等待用户确认、不要重复提交", async () => {
    const { mobilework_expert_propose_change: propose } = await tools({
      ok: true,
      proposalId: "prop_1",
      summary: "expert.json 字段：agents",
    });
    const result = JSON.parse(await propose.execute(
      { expected_revision: "rev-1", manifest: {}, resource_updates: [] },
      context,
    ));
    expect(result.proposalId).toBe("prop_1");
    expect(result.next).toContain("等待用户");
    expect(result.next).toContain("不要重复提交");
  });

  it("桥返回的失败原因原样透出，让模型能转述给用户", async () => {
    const { mobilework_expert_read_source: readSource } = await tools({
      ok: false,
      errorCode: "no-binding",
      error: "当前对话没有正在使用的、可修改的专家；请让用户先召唤一个「我的专家」。",
    });
    const result = JSON.parse(await readSource.execute({}, context));
    expect(result.ok).toBe(false);
    expect(result.errorCode).toBe("no-binding");
    expect(result.error).toContain("我的专家");
    expect(result.next).toBeUndefined();
  });

  it("入参不合法时给出可读原因，不打桥", async () => {
    const { calls, mobilework_expert_propose_change: propose } = await tools();
    const result = JSON.parse(await propose.execute({ manifest: {} }, context));
    expect(result.ok).toBe(false);
    expect(result.errorCode).toBe("invalid-args");
    expect(calls).toEqual([]);
  });

  it("缺会话标识时不打桥，返回可读原因而不是抛异常", async () => {
    const { calls, mobilework_expert_read_source: readSource } = await tools();
    const result = JSON.parse(await readSource.execute({}, {}));
    expect(result.errorCode).toBe("missing-session");
    expect(calls).toEqual([]);
  });

  it("桥返回非对象时归一为可读失败，不把脏值丢给模型", async () => {
    const { mobilework_expert_read_source: readSource } = await tools("boom");
    const result = JSON.parse(await readSource.execute({}, context));
    expect(result.ok).toBe(false);
    expect(result.error).toContain("无法解析");
  });
});

describe("专家管理工具的 system 说明注入", () => {
  const bound = {
    "/expert-manager/resolve": { ok: true, binding: { displayName: "财务分析师", slug: "finance" } },
  };

  it("会话绑着可修改专家时，告诉模型用哪两个工具、以及什么时候不要用", async () => {
    const { systemFor } = await pluginWith(bound);
    const [instruction] = await systemFor("ses_1");
    expect(instruction).toContain("财务分析师");
    expect(instruction).toContain("mobilework_expert_read_source");
    expect(instruction).toContain("mobilework_expert_propose_change");
    expect(instruction).toContain("这一次");
    expect(instruction).toContain("question");
  });

  it("没有绑定的会话一个字都不注入（省 token，也不诱导模型白试）", async () => {
    const { systemFor } = await pluginWith({
      "/expert-manager/resolve": { ok: true, binding: null },
    });
    expect(await systemFor("ses_1")).toEqual([]);
  });

  it("缺会话标识时不打桥", async () => {
    const { calls, systemFor } = await pluginWith(bound);
    expect(await systemFor(undefined)).toEqual([]);
    expect(calls).toEqual([]);
  });

  it("同一会话短时间内复用解析结果 —— 每步 LLM 调用都打桥太贵", async () => {
    const { calls, systemFor, advance } = await pluginWith(bound);
    await systemFor("ses_1");
    await systemFor("ses_1");
    expect(calls.length).toBe(1);
    advance(5_001);
    await systemFor("ses_1");
    expect(calls.length).toBe(2);
  });

  it("工具报 no-binding 后立刻作废缓存，下一轮不再声称能改", async () => {
    const { calls, instance, systemFor } = await pluginWith({
      "/expert-manager/resolve": { ok: true, binding: { displayName: "财务分析师" } },
      "/expert-manager/read-source": { ok: false, errorCode: "no-binding", error: "没有可修改的专家" },
    });
    expect((await systemFor("ses_1")).length).toBe(1);
    await instance.tool.mobilework_expert_read_source.execute({}, { sessionID: "ses_1" });
    await systemFor("ses_1");
    expect(calls.filter((call) => call.path === "/expert-manager/resolve").length).toBe(2);
  });
});

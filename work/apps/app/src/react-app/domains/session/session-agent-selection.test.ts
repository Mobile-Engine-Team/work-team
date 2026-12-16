import { describe, expect, test } from "bun:test";
import type { UIMessage } from "ai";
import { observeSessionAgent, submitSessionAgent } from "./session-agent-selection";
import { opencodeMessageMetadata } from "./sync/opencode-message-metadata";
import { agentToMode, modeToAgent, resolveComposerAgent } from "./surface/composer/work-mode";

function message(id: string, agent: string, role: "user" | "assistant" = "user"): UIMessage {
  return { id, role, parts: [], metadata: opencodeMessageMetadata({ role, agent }) };
}

describe("模式映射", () => {
  test.each([{ agents: [] }, { agents: ["build"] }, { agents: ["mobilework", "plan"] }])("能力列表不改变计划意图：%j", ({ agents }) => {
    expect(modeToAgent("plan", agents)).toBe("plan");
    expect(modeToAgent("craft", agents)).toBe("build");
    expect(modeToAgent("ask", agents)).toBe("plan");
  });
  test("保留有实际角色的问一问与专家展示", () => {
    expect(modeToAgent("ask", ["ask"])).toBe("ask");
    expect(agentToMode("expert")).toBe("craft");
    expect(agentToMode("build")).toBe("craft");
    expect(agentToMode("mobilework")).toBe("craft");
  });
  test("默认、build 与旧 mobilework 下一条都归一为执行角色 build，计划与专家不被覆盖", () => {
    for (const agent of [null, undefined, "build", "mobilework"]) expect(resolveComposerAgent(agent)).toBe("build");
    expect(resolveComposerAgent("plan")).toBe("plan");
    expect(resolveComposerAgent("expert")).toBe("expert");
  });
});

describe("会话角色恢复与下一条选择", () => {
  test("从完整转录恢复，包含无可见正文的切换消息，不采用助手角色", () => {
    const state = observeSessionAgent({}, [message("01", "plan"), message("02", "mobilework"), message("03", "plan", "assistant")]);
    expect(state.observed).toEqual({ messageId: "02", agent: "mobilework" });
  });
  test("已观察的快照与迟到旧消息不回退模式", () => {
    const state = observeSessionAgent({}, [message("02", "plan")]);
    expect(observeSessionAgent(state, [message("01", "mobilework")])).toBe(state);
    expect(observeSessionAgent(state, [message("02", "plan")])).toBe(state);
  });
  test("首次历史加载不覆盖未发送选择", () => {
    expect(observeSessionAgent({ pending: { agent: "plan" } }, [message("01", "mobilework")]).pending?.agent).toBe("plan");
  });
  test("待发送选择不被当前轮引擎切换覆盖，包含再次选择同一模式", () => {
    const state = { ...observeSessionAgent({}, [message("01", "plan")]), pending: { agent: "plan" } };
    expect(observeSessionAgent(state, [message("02", "mobilework")]).pending?.agent).toBe("plan");
  });
  test("新消息采用选择后跟随引擎，同批快照也能确认并切换", () => {
    const state = { ...observeSessionAgent({}, [message("01", "mobilework")]), pending: { agent: "plan" } };
    const next = observeSessionAgent(submitSessionAgent(state, "plan", "02"), [message("03", "mobilework"), message("02", "plan")]);
    expect(next.pending).toBeUndefined();
    expect(next.observed?.agent).toBe("mobilework");
  });
  test("无角色的乐观消息不覆盖历史事实", () => {
    const state = observeSessionAgent({}, [message("01", "plan")]);
    expect(observeSessionAgent(state, [{ id: "02", role: "user", parts: [] }])).toBe(state);
  });
  test("发送后出现同身份乐观气泡，仍保留计划选择直到引擎回显", () => {
    const current = submitSessionAgent({ observed: { messageId: "01", agent: "mobilework" }, pending: { agent: "plan" } }, "plan", "02");
    expect(observeSessionAgent(current, [{ id: "02", role: "user", parts: [] }])).toBe(current);
    expect(observeSessionAgent(current, [message("02", "plan")]).pending).toBeUndefined();
  });
  test("发送失败或回显迟到，不覆盖之后新选的模式", () => {
    const current = { ...submitSessionAgent({ pending: { agent: "plan" } }, "plan", "02"), pending: { agent: "mobilework" } };
    expect(observeSessionAgent(current, [message("02", "plan")]).pending?.agent).toBe("mobilework");
  });
  test("只有尾部助手消息时按父消息恢复；内部摘要和旧轮助手不覆盖", () => {
    const assistant: UIMessage = { id: "04", role: "assistant", parts: [], metadata: opencodeMessageMetadata({ role: "assistant", agent: "plan", parentID: "02" }) };
    const state = observeSessionAgent({}, [assistant]);
    expect(state.observed).toEqual({ messageId: "02", agent: "plan" });
    const summary: UIMessage = { id: "05", role: "assistant", parts: [], metadata: opencodeMessageMetadata({ role: "assistant", agent: "compaction", parentID: "03", summary: true }) };
    expect(observeSessionAgent(state, [summary])).toBe(state);
    const next = observeSessionAgent(state, [message("03", "mobilework")]);
    expect(observeSessionAgent(next, [assistant])).toBe(next);
  });
});

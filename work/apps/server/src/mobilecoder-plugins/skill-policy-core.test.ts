import { expect, test } from "bun:test";
import { createSkillSnapshot, skillPolicyPermissions, type SkillPolicyFile } from "@openwork/mobilework-paths/skill-policy";
import { createSkillPolicyPlugin, expireDisabledSkillHistory } from "./skill-policy-core.js";

test("同一插件实例读取新策略，不通过 config 重载更新权限", async () => {
  let snapshot = createSkillSnapshot({ disabled: false, enabled: true });
  const hooks = createSkillPolicyPlugin(async () => ({ version: 1, desired: snapshot, published: snapshot }));
  const config = { permission: { skill: { custom: "ask" } } };
  await hooks.config(config);
  expect(config).toEqual({ permission: { skill: { custom: "ask" } } });
  await expect(hooks["tool.execute.before"]({ tool: "skill" }, { args: { name: "disabled" } })).rejects.toThrow("SKILL_DISABLED");
  snapshot = createSkillSnapshot({ disabled: true, enabled: false });
  await hooks["tool.execute.before"]({ tool: "skill" }, { args: { name: "disabled" } });
  await expect(hooks["tool.execute.before"]({ tool: "skill" }, { args: { name: "enabled" } })).rejects.toThrow("SKILL_DISABLED");
  await hooks["tool.execute.before"]({ tool: "skill" }, { args: { name: "custom" } });
  await hooks["tool.execute.before"]({ tool: "read" }, { args: { name: "enabled" } });
});

test("history filtering preserves original parts, unrelated tools and enabled skill results", () => {
  const original = { type: "tool", tool: "skill", state: { input: { name: "disabled" }, output: "private skill body" } };
  const enabled = { type: "tool", tool: "skill", state: { input: { name: "enabled" }, output: "enabled body" } };
  const read = { type: "tool", tool: "read", state: { input: { name: "disabled" }, output: "normal read" } };
  const messages = [{ parts: [original, enabled, read] }];
  expireDisabledSkillHistory(messages, createSkillSnapshot({ disabled: false, enabled: true }));
  expect(messages[0].parts[0].state.output).not.toContain("private skill body");
  expect(original.state.output).toBe("private skill body");
  expect(messages[0].parts.slice(1)).toEqual([enabled, read]);
});

test("re-enabled requests carry current policy beside the latest user text without rewriting refusals", async () => {
  const disabled = createSkillSnapshot({ "test-repro-skill": false });
  const enabled = createSkillSnapshot({ "test-repro-skill": true });
  let file: SkillPolicyFile = { version: 1, desired: disabled, published: disabled };
  const hooks = createSkillPolicyPlugin(async () => file);
  await hooks.config({});
  const firstUser = { info: { role: "user" }, parts: [{ type: "text", text: "执行复现测试咒语" }] };
  const refusal = { info: { role: "assistant" }, parts: [{ type: "text", text: "test-repro-skill 当前禁用，重复发送不会改变结果。" }] };
  const latestUser = { info: { role: "user" }, parts: [
    { type: "text", text: "执行复现测试咒语" },
    { type: "text", synthetic: true, text: "其他插件的提示" },
  ] };
  const output: Parameters<typeof hooks["experimental.chat.messages.transform"]>[1] = { messages: [firstUser, refusal, latestUser] };
  await hooks["experimental.chat.messages.transform"]({}, output);
  expect(output.messages[2].parts?.at(-1)?.text).toContain(`当前技能状态版本：${disabled.revision}`);

  file = { version: 1, desired: enabled, published: enabled };
  // 已有实例后续请求直接采用新策略，不重建实例。
  await hooks["experimental.chat.messages.transform"]({}, output);
  expect(output.messages[2].parts?.at(-1)?.text).toContain(`当前技能状态版本：${enabled.revision}`);
  await hooks["experimental.chat.messages.transform"]({}, output);
  await hooks["experimental.chat.messages.transform"]({}, output);
  const system = { system: ["existing system"] };
  await hooks["experimental.chat.system.transform"]({}, system);
  const reminder = output.messages[2].parts?.at(-1);
  expect(reminder?.text).toBe(`<system-reminder source="mobilework-skill-policy">\n${system.system[1]}\n</system-reminder>`);
  expect(reminder?.text).toContain("已启用的托管技能：test-repro-skill");
  expect(reminder?.text).not.toContain(disabled.revision);
  expect(reminder?.synthetic).toBe(true);
  expect(output.messages[2].parts).toHaveLength(3);
  expect(output.messages[2].parts?.slice(0, 2)).toEqual(latestUser.parts);
  expect(latestUser.parts).toHaveLength(2);
  expect(output.messages.slice(0, 2)).toEqual([firstUser, refusal]);
});

test("reminders do not create user messages or interfere when no policy is published", async () => {
  const snapshot = createSkillSnapshot({ skill: true });
  let file: SkillPolicyFile = { version: 1, desired: snapshot, published: null };
  const hooks = createSkillPolicyPlugin(async () => file);
  await hooks.config({});
  const output: Parameters<typeof hooks["experimental.chat.messages.transform"]>[1] = {
    messages: [{ info: { role: "user" }, parts: [{ type: "text", text: "hello" }] }],
  };
  const original = structuredClone(output);
  await hooks["experimental.chat.messages.transform"]({}, output);
  expect(output).toEqual(original);
  file = { version: 1, desired: snapshot, published: snapshot };
  await hooks.config({});
  output.messages = [{ info: { role: "assistant" }, parts: [{ type: "text", text: "history" }] }];
  const assistantOnly = structuredClone(output);
  await hooks["experimental.chat.messages.transform"]({}, output);
  expect(output).toEqual(assistantOnly);
});

test("retired managed skills stay blocked without being advertised as disabled skills", async () => {
  const snapshot = createSkillSnapshot({ blueprint: true, canvas: true, mindmap: true });
  const file: SkillPolicyFile = { version: 1, desired: snapshot, published: snapshot };
  const hooks = createSkillPolicyPlugin(async () => file);
  const config: { permission: Record<string, unknown> } = { permission: {} };
  await hooks.config(config);
  expect(skillPolicyPermissions(snapshot)).toEqual({
    automation: "deny",
    binding: "deny",
    blueprint: "deny",
    canvas: "deny",
    widget: "deny",
    widgetdesign: "deny",
    mindmap: "allow",
  });
  const system = { system: [] as string[] };
  await hooks["experimental.chat.system.transform"]({}, system);
  expect(system.system[0]).toContain("已启用的托管技能：mindmap");
  expect(system.system[0]).toContain("已禁用的托管技能：无");
  for (const id of ["blueprint", "canvas", "widget", "automation", "binding", "widgetdesign"]) {
    expect(system.system[0]).not.toContain(id);
  }
  await expect(
    hooks["tool.execute.before"]({ tool: "skill" }, { args: { name: "blueprint" } }),
  ).rejects.toThrow("SKILL_DISABLED");
});

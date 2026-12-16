import { describe, expect, test } from "bun:test";

import OpenWorkTodoLanguage from "./mobilework-todo-language.js";

type ToolDefinitionHook = (
  input: { toolID: string },
  output: { description: string },
) => Promise<void>;

async function hook(): Promise<ToolDefinitionHook> {
  const plugin = await OpenWorkTodoLanguage();
  return plugin["tool.definition"];
}

describe("OpenWorkTodoLanguage plugin", () => {
  test("appends the Chinese-title requirement to the todowrite description", async () => {
    const output = { description: "Manage todo lists." };
    await (await hook())({ toolID: "todowrite" }, output);
    expect(output.description).toContain("必须使用简体中文");
    expect(output.description.startsWith("Manage todo lists.")).toBe(true);
  });

  test("leaves other tools untouched", async () => {
    const output = { description: "Run a bash command." };
    await (await hook())({ toolID: "bash" }, output);
    expect(output.description).toBe("Run a bash command.");
  });

  test("is idempotent when triggered repeatedly", async () => {
    const output = { description: "Manage todo lists." };
    const toolDefinition = await hook();
    await toolDefinition({ toolID: "todowrite" }, output);
    await toolDefinition({ toolID: "todowrite" }, output);
    expect(output.description.match(/必须使用简体中文/g)?.length).toBe(1);
  });

  test("injects the todo progress maintenance section into the system prompt", async () => {
    const plugin = await OpenWorkTodoLanguage();
    const output = { system: [] as string[] };
    await plugin["experimental.chat.system.transform"]({ sessionID: "ses_test" }, output);
    expect(output.system).toHaveLength(1);
    expect(output.system[0]).toContain("结束本轮回答前必须再调用一次 todowrite 收尾");
    expect(output.system[0]).toContain("不能只在计划阶段写一次");
  });

  test("declares the progress section once per step", async () => {
    const plugin = await OpenWorkTodoLanguage();
    const output = { system: [] as string[] };
    await plugin["experimental.chat.system.transform"]({ sessionID: "ses_test" }, output);
    await plugin["experimental.chat.system.transform"]({ sessionID: "ses_test" }, output);
    expect(output.system).toHaveLength(1);
  });
});

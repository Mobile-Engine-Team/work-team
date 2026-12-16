import { expect, test } from "bun:test";
import { withDisabledBuiltinToolPermissions } from "@openwork/builtin-tool-policy";
import MobileworkBuiltinToolPolicy from "./mobilework-builtin-tool-policy.js";

test("全局和专家配置不能重新启用 websearch 或 lsp，其他权限保持原值", async () => {
  const plugin = await MobileworkBuiltinToolPolicy();
  const config: Parameters<typeof plugin.config>[0] = {
    permission: { "*": "allow", websearch: "allow", lsp: { "*": "allow" }, read: "ask" },
    tools: { websearch: true, lsp: true, webfetch: true },
    agent: {
      custom: { permission: "allow", tools: { websearch: true, lsp: true, bash: false } },
      empty: {},
    },
  };
  await plugin.config(config);
  expect(config.permission).toEqual({ "*": "allow", websearch: "deny", lsp: "deny", read: "ask" });
  expect(config.tools).toEqual({ websearch: false, lsp: false, webfetch: true });
  expect(config.agent?.custom.permission).toEqual({ "*": "allow", websearch: "deny", lsp: "deny" });
  expect(config.agent?.custom.tools).toEqual({ websearch: false, lsp: false, bash: false });
  expect(config.agent?.empty.permission).toEqual({ websearch: "deny", lsp: "deny" });
});

test("缺省及字符串权限均能屏蔽引擎工具，重复应用不改变其他权限", () => {
  for (const permission of [undefined, null, [], "ask", { webfetch: "allow" }]) {
    const secured = withDisabledBuiltinToolPermissions(permission);
    expect(secured).toMatchObject({ websearch: "deny", lsp: "deny" });
    expect(withDisabledBuiltinToolPermissions(secured)).toEqual(secured);
  }
  expect(withDisabledBuiltinToolPermissions("ask")).toEqual({ "*": "ask", websearch: "deny", lsp: "deny" });
});

test("拒绝规则始终排在后置通配允许之后", async () => {
  const plugin = await MobileworkBuiltinToolPolicy();
  const permission = { websearch: "allow", lsp: "allow", "*": "allow", "web*": "allow" };
  const config: Parameters<typeof plugin.config>[0] = {
    permission,
    agent: { expert: { permission } },
  };
  await plugin.config(config);
  for (const secured of [config.permission, config.agent?.expert.permission]) {
    if (!secured || typeof secured !== "object") throw new Error("工具权限未生成");
    expect(secured).toEqual({ "*": "allow", "web*": "allow", websearch: "deny", lsp: "deny" });
    expect(Object.keys(secured).slice(-2)).toEqual(["websearch", "lsp"]);
  }
});

test("执行入口拒绝被屏蔽的工具，保留文档、搜索、专家和自动化能力", async () => {
  const plugin = await MobileworkBuiltinToolPolicy();
  await expect(plugin["tool.execute.before"]({ tool: "websearch" })).rejects.toThrow("SEARCH_ACCESS_DENIED");
  await expect(plugin["tool.execute.before"]({ tool: "lsp" })).rejects.toThrow("PUBLIC_TOOL_DISABLED");
  for (const tool of [
    "read", "write", "pdf_parse", "excel_parse", "excel_write", "docx_parse", "webfetch", "codesearch",
    "mobilework_search", "read_document", "read-image", "skill", "bash", "subagent",
    "mobilework_expert_read_source", "mobilework_expert_propose_change",
    "mobilework_automation_prepare", "mobilework_automation_create", "CronCreate", "CronList", "CronDelete",
  ]) {
    await expect(plugin["tool.execute.before"]({ tool })).resolves.toBeUndefined();
  }
});

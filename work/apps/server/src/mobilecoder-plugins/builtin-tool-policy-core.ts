import { DISABLED_BUILTIN_TOOLS, withDisabledBuiltinToolPermissions } from "@openwork/builtin-tool-policy";

type ToolConfig = {
  permission?: unknown;
  tools?: Record<string, boolean>;
};

export function createBuiltinToolPolicy() {
  return {
    config: async (config: ToolConfig & { agent?: Record<string, ToolConfig> }) => {
      for (const target of [config, ...Object.values(config.agent ?? {})]) {
        target.permission = withDisabledBuiltinToolPermissions(target.permission);
        target.tools = {
          ...target.tools,
          ...Object.fromEntries([...DISABLED_BUILTIN_TOOLS.keys()].map((name) => [name, false])),
        };
      }
    },
    // 会话级权限覆盖也不能重新执行已屏蔽的引擎工具。
    "tool.execute.before": async (input: { tool: string }) => {
      const reason = DISABLED_BUILTIN_TOOLS.get(input.tool);
      if (reason) throw new Error(reason);
    },
  };
}

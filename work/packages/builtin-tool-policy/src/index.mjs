/**
 * 公众版内置工具屏蔽策略：宿主注入配置与引擎插件共用的唯一事实源。
 *
 * TODO(2026-11-02): 这是针对随包引擎的兼容层，不是长期实现。
 * 保留原因：公众版评估表已把 websearch / lsp 标记为删除，但 mobile-coder 引擎
 * （mobile-coder-engine 0.1.2）仍内置这两个工具；宿主只能通过注入 permission deny
 * 与插件 hook 屏蔽，不能修改 vendor 引擎包。
 * 删除触发条件（任一满足即评估删除）：
 *   1. mobile-coder 引擎升级后工具列表不再包含 websearch / lsp（检查
 *      vendor/mobile-coder/mobile-coder-engine-*.tgz，或引擎 /experimental/tool/ids）；
 *   2. 公众版评估表恢复这两项能力（属用户可见行为变更，必须同步修改 CFG-34）。
 * 删除时同步清理：invariants/engine-config.md 的 CFG-34、
 * openwork-runtime-config.ts 的 managedBuiltinPluginList / withManagedBuiltinPlugins /
 * withRuntimeToolPermissions、mobilework-builtin-tool-policy 插件入口与构建入口、
 * 本包，以及打包三件套（apps/desktop dependencies、
 * MATERIALIZED_WORKSPACE_PACKAGES、electron-builder.yml 的
 * node_modules/@openwork/builtin-tool-policy glob）。
 * 跟踪：待建 issue（建议标题：public: 评估移除 builtin-tool-policy 兼容层）；
 * 负责人：公众版内置工具策略 owner。
 */
import { SEARCH_NATIVE_DENY_RULE } from "@openwork/types/search-contract";

/**
 * 被屏蔽的引擎内建工具：工具名 → 拒绝原因。
 *
 * 宿主注入配置与插件 hook 必须共用这份表，避免两处 deny 列表漂移。
 */
export const DISABLED_BUILTIN_TOOLS = new Map([
  [SEARCH_NATIVE_DENY_RULE.permission, "SEARCH_ACCESS_DENIED: 产品托管搜索请使用 mobilework_search。"],
  ["lsp", "PUBLIC_TOOL_DISABLED: 公众版不提供代码语言服务工具。"],
]);

export function withDisabledBuiltinToolPermissions(permission) {
  const configured = typeof permission === "string"
    ? { "*": permission }
    : permission && typeof permission === "object" && !Array.isArray(permission)
      ? permission
      : {};
  return {
    // 引擎按最后匹配的规则裁决，必须把旧同名键移除后再追加 deny，避免后置通配 allow 覆盖。
    ...Object.fromEntries(Object.entries(configured).filter(([name]) => !DISABLED_BUILTIN_TOOLS.has(name))),
    ...Object.fromEntries([...DISABLED_BUILTIN_TOOLS.keys()].map((name) => [name, "deny"])),
  };
}

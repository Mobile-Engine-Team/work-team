import { createContextObservation } from "./context-observation-core.js";
/**
 * 链尾 system prompt 合成插件。
 *
 * 它是 `managedBuiltinPluginList()` 的最后一项，也是**唯一改写 `output.system` 的插件**：
 * 把插件链跑完后的多条 system 按层合成 1 条（qwen 严格模板只允许首条 system，第二条直接
 * 400 `System message must be at the beginning.`）。合成规则全在
 * `system-prompt-merge-core.ts`，本文件只做接线、日志与告警。
 *
 * 段与层的对应关系由各贡献者经 `declareSystemSection()` 声明（见 `system-prompt-sections.ts`）；
 * 未登记的段一律按 dynamic 尾处理并告警 —— 它是"又有插件绕过统一入口自己 push"的唯一运行时信号。
 *
 * 顺序契约（由 `system-prompt-merge-plugin.test.ts` 守护）：
 *
 * 1. 排在 `mobilework-auth` 之后。auth 的契约是「在每个 shell.env 贡献者跑完之后清掉
 *    环境里遗留的保留变量」，而本插件不实现 shell.env，故追加其后不违约。
 * 2. **其后不得再有 system 贡献者**。本插件会改写 e[0]，而引擎的兜底合并条件是
 *    `e.length > 2 && e[0] === o` —— e[0] 一旦被改写，兜底合并失效，其后任何插件
 *    push 的段都会各自成条（2 条变 3 条以上），比合并前更糟。
 *
 * @module
 */

import { composeSystemPrompt } from "./system-prompt-merge-core.js";
import { takeSystemSections } from "./system-prompt-sections.js";
import { createSkillCatalogDedupPolicy, readPromptEngineVersion } from "./skill-catalog-dedup-core.js";
import type { PromptInstance } from "./engine-system-projection-core.js";

/** 未登记段的告警去重：同一段只报一次，避免每轮刷屏。 */
const warnedUnregistered = new Set<string>();

export const OpenWorkSystemPromptMerge = async (pluginInput?: PromptInstance & { serverUrl?: URL }) => {
  const policy = createSkillCatalogDedupPolicy(() => readPromptEngineVersion(pluginInput?.serverUrl), undefined, undefined, pluginInput);
  const observation = createContextObservation();
  return {
    config: async (config: Parameters<typeof policy.config>[0] & { mcp?: Record<string, unknown> }) => {
      observation.config(config);
      await policy.config(config);
    },
    "chat.headers": async (input: Parameters<typeof policy.headers>[0], output: Parameters<typeof policy.headers>[1]) => {
      observation.headers(input, output);
      policy.headers(input, output);
    },
    event: async ({ event }: { event: unknown }) => {
      observation.event({ event });
    },
    dispose: policy.dispose,
    "experimental.chat.system.transform": async (
      input: Parameters<typeof policy.remember>[0],
      output: { system: string[] },
    ) => {
      const before = output.system.length;
      const composed = composeSystemPrompt(output.system, takeSystemSections(output.system));
      policy.remember(input, output.system[0], composed.system[0], composed.withheld);

      if (composed.withheld) {
        console.warn(
          `[mobilework-system-prompt] VenusGuard 接管步：system 只保留占位提示`
          + `（session=${input.sessionID ?? "-"}，丢弃 ${composed.droppedSections}/${before} 段）`,
        );
      }
      for (const text of composed.unregistered) {
        const preview = text.slice(0, 60);
        if (warnedUnregistered.has(preview)) continue;
        warnedUnregistered.add(preview);
        console.warn(
          `[mobilework-system-prompt] 未登记层的 system 段按 dynamic 尾处理`
          + `（session=${input.sessionID ?? "-"}）：${JSON.stringify(preview)}`,
        );
      }

      // 原地替换（不重新赋值 output.system）：引擎与其它插件持有同一数组引用。
      output.system.splice(0, output.system.length, ...composed.system);
    },
  };
};

export default OpenWorkSystemPromptMerge;
